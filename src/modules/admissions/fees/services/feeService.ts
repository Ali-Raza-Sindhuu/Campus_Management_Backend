import { Op, type Transaction } from 'sequelize';
import { evaluateVersionCompliance } from '../../../academic/index.js';
import { AdmissionApplication, ApplicationDocument } from '../../../../models/index.js';
import {
  AdmissionSeatAllocation, ApplicantFeeCredit, ExchangeRate, FeeAdjustment, FeeAssessment, FeeAssessmentLine, FeeChallan, FeeChallanLine, FeeHead, FeePayment, FeeStructure, FeeStructureItem, InstallmentPlan, ScholarshipAward, type Row,
} from '../../student-records/models/admissionManagement.js';
import { loadContext, todayIso, type AdmissionContext } from '../../applications/services/admissionContext.js';
import { computeAssessment, computeLateFee, splitIntoChallans, addDays, type AdjustmentInput, type PlanInput, type StructureItem } from './feeEngine.js';
import { fromMinor, toMinor } from './money.js';
import { daysBetween } from '../../refunds/services/refundEngine.js';
import { accrueLateFeeForChallan, runLateFeeAccrual } from './lateFeeService.js';
import { financeFeeGroupForApplication } from '../../applications/services/admissionSpecialCasesService.js';

/** Raised for business-rule violations; controllers turn it into a 4xx response. */
export class FeeError extends Error { constructor(message: string, public status = 409, public code?: string) { super(message); } }

const sumMinor = (values: Array<number | string | null | undefined>): number => values.reduce<number>((total, value) => total + toMinor(Number(value ?? 0)), 0);

/* ------------------------------------------------------------------ currency */
export async function latestRateToPkr(currency: string, asOf: string = todayIso(), transaction?: Transaction): Promise<number> {
  if (currency === 'PKR') return 1;
  const row = await ExchangeRate.findOne({ where: { currency, effectiveFrom: { [Op.lte]: asOf } }, order: [['effectiveFrom', 'DESC']], transaction });
  if (!row) throw new FeeError(`No exchange rate to PKR is configured for ${currency}`, 409, 'NO_EXCHANGE_RATE');
  return Number(row.rateToPkr);
}
/** Converts through PKR using the latest rate on or before the date. */
export async function convertAmount(amount: number, from: string, to: string, asOf: string = todayIso(), transaction?: Transaction): Promise<{ amount: number; fromRate: number; toRate: number }> {
  if (from === to) return { amount, fromRate: await latestRateToPkr(from, asOf, transaction), toRate: await latestRateToPkr(to, asOf, transaction) };
  const [fromRate, toRate] = await Promise.all([latestRateToPkr(from, asOf, transaction), latestRateToPkr(to, asOf, transaction)]);
  return { amount: fromMinor(Math.round((toMinor(amount) * fromRate) / toRate)), fromRate, toRate };
}

/* ------------------------------------------------------------------ structure resolution */
export async function resolveStructure(context: AdmissionContext, transaction?: Transaction, asOf: string = todayIso(), feeGroup: string = context.application.applicantType): Promise<Row | null> {
  const candidates = await FeeStructure.findAll({ where: { programId: context.program.id, feeGroup, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: asOf }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: asOf } }] }, order: [['effectiveFrom', 'DESC']], transaction });
  return candidates.find((row) => row.admissionSessionId === context.session.id) ?? candidates.find((row) => row.admissionSessionId == null) ?? null;
}

/** Credit hours of the entry semester: structure override, otherwise the elective-aware plan of the offering's curriculum version. */
export async function entryCreditHours(context: AdmissionContext, structure: Row, transaction?: Transaction): Promise<number> {
  if (structure.firstSemesterCreditHours) return Number(structure.firstSemesterCreditHours);
  const versionId = context.offering.curriculumVersionId;
  if (versionId) {
    const evaluation = await evaluateVersionCompliance(versionId);
    const planned = evaluation?.compliance.totals.semesterCredits.find((item) => item.semesterNumber === context.application.entrySemesterNumber)?.credits;
    if (planned) return planned;
  }
  void transaction;
  throw new FeeError('Credit hours for the entry semester are unknown: set first-semester credit hours on the fee structure or link a curriculum version to the offering', 409, 'NO_CREDIT_HOURS');
}

