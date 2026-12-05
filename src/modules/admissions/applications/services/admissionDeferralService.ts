import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession, ProgramAdmissionSession, Semester } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionCondition,
  AdmissionDeferral,
  ApplicantFeeCredit,
  AdmissionSeatAllocation,
  FeeChallan,
  ProgramSeatQuota,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { AdmissionApplicationPreference } from '../models/admissionApplications.js';
import { AdmissionOffer, AdmissionOfferHistory } from '../models/admissionWorkflow.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import { previewRefund, createRefundRequest, RefundError, type RefundPreview } from '../../refunds/services/refundService.js';
import { createOfferLetterVersion, nextOfferNumber } from './admissionOfferService.js';
import { issueLetter } from './letterService.js';
import { holdSeat, releaseSeat, OPEN_QUOTA } from './seatService.js';
import { notifyApplication } from '../../notifications/services/admissionNotifications.js';
import { deferralFitsWindow, deferralRequestIsAllowed, deferralSeatLedgerEvents } from './admissionConditionalPolicies.js';

export class AdmissionDeferralError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function dateOnly(date: Date | string | null): string | null {
  if (!date) return null;
  return date instanceof Date ? date.toISOString().slice(0, 10) : String(date).slice(0, 10);
}

async function validateDeferralTarget(input: {
  application: AdmissionApplication;
  source: AdmissionSession;
  target: AdmissionSession;
  targetSessionId: number;
  transaction: Transaction;
}): Promise<{ sourceOffering: ProgramAdmissionSession; targetOffering: ProgramAdmissionSession }> {
  const sourceOffering = await ProgramAdmissionSession.findByPk(input.application.programAdmissionSessionId, {
    transaction: input.transaction,
  });
  if (!sourceOffering) throw new AdmissionDeferralError(409, 'The source program offering is unavailable.');
  const targetOffering = await ProgramAdmissionSession.findOne({
    where: { admissionSessionId: input.targetSessionId, programId: sourceOffering.programId, isAvailable: true },
    transaction: input.transaction,
  });
  if (!targetOffering) throw new AdmissionDeferralError(409, 'The target cycle has no available offering for the same program.');
  if (input.source.intakeSemesterId == null || input.target.intakeSemesterId == null) {
    throw new AdmissionDeferralError(409, 'Both cycles need an intake semester before deferral period can be checked.');
  }
  const [sourceTerm, targetTerm] = await Promise.all([
    Semester.findByPk(input.source.intakeSemesterId, { transaction: input.transaction }),
    Semester.findByPk(input.target.intakeSemesterId, { transaction: input.transaction }),
  ]);
  if (!sourceTerm || !targetTerm || new Date(targetTerm.startDate) <= new Date(sourceTerm.startDate)) {
    throw new AdmissionDeferralError(422, 'The target intake must start after the current intake.');
  }
  if (!deferralFitsWindow(String(sourceTerm.startDate), String(targetTerm.startDate), Number(input.source.maximumDeferralMonths))) {
    throw new AdmissionDeferralError(422, `The target intake exceeds the ${input.source.maximumDeferralMonths}-month deferral limit.`);
  }
  return { sourceOffering, targetOffering };
}

