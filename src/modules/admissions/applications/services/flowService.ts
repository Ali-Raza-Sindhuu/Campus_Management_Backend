import { Op, type Transaction } from 'sequelize';
import { AdmissionApplication, Curriculum, CurriculumVersion, StudentsUser } from '../../../../models/index.js';
import { AdmissionOffer, AdmissionOfferHistory } from '../models/admissionWorkflow.js';
import { AdmissionCondition, AdmissionSeatAllocation, AdmissionSettings, FeeChallan, FeeStructure, ScholarshipAward, StudentAdmissionRecord, StudentIdRegistry, type Row } from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { loadSettings, syncConditions } from './conditionService.js';
import { notifyApplication } from '../../notifications/services/admissionNotifications.js';
import { evaluateApplicationGate, GateError } from './gateService.js';
import { issueAssessment } from '../../fees/services/feeService.js';
import { issueLetter } from './letterService.js';
import { confirmSeat, holdSeat, releaseSeat } from './seatService.js';
import { generateStudentNumber } from '../../student-identity/services/studentIdService.js';
import { assignAcademicGrouping } from '../../student-records/services/academicHandoverService.js';
import { StudentStatus, StudentStatusHistory } from '../../../../models/studentSIS.js';
import { sweepExpiredOffers } from './admissionOfferService.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';

export async function beforeOfferIssue(input: { applicationId: number; offerId?: number | null; expiresAt?: Date | null; quotaCode?: string | null; forceSeatHold?: boolean; actorId: number | null; transaction: Transaction }): Promise<{ expiresAt: Date; conditions: Row[]; letter: Row | null }> {
  const initial = await evaluateApplicationGate(input.applicationId, 'OFFER', input.transaction);
  if (!initial) throw new Error('Application not found');
  const conditions = initial.strict ? await syncConditions(input.applicationId, input.actorId, input.transaction) : [];
  const gate = initial.strict ? await evaluateApplicationGate(input.applicationId, 'OFFER', input.transaction) : initial;
  if (!gate) throw new Error('Application not found');
  if (gate.strict && gate.blockers.length) throw new GateError('Application is blocked from receiving an offer', gate.blockers);
  const settings = await loadSettings(input.transaction);
  const expiresAt = input.expiresAt ?? new Date(Date.now() + Number(settings.defaultOfferValidityDays) * 86_400_000);
  if (gate.strict || input.forceSeatHold) {
    const category = input.quotaCode ?? (gate.context.application.admissionCategory || 'OPEN_MERIT');
    const allocation = await holdSeat({ applicationId: input.applicationId, offeringId: gate.context.offering.id, quotaCode: category, offerId: input.offerId ?? null, transaction: input.transaction, actorId: input.actorId });
    if (input.offerId) {
      await AdmissionOffer.update(
        { programAdmissionSessionId: gate.context.offering.id, quotaCode: allocation.quotaCode },
        { where: { id: input.offerId }, transaction: input.transaction },
      );
    }
  }
  if (input.offerId) {
    await AdmissionCondition.update(
      { offerId: input.offerId },
      { where: { applicationId: input.applicationId, offerId: null }, transaction: input.transaction },
    );
  }
  const offerConditions = await AdmissionCondition.findAll({
    where: input.offerId ? { offerId: input.offerId } : { applicationId: input.applicationId },
    transaction: input.transaction,
  });
  const pending = offerConditions.filter((condition) => ['PENDING', 'SUBMITTED'].includes(condition.status)).length;
  const failed = offerConditions.filter((condition) => ['FAILED', 'EXPIRED'].includes(condition.status));
  if (failed.length) {
    throw new GateError('Application has expired or failed offer conditions.', failed.map((condition) => ({
      code: 'OFFER_CONDITION_FAILED',
      message: condition.title,
      conditionId: condition.id,
    })));
  }
  if (input.offerId) {
    await AdmissionOffer.update(
      { conditionStatus: pending ? 'CONDITIONAL' : offerConditions.length ? 'CONFIRMED' : 'NONE' },
      { where: { id: input.offerId }, transaction: input.transaction },
    );
  }
  const letter = await issueLetter({ applicationId: input.applicationId, type: pending ? 'CONDITIONAL_OFFER' : 'OFFER', actorId: input.actorId, extra: { expiresAt: expiresAt.toISOString() }, transaction: input.transaction });
  return { expiresAt, conditions, letter };
}