/* ------------------------------------------------------------------ assessment */
const structureItems = async (structureId: number, transaction?: Transaction): Promise<StructureItem[]> => {
  const rows = await FeeStructureItem.findAll({ where: { feeStructureId: structureId }, include: [{ model: FeeHead, as: 'feeHead' }], order: [['displayOrder', 'ASC']], transaction });
  return rows.map((row) => { const head = row.get('feeHead') as Row; return { feeHeadId: row.feeHeadId, code: head.code, name: head.name, category: head.category, refundClass: head.refundClass, scholarshipEligible: Boolean(head.isScholarshipEligible), basis: row.basis, amount: Number(row.amount), appliesTo: row.appliesTo, isOptional: Boolean(row.isOptional) }; });
};

async function adjustmentInputs(applicationId: number, transaction?: Transaction): Promise<{ inputs: AdjustmentInput[]; rows: Row[] }> {
  const rows = await FeeAdjustment.findAll({ where: { applicationId, status: { [Op.in]: ['APPROVED', 'APPLIED'] }, adjustmentType: { [Op.notIn]: ['PROCESSING_FEE_WAIVER', 'LATE_FEE_WAIVER'] } }, order: [['id', 'ASC']], transaction });
  const awardIds = rows.map((row) => row.scholarshipAwardId).filter(Boolean);
  const awards = awardIds.length ? await ScholarshipAward.findAll({ where: { id: awardIds }, transaction }) : [];
  const inputs = rows.map((row): AdjustmentInput => {
    const award = awards.find((item) => item.id === row.scholarshipAwardId);
    return { id: row.id, type: row.adjustmentType, calc: row.calc, value: Number(row.value), feeHeadId: row.feeHeadId, appliesToCategories: (award?.appliesToCategories as string[] | null) ?? null, sponsorId: row.fundedBySponsorId ?? null };
  });
  return { inputs, rows };
}

