import { fromMinor, toMinor } from '../../fees/services/money.js';

/**
 * Refund calculation (pure). Day 0 is the first day of classes; negative days are before classes.
 * Rules, in order of precedence:
 *  - university error / duplicate payment: everything refunded, including the admission fee (policy flag)
 *  - non-refundable categories and NON_REFUNDABLE heads: retained
 *  - security deposits: refunded in full once cleared
 *  - FULL_BEFORE_CLASSES heads (hostel, exam): refunded only before classes
 *  - SCHEDULE heads (tuition, registration ...): the sliding schedule, or the policy percentage for failed conditions,
 *    visa refusal and death/illness
 *  - PRO_RATA heads: remaining part of a semester
 *  - deferral: the retained categories (admission fee, security) become credit, the rest follow the schedule
 */
export type RefundReason = 'VOLUNTARY' | 'FAILED_CONDITIONS' | 'VISA_REFUSED' | 'UNIVERSITY_ERROR' | 'DISCIPLINARY' | 'NON_PAYMENT' | 'DEATH_OR_ILLNESS' | 'DUPLICATE' | 'OTHER' | 'DEFERRAL';
export interface RefundPolicyFacts { tuitionSchedule: Array<{ untilDay: number; percent: number }>; nonRefundableCategories: string[]; failedConditionTuitionPercent: number; universityErrorRefundAll: boolean; visaRefusalTuitionPercent: number; deferralRetainedCategories: string[] }
export interface PaidLine { feeHeadId: number | null; code: string; category: string; refundClass: string; description: string; paid: number; sponsorFunded: boolean }
export interface RefundLine { feeHeadId: number | null; code: string; description: string; paid: number; refundPercent: number; refund: number; retained: number; credit: number; payee: 'STUDENT' | 'SPONSOR'; requiresClearance: boolean; basis: string }
export interface RefundResult { lines: RefundLine[]; grossPaid: number; refundable: number; retained: number; credit: number; dayOffset: number }

export const daysBetween = (fromIso: string, toIso: string): number => Math.round((new Date(`${toIso}T00:00:00Z`).getTime() - new Date(`${fromIso}T00:00:00Z`).getTime()) / 86_400_000);

export function schedulePercent(schedule: RefundPolicyFacts['tuitionSchedule'], dayOffset: number): number {
  const sorted = [...schedule].sort((a, b) => a.untilDay - b.untilDay);
  return (sorted.find((step) => dayOffset <= step.untilDay) ?? sorted[sorted.length - 1] ?? { percent: 0 }).percent;
}

export function calculateRefund(input: { policy: RefundPolicyFacts; lines: PaidLine[]; reason: RefundReason; effectiveDate: string; classesStartDate: string | null; semesterLengthDays?: number }): RefundResult {
  const { policy, reason } = input;
  const dayOffset = input.classesStartDate ? daysBetween(input.classesStartDate, input.effectiveDate) : -1;
  const semesterDays = input.semesterLengthDays ?? 112;
  const everythingBack = (reason === 'UNIVERSITY_ERROR' || reason === 'DUPLICATE') && policy.universityErrorRefundAll;
  const scheduled = (): { percent: number; basis: string } => {
    if (reason === 'FAILED_CONDITIONS') return { percent: policy.failedConditionTuitionPercent, basis: 'Admission conditions not met' };
    if (reason === 'VISA_REFUSED') return { percent: policy.visaRefusalTuitionPercent, basis: 'Visa refused' };
    if (reason === 'DEATH_OR_ILLNESS') return { percent: 100, basis: 'Compassionate withdrawal' };
    return { percent: schedulePercent(policy.tuitionSchedule, dayOffset), basis: `Withdrawal on day ${dayOffset} of the refund schedule` };
  };
  const lines: RefundLine[] = input.lines.map((line) => {
    const paid = toMinor(line.paid);
    let percent = 0; let basis = ''; let credit = 0; let requiresClearance = false;
    const nonRefundable = line.refundClass === 'NON_REFUNDABLE' || policy.nonRefundableCategories.includes(line.category);
    if (everythingBack) { percent = 100; basis = 'University error or duplicate payment: full refund'; }
    else if (reason === 'DEFERRAL' && policy.deferralRetainedCategories.includes(line.category)) { percent = 0; credit = paid; basis = 'Retained as credit for the deferred session'; }
    else if (nonRefundable) { percent = 0; basis = 'Non-refundable fee'; }
    else if (line.refundClass === 'REFUNDABLE_ON_CLEARANCE') { percent = 100; requiresClearance = true; basis = 'Refundable after clearance'; }
    else if (line.refundClass === 'FULL_BEFORE_CLASSES') { percent = dayOffset < 0 ? 100 : 0; basis = dayOffset < 0 ? 'Withdrawn before classes' : 'Classes already started'; }
    else if (line.refundClass === 'PRO_RATA') { percent = dayOffset < 0 ? 100 : Math.max(0, Math.round(100 - (dayOffset / semesterDays) * 100)); basis = dayOffset < 0 ? 'Withdrawn before classes' : `Pro rata for day ${dayOffset} of ${semesterDays}`; }
    else if (reason === 'DEFERRAL') { percent = dayOffset < 0 ? 100 : schedulePercent(policy.tuitionSchedule, dayOffset); basis = 'Deferral: refund per schedule'; }
    else { const result = scheduled(); percent = result.percent; basis = result.basis; }
    const refund = Math.round((paid * percent) / 100);
    return { feeHeadId: line.feeHeadId, code: line.code, description: line.description, paid: line.paid, refundPercent: percent, refund: fromMinor(refund), retained: fromMinor(paid - refund - credit), credit: fromMinor(credit), payee: line.sponsorFunded ? 'SPONSOR' : 'STUDENT', requiresClearance, basis };
  });
  const sum = (pick: (line: RefundLine) => number): number => fromMinor(lines.reduce((total, line) => total + toMinor(pick(line)), 0));
  return { lines, grossPaid: sum((line) => line.paid), refundable: sum((line) => line.refund), retained: sum((line) => line.retained), credit: sum((line) => line.credit), dayOffset };
}