export async function onOfferAccepted(input: { applicationId: number; actorId: number | null; transaction: Transaction }): Promise<Row | null> {
  const gate = await evaluateApplicationGate(input.applicationId, 'ENROLLMENT', input.transaction);
  if (!gate) throw new Error('Application not found');
  const settings = await AdmissionSettings.findByPk(1, { transaction: input.transaction });
  if (settings?.oneAcceptancePerApplicant) {
    const current = gate.context.application;
    const applications = await AdmissionApplication.findAll({ where: { admissionSessionId: current.admissionSessionId }, transaction: input.transaction });
    const cnic = String(gate.context.profile.cnic ?? '').replace(/\D/g, '');
    const matches = applications.filter((candidate) => candidate.id !== current.id && ((current.admissionAccountId && candidate.admissionAccountId === current.admissionAccountId) || (cnic.length >= 8 && String((candidate.applicantProfile as Record<string, unknown> | null)?.cnic ?? '').replace(/\D/g, '') === cnic)));
    const otherApplicationIds = matches.map((item) => item.id);
    const alreadyAccepted = otherApplicationIds.length
      ? await AdmissionOffer.findOne({
        where: {
          applicationId: { [Op.in]: otherApplicationIds },
          status: { [Op.in]: ['ACCEPTED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED'] },
        },
        transaction: input.transaction,
        lock: input.transaction.LOCK.UPDATE,
      })
      : null;
    if (alreadyAccepted) {
      throw new GateError('The applicant has already accepted an offer in this admission cycle.', [{
        code: 'OFFER_ALREADY_ACCEPTED',
        message: 'Decline or resolve the other accepted offer before accepting this one.',
      }]);
    }
    const otherOffers = otherApplicationIds.length ? await AdmissionOffer.findAll({
      where: { applicationId: { [Op.in]: otherApplicationIds }, status: 'ISSUED' },
      transaction: input.transaction,
      lock: input.transaction.LOCK.UPDATE,
    }) : [];
    for (const offer of otherOffers) {
      const previousStatus = offer.status;
      await offer.update({ status: 'WITHDRAWN', respondedAt: new Date() }, { transaction: input.transaction });
      await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus, newStatus: 'WITHDRAWN', changedBy: input.actorId, changedAt: new Date(), remarks: 'Applicant accepted another offer in this session' }, { transaction: input.transaction });
      await onOfferClosed({ applicationId: Number(offer.applicationId), reason: 'WITHDRAWN', transaction: input.transaction });
      const otherApplication = await AdmissionApplication.findByPk(offer.applicationId, { transaction: input.transaction });
      if (otherApplication) {
        await otherApplication.update({ offerStage: 'WITHDRAWN' }, { transaction: input.transaction });
        await notifyApplication(otherApplication, `offer-withdrawn:${offer.id}`, 'OFFER_WITHDRAWN', 'Admission offer withdrawn', 'Another offer in this admission session was accepted.', input.transaction);
      }
    }
  }
  if (gate.strict) {
    const structures = await FeeStructure.findAll({ where: { programId: gate.context.program.id, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: new Date().toISOString().slice(0, 10) } }, transaction: input.transaction });
    const applicable = structures.some((item) => !item.effectiveUntil || String(item.effectiveUntil) >= new Date().toISOString().slice(0, 10));
    if (applicable) {
      const { buildAssessment } = await import('../../fees/services/feeService.js');
      try {
        const assessment = await buildAssessment({ applicationId: input.applicationId, actorId: input.actorId, transaction: input.transaction });
        const issued = await issueAssessment({ assessmentId: assessment.id, actorId: input.actorId, transaction: input.transaction });
        return issued.assessment;
      } catch (error) {
        const { FeeError } = await import('../../fees/services/feeService.js');
        if (!(error instanceof FeeError)) throw error;
        if (error.code === 'APPLICATION_FEE_UNPAID') {
          await audit(input.actorId, 'ADMISSION_FEE_ASSESSMENT_DEFERRED', 'AdmissionApplication', input.applicationId, { reason: error.code }, input.transaction);
          return null;
        }
        if (error.code !== 'NO_FEE_STRUCTURE') throw error;
        await audit(input.actorId, 'ADMISSION_FEE_STRUCTURE_MISSING', 'AdmissionApplication', input.applicationId, { programId: gate.context.program.id }, input.transaction);
      }
    } else {
      await audit(input.actorId, 'ADMISSION_FEE_STRUCTURE_MISSING', 'AdmissionApplication', input.applicationId, { programId: gate.context.program.id }, input.transaction);
    }
  }
  return null;
}