export async function buildAssessment(input: { applicationId: number; actorId: number | null; selectedOptionalHeadIds?: number[]; installmentPlanId?: number | null; notes?: string | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const context = await loadContext(input.applicationId, transaction);
  if (!context) throw new FeeError('Application not found', 404);
  if (!['VERIFIED', 'SELECTED', 'OFFERED', 'ACCEPTED', 'ACCEPTED_PENDING_FEE'].includes(context.application.applicationStatus)) throw new FeeError('Selection approval and an admission offer are required before semester fee assessment', 409, 'SELECTION_REQUIRED');
  if (!['PAID', 'WAIVED'].includes(context.application.paymentStatus)) throw new FeeError('The application fee must be paid before semester fee assessment', 409, 'APPLICATION_FEE_UNPAID');
  const [offer, seat, documents] = await Promise.all([
    (await import('../../applications/models/admissionWorkflow.js')).AdmissionOffer.findOne({ where: { applicationId: input.applicationId, status: { [Op.in]: ['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'] } }, transaction }),
    AdmissionSeatAllocation.findOne({ where: { applicationId: input.applicationId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, transaction }),
    ApplicationDocument.findAll({ where: { applicationId: input.applicationId }, transaction }),
  ]);
  if (!offer) throw new FeeError('An issued admission offer is required before semester fee assessment', 409, 'OFFER_REQUIRED');
  if (!seat) throw new FeeError('A seat must be held before semester fee assessment', 409, 'SEAT_REQUIRED');
  const missingDocuments = ((context.offering.requiredDocuments ?? []) as Array<{ documentType: string; required: boolean }>).filter((item) => item.required && !documents.some((document) => document.documentType === item.documentType && document.verificationStatus === 'VERIFIED'));
  if (missingDocuments.length) throw new FeeError(`Required documents are not verified: ${missingDocuments.map((item) => item.documentType).join(', ')}`, 409, 'DOCUMENTS_REQUIRED');
  const feeGroup = context.application.applicantType === 'INTERNATIONAL'
    ? await financeFeeGroupForApplication(input.applicationId, transaction)
    : context.application.applicantType;
  const structure = await resolveStructure(context, transaction, todayIso(), feeGroup);
  if (!structure) throw new FeeError(`No published ${feeGroup.toLowerCase()} fee structure applies to ${context.program.code}`, 409, 'NO_FEE_STRUCTURE');
  if (input.installmentPlanId) { const plan = await InstallmentPlan.findOne({ where: { id: input.installmentPlanId, isActive: true }, transaction }); if (!plan) throw new FeeError('Installment plan not found or inactive', 400); }
  const [items, creditHours, { inputs, rows }] = await Promise.all([structureItems(structure.id, transaction), entryCreditHours(context, structure, transaction), adjustmentInputs(input.applicationId, transaction)]);
  const unknownOptional = (input.selectedOptionalHeadIds ?? []).filter((id) => !items.some((item) => item.feeHeadId === id && item.isOptional));
  if (unknownOptional.length) throw new FeeError('Selected optional fee heads are not optional items of this fee structure', 400);
  const result = computeAssessment({ items, creditHours, selectedOptionalHeadIds: input.selectedOptionalHeadIds, adjustments: inputs });
  const previous = await FeeAssessment.findAll({ where: { applicationId: input.applicationId }, order: [['version', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
  for (const old of previous.filter((row) => ['DRAFT', 'ISSUED'].includes(row.status))) await old.update({ status: 'SUPERSEDED' }, { transaction });
  const rate = structure.currency === 'PKR' ? null : await latestRateToPkr(structure.currency, todayIso(), transaction);
  const assessment = await FeeAssessment.create({
    applicationId: input.applicationId, version: (previous[0]?.version ?? 0) + 1, status: 'DRAFT', feeStructureId: structure.id, feeGroup, currency: structure.currency, exchangeRate: rate, creditHoursAssumed: creditHours,
    grossAmount: result.gross, adjustmentTotal: result.adjustmentTotal, netAmount: result.net, installmentPlanId: input.installmentPlanId ?? null, notes: input.notes ?? null,
  }, { transaction });
  for (const line of result.lines) await FeeAssessmentLine.create({ assessmentId: assessment.id, feeHeadId: line.feeHeadId, description: line.description, basis: line.basis, quantity: line.quantity, unitAmount: line.unitAmount, grossAmount: line.gross, adjustmentAmount: line.adjustment, netAmount: line.net, refundClass: line.refundClass, scholarshipEligible: line.scholarshipEligible, isOptional: line.isOptional }, { transaction });
  for (const applied of result.applied) { const row = rows.find((item) => item.id === applied.id); if (row) await row.update({ assessmentId: assessment.id, computedAmount: applied.amount, status: 'APPLIED', appliedAt: new Date() }, { transaction }); }
  return assessment;
}

/* ------------------------------------------------------------------ challans */
const challanNumber = (applicationId: number, version: number, position: number): string => `CH-${new Date().getUTCFullYear()}-${String(applicationId).padStart(6, '0')}-${version}${String.fromCharCode(64 + position)}`;

/** A payment's value expressed in the challan currency, using the rate on the day it was recorded. */
async function inChallanMinor(payment: Row, challan: Row, transaction?: Transaction): Promise<number> {
  if (payment.currency === challan.currency) return toMinor(Number(payment.amount));
  const day = payment.createdAt ? new Date(payment.createdAt).toISOString().slice(0, 10) : todayIso();
  return toMinor((await convertAmount(Number(payment.amount), payment.currency, challan.currency, day, transaction)).amount);
}
async function verifiedPaidMinor(challan: Row, transaction?: Transaction): Promise<number> {
  const payments = await FeePayment.findAll({ where: { challanId: challan.id, status: 'VERIFIED' }, transaction });
  let total = 0; for (const payment of payments) total += await inChallanMinor(payment, challan, transaction);
  return total;
}

/** Re-computes a challan's paid amount and status from its payments; creates a credit for any overpayment. */
export async function settleChallan(challanId: number, transaction: Transaction, actorId: number | null = null): Promise<Row> {
  const challan = await FeeChallan.findByPk(challanId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!challan) throw new FeeError('Challan not found', 404);
  if (['CANCELLED', 'REFUNDED', 'WAIVED'].includes(challan.status)) return challan;
  const payments = await FeePayment.findAll({ where: { challanId, status: { [Op.in]: ['VERIFIED', 'PENDING_VERIFICATION'] } }, transaction });
  let verified = 0; let pending = 0;
  for (const payment of payments) { const minor = await inChallanMinor(payment, challan, transaction); if (payment.status === 'VERIFIED') verified += minor; else pending += minor; }
  const owed = toMinor(Number(challan.amountDue)) + toMinor(Number(challan.lateFeeAccrued));
  let status = challan.status;
  if (verified >= owed) status = 'PAID';
  else if (verified > 0) status = 'PARTIALLY_PAID';
  else if (pending > 0) status = 'PENDING_VERIFICATION';
  else status = String(challan.dueDate) < todayIso() ? 'OVERDUE' : 'UNPAID';
  await challan.update({ amountPaid: fromMinor(Math.min(verified, owed)), status }, { transaction });
  if (verified > owed) {
    const excess = verified - owed;
    const alreadyCredited = sumMinor((await ApplicantFeeCredit.findAll({ where: { applicationId: challan.applicationId, reason: 'OVERPAYMENT', sourcePaymentId: challan.id }, transaction })).map((credit) => credit.amount));
    if (excess > alreadyCredited) await ApplicantFeeCredit.create({ applicationId: challan.applicationId, currency: challan.currency, amount: fromMinor(excess - alreadyCredited), remainingAmount: fromMinor(excess - alreadyCredited), reason: 'OVERPAYMENT', sourcePaymentId: challan.id, status: 'AVAILABLE', notes: `Overpayment on ${challan.challanNumber}`, createdBy: actorId }, { transaction });
  }
  return challan;
}

export async function issueAssessment(input: { assessmentId: number; actorId: number | null; enrollmentDueDate?: string | null; transaction: Transaction }): Promise<{ assessment: Row; challans: Row[]; creditsMoved: number }> {
  const { transaction } = input;
  const assessment = await FeeAssessment.findByPk(input.assessmentId, { transaction, lock: transaction.LOCK.UPDATE, include: [{ model: FeeAssessmentLine, as: 'lines' }] });
  if (!assessment) throw new FeeError('Assessment not found', 404);
  if (assessment.status !== 'DRAFT') throw new FeeError(`Only a draft assessment can be issued (this one is ${assessment.status.toLowerCase()})`);
  const context = await loadContext(assessment.applicationId, transaction);
  if (!context) throw new FeeError('Application not found', 404);
  const lines = (assessment.get('lines') as Row[]).sort((a, b) => a.id - b.id);
  const planRow = assessment.installmentPlanId ? await InstallmentPlan.findByPk(assessment.installmentPlanId, { transaction }) : null;
  const plan: PlanInput | null = planRow ? { installments: planRow.installments, schedule: planRow.schedule as PlanInput['schedule'], anchor: planRow.anchor, appliesToCategories: planRow.appliesToCategories as string[] | null, surchargePercent: Number(planRow.surchargePercent) } : null;
  const heads = await FeeHead.findAll({ where: { id: lines.map((line) => line.feeHeadId) }, transaction });
  const today = todayIso();
  const dueDate = input.enrollmentDueDate && input.enrollmentDueDate >= today ? input.enrollmentDueDate : addDays(today, 7);
  const drafts = splitIntoChallans({
    lines: lines.map((line) => ({ feeHeadId: line.feeHeadId, code: heads.find((head) => head.id === line.feeHeadId)?.code ?? '', description: line.description, category: heads.find((head) => head.id === line.feeHeadId)?.category ?? 'OTHER', basis: line.basis, quantity: Number(line.quantity), unitAmount: Number(line.unitAmount), gross: Number(line.grossAmount), adjustment: Number(line.adjustmentAmount), net: Number(line.netAmount), refundClass: line.refundClass, scholarshipEligible: line.scholarshipEligible, isOptional: line.isOptional })),
    plan, offerAcceptanceDate: today, classesStartDate: context.classesStartDate, enrollmentDueDays: daysBetween(today, dueDate),
  });
  // Money already collected against an earlier assessment moves into a credit and is applied to the new challans.
  const earlier = await FeeChallan.findAll({ where: { applicationId: assessment.applicationId, assessmentId: { [Op.ne]: assessment.id }, status: { [Op.notIn]: ['CANCELLED', 'REFUNDED', 'WAIVED'] } }, transaction, lock: transaction.LOCK.UPDATE });
  let creditsMoved = 0;
  for (const old of earlier) {
    const paid = await verifiedPaidMinor(old, transaction);
    if (paid > 0) { await ApplicantFeeCredit.create({ applicationId: assessment.applicationId, currency: old.currency, amount: fromMinor(paid), remainingAmount: fromMinor(paid), reason: 'ADJUSTMENT', status: 'AVAILABLE', notes: `Moved from ${old.challanNumber} after reassessment`, createdBy: input.actorId }, { transaction }); creditsMoved += paid; }
    await old.update({ status: 'CANCELLED', cancelledReason: `Superseded by assessment version ${assessment.version}` }, { transaction });
  }
  const challans: Row[] = [];
  for (const [position, draft] of drafts.entries()) {
    const challan = await FeeChallan.create({ challanNumber: challanNumber(assessment.applicationId, assessment.version, position + 1), applicationId: assessment.applicationId, assessmentId: assessment.id, challanType: draft.challanType, installmentNumber: draft.installmentNumber, currency: assessment.currency, amountDue: draft.amount, amountPaid: 0, lateFeeAccrued: 0, dueDate: draft.dueDate, status: 'UNPAID', issuedAt: new Date() }, { transaction });
    for (const item of draft.lines) await FeeChallanLine.create({ challanId: challan.id, assessmentLineId: lines[item.lineIndex].id, amount: item.amount }, { transaction });
    challans.push(challan);
  }
  await assessment.update({ status: 'ISSUED', issuedBy: input.actorId, issuedAt: new Date() }, { transaction });
  await applyAvailableCredits(assessment.applicationId, challans, input.actorId, transaction);
  return { assessment, challans: await FeeChallan.findAll({ where: { assessmentId: assessment.id }, include: [{ model: FeeChallanLine, as: 'lines' }], order: [['installmentNumber', 'ASC']], transaction }), creditsMoved: fromMinor(creditsMoved) };
}

/* ------------------------------------------------------------------ credits */
export async function applyCreditToChallan(creditId: number, challanId: number, requestedAmount: number | null, actorId: number | null, transaction: Transaction): Promise<Row | null> {
  const credit = await ApplicantFeeCredit.findByPk(creditId, { transaction, lock: transaction.LOCK.UPDATE });
  const challan = await FeeChallan.findByPk(challanId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!credit || !challan) throw new FeeError('Credit or challan not found', 404);
  if (credit.applicationId !== challan.applicationId) throw new FeeError('The credit belongs to a different applicant');
  if (credit.status !== 'AVAILABLE') throw new FeeError(`This credit is ${credit.status.toLowerCase()}`);
  if (credit.expiresAt && new Date(credit.expiresAt) < new Date()) { await credit.update({ status: 'EXPIRED' }, { transaction }); throw new FeeError('This credit has expired'); }
  if (['CANCELLED', 'PAID', 'WAIVED', 'REFUNDED'].includes(challan.status)) return null;
  const verified = await verifiedPaidMinor(challan, transaction);
  const owed = toMinor(Number(challan.amountDue)) + toMinor(Number(challan.lateFeeAccrued)) - verified;
  if (owed <= 0) return null;
  const converted = credit.currency === challan.currency ? toMinor(Number(credit.remainingAmount)) : toMinor((await convertAmount(Number(credit.remainingAmount), credit.currency, challan.currency, todayIso(), transaction)).amount);
  const use = Math.min(owed, converted, requestedAmount != null ? toMinor(requestedAmount) : Number.POSITIVE_INFINITY);
  if (use <= 0) return null;
  const creditUsed = credit.currency === challan.currency ? use : toMinor((await convertAmount(fromMinor(use), challan.currency, credit.currency, todayIso(), transaction)).amount);
  const remaining = Math.max(0, toMinor(Number(credit.remainingAmount)) - creditUsed);
  await credit.update({ remainingAmount: fromMinor(remaining), status: remaining === 0 ? 'APPLIED' : 'AVAILABLE' }, { transaction });
  const payment = await FeePayment.create({ receiptNumber: receipt(), challanId: challan.id, applicationId: challan.applicationId, amount: fromMinor(use), currency: challan.currency, method: 'CREDIT_ADJUSTMENT', channel: 'OFFLINE', reference: `CREDIT-${credit.id}-${challan.id}-${Date.now()}`, creditId: credit.id, status: 'VERIFIED', verifiedBy: actorId, verifiedAt: new Date(), receivedBy: actorId }, { transaction });
  await settleChallan(challan.id, transaction, actorId);
  return payment;
}
async function applyAvailableCredits(applicationId: number, challans: Row[], actorId: number | null, transaction: Transaction): Promise<void> {
  const credits = await ApplicantFeeCredit.findAll({ where: { applicationId, status: 'AVAILABLE' }, order: [['id', 'ASC']], transaction });
  for (const credit of credits) for (const challan of challans) { const fresh = await FeeChallan.findByPk(challan.id, { transaction }); if (fresh && !['PAID', 'CANCELLED'].includes(fresh.status)) { await applyCreditToChallan(credit.id, challan.id, null, actorId, transaction); } }
}

/* ------------------------------------------------------------------ payments */
const receipt = (): string => `RC-${todayIso().replaceAll('-', '')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
const AUTO_VERIFY = new Set(['CASH_COUNTER']);

export interface PaymentInput { challanId: number; amount: number; currency?: string; method: string; channel: 'ONLINE' | 'OFFLINE'; reference?: string | null; bankName?: string | null; instrumentNumber?: string | null; instrumentDate?: string | null; depositDate?: string | null; receivedBy?: number | null; sponsorId?: number | null; autoVerify?: boolean; actorId: number | null; transaction: Transaction }

export async function recordPayment(input: PaymentInput): Promise<Row> {
  const { transaction } = input;
  const challan = await FeeChallan.findByPk(input.challanId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!challan) throw new FeeError('Challan not found', 404);
  await accrueLateFeeForChallan(challan.id, todayIso(), input.actorId, transaction);
  await challan.reload({ transaction });
  if (['CANCELLED', 'PAID', 'WAIVED', 'REFUNDED'].includes(challan.status)) throw new FeeError(`This challan is ${challan.status.toLowerCase()} and cannot take a payment`);
  if (input.method === 'CREDIT_ADJUSTMENT') throw new FeeError('Use the credit application endpoint to apply a credit', 400);
  if (input.method === 'SPONSOR_PAYMENT' && !input.sponsorId) throw new FeeError('A sponsor payment needs the sponsor', 400);
  if (['CHEQUE', 'PAY_ORDER', 'DEMAND_DRAFT'].includes(input.method) && !input.instrumentNumber) throw new FeeError('Cheques, pay orders and demand drafts need the instrument number', 400);
  if (['BANK_DEPOSIT', 'BANK_TRANSFER', 'WIRE_TRANSFER', 'ONLINE_GATEWAY'].includes(input.method) && !input.reference) throw new FeeError('A bank or transaction reference is required for this payment method', 400);
  const currency = input.currency ?? challan.currency;
  const today = todayIso();
  const { fromRate } = await convertAmount(input.amount, currency, challan.currency, today, transaction);
  const inChallan = currency === challan.currency ? input.amount : (await convertAmount(input.amount, currency, challan.currency, today, transaction)).amount;
  const verified = await verifiedPaidMinor(challan, transaction);
  let pending = 0; for (const waiting of await FeePayment.findAll({ where: { challanId: challan.id, status: 'PENDING_VERIFICATION' }, transaction })) pending += await inChallanMinor(waiting, challan, transaction);
  const outstanding = toMinor(Number(challan.amountDue)) + toMinor(Number(challan.lateFeeAccrued)) - verified - pending;
  if (toMinor(inChallan) <= 0) throw new FeeError('The payment amount must be positive', 400);
  if (toMinor(inChallan) > outstanding) throw new FeeError(`The payment exceeds the outstanding amount of ${fromMinor(Math.max(outstanding, 0))} ${challan.currency}`, 409, 'OVERPAYMENT');
  const verifyNow = (input.autoVerify ?? AUTO_VERIFY.has(input.method)) && input.channel === 'OFFLINE';
  const payment = await FeePayment.create({
    receiptNumber: receipt(), challanId: challan.id, applicationId: challan.applicationId, amount: input.amount, currency, exchangeRate: currency === 'PKR' ? null : fromRate, amountPkr: fromMinor(Math.round(toMinor(input.amount) * fromRate)),
    method: input.method, channel: input.channel, reference: input.reference ?? null, bankName: input.bankName ?? null, instrumentNumber: input.instrumentNumber ?? null, instrumentDate: input.instrumentDate ?? null, depositDate: input.depositDate ?? null,
    receivedBy: input.receivedBy ?? input.actorId, sponsorId: input.sponsorId ?? null, status: verifyNow ? 'VERIFIED' : 'PENDING_VERIFICATION', verifiedBy: verifyNow ? input.actorId : null, verifiedAt: verifyNow ? new Date() : null,
  }, { transaction });
  await settleChallan(challan.id, transaction, input.actorId);
  return payment;
}

export async function reviewPayment(paymentId: number, decision: 'VERIFY' | 'REJECT' | 'BOUNCE' | 'REVERSE', actorId: number | null, reason: string | null, transaction: Transaction): Promise<Row> {
  const payment = await FeePayment.findByPk(paymentId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!payment) throw new FeeError('Payment not found', 404);
  if (payment.method === 'CREDIT_ADJUSTMENT') throw new FeeError('Credit adjustments are reversed through the credit, not reviewed', 409);
  const allowed: Record<string, string[]> = { VERIFY: ['PENDING_VERIFICATION'], REJECT: ['PENDING_VERIFICATION'], BOUNCE: ['PENDING_VERIFICATION', 'VERIFIED'], REVERSE: ['VERIFIED'] };
  if (!allowed[decision].includes(payment.status)) throw new FeeError(`A ${payment.status.toLowerCase().replace('_', ' ')} payment cannot be ${decision.toLowerCase()}d`);
  if (decision !== 'VERIFY' && !reason) throw new FeeError('A reason is required', 400);
  const status = { VERIFY: 'VERIFIED', REJECT: 'REJECTED', BOUNCE: 'BOUNCED', REVERSE: 'REVERSED' }[decision] as string;
  await payment.update({ status, verifiedBy: actorId, verifiedAt: new Date(), rejectionReason: decision === 'VERIFY' ? null : reason }, { transaction });
  await settleChallan(payment.challanId, transaction, actorId);
  return payment;
}

/* ------------------------------------------------------------------ late fees and overdue handling */
export async function refreshChallans(asOf: string = todayIso(), transaction?: Transaction): Promise<{ overdue: number; lateFeesUpdated: number }> {
  if (transaction) {
    const result = await runLateFeeAccrual(asOf, null, transaction);
    return { overdue: result.overdue, lateFeesUpdated: result.added };
  }
  let overdue = 0; let lateFeesUpdated = 0;
  const open = await FeeChallan.findAll({ where: { status: { [Op.in]: ['UNPAID', 'PARTIALLY_PAID', 'OVERDUE', 'PENDING_VERIFICATION'] }, dueDate: { [Op.lt]: asOf } }, transaction });
  for (const challan of open) {
    const assessment = await FeeAssessment.findByPk(challan.assessmentId, { transaction }); const structure = assessment ? await FeeStructure.findByPk(assessment.feeStructureId, { transaction }) : null;
    const outstanding = Number(challan.amountDue) - Number(challan.amountPaid);
    const lateFee = structure ? computeLateFee({ dueDate: String(challan.dueDate), asOf, amountOutstanding: outstanding, perDay: Number(structure.lateFeePerDay), cap: structure.lateFeeCap == null ? null : Number(structure.lateFeeCap), graceDays: Number(structure.graceDays) }) : 0;
    const status = challan.status === 'PENDING_VERIFICATION' ? challan.status : 'OVERDUE';
    if (status !== challan.status || lateFee !== Number(challan.lateFeeAccrued)) { await challan.update({ lateFeeAccrued: lateFee, status }, { transaction }); if (status === 'OVERDUE') overdue += 1; if (lateFee !== Number(challan.lateFeeAccrued)) lateFeesUpdated += 1; }
  }
  return { overdue, lateFeesUpdated };
}

/* ------------------------------------------------------------------ enrollment payment gate */
export interface EnrollmentPayment { required: boolean; assessmentIssued: boolean; satisfied: boolean; pendingVerification: boolean; netAmount: number; paid: number; currency: string | null; rule: string | null }
export async function enrollmentPaymentStatus(applicationId: number, requireFeeAssessment: boolean, transaction?: Transaction): Promise<EnrollmentPayment> {
  const assessment = await FeeAssessment.findOne({ where: { applicationId, status: 'ISSUED' }, order: [['version', 'DESC']], transaction });
  const none: EnrollmentPayment = { required: requireFeeAssessment, assessmentIssued: false, satisfied: !requireFeeAssessment, pendingVerification: false, netAmount: 0, paid: 0, currency: null, rule: null };
  if (!assessment) return none;
  const structure = await FeeStructure.findByPk(assessment.feeStructureId, { transaction });
  const challans = await FeeChallan.findAll({ where: { assessmentId: assessment.id, status: { [Op.ne]: 'CANCELLED' } }, order: [['installmentNumber', 'ASC']], transaction });
  const paid = sumMinor(challans.map((challan) => challan.amountPaid));
  const pendingVerification = (await FeePayment.count({ where: { applicationId, status: 'PENDING_VERIFICATION', challanId: challans.map((challan) => challan.id) }, transaction })) > 0;
  const rule = structure?.enrollmentPaymentRule ?? 'FIRST_CHALLAN';
  let satisfied = true;
  if (Number(assessment.netAmount) === 0 || !challans.length) satisfied = true;
  else if (rule === 'FIRST_CHALLAN') { const first = challans[0]; satisfied = ['PAID', 'WAIVED'].includes(first.status); }
  else if (rule === 'PERCENT_OF_NET') satisfied = paid >= Math.round((toMinor(Number(assessment.netAmount)) * Number(structure?.enrollmentPaymentPercent ?? 100)) / 100);
  return { required: requireFeeAssessment, assessmentIssued: true, satisfied, pendingVerification, netAmount: Number(assessment.netAmount), paid: fromMinor(paid), currency: assessment.currency, rule };
}

export async function extendChallanDueDate(challanId: number, newDueDate: string, transaction: Transaction): Promise<Row> {
  const challan = await FeeChallan.findByPk(challanId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!challan) throw new FeeError('Challan not found', 404);
  if (['PAID', 'CANCELLED', 'WAIVED', 'REFUNDED'].includes(challan.status)) throw new FeeError(`A ${challan.status.toLowerCase()} challan cannot be extended`);
  if (newDueDate <= String(challan.dueDate)) throw new FeeError('The new due date must be later than the current due date', 400);
  await challan.update({ dueDate: newDueDate, lateFeeAccrued: 0, status: challan.status === 'OVERDUE' ? 'UNPAID' : challan.status }, { transaction });
  return settleChallan(challan.id, transaction);
}

export const applicationOf = (applicationId: number, transaction?: Transaction) => AdmissionApplication.findByPk(applicationId, { transaction });
