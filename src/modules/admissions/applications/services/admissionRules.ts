/**
 * Admission rules (pure): auto-generated conditions and stage gates for offers and enrollment.
 */
export type ConditionType = 'RESULT_PENDING' | 'EQUIVALENCE_CERTIFICATE' | 'ENGLISH_PROFICIENCY' | 'VISA' | 'HEC_NOC' | 'EMBASSY_NOC' | 'MEDICAL_CLEARANCE' | 'GUARDIAN_UNDERTAKING' | 'SIGNED_UNDERTAKING' | 'DOCUMENT_ORIGINALS' | 'OTHER';
export type RequiredBefore = 'OFFER' | 'ENROLLMENT' | 'CLASSES_START';
export interface ConditionDraft { conditionType: ConditionType; title: string; description: string; requiredBefore: RequiredBefore; deadline: string | null }
export interface InternationalFacts { visaStatus: string; hecNocStatus: string; embassyNocStatus: string; equivalenceStatus: string; englishTestType: string; medicalClearanceStatus: string; passportNumber: string | null; passportExpiryDate: string | null; englishExemptionReason: string | null }

const addDays = (isoDate: string, days: number): string => { const date = new Date(`${isoDate}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); };
const addMonths = (isoDate: string, months: number): string => { const date = new Date(`${isoDate}T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() + months); return date.toISOString().slice(0, 10); };
export const ageOn = (dateOfBirth: string, onDate: string): number => { const born = new Date(`${dateOfBirth}T00:00:00Z`); const day = new Date(`${onDate}T00:00:00Z`); let age = day.getUTCFullYear() - born.getUTCFullYear(); if (day.getUTCMonth() < born.getUTCMonth() || (day.getUTCMonth() === born.getUTCMonth() && day.getUTCDate() < born.getUTCDate())) age -= 1; return age; };

export function passportProblem(expiry: string | null, classesStartDate: string | null, today: string, minimumValidityMonths: number): string | null {
  if (!expiry) return 'Passport expiry date is missing';
  const reference = classesStartDate && classesStartDate > today ? classesStartDate : today;
  const required = addMonths(reference, minimumValidityMonths);
  return expiry < required ? `Passport must stay valid until at least ${required} (${minimumValidityMonths} months after ${classesStartDate ? 'classes start' : 'today'})` : null;
}

export function generateConditions(input: {
  applicantType: 'DOMESTIC' | 'OVERSEAS_PAKISTANI' | 'INTERNATIONAL'; today: string; classesStartDate: string | null; dateOfBirth: string | null; minorAgeYears: number; equivalenceDeadlineDays: number;
  hasForeignQualification: boolean; hasPendingResult: boolean; pendingResultDeadline: string | null; international: InternationalFacts | null; originalsSighted: boolean;
}): ConditionDraft[] {
  const out: ConditionDraft[] = []; const classes = input.classesStartDate;
  const international = input.applicantType === 'INTERNATIONAL';
  if (international || input.hasForeignQualification) {
    const status = input.international?.equivalenceStatus;
    if (status !== 'NOT_REQUIRED') out.push({ conditionType: 'EQUIVALENCE_CERTIFICATE', title: 'Equivalence certificate (IBCC / HEC)', description: `Submit the equivalence certificate for foreign qualifications within ${input.equivalenceDeadlineDays} days of the offer; admission is cancelled otherwise.`, requiredBefore: 'CLASSES_START', deadline: addDays(input.today, input.equivalenceDeadlineDays) });
  }
  if (international) {
    const facts = input.international;
    out.push({ conditionType: 'SIGNED_UNDERTAKING', title: 'Signed international student undertaking', description: 'Signed undertaking covering conduct, fees, visa and residence rules.', requiredBefore: 'ENROLLMENT', deadline: null });
    if (!facts || !(facts.englishTestType === 'EXEMPT' && facts.englishExemptionReason)) out.push({ conditionType: 'ENGLISH_PROFICIENCY', title: 'English language proficiency', description: 'IELTS, TOEFL, DET, PTE or an accepted medium-of-instruction letter, unless exempt.', requiredBefore: 'ENROLLMENT', deadline: null });
    if (facts?.hecNocStatus !== 'NOT_REQUIRED') out.push({ conditionType: 'HEC_NOC', title: 'HEC no-objection certificate for foreign students', description: 'NOC required for foreign nationals to study in Pakistan.', requiredBefore: 'CLASSES_START', deadline: classes });
    if (facts && facts.embassyNocStatus !== 'NOT_REQUIRED') out.push({ conditionType: 'EMBASSY_NOC', title: 'Embassy no-objection / sponsorship letter', description: 'Letter from the applicant\'s embassy where applicable.', requiredBefore: 'CLASSES_START', deadline: classes });
    if (facts?.visaStatus !== 'NOT_REQUIRED') out.push({ conditionType: 'VISA', title: 'Student visa', description: 'Valid student visa covering the programme duration.', requiredBefore: 'CLASSES_START', deadline: classes });
    if (facts?.medicalClearanceStatus !== 'NOT_REQUIRED') out.push({ conditionType: 'MEDICAL_CLEARANCE', title: 'Medical clearance', description: 'Medical fitness certificate.', requiredBefore: 'CLASSES_START', deadline: classes });
  }
  const refDate = classes && classes > input.today ? classes : input.today;
  if (input.dateOfBirth && ageOn(input.dateOfBirth, refDate) < input.minorAgeYears) out.push({ conditionType: 'GUARDIAN_UNDERTAKING', title: 'Guardian undertaking (applicant under 18)', description: 'Signed undertaking and consent from a parent or legal guardian.', requiredBefore: 'ENROLLMENT', deadline: null });
  if (input.hasPendingResult) out.push({ conditionType: 'RESULT_PENDING', title: 'Final result of the qualifying examination', description: 'Provisional admission until the final result meets the minimum eligibility.', requiredBefore: 'ENROLLMENT', deadline: input.pendingResultDeadline });
  if (!input.originalsSighted) out.push({ conditionType: 'DOCUMENT_ORIGINALS', title: 'Verification of original documents', description: 'Original documents must be produced at joining.', requiredBefore: 'CLASSES_START', deadline: classes });
  return out;
}