export async function onOfferClosed(input: {
  applicationId: number;
  reason: 'DECLINED' | 'EXPIRED' | 'WITHDRAWN' | 'REJECTED' | 'CANCELLED';
  transaction: Transaction;
  offerId?: number | null;
  actorId?: number | null;
}): Promise<void> {
  if (input.reason === 'WITHDRAWN') {
    const activeOffers = await AdmissionOffer.findAll({
      where: {
        applicationId: input.applicationId,
        status: { [Op.in]: ['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'] },
      },
      order: [['id', 'ASC']],
      transaction: input.transaction,
      lock: input.transaction.LOCK.UPDATE,
    });
    for (const offer of activeOffers) {
      const previousStatus = offer.status;
      const changedAt = new Date();
      await offer.update({ status: 'WITHDRAWN', respondedAt: changedAt }, { transaction: input.transaction });
      await AdmissionOfferHistory.create({
        offerId: offer.id,
        previousStatus,
        newStatus: 'WITHDRAWN',
        changedBy: null,
        changedAt,
        remarks: 'Application offer closed after withdrawal.',
      }, { transaction: input.transaction });
      await AdmissionApplicationEvent.create({
        applicationId: input.applicationId,
        eventType: 'OFFER_WITHDRAWN',
        actorId: null,
        note: 'Offer closed after application withdrawal.',
        reasonCode: 'APPLICATION_WITHDRAWN',
        metadata: { offerId: offer.id },
        occurredAt: changedAt,
      }, { transaction: input.transaction });
    }
  }
  if (input.offerId && ['DECLINED', 'EXPIRED'].includes(input.reason)) {
    const offer = await AdmissionOffer.findByPk(input.offerId, { transaction: input.transaction });
    if (offer) {
      await issueLetter({
        applicationId: input.applicationId,
        type: 'OFFER_CANCELLATION',
        actorId: input.actorId ?? null,
        extra: {
          offerNumber: offer.offerNumber,
          decision: input.reason.toLowerCase(),
          reason: offer.declinedReason ?? (input.reason === 'EXPIRED' ? 'The response deadline passed.' : null),
        },
        transaction: input.transaction,
        offerId: offer.id,
        eventKey: `offer-cancellation:${offer.id}`,
      });
    }
  }
  const released = await releaseSeat(input.applicationId, input.reason, input.transaction, input.actorId ?? null);
  await FeeChallan.update({ status: 'CANCELLED', cancelledReason: `Offer ${input.reason.toLowerCase()}` }, { where: { applicationId: input.applicationId, status: { [Op.in]: ['UNPAID', 'OVERDUE'] } }, transaction: input.transaction });
  if (!released) return;
  const { promoteFromWaitlist } = await import('./admissionWaitlistService.js');
  await promoteFromWaitlist({
    offeringId: released.offeringId,
    quotaCode: released.quotaCode,
    actorId: input.actorId ?? null,
    transaction: input.transaction,
    releaseEventId: Number(released.event.id),
  });
}

