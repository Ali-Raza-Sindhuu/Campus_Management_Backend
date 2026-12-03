import { Op, type Transaction } from 'sequelize';
import { AdmissionApplication } from '../../../../models/index.js';
import { AdmissionWithdrawal, FeeAssessmentLine, FeeChallan, FeeChallanLine, FeePayment, RefundPolicy, RefundRequest, RefundRequestLine, type Row } from '../../student-records/models/admissionManagement.js';
import { convertAmount } from '../../fees/services/feeService.js';
import { allocate } from '../../fees/services/money.js';
import { calculateRefund, type PaidLine, type RefundReason, type RefundResult } from './refundEngine.js';
import { loadContext, todayIso } from '../../applications/services/admissionContext.js';

export class RefundError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export interface RefundPreview { policy: Row; paidLines: PaidLine[]; result: RefundResult; currency: string }

/** Build a refund calculation from verified money received, with challan line allocations. */
export async function previewRefund(input: { applicationId: number; reason: RefundReason; effectiveDate?: string; transaction?: Transaction }): Promise<RefundPreview> {
  const { applicationId, reason, transaction } = input;
  const context = await loadContext(applicationId, transaction);
  if (!context) throw new RefundError('Application not found', 404);
  const date = input.effectiveDate ?? todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new RefundError('effectiveDate must be a valid ISO date', 400);
  const policies = await RefundPolicy.findAll({ where: { status: 'PUBLISHED', effectiveFrom: { [Op.lte]: date }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: date } }] }, order: [['effectiveFrom', 'DESC']], transaction });
  const policy = policies.find((row) => { const levels = row.appliesToAwardLevels as string[] | null; return !levels?.length || (context.awardLevel != null && levels.includes(context.awardLevel)); });
  if (!policy) throw new RefundError('No published refund policy applies on the effective date', 409);
  const assessments = await (await import('../../student-records/models/admissionManagement.js')).FeeAssessment.findAll({ where: { applicationId }, order: [['version', 'ASC']], transaction });
  const assessmentIds = assessments.map((row) => Number(row.id));
  const challans = assessmentIds.length ? await FeeChallan.findAll({ where: { assessmentId: { [Op.in]: assessmentIds }, status: { [Op.notIn]: ['CANCELLED', 'REFUNDED'] } }, transaction }) : [];
  const challanIds = challans.map((row) => Number(row.id));
  const payments = challanIds.length ? await FeePayment.findAll({ where: { challanId: { [Op.in]: challanIds }, status: 'VERIFIED' }, transaction }) : [];
  const paidByLine = new Map<string, { amount: number; currency: string; sponsor: boolean }>();
  for (const challan of challans) {
    const lines = await FeeChallanLine.findAll({ where: { challanId: challan.id }, transaction });
    if (!lines.length) continue;
    const assessment = assessments.find((row) => Number(row.id) === Number(challan.assessmentId));
    if (!assessment) continue;
    const weight = lines.map((line) => Math.max(0, Math.round(Number(line.amount) * 100)));
    const totalWeight = weight.reduce((sum, amount) => sum + amount, 0);
    if (totalWeight === 0) continue;
    for (const payment of payments.filter((row) => Number(row.challanId) === Number(challan.id))) {
      if (['CANCELLED', 'REFUNDED'].includes(String(challan.status))) continue;
      const amount = payment.currency === assessment.currency ? Number(payment.amount) : (await convertAmount(Number(payment.amount), payment.currency, assessment.currency, payment.createdAt ? new Date(payment.createdAt).toISOString().slice(0, 10) : date, transaction)).amount;
      const allocated = allocate(Math.round(amount * 100), weight);
      const sponsor = payment.method === 'SPONSOR_PAYMENT';
      lines.forEach((line, index) => {
        const key = `${Number(line.assessmentLineId)}:${sponsor ? 'SPONSOR' : 'STUDENT'}`; const previous = paidByLine.get(key) ?? { amount: 0, currency: String(assessment.currency), sponsor };
        previous.amount += allocated[index] / 100;
        paidByLine.set(key, previous);
      });
    }
  }
  const assessmentLineIds = [...new Set([...paidByLine.keys()].map((key) => Number(key.split(':')[0])))];
  const assessmentLines = assessmentLineIds.length ? await FeeAssessmentLine.findAll({ where: { id: { [Op.in]: assessmentLineIds } }, transaction }) : [];
  const feeHeadIds = [...new Set(assessmentLines.map((row) => Number(row.feeHeadId)).filter(Boolean))];
  const { FeeHead } = await import('../../student-records/models/admissionManagement.js');
  const heads = feeHeadIds.length ? await FeeHead.findAll({ where: { id: { [Op.in]: feeHeadIds } }, transaction }) : [];
  const currency = assessments.at(-1)?.currency ?? 'PKR';
  const paidLines: PaidLine[] = [];
  for (const line of assessmentLines) {
    const head = heads.find((row) => Number(row.id) === Number(line.feeHeadId));
    for (const payer of ['STUDENT', 'SPONSOR']) {
      const paid = paidByLine.get(`${Number(line.id)}:${payer}`);
      if (!paid || paid.amount <= 0) continue;
      const amount = paid.currency === currency ? paid.amount : (await convertAmount(paid.amount, paid.currency, currency, date, transaction)).amount;
      paidLines.push({ feeHeadId: Number(line.feeHeadId), code: String(head?.code ?? ''), category: String(head?.category ?? 'OTHER'), refundClass: String(line.refundClass), description: String(line.description), paid: amount, sponsorFunded: paid.sponsor });
    }
  }
  const refundablePaidLines = paidLines.filter((line) => line.category !== 'ADMISSION' && line.code !== 'ADMISSION_FEE');
  if (paidLines.length > 0 && refundablePaidLines.length === 0) throw new RefundError('Application fees are non-refundable under university policy');
  const policyFacts = {
    tuitionSchedule: policy.tuitionSchedule as Array<{ untilDay: number; percent: number }>,
    nonRefundableCategories: (policy.nonRefundableCategories as string[] | null) ?? [],
    failedConditionTuitionPercent: Number(policy.failedConditionTuitionPercent), universityErrorRefundAll: Boolean(policy.universityErrorRefundAll),
    visaRefusalTuitionPercent: Number(policy.visaRefusalTuitionPercent), deferralRetainedCategories: (policy.deferralRetainedCategories as string[] | null) ?? [],
  };
  return { policy, paidLines: refundablePaidLines, result: calculateRefund({ policy: policyFacts, lines: refundablePaidLines, reason, effectiveDate: date, classesStartDate: context.classesStartDate }), currency };
}

