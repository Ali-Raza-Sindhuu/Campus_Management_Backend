import { Op, type Transaction } from 'sequelize';
import { ApplicationDocument, AdmissionFeeVoucher, AdmissionApplication } from '../../../../models/index.js';
import { FeeAdjustment, FeeAssessment, FeeAssessmentLine, FeeChallan, FeeHead, ScholarshipApplication, ScholarshipAward, ScholarshipMeritBand, ScholarshipScheme, type Row } from '../../student-records/models/admissionManagement.js';
import { ageOn } from '../../applications/services/admissionRules.js';
import { loadContext, todayIso, type AdmissionContext } from '../../applications/services/admissionContext.js';
import { loadSettings } from '../../applications/services/conditionService.js';
import { buildAssessment, FeeError, issueAssessment, settleChallan } from '../../fees/services/feeService.js';
import { checkStacking, evaluateEligibility, meritAwardPercent, requiredAuthority, type ApplicantFacts, type ExistingAward, type SchemeFacts } from './scholarshipEngine.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { toMinor } from '../../fees/services/money.js';
import { listVerifiedQuotaClaims } from '../../applications/services/admissionSpecialCasesService.js';

export class ScholarshipError extends Error { constructor(message: string, public status = 409, public reasons: string[] = []) { super(message); } }
const OPEN_AWARD = ['PENDING_ACCEPTANCE', 'ACTIVE'];

export const schemeFacts = (scheme: Row): SchemeFacts => ({
  id: scheme.id, code: scheme.code, status: scheme.status, category: scheme.category, benefitType: scheme.benefitType, benefitValue: scheme.benefitValue, maxBenefitValue: scheme.maxBenefitValue, isStackable: Boolean(scheme.isStackable), exclusivityGroup: scheme.exclusivityGroup ?? null, maxCombinedPercent: Number(scheme.maxCombinedPercent),
  applicantTypes: scheme.applicantTypes ?? null, degreeAwardLevels: scheme.degreeAwardLevels ?? null, programIds: scheme.programIds ?? null, eligibility: scheme.eligibility ?? null,
  applicationStart: scheme.applicationStart ? String(scheme.applicationStart) : null, applicationEnd: scheme.applicationEnd ? String(scheme.applicationEnd) : null, effectiveFrom: scheme.effectiveFrom ? String(scheme.effectiveFrom) : null, effectiveUntil: scheme.effectiveUntil ? String(scheme.effectiveUntil) : null, approvalTiers: scheme.approvalTiers ?? null,
});

export async function applicantFacts(context: AdmissionContext, needAssessment: Record<string, unknown> | null, transaction?: Transaction): Promise<ApplicantFacts> {
  const [documents, quotaClaims] = await Promise.all([
    ApplicationDocument.findAll({ where: { applicationId: context.application.id, verificationStatus: 'VERIFIED' }, transaction }),
    listVerifiedQuotaClaims(context.application.id, transaction),
  ]);
  const reference = context.classesStartDate && context.classesStartDate > todayIso() ? context.classesStartDate : todayIso();
  return {
    applicantType: context.application.applicantType, programId: context.program.id, awardLevel: context.awardLevel, bestPercentage: context.bestPercentage, ageYears: context.dateOfBirth ? ageOn(context.dateOfBirth, reference) : null,
    documentTypes: documents.map((document) => document.documentType), needAssessment, gender: typeof context.profile.gender === 'string' ? context.profile.gender : null, positionHolder: needAssessment?.positionHolder === true, verifiedQuotaCodes: quotaClaims.map((claim) => claim.quotaCode), today: todayIso(),
  };
}

/** Schemes the application is eligible for right now, with the reasons it is not for the others. */
export async function eligibleSchemes(applicationId: number, transaction?: Transaction): Promise<Array<{ scheme: Row; eligible: boolean; reasons: string[]; suggestedPercent: number | null }>> {
  const context = await loadContext(applicationId, transaction); if (!context) throw new ScholarshipError('Application not found', 404);
  const facts = await applicantFacts(context, null, transaction);
  const schemes = await ScholarshipScheme.findAll({ where: { status: 'ACTIVE' }, include: [{ model: ScholarshipMeritBand, as: 'bands' }], transaction });
  return schemes.map((scheme) => {
    const result = evaluateEligibility(schemeFacts(scheme), facts);
    const bands = ((scheme.get('bands') as Row[] | undefined) ?? []).map((band) => ({ minPercentage: Number(band.minPercentage), maxPercentage: Number(band.maxPercentage), awardPercent: Number(band.awardPercent) }));
    return { scheme, eligible: result.eligible, reasons: result.reasons, suggestedPercent: scheme.autoAward ? meritAwardPercent(bands, facts.bestPercentage) : null };
  });
}