export async function promoteWaitlistEntry(entryId: number, actorId: number | null, transaction: Transaction, reason?: string): Promise<AdmissionOffer | null> {
  const entry = await (await import('../../student-records/models/admissionManagement.js')).AdmissionWaitlistEntry.findByPk(entryId, { transaction });
  if (!entry || entry.status !== 'ACTIVE') return null;
  const { promoteWaitlistEntry: promote } = await import('./admissionWaitlistService.js');
  const result = await promote({
    entryId,
    actorId,
    reason: reason ?? '',
    transaction,
  });
  return AdmissionOffer.findByPk(result.offerId, { transaction });
}

/** Finalize the student number/record after the controller has created StudentsUser in this transaction. */
export async function finalizeEnrollment(input: { applicationId: number; enrollment: Row; student: StudentsUser; actorId: number | null; transaction: Transaction }): Promise<{ studentNumber: string; rollNumber: string; record: Row }> {
  const gate = await evaluateApplicationGate(input.applicationId, 'ENROLLMENT', input.transaction);
  if (!gate) throw new Error('Application not found');
  if (gate.strict && gate.blockers.length) throw new GateError('Application is blocked from enrollment', gate.blockers);
  const confirmedOffer = await AdmissionOffer.findOne({
    where: { applicationId: input.applicationId, status: { [Op.in]: ['ACCEPTED', 'CONFIRMED'] } },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!confirmedOffer) throw new GateError('A confirmed admission offer is required before enrollment', []);
  if (gate.strict) await confirmSeat(input.applicationId, input.transaction, input.actorId);
  const offeringCurriculumVersionId = Number(gate.context.offering.get('curriculumVersionId') ?? 0);
  const curriculum = await Curriculum.findOne({ where: { programId: gate.context.program.id, isActive: true }, transaction: input.transaction });
  if (!curriculum) throw new Error('An active curriculum is required before enrollment approval');
  const effectiveDate = gate.context.intakeSemester?.startDate ?? new Date().toISOString().slice(0, 10);
  const publishedVersions = await CurriculumVersion.findAll({
    where: {
      curriculumId: curriculum.id,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: effectiveDate },
      [Op.and]: [
        { [Op.or]: [{ effectiveAdmissionSessionId: gate.context.session.id }, { effectiveAdmissionSessionId: null }] },
        { [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: effectiveDate } }] },
      ],
    },
    order: [['effectiveFrom', 'DESC']],
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  const curriculumVersion = offeringCurriculumVersionId
    ? publishedVersions.find((item) => Number(item.id) === offeringCurriculumVersionId)
    : publishedVersions.find((item) => Number(item.effectiveAdmissionSessionId ?? 0) === gate.context.session.id)
      ?? publishedVersions[0];
  if (!curriculumVersion) throw new Error('No published curriculum version is effective for this intake');

  const studentId = await generateStudentNumber(gate.context, input.actorId, input.transaction, 'STUDENT_ID');
  const rollId = await generateStudentNumber(gate.context, input.actorId, input.transaction, 'ROLL_NUMBER');
  const studentNumber = studentId.studentNumber;
  const rollNumber = rollId.studentNumber;
  const registryIds = await StudentIdRegistry.findAll({
    where: { applicationId: input.applicationId, identifierType: { [Op.in]: ['STUDENT_ID', 'ROLL_NUMBER'] }, status: 'ASSIGNED' },
    transaction: input.transaction,
  });
  for (const registry of registryIds) await registry.update({ userId: input.student.userId }, { transaction: input.transaction });
  await input.student.update({ studentNumber, rollNumber }, { transaction: input.transaction });
  const allocation = await AdmissionSeatAllocation.findOne({ where: { applicationId: input.applicationId }, transaction: input.transaction });
  const issuedAssessment = await (await import('../../student-records/models/admissionManagement.js')).FeeAssessment.findOne({ where: { applicationId: input.applicationId, status: 'ISSUED' }, order: [['version', 'DESC']], transaction: input.transaction });
  const application = gate.context.application;
  const record = await StudentAdmissionRecord.create({ studentUserId: input.student.userId, applicationId: input.applicationId, enrollmentId: input.enrollment.id, studentNumber, rollNumber, programId: gate.context.program.id, departmentId: gate.context.program.departmentId, degreeId: gate.context.program.degreeId, curriculumVersionId: curriculumVersion.id, cohortId: null, admissionSessionId: gate.context.session.id, entrySemesterId: gate.context.session.intakeSemesterId ?? null, entrySemesterNumber: application.entrySemesterNumber ?? 1, applicantType: application.applicantType, admissionCategory: application.admissionCategory, quotaCode: allocation?.quotaCode ?? null, feeAssessmentId: issuedAssessment?.id ?? null, scholarshipAwardIds: [], admissionDate: new Date().toISOString().slice(0, 10), status: 'ACTIVE' }, { transaction: input.transaction });
  await assignAcademicGrouping({ record, enrollmentId: input.enrollment.id, actorId: input.actorId, transaction: input.transaction });
  await StudentStatus.create({ studentUserId: input.student.userId, status: 'ACTIVE', reason: 'Enrollment approved', version: 0, changedBy: input.actorId }, { transaction: input.transaction });
  await StudentStatusHistory.create({ studentUserId: input.student.userId, previousStatus: null, newStatus: 'ACTIVE', reason: 'Enrollment approved', changedBy: input.actorId, changedAt: new Date() }, { transaction: input.transaction });
  const awards = await ScholarshipAward.findAll({ where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE'] } }, transaction: input.transaction });
  for (const award of awards) await award.update({ studentUserId: input.student.userId, status: 'ACTIVE' }, { transaction: input.transaction });
  await record.update({ scholarshipAwardIds: awards.map((award) => award.id) }, { transaction: input.transaction });
  await issueLetter({ applicationId: input.applicationId, type: 'ADMISSION_CONFIRMATION', actorId: input.actorId, extra: { studentNumber }, transaction: input.transaction });
  if (application.applicantType === 'INTERNATIONAL') await issueLetter({ applicationId: input.applicationId, type: 'VISA_SUPPORT', actorId: input.actorId, extra: { studentNumber }, transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_STUDENT_NUMBER_ISSUED', 'StudentAdmissionRecord', record.id, { studentNumber, rollNumber, registryIds: registryIds.map((row) => row.id) }, input.transaction);
  return { studentNumber, rollNumber, record };
}

export async function maintenanceRun(transaction: Transaction): Promise<{ expiredOffers: number; expiredConditions: number; lapsedConditionalOffers: number; expiredDeferrals: number; refereeReminders: number; communicationTriggers: number; communicationMessagesQueued: number; appointmentReminders: number; refreshedChallans: number; promoted: number }> {
  const now = new Date();
  const expiration = await sweepExpiredOffers(transaction);
  let promoted = 0;
  const conditions = await (await import('./conditionService.js')).expireOverdueConditions(transaction);
  const lapsedConditionalOffers = await (await import('./conditionalOfferService.js')).lapseExpiredConditionalOffers(transaction);
  const expiredDeferrals = await (await import('./admissionDeferralService.js')).expireUnusedDeferrals(transaction);
  const refereeReminders = await (await import('./admissionCommitteeService.js')).queueDueRefereeReminders(transaction);
  const communications = await import('./admissionCommunicationsService.js');
  const communicationTriggers = await communications.queueUpcomingCommunicationTriggers(transaction);
  const communicationMessagesQueued = await communications.queueDueCommunicationDeliveries(transaction);
  const appointmentReminders = await communications.queueAppointmentReminders(transaction);
  const refreshed = await (await import('../../fees/services/feeService.js')).refreshChallans(new Date().toISOString().slice(0, 10), transaction);
  const recentPromotions = await AdmissionOffer.count({
    where: { decisionSource: 'WAITLIST', status: 'ISSUED', issuedAt: { [Op.gte]: now } },
    transaction,
  });
  promoted = recentPromotions;
  return { expiredOffers: expiration.expired, expiredConditions: conditions.length, lapsedConditionalOffers, expiredDeferrals, refereeReminders, communicationTriggers, communicationMessagesQueued, appointmentReminders, refreshedChallans: refreshed.overdue + refreshed.lateFeesUpdated, promoted };
}