/** Persist a calculated refund. Preview callers must use previewRefund directly and never call this function. */
export async function createRefundRequest(input: { applicationId: number; reason: RefundReason; effectiveDate?: string; withdrawalId?: number | null; deferralId?: number | null; actorId: number | null; pendingApproval?: boolean; transaction: Transaction }): Promise<Row> {
  const preview = await previewRefund(input);
  const request = await RefundRequest.create({ refundNumber: `RFD-${new Date().getUTCFullYear()}-${input.applicationId}-${Date.now().toString(36).toUpperCase()}`, applicationId: input.applicationId, withdrawalId: input.withdrawalId ?? null, deferralId: input.deferralId ?? null, policyId: preview.policy.id, currency: preview.currency, grossPaid: preview.result.grossPaid, refundableAmount: preview.result.refundable, retainedAmount: preview.result.retained, status: input.pendingApproval === false ? 'CALCULATED' : 'PENDING_APPROVAL', requestedBy: input.actorId, calculation: preview.result }, { transaction: input.transaction });
  for (const line of preview.result.lines) await RefundRequestLine.create({ refundId: request.id, feeHeadId: line.feeHeadId, description: line.description, paidAmount: line.paid, refundablePercent: line.refundPercent, refundAmount: line.refund, retainedAmount: line.retained, basis: line.basis }, { transaction: input.transaction });
  return request;
}

export async function requestWithdrawal(input: { applicationId: number; reasonType: string; reason: string; effectiveDate?: string; actorId: number | null; transaction: Transaction }): Promise<Row> {
  const application = await AdmissionApplication.findByPk(input.applicationId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!application) throw new RefundError('Application not found', 404);
  if (['WITHDRAWN', 'REJECTED', 'ENROLLED'].includes(application.applicationStatus)) throw new RefundError('Application cannot enter withdrawal from its current status');
  const existing = await AdmissionWithdrawal.findOne({ where: { applicationId: input.applicationId, status: 'REQUESTED' }, transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (existing) throw new RefundError('A withdrawal request is already pending');
  return AdmissionWithdrawal.create({ applicationId: input.applicationId, reasonType: input.reasonType, reason: input.reason, requestedBy: input.actorId, requestedAt: new Date(), effectiveDate: input.effectiveDate ?? todayIso(), status: 'REQUESTED' }, { transaction: input.transaction });
}