async function validateRequest(input: {
  application: AdmissionApplication;
  source: AdmissionSession;
  target: AdmissionSession;
  targetSessionId: number;
  transaction: Transaction;
  excludeDeferralId?: number;
}): Promise<{ sourceOffering: ProgramAdmissionSession; targetOffering: ProgramAdmissionSession }> {
  if (input.application.admissionSessionId !== input.source.id || input.source.id === input.target.id) {
    throw new AdmissionDeferralError(409, 'The application is not in the source cycle or already belongs to the target cycle.');
  }
  if (input.target.status !== 'OPEN' || !input.target.isActive) {
    throw new AdmissionDeferralError(409, 'The target admission cycle is not open.');
  }
  const deadline = dateOnly(input.source.deferralRequestDeadline ?? input.source.enrollmentDeadline);
  const [priorRequests, acceptedOffer] = await Promise.all([
    AdmissionDeferral.count({
      where: {
        applicationId: input.application.id,
        fromSessionId: input.source.id,
        ...(input.excludeDeferralId ? { id: { [Op.ne]: input.excludeDeferralId } } : {}),
      },
      transaction: input.transaction,
    }),
    AdmissionOffer.findOne({
      where: { applicationId: input.application.id, status: { [Op.in]: ['ACCEPTED_PENDING_FEE', 'ACCEPTED', 'CONFIRMED'] } },
      order: [['id', 'DESC']],
      transaction: input.transaction,
      lock: input.transaction.LOCK.UPDATE,
    }),
  ]);
  const decision = deferralRequestIsAllowed({
    requestDeadline: deadline,
    today: new Date().toISOString().slice(0, 10),
    requestCount: priorRequests,
    maximumRequests: Number(input.source.maximumDeferrals),
    acceptedOffer: Boolean(acceptedOffer),
  });
  if (!decision.allowed) throw new AdmissionDeferralError(409, decision.reason ?? 'Deferral request is not allowed.');
  return validateDeferralTarget({
    application: input.application,
    source: input.source,
    target: input.target,
    targetSessionId: input.targetSessionId,
    transaction: input.transaction,
  });
}

