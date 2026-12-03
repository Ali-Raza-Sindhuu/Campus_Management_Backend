import { allocate, fromMinor, toMinor } from './money.js';

/**
 * Fee assessment engine (pure). Turns a fee structure into assessment lines, applies approved adjustments
 * (scholarships, discounts, waivers, surcharges), splits the result into challans (optionally with an
 * installment plan) and computes late fees.
 */
export type Basis = 'FIXED' | 'PER_CREDIT_HOUR' | 'PERCENT_OF_TUITION';
export type AppliesTo = 'ADMISSION_STAGE' | 'FIRST_SEMESTER' | 'EVERY_SEMESTER' | 'SUMMER_SEMESTER' | 'ONE_TIME';
export interface StructureItem { feeHeadId: number; code: string; name: string; category: string; refundClass: string; scholarshipEligible: boolean; basis: Basis; amount: number; appliesTo: AppliesTo; isOptional: boolean }
export interface AssessmentLine { feeHeadId: number; code: string; description: string; category: string; basis: Basis; quantity: number; unitAmount: number; gross: number; adjustment: number; net: number; refundClass: string; scholarshipEligible: boolean; isOptional: boolean }
export interface AdjustmentInput { id: number; type: string; calc: 'PERCENT' | 'FIXED'; value: number; feeHeadId: number | null; appliesToCategories?: string[] | null; sponsorId?: number | null }
export interface AppliedAdjustment { id: number; amount: number; sponsorId: number | null; lines: Array<{ code: string; amount: number }> }
export interface AssessmentResult { lines: AssessmentLine[]; gross: number; adjustmentTotal: number; net: number; applied: AppliedAdjustment[]; creditHours: number }

const ADMISSION_STAGE_APPLIES = new Set<AppliesTo>(['ADMISSION_STAGE', 'FIRST_SEMESTER', 'ONE_TIME']);

export function computeAssessment(input: { items: StructureItem[]; creditHours: number; selectedOptionalHeadIds?: number[]; adjustments?: AdjustmentInput[] }): AssessmentResult {
  const selected = new Set(input.selectedOptionalHeadIds ?? []);
  const included = input.items.filter((item) => ADMISSION_STAGE_APPLIES.has(item.appliesTo) && (!item.isOptional || selected.has(item.feeHeadId)));
  const rawLines = included.filter((item) => item.basis !== 'PERCENT_OF_TUITION');
  const lines: AssessmentLine[] = rawLines.map((item) => {
    const quantity = item.basis === 'PER_CREDIT_HOUR' ? input.creditHours : 1;
    const gross = fromMinor(toMinor(item.amount) * quantity);
    return { feeHeadId: item.feeHeadId, code: item.code, description: item.name, category: item.category, basis: item.basis, quantity, unitAmount: item.amount, gross, adjustment: 0, net: gross, refundClass: item.refundClass, scholarshipEligible: item.scholarshipEligible, isOptional: item.isOptional };
  });
  const tuitionGross = lines.filter((line) => line.category === 'TUITION').reduce((total, line) => total + toMinor(line.gross), 0);
  for (const item of included.filter((entry) => entry.basis === 'PERCENT_OF_TUITION')) {
    const gross = Math.round((tuitionGross * item.amount) / 100);
    lines.push({ feeHeadId: item.feeHeadId, code: item.code, description: item.name, category: item.category, basis: item.basis, quantity: 1, unitAmount: item.amount, gross: fromMinor(gross), adjustment: 0, net: fromMinor(gross), refundClass: item.refundClass, scholarshipEligible: item.scholarshipEligible, isOptional: item.isOptional });
  }
  const applied = applyAdjustments(lines, input.adjustments ?? []);
  const gross = lines.reduce((total, line) => total + toMinor(line.gross), 0);
  const adjustmentTotal = lines.reduce((total, line) => total + toMinor(line.adjustment), 0);
  return { lines, gross: fromMinor(gross), adjustmentTotal: fromMinor(adjustmentTotal), net: fromMinor(gross + adjustmentTotal), applied, creditHours: input.creditHours };
}

/**
 * Percent adjustments are computed on the line's gross amount (never compounded); fixed adjustments are spread across
 * the eligible lines in proportion to their gross amount. Discounts can never push a line below zero; surcharges
 * (negative-discount adjustments of type SURCHARGE) add to the line.
 */
