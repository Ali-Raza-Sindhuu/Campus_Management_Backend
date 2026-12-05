import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession } from '../../../../models/index.js';
import {
  AdmissionDeferral,
  AdmissionScholarshipEntitlement,
  FeeAssessment,
  FeeChallan,
  ScholarshipAward,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { AdmissionOffer } from '../models/admissionWorkflow.js';
import { buildAssessment, enrollmentPaymentStatus, FeeError, issueAssessment } from '../../fees/services/feeService.js';
import { audit } from '../../../../services/admission/auditLog.js';

export class EnrollmentFeeError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export async function previewEnrollmentInvoice(input: {
  applicationId: number;
  selectedOptionalHeadIds?: number[];
  installmentPlanId?: number | null;
}): Promise<{ assessment: Row; challans: Row[]; feeStatus: Awaited<ReturnType<typeof enrollmentPaymentStatus>>; scholarships: Row[] }> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findOne({
      where: { applicationId: input.applicationId, status: { [Op.in]: ['CONFIRMED', 'ACCEPTED', 'ACCEPTED_PENDING_FEE'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!offer) throw new EnrollmentFeeError(409, 'A confirmed or accepted offer is required.');

    const assessment = await buildAssessment({
      applicationId: input.applicationId,
      actorId: null,
      selectedOptionalHeadIds: input.selectedOptionalHeadIds,
      installmentPlanId: input.installmentPlanId,
      transaction,
    });
    const feeStatus = await enrollmentPaymentStatus(input.applicationId, true, transaction);
    const scholarships = await ScholarshipAward.findAll({
      where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
      transaction,
    });
    await transaction.rollback();
    return { assessment: assessment.get({ plain: true }) as unknown as Row, challans: [], feeStatus, scholarships };
  } catch (error) {
    await transaction.rollback();
    throw error instanceof FeeError
      ? new EnrollmentFeeError(error.status, error.message, error.code ? [{ code: error.code }] : [])
      : error;
  }
}

export async function createEnrollmentInvoice(input: {
  applicationId: number;
  selectedOptionalHeadIds?: number[];
  installmentPlanId?: number | null;
  enrollmentDueDate?: string;
  actorId: number | null;
}): Promise<{ assessment: Row; challans: Row[]; feeStatus: Awaited<ReturnType<typeof enrollmentPaymentStatus>>; scholarships: Row[] }> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findOne({
      where: { applicationId: input.applicationId, status: { [Op.in]: ['CONFIRMED', 'ACCEPTED'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!offer) throw new EnrollmentFeeError(409, 'A confirmed offer is required.');

    const existing = await FeeAssessment.findOne({
      where: { applicationId: input.applicationId, status: 'ISSUED' },
      order: [['version', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) {
      const challans = await FeeChallan.findAll({
        where: { assessmentId: existing.id, status: { [Op.ne]: 'CANCELLED' } },
        order: [['installmentNumber', 'ASC'], ['id', 'ASC']],
        transaction,
      });
      const feeStatus = await enrollmentPaymentStatus(input.applicationId, true, transaction);
      const scholarships = await ScholarshipAward.findAll({
        where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
        transaction,
      });
      await audit(input.actorId, 'ADMISSION_ENROLLMENT_INVOICE_IDEMPOTENT', 'FeeAssessment', existing.id, { applicationId: input.applicationId }, transaction);
      await transaction.commit();
      return { assessment: existing, challans, feeStatus, scholarships };
    }

    const assessment = await buildAssessment({
      applicationId: input.applicationId,
      actorId: input.actorId,
      selectedOptionalHeadIds: input.selectedOptionalHeadIds,
      installmentPlanId: input.installmentPlanId,
      transaction,
    });
    const issued = await issueAssessment({
      assessmentId: assessment.id,
      actorId: input.actorId,
      enrollmentDueDate: input.enrollmentDueDate,
      transaction,
    });
    await audit(input.actorId, 'ADMISSION_ENROLLMENT_INVOICE_CREATED', 'FeeAssessment', assessment.id, {
      applicationId: input.applicationId,
      challans: issued.challans.length,
    }, transaction);
    const feeStatus = await enrollmentPaymentStatus(input.applicationId, true, transaction);
    const scholarships = await ScholarshipAward.findAll({
      where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
      transaction,
    });
    await transaction.commit();
    return { assessment, challans: issued.challans, feeStatus, scholarships };
  } catch (error) {
    await transaction.rollback();
    throw error instanceof FeeError
      ? new EnrollmentFeeError(error.status, error.message, error.code ? [{ code: error.code }] : [])
      : error;
  }
}

export async function getAdmissionFeeStatus(applicationId: number): Promise<{
  payment: Awaited<ReturnType<typeof enrollmentPaymentStatus>>;
  deferment: Row | null;
  entitlements: Row[];
  seatConfirmation: Row | null;
}> {
  const transaction = await sequelize.transaction();
  try {
    const payment = await enrollmentPaymentStatus(applicationId, true, transaction);
    const now = new Date();
    const approvedDeferrals = await AdmissionDeferral.findAll({
      where: { applicationId, status: 'APPROVED' },
      order: [['id', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    let deferment: Row | null = null;
    for (const row of approvedDeferrals) {
      if (row.expiresAt && new Date(row.expiresAt).getTime() >= now.getTime()) {
        deferment = row;
        break;
      }
    }
    const entitlements = await syncAdmissionScholarshipEntitlements(applicationId, null, transaction);
    const seatConfirmation = await FeeChallan.findOne({
      where: { applicationId, challanType: 'SEAT_CONFIRMATION' },
      order: [['id', 'DESC']],
      transaction,
    });
    await transaction.commit();
    return { payment, deferment, entitlements, seatConfirmation };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function syncAdmissionScholarshipEntitlements(
  applicationId: number,
  actorId: number | null,
  transaction?: Transaction,
): Promise<Row[]> {
  const run = async (tx: Transaction): Promise<Row[]> => {
    const awards = await ScholarshipAward.findAll({
      where: {
        applicationId,
        status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'COMPLETED'] },
      },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    for (const award of awards) {
      await AdmissionScholarshipEntitlement.findOrCreate({
        where: { applicationId, awardId: award.id },
        defaults: {
          applicationId,
          awardId: award.id,
          schemeId: award.schemeId,
          benefitType: award.benefitType,
          benefitPercent: award.benefitPercent,
          benefitAmount: award.benefitAmount,
          currency: award.currency,
          status: award.status === 'ACTIVE' || award.status === 'COMPLETED' ? 'ACTIVE' : 'ACTIVE',
          createdBy: actorId,
        },
        transaction: tx,
      });
    }
    if (awards.length) {
      await AdmissionScholarshipEntitlement.update(
        { status: 'REVOKED' },
        {
          where: {
            applicationId,
            status: 'ACTIVE',
            awardId: { [Op.notIn]: awards.map((award) => award.id) },
          },
          transaction: tx,
        },
      );
    } else {
      await AdmissionScholarshipEntitlement.update(
        { status: 'REVOKED' },
        { where: { applicationId, status: 'ACTIVE' }, transaction: tx },
      );
    }
    return AdmissionScholarshipEntitlement.findAll({
      where: { applicationId },
      order: [['id', 'ASC']],
      transaction: tx,
    });
  };
  if (transaction) return run(transaction);
  const tx = await sequelize.transaction();
  try {
    const rows = await run(tx);
    await tx.commit();
    return rows;
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

export async function requestEnrollmentDeferment(input: {
  applicationId: number;
  toSessionId: number;
  reason: string;
  expiresAt: string;
  actorId: number | null;
}): Promise<Row> {
  if (!input.reason.trim()) throw new EnrollmentFeeError(422, 'A deferral reason is required.');
  const expiry = new Date(input.expiresAt);
  if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
    throw new EnrollmentFeeError(422, 'The deferral expiry must be a future date.');
  }
  const transaction = await sequelize.transaction();
  try {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new EnrollmentFeeError(404, 'Application not found.');
    const target = await AdmissionSession.findByPk(input.toSessionId, { transaction });
    if (!target) throw new EnrollmentFeeError(404, 'Target admission cycle not found.');
    if (Number(application.admissionSessionId) === input.toSessionId) throw new EnrollmentFeeError(409, 'The application is already in the target cycle.');
    const existing = await AdmissionDeferral.findOne({
      where: { applicationId: input.applicationId, status: 'REQUESTED' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw new EnrollmentFeeError(409, 'A deferral request is already pending.');
    const row = await AdmissionDeferral.create({
      applicationId: input.applicationId,
      fromSessionId: application.admissionSessionId,
      toSessionId: input.toSessionId,
      reason: input.reason.trim(),
      expiresAt: expiry,
      requestedBy: input.actorId,
      status: 'REQUESTED',
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_DEFERMENT_REQUESTED', 'AdmissionDeferral', row.id, { expiresAt: expiry.toISOString() }, transaction);
    await transaction.commit();
    return row;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function decideEnrollmentDeferment(input: {
  deferralId: number;
  decision: 'APPROVE' | 'REJECT';
  note?: string;
  actorId: number | null;
}): Promise<Row> {
  if (input.decision === 'REJECT' && !input.note?.trim()) {
    throw new EnrollmentFeeError(422, 'A rejection note is required.');
  }
  const transaction = await sequelize.transaction();
  try {
    const row = await AdmissionDeferral.findByPk(input.deferralId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new EnrollmentFeeError(404, 'Deferral not found.');
    if (row.status !== 'REQUESTED') throw new EnrollmentFeeError(409, 'Deferral is no longer pending.');
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
      await row.update({ status: 'CANCELLED', decidedBy: input.actorId, decidedAt: new Date(), decisionNotes: 'Expired before decision.' }, { transaction });
      await transaction.commit();
      throw new EnrollmentFeeError(409, 'Deferral has expired.');
    }
    await row.update({
      status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      decidedBy: input.actorId,
      decidedAt: new Date(),
      decisionNotes: input.note?.trim() ?? null,
    }, { transaction });
    await audit(input.actorId, `ADMISSION_DEFERMENT_${input.decision}`, 'AdmissionDeferral', row.id, { note: input.note ?? null }, transaction);
    await transaction.commit();
    return row;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