export interface ConditionFact { conditionType: string; title: string; requiredBefore: string; status: string; deadline: string | null }
export interface GateFacts {
  stage: 'OFFER' | 'ENROLLMENT'; today: string; applicantType: string; openDuplicateFlags: number; conditions: ConditionFact[]; international: InternationalFacts | null; classesStartDate: string | null; passportMinimumValidityMonths: number;
  offerAccepted: boolean; seatHeld: boolean; seatRequired: boolean; feeRequired: boolean; assessmentIssued: boolean; enrollmentPaymentSatisfied: boolean; openOnlinePaymentVerification: boolean; creditTransferPending: boolean; entryNeedsPathway: boolean; pathwayFound: boolean;
}
export interface Blocker { code: string; message: string }
const RESOLVED = new Set(['VERIFIED', 'WAIVED']);

export function evaluateGates(facts: GateFacts): Blocker[] {
  const blockers: Blocker[] = [];
  if (facts.openDuplicateFlags > 0) blockers.push({ code: 'OPEN_DUPLICATE_FLAG', message: `${facts.openDuplicateFlags} possible duplicate application(s) must be cleared first` });
  if (facts.entryNeedsPathway && !facts.pathwayFound) blockers.push({ code: 'NO_ENTRY_PATHWAY', message: 'Lateral entry needs an active pathway into this programme at the requested semester' });
  if (facts.creditTransferPending) blockers.push({ code: 'CREDIT_TRANSFER_PENDING', message: 'The credit transfer evaluation has not been decided' });
  for (const condition of facts.conditions) {
    if (['FAILED', 'EXPIRED'].includes(condition.status)) blockers.push({ code: `CONDITION_${condition.status}`, message: `${condition.title} is ${condition.status.toLowerCase()}` });
    else if (!RESOLVED.has(condition.status)) {
      const overdue = condition.deadline != null && condition.deadline < facts.today;
      const blocksNow = facts.stage === 'OFFER' ? condition.requiredBefore === 'OFFER' : ['OFFER', 'ENROLLMENT'].includes(condition.requiredBefore);
      if (overdue) blockers.push({ code: 'CONDITION_OVERDUE', message: `${condition.title} was due on ${condition.deadline}` });
      else if (blocksNow) blockers.push({ code: 'CONDITION_PENDING', message: `${condition.title} is still ${condition.status.toLowerCase()}` });
    }
  }
  if (facts.applicantType === 'INTERNATIONAL') {
    if (!facts.international?.passportNumber) blockers.push({ code: 'PASSPORT_MISSING', message: 'Passport details are required for international applicants' });
    else { const problem = passportProblem(facts.international.passportExpiryDate, facts.classesStartDate, facts.today, facts.passportMinimumValidityMonths); if (problem) blockers.push({ code: 'PASSPORT_VALIDITY', message: problem }); }
    if (facts.international && facts.international.englishTestType === 'NONE') blockers.push({ code: 'ENGLISH_PROFICIENCY_UNDECLARED', message: 'Declare an English proficiency test or an exemption' });
  }
  if (facts.stage === 'ENROLLMENT') {
    if (!facts.offerAccepted) blockers.push({ code: 'OFFER_NOT_ACCEPTED', message: 'The admission offer has not been accepted' });
    if (facts.seatRequired && !facts.seatHeld) blockers.push({ code: 'NO_SEAT_HELD', message: 'No seat is held for this applicant' });
    if (facts.feeRequired && !facts.assessmentIssued) blockers.push({ code: 'FEE_ASSESSMENT_MISSING', message: 'Issue the fee assessment and challans first' });
    if (facts.feeRequired && facts.assessmentIssued && !facts.enrollmentPaymentSatisfied) blockers.push({ code: 'ENROLLMENT_PAYMENT_PENDING', message: facts.openOnlinePaymentVerification ? 'A payment is awaiting verification' : 'The enrollment payment required by the fee structure has not been verified' });
  }
  return blockers;
}