function applyAdjustments(lines: AssessmentLine[], adjustments: AdjustmentInput[]): AppliedAdjustment[] {
  const results: AppliedAdjustment[] = [];
  const reduction = new Map<number, number>(); // line index -> discount minor
  for (const adjustment of adjustments) {
    const surcharge = adjustment.type === 'SURCHARGE';
    const eligibleIndexes = lines.map((line, index) => ({ line, index })).filter(({ line }) => {
      if (adjustment.feeHeadId != null) return line.feeHeadId === adjustment.feeHeadId;
      if (adjustment.appliesToCategories?.length) return adjustment.appliesToCategories.includes(line.category);
      return line.scholarshipEligible;
    });
    if (!eligibleIndexes.length) { results.push({ id: adjustment.id, amount: 0, sponsorId: adjustment.sponsorId ?? null, lines: [] }); continue; }
    const grosses = eligibleIndexes.map(({ line }) => toMinor(line.gross));
    const wanted = adjustment.calc === 'PERCENT' ? grosses.map((gross) => Math.round((gross * adjustment.value) / 100)) : allocate(toMinor(adjustment.value), grosses);
    let applied = 0; const touched: Array<{ code: string; amount: number }> = [];
    eligibleIndexes.forEach(({ line, index }, position) => {
      const already = reduction.get(index) ?? 0;
      const room = surcharge ? Number.POSITIVE_INFINITY : toMinor(line.gross) - already;
      const amount = Math.max(0, Math.min(wanted[position], room));
      if (!amount) return;
      reduction.set(index, already + (surcharge ? -amount : amount));
      applied += amount; touched.push({ code: line.code, amount: fromMinor(surcharge ? amount : -amount) });
    });
    results.push({ id: adjustment.id, amount: fromMinor(surcharge ? applied : -applied), sponsorId: adjustment.sponsorId ?? null, lines: touched });
  }
  lines.forEach((line, index) => { const minor = reduction.get(index) ?? 0; line.adjustment = fromMinor(-minor); line.net = fromMinor(toMinor(line.gross) - minor); });
  return results;
}

export interface PlanInput { installments: number; schedule: Array<{ percent: number; dueOffsetDays: number }>; anchor: 'OFFER_ACCEPTANCE' | 'CLASSES_START'; appliesToCategories?: string[] | null; surchargePercent: number }
export interface ChallanDraft { challanType: 'ENROLLMENT' | 'INSTALLMENT'; installmentNumber: number; dueDate: string; lines: Array<{ lineIndex: number; amount: number }>; amount: number }

const addDays = (isoDate: string, days: number): string => { const date = new Date(`${isoDate}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); };
export { addDays };

/**
 * Challan 1 (enrollment) always carries every non-installment head (admission fee, security, registration ...) plus the first
 * installment of the installment-eligible heads. Later installments carry only their share of eligible heads, with the plan
 * surcharge applied to the deferred part. Rounding differences land on the last installment so totals reconcile exactly.
 */
export function splitIntoChallans(input: { lines: AssessmentLine[]; plan: PlanInput | null; offerAcceptanceDate: string; classesStartDate: string | null; enrollmentDueDays: number }): ChallanDraft[] {
  const { lines, plan } = input;
  const nonZero = lines.map((line, lineIndex) => ({ line, lineIndex })).filter(({ line }) => toMinor(line.net) > 0);
  const enrollmentDue = addDays(input.offerAcceptanceDate, input.enrollmentDueDays);
  if (!plan || plan.installments < 2) {
    const items = nonZero.map(({ line, lineIndex }) => ({ lineIndex, amount: line.net }));
    return [{ challanType: 'ENROLLMENT', installmentNumber: 1, dueDate: enrollmentDue, lines: items, amount: fromMinor(items.reduce((t, i) => t + toMinor(i.amount), 0)) }];
  }
  if (plan.schedule.length !== plan.installments) throw new Error('Installment plan schedule does not match the number of installments');
  const percentTotal = plan.schedule.reduce((total, part) => total + part.percent, 0);
  if (Math.abs(percentTotal - 100) > 0.001) throw new Error('Installment percentages must add up to 100');
  const categories = new Set(plan.appliesToCategories?.length ? plan.appliesToCategories : ['TUITION']);
  const challans: ChallanDraft[] = plan.schedule.map((part, position) => {
    const anchorDate = plan.anchor === 'CLASSES_START' && input.classesStartDate ? input.classesStartDate : input.offerAcceptanceDate;
    const due = position === 0 ? enrollmentDue : addDays(anchorDate, part.dueOffsetDays);
    return { challanType: position === 0 ? 'ENROLLMENT' : 'INSTALLMENT', installmentNumber: position + 1, dueDate: due, lines: [], amount: 0 };
  });
  for (const { line, lineIndex } of nonZero) {
    const net = toMinor(line.net);
    if (!categories.has(line.category)) { challans[0].lines.push({ lineIndex, amount: line.net }); continue; }
    const surchargeFactor = (position: number): number => (position === 0 ? 1 : 1 + plan.surchargePercent / 100);
    const weights = plan.schedule.map((part) => part.percent);
    const base = allocate(net, weights);
    base.forEach((part, position) => { const amount = position === 0 ? part : Math.round(part * surchargeFactor(position)); if (amount > 0) challans[position].lines.push({ lineIndex, amount: fromMinor(amount) }); });
  }
  for (const challan of challans) challan.amount = fromMinor(challan.lines.reduce((total, item) => total + toMinor(item.amount), 0));
  return challans.filter((challan) => challan.amount > 0);
}

export function computeLateFee(input: { dueDate: string; asOf: string; amountOutstanding: number; perDay: number; cap: number | null; graceDays: number }): number {
  if (input.amountOutstanding <= 0 || input.perDay <= 0) return 0;
  const daysLate = Math.floor((new Date(`${input.asOf}T00:00:00Z`).getTime() - new Date(`${input.dueDate}T00:00:00Z`).getTime()) / 86_400_000) - input.graceDays;
  if (daysLate <= 0) return 0;
  const fee = toMinor(input.perDay) * daysLate;
  return fromMinor(input.cap != null ? Math.min(fee, toMinor(input.cap)) : fee);
}