export async function listAdmissionDeferrals(input: { status?: string; applicationId?: number; page: number; pageSize: number }) {
  const result = await AdmissionDeferral.findAndCountAll({
    where: {
      ...(input.status ? { status: input.status } : {}),
      ...(input.applicationId ? { applicationId: input.applicationId } : {}),
    },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function requestAdmissionDeferral(input: {
  applicationId: number;
  targetSessionId: number;
  reason: string;
  actorId: number | null;
  admissionAccountId?: number;
}): Promise<Row> {
  if (!input.reason.trim()) throw new AdmissionDeferralError(422, 'A deferral reason is required.');
  return sequelize.transaction(async (transaction) => {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new AdmissionDeferralError(404, 'Application not found.');
    if (input.admissionAccountId != null && application.admissionAccountId !== input.admissionAccountId) {
      throw new AdmissionDeferralError(404, 'Application not found.');
    }
    if (['WITHDRAWN', 'REJECTED', 'ENROLLED'].includes(application.applicationStatus)) {
      throw new AdmissionDeferralError(409, 'The application is not eligible for deferral.');
    }
    const [source, target] = await Promise.all([
      AdmissionSession.findByPk(application.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE }),
      AdmissionSession.findByPk(input.targetSessionId, { transaction, lock: transaction.LOCK.UPDATE }),
    ]);
    if (!source || !target) throw new AdmissionDeferralError(404, 'Source or target admission cycle not found.');
    await validateRequest({
      application,
      source,
      target,
      targetSessionId: input.targetSessionId,
      transaction,
    });
    const deadline = dateOnly(source.deferralRequestDeadline ?? source.enrollmentDeadline);
    const row = await AdmissionDeferral.create({
      applicationId: application.id,
      fromSessionId: source.id,
      toSessionId: target.id,
      reason: input.reason.trim(),
      status: 'REQUESTED',
      requestedBy: input.actorId,
      expiresAt: deadline ? new Date(`${deadline}T23:59:59.000Z`) : null,
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_DEFERRAL_REQUESTED', 'AdmissionDeferral', row.id, { targetSessionId: target.id }, transaction);
    return row;
  });
}

export async function decideAdmissionDeferral(input: {
  deferralId: number;
  decision: 'APPROVE' | 'REJECT';
  note?: string;
  actorId: number | null;
}): Promise<Row> {
  if (input.decision === 'REJECT' && !input.note?.trim()) {
    throw new AdmissionDeferralError(422, 'A rejection note is required.');
  }
  return sequelize.transaction(async (transaction) => {
    const deferral = await AdmissionDeferral.findByPk(input.deferralId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!deferral) throw new AdmissionDeferralError(404, 'Deferral request not found.');
    if (deferral.status !== 'REQUESTED') throw new AdmissionDeferralError(409, 'Deferral request is no longer pending.');
    if (deferral.expiresAt && new Date(deferral.expiresAt) <= new Date()) {
      await deferral.update({ status: 'EXPIRED', decidedBy: input.actorId, decidedAt: new Date(), decisionNotes: 'Request deadline passed before decision.' }, { transaction });
      await audit(input.actorId, 'ADMISSION_DEFERRAL_EXPIRED', 'AdmissionDeferral', deferral.id, {}, transaction);
      return deferral;
    }
    if (input.decision === 'REJECT') {
      await deferral.update({
        status: 'REJECTED',
        decidedBy: input.actorId,
        decidedAt: new Date(),
        decisionNotes: input.note?.trim() ?? null,
      }, { transaction });
      await audit(input.actorId, 'ADMISSION_DEFERRAL_REJECTED', 'AdmissionDeferral', deferral.id, { note: input.note }, transaction);
      return deferral;
    }

    const application = await AdmissionApplication.findByPk(deferral.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    const [source, target] = await Promise.all([
      AdmissionSession.findByPk(deferral.fromSessionId, { transaction, lock: transaction.LOCK.UPDATE }),
      AdmissionSession.findByPk(deferral.toSessionId, { transaction, lock: transaction.LOCK.UPDATE }),
    ]);
    if (!application || !source || !target) throw new AdmissionDeferralError(404, 'Application or admission cycle not found.');
    const { sourceOffering, targetOffering } = await validateRequest({
      application,
      source,
      target,
      targetSessionId: target.id,
      transaction,
      excludeDeferralId: Number(deferral.id),
    });
    const sourceAllocation = await AdmissionSeatAllocation.findOne({
      where: { applicationId: application.id, programAdmissionSessionId: sourceOffering.id, status: { [Op.in]: ['HELD', 'CONFIRMED'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!sourceAllocation) throw new AdmissionDeferralError(409, 'The source seat allocation is unavailable.');

    const reconfirmBy = target.enrollmentDeadline
      ? new Date(`${String(target.enrollmentDeadline).slice(0, 10)}T23:59:59.999Z`)
      : new Date(`${target.applicationEndDate}T23:59:59.000Z`);
    if (reconfirmBy <= new Date()) throw new AdmissionDeferralError(409, 'The target cycle reconfirmation deadline has passed.');
    let preview: RefundPreview;
    let refund: Row;
    try {
      preview = await previewRefund({ applicationId: application.id, reason: 'DEFERRAL', transaction });
      refund = await createRefundRequest({
        applicationId: application.id,
        reason: 'DEFERRAL',
        deferralId: deferral.id,
        actorId: input.actorId,
        pendingApproval: true,
        transaction,
      });
    } catch (error) {
      if (error instanceof RefundError) throw new AdmissionDeferralError(error.status, error.message);
      throw error;
    }
    let retainedCreditId: number | null = null;
    if (preview.result.credit > 0) {
      const credit = await ApplicantFeeCredit.create({
        applicationId: application.id,
        currency: preview.currency,
        amount: preview.result.credit,
        remainingAmount: preview.result.credit,
        reason: 'DEFERRAL',
        status: 'AVAILABLE',
        notes: `Credit retained for deferral ${deferral.id}`,
        createdBy: input.actorId,
      }, { transaction });
      retainedCreditId = Number(credit.id);
    }
    const sourceOffer = await AdmissionOffer.findOne({
      where: { applicationId: application.id, status: { [Op.in]: ['ACCEPTED_PENDING_FEE', 'ACCEPTED', 'CONFIRMED'] } },
      order: [['id', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!sourceOffer) throw new AdmissionDeferralError(409, 'The accepted source offer is no longer active.');
    const previousStatus = sourceOffer.status;
    await sourceOffer.update({ status: 'WITHDRAWN', respondedAt: new Date() }, { transaction });
    await AdmissionOfferHistory.create({
      offerId: sourceOffer.id,
      previousStatus,
      newStatus: 'WITHDRAWN',
      changedBy: input.actorId,
      changedAt: new Date(),
      remarks: `Deferred to admission cycle ${target.code}`,
    }, { transaction });
    await issueLetter({
      applicationId: application.id,
      type: 'OFFER_CANCELLATION',
      actorId: input.actorId,
      extra: { offerNumber: sourceOffer.offerNumber, decision: 'deferred', reason: input.note ?? deferral.reason },
      transaction,
      offerId: sourceOffer.id,
      eventKey: `offer-deferral:${sourceOffer.id}:${deferral.id}`,
    });
    await FeeChallan.update(
      { status: 'CANCELLED', cancelledReason: 'Admission offer deferred to a later cycle.' },
      { where: { applicationId: application.id, status: { [Op.in]: ['UNPAID', 'OVERDUE'] } }, transaction },
    );
    const ledgerEvents = deferralSeatLedgerEvents(Number(deferral.id));
    const released = await releaseSeat(application.id, 'Deferral approved', transaction, input.actorId, {
      ledgerEventType: ledgerEvents.source.eventType,
      releaseReason: 'DEFERRED',
      eventKey: ledgerEvents.source.eventKey,
    });
    if (!released || released.offeringId !== sourceOffering.id) {
      throw new AdmissionDeferralError(409, 'The allocated source seat could not be released.');
    }
    const { promoteFromWaitlist } = await import('./admissionWaitlistService.js');
    await promoteFromWaitlist({
      offeringId: released.offeringId,
      quotaCode: released.quotaCode,
      actorId: input.actorId,
      transaction,
      releaseEventId: Number(released.event.id),
    });

    await AdmissionApplicationPreference.destroy({ where: { applicationId: application.id }, transaction });
    await AdmissionApplicationPreference.create({
      applicationId: application.id,
      programAdmissionSessionId: targetOffering.id,
      preferenceRank: 1,
      eligibilitySnapshot: null,
    }, { transaction });
    await application.update({
      admissionSessionId: target.id,
      programAdmissionSessionId: targetOffering.id,
      offerStage: 'OFFERED',
      offerId: null,
      meritRunId: null,
    }, { transaction });
    const targetOffer = await AdmissionOffer.create({
      applicationId: application.id,
      offerNumber: await nextOfferNumber(target.id, transaction),
      decisionSource: 'DEFERRAL',
      status: 'ISSUED',
      conditionStatus: 'CONDITIONAL',
      expiresAt: reconfirmBy,
      validUntil: reconfirmBy,
      programAdmissionSessionId: targetOffering.id,
      quotaCode: sourceAllocation.quotaCode,
      issuedBy: input.actorId,
      issuedAt: new Date(),
    }, { transaction });
    await application.update({ offerId: targetOffer.id }, { transaction });
    const configuredQuota = sourceAllocation.quotaCode === OPEN_QUOTA
      ? null
      : await ProgramSeatQuota.findOne({
        where: { programAdmissionSessionId: targetOffering.id, quotaCode: sourceAllocation.quotaCode },
        transaction,
      });
    const targetQuotaCode = configuredQuota ? sourceAllocation.quotaCode : OPEN_QUOTA;
    const targetAllocation = await holdSeat({
      applicationId: application.id,
      offeringId: targetOffering.id,
      quotaCode: targetQuotaCode,
      offerId: targetOffer.id,
      eventType: ledgerEvents.target.eventType,
      eventKey: ledgerEvents.target.eventKey,
      causedByEventId: Number(released.event.id),
      actorId: input.actorId,
      transaction,
    });
    await targetOffer.update({ quotaCode: targetAllocation.quotaCode }, { transaction });
    await AdmissionOfferHistory.create({
      offerId: targetOffer.id,
      previousStatus: null,
      newStatus: 'ISSUED',
      changedBy: input.actorId,
      changedAt: new Date(),
      remarks: 'Offer reissued in the target cycle; applicant reconfirmation is required.',
    }, { transaction });
    await AdmissionCondition.create({
      applicationId: application.id,
      offerId: targetOffer.id,
      conditionType: 'RECONFIRMATION',
      title: 'Reconfirm target-cycle offer',
      description: 'Accept this offer by the stated deadline to reconfirm the deferred seat.',
      requiredBefore: 'OFFER',
      deadline: dateOnly(reconfirmBy),
      status: 'PENDING',
      autoGenerated: false,
      createdBy: input.actorId,
    }, { transaction });
    await AdmissionDeferral.update({
      status: 'APPROVED',
      decidedBy: input.actorId,
      decidedAt: new Date(),
      decisionNotes: input.note?.trim() ?? null,
      targetOfferId: targetOffer.id,
      retainedCreditId,
      reconfirmBy,
      expiresAt: reconfirmBy,
    }, { where: { id: deferral.id }, transaction });
    await AdmissionApplicationEvent.create({
      applicationId: application.id,
      eventType: 'APPLICATION_DEFERRED',
      actorId: input.actorId,
      note: input.note?.trim() ?? deferral.reason,
      reasonCode: 'APPROVED_DEFERRAL',
      metadata: { deferralId: deferral.id, fromSessionId: source.id, toSessionId: target.id, offerId: targetOffer.id, refundId: refund.id },
      occurredAt: new Date(),
    }, { transaction });
    await issueLetter({
      applicationId: application.id,
      type: 'CONDITIONAL_OFFER',
      actorId: input.actorId,
      extra: { offerNumber: targetOffer.offerNumber, expiresAt: reconfirmBy.toISOString(), deferredFromCycle: source.code },
      transaction,
      offerId: targetOffer.id,
      eventKey: `deferred-offer:${targetOffer.id}`,
    });
    await createOfferLetterVersion(targetOffer.id, input.actorId, transaction, true);
    await notifyApplication(
      application,
      `deferral-approved:${deferral.id}`,
      'ADMISSION_DEFERRAL_APPROVED',
      'Deferral approved',
      `Your offer has been moved to ${target.name}. Reconfirm it by ${reconfirmBy.toISOString().slice(0, 10)}.`,
      transaction,
    );
    await audit(input.actorId, 'ADMISSION_DEFERRAL_APPROVED', 'AdmissionDeferral', deferral.id, { targetOfferId: targetOffer.id, refundId: refund.id }, transaction);
    return (await AdmissionDeferral.findByPk(deferral.id, { transaction })) as Row;
  });
}

export async function expireUnusedDeferrals(transaction: Transaction): Promise<number> {
  const expired = await AdmissionDeferral.findAll({
    where: { status: 'APPROVED', reconfirmBy: { [Op.lt]: new Date() } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  let count = 0;
  for (const deferral of expired) {
    const offer = deferral.targetOfferId
      ? await AdmissionOffer.findByPk(deferral.targetOfferId, { transaction, lock: transaction.LOCK.UPDATE })
      : null;
    if (offer && ['ISSUED', 'ACCEPTED_PENDING_FEE', 'ACCEPTED', 'CONFIRMED'].includes(offer.status)) {
      const { lapseConditionalOffer } = await import('./admissionOfferService.js');
      await lapseConditionalOffer(offer.id, null, transaction, 'Deferred offer reconfirmation deadline passed.');
    }
    await deferral.update({ status: 'EXPIRED', decisionNotes: 'The target-cycle offer was not reconfirmed before the deadline.' }, { transaction });
    await audit(null, 'ADMISSION_DEFERRAL_EXPIRED', 'AdmissionDeferral', deferral.id, {}, transaction);
    count += 1;
  }
  return count;
}

export async function completeDeferralForOffer(offerId: number, transaction: Transaction): Promise<void> {
  const deferral = await AdmissionDeferral.findOne({
    where: { targetOfferId: offerId, status: 'APPROVED' },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!deferral) return;
  await deferral.update({ status: 'COMPLETED', newApplicationId: deferral.applicationId }, { transaction });
  await audit(null, 'ADMISSION_DEFERRAL_COMPLETED', 'AdmissionDeferral', deferral.id, { offerId }, transaction);
}