async function seatScopeUsed(scheme: Row, context: AdmissionContext, transaction?: Transaction): Promise<number> {
  const scope = scheme.seatScope; if (scope === 'NONE' || !scheme.seatsPerScope) return 0;
  const awards = await ScholarshipAward.findAll({ where: { schemeId: scheme.id, status: { [Op.in]: [...OPEN_AWARD, 'COMPLETED'] } }, transaction });
  let count = 0;
  for (const award of awards) { const other = await loadContext(award.applicationId, transaction); if (!other) continue; const sameProgram = other.program.id === context.program.id; const sameSession = other.session.id === context.session.id; if ((scope === 'PER_PROGRAMME' && sameProgram) || (scope === 'PER_SESSION' && sameSession) || (scope === 'PER_PROGRAMME_SESSION' && sameProgram && sameSession)) count += 1; }
  return count;
}

export async function applyForScholarship(input: { applicationId: number; schemeId: number; requestedPercent?: number | null; needAssessment?: Record<string, unknown> | null; rationale?: string | null; actorId: number | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const context = await loadContext(input.applicationId, transaction); if (!context) throw new ScholarshipError('Application not found', 404);
  if (['DRAFT', 'WITHDRAWN', 'REJECTED', 'INELIGIBLE'].includes(context.application.applicationStatus)) throw new ScholarshipError(`Scholarships cannot be requested for a ${context.application.applicationStatus.toLowerCase()} application`);
  const scheme = await ScholarshipScheme.findByPk(input.schemeId, { include: [{ model: ScholarshipMeritBand, as: 'bands' }], transaction }); if (!scheme) throw new ScholarshipError('Scholarship scheme not found', 404);
  if (await ScholarshipApplication.findOne({ where: { applicationId: input.applicationId, schemeId: input.schemeId, status: { [Op.notIn]: ['REJECTED', 'WITHDRAWN', 'CANCELLED'] } }, transaction })) throw new ScholarshipError('A scholarship application for this scheme already exists');
  const eligibility = evaluateEligibility(schemeFacts(scheme), await applicantFacts(context, input.needAssessment ?? null, transaction));
  if (!eligibility.eligible) throw new ScholarshipError('The applicant is not eligible for this scheme', 409, eligibility.reasons);
  const status: string = (await seatScopeUsed(scheme, context, transaction)) >= Number(scheme.seatsPerScope ?? Number.POSITIVE_INFINITY) ? 'WAITLISTED' : 'APPLIED';
  const bands = ((scheme.get('bands') as Row[] | undefined) ?? []).map((band) => ({ minPercentage: Number(band.minPercentage), maxPercentage: Number(band.maxPercentage), awardPercent: Number(band.awardPercent) }));
  const auto = scheme.autoAward ? meritAwardPercent(bands, context.bestPercentage) : null;
  const row = await ScholarshipApplication.create({ applicationId: input.applicationId, schemeId: input.schemeId, status: auto != null && status === 'APPLIED' ? 'RECOMMENDED' : status, requestedPercent: input.requestedPercent ?? null, recommendedPercent: auto, needAssessment: input.needAssessment ?? null, rationale: input.rationale ?? (auto != null ? `Automatic merit band: ${context.bestPercentage}%` : null), createdBy: input.actorId, recommendedAt: auto != null ? new Date() : null }, { transaction });
  await audit(input.actorId, 'SCHOLARSHIP_APPLIED', 'ScholarshipApplication', row.id, { schemeId: input.schemeId, applicationId: input.applicationId, status: row.status }, transaction);
  return row;
}

export type ScholarshipAction = 'REQUEST_DOCUMENTS' | 'UNDER_REVIEW' | 'RECOMMEND' | 'APPROVE' | 'REJECT' | 'WITHDRAW';
export async function reviewScholarship(input: { id: number; action: ScholarshipAction; percent?: number | null; amount?: number | null; notes?: string | null; actorId: number | null; actorRole: string | null; transaction: Transaction }): Promise<{ application: Row; award: Row | null; reasons: string[] }> {
  const { transaction } = input;
  const row = await ScholarshipApplication.findByPk(input.id, { transaction, lock: transaction.LOCK.UPDATE }); if (!row) throw new ScholarshipError('Scholarship application not found', 404);
  const scheme = await ScholarshipScheme.findByPk(row.schemeId, { transaction }) as Row; const settings = await loadSettings(transaction);
  if (['REJECTED', 'WITHDRAWN', 'CANCELLED'].includes(row.status) || (row.status === 'APPROVED' && input.action !== 'WITHDRAW')) throw new ScholarshipError(`This scholarship application is already ${row.status.toLowerCase()}`);
  if (input.action === 'REQUEST_DOCUMENTS' || input.action === 'UNDER_REVIEW') { await row.update({ status: input.action === 'UNDER_REVIEW' ? 'UNDER_REVIEW' : 'DOCUMENTS_REQUIRED', decisionNotes: input.notes ?? row.decisionNotes }, { transaction }); return { application: row, award: null, reasons: [] }; }
  if (input.action === 'REJECT' || input.action === 'WITHDRAW') {
    if (input.action === 'REJECT' && !input.notes) throw new ScholarshipError('A rejection reason is required', 400);
    await row.update({ status: input.action === 'REJECT' ? 'REJECTED' : 'WITHDRAWN', decisionNotes: input.notes ?? null, approvedBy: input.actorId, approvedAt: new Date() }, { transaction });
    await audit(input.actorId, `SCHOLARSHIP_${input.action}`, 'ScholarshipApplication', row.id, { notes: input.notes ?? null }, transaction);
    return { application: row, award: null, reasons: [] };
  }
  const isFixed = scheme.benefitType === 'FIXED_AMOUNT'; const isFull = scheme.benefitType === 'FULL';
  if (input.action === 'RECOMMEND') {
    const percent = isFull ? 100 : isFixed ? null : input.percent ?? row.recommendedPercent;
    const amount = isFixed ? input.amount ?? Number(scheme.benefitValue ?? 0) : null;
    if (!isFixed && (percent == null || percent <= 0 || percent > 100)) throw new ScholarshipError('A recommended percentage between 1 and 100 is required', 400);
    if (isFixed && (!amount || amount <= 0)) throw new ScholarshipError('A recommended amount is required', 400);
    if (scheme.benefitType === 'PERCENT' && scheme.maxBenefitValue != null && percent != null && percent > Number(scheme.maxBenefitValue)) throw new ScholarshipError(`The scheme allows at most ${scheme.maxBenefitValue}%`, 400);
    if (isFixed && scheme.maxBenefitValue != null && amount != null && amount > Number(scheme.maxBenefitValue)) throw new ScholarshipError(`The scheme allows at most ${scheme.maxBenefitValue}`, 400);
    const authority = requiredAuthority(scheme.approvalTiers, isFixed ? 100 : Number(percent));
    await row.update({ status: 'RECOMMENDED', recommendedPercent: percent, recommendedAmount: amount, recommendedBy: input.actorId, recommendedAt: new Date(), requiresEscalation: authority === 'SUPER_ADMIN', decisionNotes: input.notes ?? row.decisionNotes }, { transaction });
    return { application: row, award: null, reasons: authority === 'SUPER_ADMIN' ? ['Approval needs a super administrator'] : [] };
  }
  // APPROVE
  if (row.status !== 'RECOMMENDED') throw new ScholarshipError('A scholarship must be recommended before it can be approved');
  if (!settings.allowSelfApproval && row.recommendedBy && row.recommendedBy === input.actorId) throw new ScholarshipError('The approver must be a different person from the recommender', 403);
  const percent = isFull ? 100 : isFixed ? null : Number(input.percent ?? row.recommendedPercent);
  const amount = isFixed ? Number(input.amount ?? row.recommendedAmount) : null;
  if (!isFixed && (!percent || percent > Number(row.recommendedPercent ?? 100))) throw new ScholarshipError('The approved percentage cannot exceed the recommendation', 400);
  if (isFixed && (!amount || amount > Number(row.recommendedAmount ?? 0))) throw new ScholarshipError('The approved amount cannot exceed the recommendation', 400);
  if (requiredAuthority(scheme.approvalTiers, isFixed ? 100 : Number(percent)) === 'SUPER_ADMIN' && input.actorRole !== 'SUPER_ADMIN') throw new ScholarshipError('This award exceeds administrator authority and needs a super administrator', 403);
  const existing = await ScholarshipAward.findAll({ where: { applicationId: row.applicationId, status: { [Op.in]: OPEN_AWARD } }, transaction });
  const schemes = existing.length ? await ScholarshipScheme.findAll({ where: { id: existing.map((award) => award.schemeId) }, transaction }) : [];
  const existingFacts: ExistingAward[] = existing.map((award) => { const other = schemes.find((item) => item.id === award.schemeId) as Row; return { schemeId: award.schemeId, code: other.code, isStackable: Boolean(other.isStackable), exclusivityGroup: other.exclusivityGroup ?? null, maxCombinedPercent: Number(other.maxCombinedPercent), percent: award.benefitType === 'FIXED_AMOUNT' ? 0 : award.benefitType === 'FULL' ? 100 : Number(award.benefitPercent ?? 0) }; });
  const stacking = checkStacking(existingFacts, { schemeId: scheme.id, code: scheme.code, isStackable: Boolean(scheme.isStackable), exclusivityGroup: scheme.exclusivityGroup ?? null, maxCombinedPercent: Number(scheme.maxCombinedPercent), percent: isFixed ? 0 : Number(percent) });
  if (!isFixed && !stacking.allowed) throw new ScholarshipError('This award cannot be combined with the applicant\'s existing awards', 409, stacking.reasons);
  if (isFixed && stacking.reasons.some((reason) => reason.startsWith('Exclusive') || reason.includes('cannot be combined'))) throw new ScholarshipError('This award cannot be combined with the applicant\'s existing awards', 409, stacking.reasons);
  const granted = isFixed ? null : stacking.grantedPercent;
  const award = await ScholarshipAward.create({
    scholarshipApplicationId: row.id, applicationId: row.applicationId, schemeId: scheme.id, benefitType: scheme.benefitType, benefitPercent: granted, benefitAmount: amount, currency: scheme.currency, appliesToCategories: scheme.appliesToCategories ?? ['TUITION'], validFromSemesterNumber: 1,
    durationSemesters: scheme.durationType === 'ONE_TIME' || scheme.durationType === 'FIRST_SEMESTER' ? 1 : scheme.durationSemesters, status: 'PENDING_ACCEPTANCE', awardLetterNumber: `SCH-${new Date().getUTCFullYear()}-${String(row.applicationId).padStart(6, '0')}-${row.id}`,
    continuation: scheme.continuation ?? null, fundingSource: scheme.fundingSource, sponsorId: scheme.sponsorId ?? null, createdBy: input.actorId,
  }, { transaction });
  await row.update({ status: 'APPROVED', approvedPercent: granted, approvedAmount: amount, approvedBy: input.actorId, approvedAt: new Date(), decisionNotes: input.notes ?? row.decisionNotes }, { transaction });
  await audit(input.actorId, 'SCHOLARSHIP_APPROVED', 'ScholarshipAward', award.id, { schemeId: scheme.id, percent: granted, amount, reasons: stacking.reasons }, transaction);
  return { application: row, award, reasons: stacking.reasons };
}

/* ------------------------------------------------------------------ award lifecycle and reassessment */
/** Rebuilds the applicant's assessment so approved adjustments show up; an already issued assessment is re-issued (paid amounts become credits). */
export async function reassessApplication(applicationId: number, actorId: number | null, transaction: Transaction, opts: { autoIssue?: boolean } = {}): Promise<Row | null> {
  const current = await FeeAssessment.findOne({ where: { applicationId, status: { [Op.in]: ['DRAFT', 'ISSUED'] } }, order: [['version', 'DESC']], transaction });
  if (!current) return null;
  const lines = await FeeAssessmentLine.findAll({ where: { assessmentId: current.id }, transaction });
  const optional = lines.filter((line) => line.isOptional).map((line) => line.feeHeadId);
  const fresh = await buildAssessment({ applicationId, actorId, selectedOptionalHeadIds: optional, installmentPlanId: current.installmentPlanId, transaction });
  if (current.status === 'ISSUED' && opts.autoIssue !== false) await issueAssessment({ assessmentId: fresh.id, actorId, transaction });
  return fresh;
}

export async function respondToAward(input: { awardId: number; accept: boolean; actorId: number | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const award = await ScholarshipAward.findByPk(input.awardId, { transaction, lock: transaction.LOCK.UPDATE }); if (!award) throw new ScholarshipError('Scholarship award not found', 404);
  if (award.status !== 'PENDING_ACCEPTANCE') throw new ScholarshipError(`This award is ${award.status.toLowerCase().replace('_', ' ')}`);
  if (!input.accept) { await award.update({ status: 'DECLINED' }, { transaction }); await audit(input.actorId, 'SCHOLARSHIP_DECLINED', 'ScholarshipAward', award.id, {}, transaction); return award; }
  await award.update({ status: 'ACTIVE', acceptedAt: new Date() }, { transaction });
  await FeeAdjustment.create({ applicationId: award.applicationId, adjustmentType: 'SCHOLARSHIP', scholarshipAwardId: award.id, calc: award.benefitType === 'FIXED_AMOUNT' ? 'FIXED' : 'PERCENT', value: award.benefitType === 'FIXED_AMOUNT' ? award.benefitAmount : award.benefitType === 'FULL' ? 100 : award.benefitPercent, reason: `Scholarship ${award.awardLetterNumber}`, status: 'APPROVED', requestedBy: input.actorId, approvedBy: award.createdBy, approvedAt: new Date(), fundedBySponsorId: award.sponsorId ?? null }, { transaction });
  await reassessApplication(award.applicationId, input.actorId, transaction);
  await audit(input.actorId, 'SCHOLARSHIP_ACCEPTED', 'ScholarshipAward', award.id, {}, transaction);
  return award;
}

export async function changeAwardStatus(input: { awardId: number; status: 'SUSPENDED' | 'REVOKED' | 'ACTIVE' | 'COMPLETED' | 'EXPIRED'; reason?: string | null; actorId: number | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const award = await ScholarshipAward.findByPk(input.awardId, { transaction, lock: transaction.LOCK.UPDATE }); if (!award) throw new ScholarshipError('Scholarship award not found', 404);
  const allowed: Record<string, string[]> = { ACTIVE: ['SUSPENDED', 'REVOKED', 'COMPLETED', 'EXPIRED'], SUSPENDED: ['ACTIVE', 'REVOKED'], PENDING_ACCEPTANCE: ['REVOKED'] };
  if (!(allowed[award.status] ?? []).includes(input.status)) throw new ScholarshipError(`An award that is ${award.status.toLowerCase().replace('_', ' ')} cannot become ${input.status.toLowerCase()}`);
  if (['SUSPENDED', 'REVOKED'].includes(input.status) && !input.reason) throw new ScholarshipError('A reason is required', 400);
  await award.update({ status: input.status, revokedReason: ['SUSPENDED', 'REVOKED'].includes(input.status) ? input.reason ?? null : null, revokedBy: input.status === 'REVOKED' ? input.actorId : null }, { transaction });
  const adjustment = await FeeAdjustment.findOne({ where: { scholarshipAwardId: award.id, status: { [Op.in]: ['APPROVED', 'APPLIED'] } }, transaction });
  if (adjustment && ['SUSPENDED', 'REVOKED'].includes(input.status)) { await adjustment.update({ status: 'REVERSED', decisionNotes: input.reason ?? null }, { transaction }); await reassessApplication(award.applicationId, input.actorId, transaction); }
  if (adjustment && input.status === 'ACTIVE') { await adjustment.update({ status: 'APPROVED' }, { transaction }); await reassessApplication(award.applicationId, input.actorId, transaction); }
  await audit(input.actorId, `SCHOLARSHIP_AWARD_${input.status}`, 'ScholarshipAward', award.id, { reason: input.reason ?? null }, transaction);
  return award;
}

/* ------------------------------------------------------------------ manual fee adjustments (maker-checker) */
export type AdjustmentType = 'DISCOUNT' | 'WAIVER' | 'SURCHARGE' | 'LATE_FEE_WAIVER' | 'PROCESSING_FEE_WAIVER' | 'CORRECTION' | 'CREDIT_TRANSFER_REBATE';
export async function requestAdjustment(input: { applicationId: number; type: AdjustmentType; calc: 'PERCENT' | 'FIXED'; value: number; feeHeadId?: number | null; reason: string; sponsorId?: number | null; actorId: number | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const context = await loadContext(input.applicationId, transaction); if (!context) throw new ScholarshipError('Application not found', 404);
  if (['WITHDRAWN', 'REJECTED'].includes(context.application.applicationStatus)) throw new ScholarshipError('Adjustments cannot be requested for a closed application');
  if (input.calc === 'PERCENT' && (input.value <= 0 || input.value > 100)) throw new ScholarshipError('A percentage between 0 and 100 is required', 400);
  if (input.value <= 0) throw new ScholarshipError('The adjustment value must be positive', 400);
  if (input.feeHeadId && !(await FeeHead.findByPk(input.feeHeadId, { transaction }))) throw new ScholarshipError('Fee head not found', 404);
  if (input.type === 'PROCESSING_FEE_WAIVER') {
    const voucher = await AdmissionFeeVoucher.findOne({ where: { applicationId: input.applicationId }, transaction });
    if (!voucher) throw new ScholarshipError('There is no application processing fee to waive'); if (voucher.status === 'PAID') throw new ScholarshipError('The processing fee has already been paid');
  }
  const row = await FeeAdjustment.create({ applicationId: input.applicationId, adjustmentType: input.type, calc: input.calc, value: input.value, feeHeadId: input.feeHeadId ?? null, reason: input.reason, status: 'REQUESTED', requestedBy: input.actorId, fundedBySponsorId: input.sponsorId ?? null }, { transaction });
  await audit(input.actorId, 'FEE_ADJUSTMENT_REQUESTED', 'FeeAdjustment', row.id, { type: input.type, calc: input.calc, value: input.value }, transaction);
  return row;
}

export async function decideAdjustment(input: { id: number; decision: 'APPROVE' | 'REJECT' | 'CANCEL'; notes?: string | null; actorId: number | null; actorRole: string | null; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const row = await FeeAdjustment.findByPk(input.id, { transaction, lock: transaction.LOCK.UPDATE }); if (!row) throw new ScholarshipError('Fee adjustment not found', 404);
  if (row.status !== 'REQUESTED') throw new ScholarshipError(`This adjustment is already ${row.status.toLowerCase()}`);
  if (input.decision !== 'APPROVE') { if (input.decision === 'REJECT' && !input.notes) throw new ScholarshipError('A rejection reason is required', 400); await row.update({ status: input.decision === 'REJECT' ? 'REJECTED' : 'CANCELLED', decisionNotes: input.notes ?? null, approvedBy: input.actorId, approvedAt: new Date() }, { transaction }); return row; }
  const settings = await loadSettings(transaction);
  if (!settings.allowSelfApproval && row.requestedBy && row.requestedBy === input.actorId) throw new ScholarshipError('The approver must be a different person from the requester', 403);
  let percentEquivalent = 100;
  if (row.calc === 'PERCENT') percentEquivalent = Number(row.value);
  else { const assessment = await FeeAssessment.findOne({ where: { applicationId: row.applicationId, status: { [Op.in]: ['DRAFT', 'ISSUED'] } }, order: [['version', 'DESC']], transaction }); if (assessment && Number(assessment.grossAmount) > 0) percentEquivalent = (toMinor(Number(row.value)) / toMinor(Number(assessment.grossAmount))) * 100; }
  if (row.adjustmentType !== 'SURCHARGE' && percentEquivalent > Number(settings.adminAdjustmentAuthorityPercent) && input.actorRole !== 'SUPER_ADMIN') throw new ScholarshipError(`Adjustments above ${settings.adminAdjustmentAuthorityPercent}% need a super administrator`, 403);
  await row.update({ status: 'APPROVED', approvedBy: input.actorId, approvedAt: new Date(), decisionNotes: input.notes ?? null }, { transaction });
  if (row.adjustmentType === 'PROCESSING_FEE_WAIVER') {
    const voucher = await AdmissionFeeVoucher.findOne({ where: { applicationId: row.applicationId }, transaction, lock: transaction.LOCK.UPDATE });
    if (voucher && voucher.status !== 'PAID') { await voucher.update({ status: 'WAIVED' }, { transaction }); await AdmissionApplication.update({ paymentStatus: 'WAIVED' }, { where: { id: row.applicationId }, transaction }); }
    await row.update({ status: 'APPLIED', appliedAt: new Date() }, { transaction });
  } else if (row.adjustmentType === 'LATE_FEE_WAIVER') {
    for (const challan of await FeeChallan.findAll({ where: { applicationId: row.applicationId, status: { [Op.in]: ['UNPAID', 'OVERDUE', 'PARTIALLY_PAID', 'PENDING_VERIFICATION'] } }, transaction })) { await challan.update({ lateFeeAccrued: 0 }, { transaction }); await settleChallan(challan.id, transaction, input.actorId); }
    await row.update({ status: 'APPLIED', appliedAt: new Date() }, { transaction });
  } else await reassessApplication(row.applicationId, input.actorId, transaction);
  await audit(input.actorId, 'FEE_ADJUSTMENT_APPROVED', 'FeeAdjustment', row.id, { type: row.adjustmentType }, transaction);
  return row;
}

export { FeeError };
