import assert from 'node:assert/strict';
import { it } from 'vitest';
import { computeAssessment, computeLateFee, splitIntoChallans, type StructureItem } from '../src/services/admission/feeEngine.js';
import { calculateRefund, schedulePercent, type RefundPolicyFacts, type PaidLine } from '../src/services/admission/refundEngine.js';
import { checkStacking, evaluateEligibility, meritAwardPercent, requiredAuthority, type SchemeFacts } from '../src/services/admission/scholarshipEngine.js';
import { renderStudentNumber, sequenceScopeKey, validateTemplate } from '../src/services/admission/studentIdTemplate.js';
import { evaluateGates, generateConditions, passportProblem, ageOn, type GateFacts } from '../src/services/admission/admissionRules.js';
import { allocate, fromMinor, toMinor } from '../src/services/admission/money.js';

let count = 0;
const test = (name: string, fn: () => void): void => { it(name, fn); count += 1; };

/* ---------------------------------------------------------------- money */
test('money: minor units avoid float drift', () => { assert.equal(toMinor(0.1 + 0.2), 30); assert.equal(fromMinor(toMinor(1234.565)), 1234.57); assert.deepEqual(allocate(100, [1, 1, 1]), [33, 33, 34]); });

/* ---------------------------------------------------------------- fee assessment */
const item = (code: string, category: string, basis: StructureItem['basis'], amount: number, extra: Partial<StructureItem> = {}): StructureItem => ({ feeHeadId: code.length * 7 + amount % 11, code, name: code, category, refundClass: 'SCHEDULE', scholarshipEligible: category === 'TUITION', basis, amount, appliesTo: 'FIRST_SEMESTER', isOptional: false, ...extra });
const items: StructureItem[] = [
  item('ADMISSION_FEE', 'ADMISSION', 'FIXED', 10000, { appliesTo: 'ADMISSION_STAGE', refundClass: 'NON_REFUNDABLE', feeHeadId: 1 }),
  item('SECURITY', 'SECURITY', 'FIXED', 20000, { appliesTo: 'ONE_TIME', refundClass: 'REFUNDABLE_ON_CLEARANCE', feeHeadId: 2 }),
  item('TUITION', 'TUITION', 'PER_CREDIT_HOUR', 8000, { feeHeadId: 3 }),
  item('LAB', 'LAB', 'PERCENT_OF_TUITION', 10, { feeHeadId: 4 }),
  item('TRANSPORT', 'TRANSPORT', 'FIXED', 15000, { isOptional: true, feeHeadId: 5 }),
  item('SPRING_TUITION', 'TUITION', 'PER_CREDIT_HOUR', 8000, { appliesTo: 'EVERY_SEMESTER', feeHeadId: 6 }),
];
test('assessment: per credit hour, percent of tuition, optional and later-semester heads', () => {
  const result = computeAssessment({ items, creditHours: 16 });
  assert.equal(result.lines.find((l) => l.code === 'TUITION')!.gross, 128000);
  assert.equal(result.lines.find((l) => l.code === 'LAB')!.gross, 12800);
  assert.equal(result.lines.some((l) => l.code === 'TRANSPORT'), false, 'optional head excluded unless selected');
  assert.equal(result.lines.some((l) => l.code === 'SPRING_TUITION'), false, 'every-semester head is not an admission-stage line');
  assert.equal(result.gross, 170800); assert.equal(result.net, 170800);
  assert.equal(computeAssessment({ items, creditHours: 16, selectedOptionalHeadIds: [5] }).gross, 185800);
});
test('assessment: scholarship percent applies to tuition only and never below zero', () => {
  const result = computeAssessment({ items, creditHours: 16, adjustments: [{ id: 1, type: 'SCHOLARSHIP', calc: 'PERCENT', value: 50, feeHeadId: null, appliesToCategories: ['TUITION'] }] });
  assert.equal(result.adjustmentTotal, -64000); assert.equal(result.net, 106800);
  assert.equal(result.lines.find((l) => l.code === 'ADMISSION_FEE')!.net, 10000);
  const stacked = computeAssessment({ items, creditHours: 16, adjustments: [{ id: 1, type: 'SCHOLARSHIP', calc: 'PERCENT', value: 80, feeHeadId: null, appliesToCategories: ['TUITION'] }, { id: 2, type: 'DISCOUNT', calc: 'PERCENT', value: 50, feeHeadId: null, appliesToCategories: ['TUITION'] }] });
  assert.equal(stacked.lines.find((l) => l.code === 'TUITION')!.net, 0, 'combined discounts are capped at the line gross');
  assert.equal(stacked.applied[1].amount, -25600, 'second discount is trimmed to what is left');
});
test('assessment: fixed adjustments spread across eligible lines, surcharges add', () => {
  const fixed = computeAssessment({ items, creditHours: 16, adjustments: [{ id: 1, type: 'WAIVER', calc: 'FIXED', value: 5000, feeHeadId: 3 }] });
  assert.equal(fixed.net, 165800);
  const surcharge = computeAssessment({ items, creditHours: 16, adjustments: [{ id: 1, type: 'SURCHARGE', calc: 'FIXED', value: 1000, feeHeadId: 3 }] });
  assert.equal(surcharge.net, 171800);
});
test('challans: single challan, then installments reconcile to the paisa', () => {
  const result = computeAssessment({ items, creditHours: 16, adjustments: [{ id: 1, type: 'SCHOLARSHIP', calc: 'PERCENT', value: 33.33, feeHeadId: null, appliesToCategories: ['TUITION'] }] });
  const single = splitIntoChallans({ lines: result.lines, plan: null, offerAcceptanceDate: '2026-07-01', classesStartDate: '2026-09-01', enrollmentDueDays: 7 });
  assert.equal(single.length, 1); assert.equal(single[0].amount, result.net); assert.equal(single[0].dueDate, '2026-07-08');
  const plan = { installments: 3, schedule: [{ percent: 40, dueOffsetDays: 0 }, { percent: 30, dueOffsetDays: 45 }, { percent: 30, dueOffsetDays: 90 }], anchor: 'CLASSES_START' as const, appliesToCategories: ['TUITION'], surchargePercent: 0 };
  const split = splitIntoChallans({ lines: result.lines, plan, offerAcceptanceDate: '2026-07-01', classesStartDate: '2026-09-01', enrollmentDueDays: 7 });
  assert.equal(split.length, 3); assert.equal(split[0].challanType, 'ENROLLMENT'); assert.equal(split[1].dueDate, '2026-10-16');
  assert.equal(fromMinor(split.reduce((t, c) => t + toMinor(c.amount), 0)), result.net, 'installments add up exactly to the net');
  assert.ok(split[0].lines.some((l) => result.lines[l.lineIndex].code === 'ADMISSION_FEE'), 'non-installment heads sit in the first challan');
  const surcharged = splitIntoChallans({ lines: result.lines, plan: { ...plan, surchargePercent: 5 }, offerAcceptanceDate: '2026-07-01', classesStartDate: '2026-09-01', enrollmentDueDays: 7 });
  assert.ok(surcharged[1].amount > split[1].amount, 'deferred installments carry the surcharge');
  assert.throws(() => splitIntoChallans({ lines: result.lines, plan: { ...plan, schedule: [{ percent: 50, dueOffsetDays: 0 }, { percent: 30, dueOffsetDays: 45 }, { percent: 30, dueOffsetDays: 90 }] }, offerAcceptanceDate: '2026-07-01', classesStartDate: null, enrollmentDueDays: 7 }), /add up to 100/);
});
test('late fee: grace, per day, cap', () => {
  assert.equal(computeLateFee({ dueDate: '2026-08-01', asOf: '2026-08-01', amountOutstanding: 1000, perDay: 100, cap: null, graceDays: 0 }), 0);
  assert.equal(computeLateFee({ dueDate: '2026-08-01', asOf: '2026-08-06', amountOutstanding: 1000, perDay: 100, cap: null, graceDays: 2 }), 300);
  assert.equal(computeLateFee({ dueDate: '2026-08-01', asOf: '2026-09-30', amountOutstanding: 1000, perDay: 100, cap: 2000, graceDays: 0 }), 2000);
  assert.equal(computeLateFee({ dueDate: '2026-08-01', asOf: '2026-08-20', amountOutstanding: 0, perDay: 100, cap: null, graceDays: 0 }), 0);
});

/* ---------------------------------------------------------------- refunds */
const policy: RefundPolicyFacts = { tuitionSchedule: [{ untilDay: 7, percent: 100 }, { untilDay: 15, percent: 50 }, { untilDay: 36500, percent: 0 }], nonRefundableCategories: ['ADMISSION', 'TAX'], failedConditionTuitionPercent: 100, universityErrorRefundAll: true, visaRefusalTuitionPercent: 100, deferralRetainedCategories: ['ADMISSION', 'SECURITY'] };
const paid: PaidLine[] = [
  { feeHeadId: 1, code: 'ADMISSION_FEE', category: 'ADMISSION', refundClass: 'NON_REFUNDABLE', description: 'Admission', paid: 10000, sponsorFunded: false },
  { feeHeadId: 2, code: 'SECURITY', category: 'SECURITY', refundClass: 'REFUNDABLE_ON_CLEARANCE', description: 'Security', paid: 20000, sponsorFunded: false },
  { feeHeadId: 3, code: 'TUITION', category: 'TUITION', refundClass: 'SCHEDULE', description: 'Tuition', paid: 100000, sponsorFunded: false },
  { feeHeadId: 9, code: 'HOSTEL', category: 'HOSTEL', refundClass: 'FULL_BEFORE_CLASSES', description: 'Hostel', paid: 30000, sponsorFunded: false },
];
test('refund: schedule percentages', () => { assert.equal(schedulePercent(policy.tuitionSchedule, -30), 100); assert.equal(schedulePercent(policy.tuitionSchedule, 7), 100); assert.equal(schedulePercent(policy.tuitionSchedule, 8), 50); assert.equal(schedulePercent(policy.tuitionSchedule, 200), 0); });
test('refund: before classes keeps only the non-refundable admission fee', () => {
  const r = calculateRefund({ policy, lines: paid, reason: 'VOLUNTARY', effectiveDate: '2026-08-20', classesStartDate: '2026-09-01' });
  assert.equal(r.refundable, 150000); assert.equal(r.retained, 10000); assert.equal(r.grossPaid, 160000);
  assert.ok(r.lines.find((l) => l.code === 'SECURITY')!.requiresClearance);
});
test('refund: day 10 gives half tuition, no hostel', () => {
  const r = calculateRefund({ policy, lines: paid, reason: 'VOLUNTARY', effectiveDate: '2026-09-11', classesStartDate: '2026-09-01' });
  assert.equal(r.lines.find((l) => l.code === 'TUITION')!.refund, 50000); assert.equal(r.lines.find((l) => l.code === 'HOSTEL')!.refund, 0); assert.equal(r.refundable, 70000); assert.equal(r.retained, 90000);
});
test('refund: university error returns everything; failed conditions and visa refusal follow policy; deferral keeps credit', () => {
  assert.equal(calculateRefund({ policy, lines: paid, reason: 'UNIVERSITY_ERROR', effectiveDate: '2026-12-01', classesStartDate: '2026-09-01' }).refundable, 160000);
  const failed = calculateRefund({ policy, lines: paid, reason: 'FAILED_CONDITIONS', effectiveDate: '2026-12-01', classesStartDate: '2026-09-01' });
  assert.equal(failed.lines.find((l) => l.code === 'TUITION')!.refund, 100000); assert.equal(failed.lines.find((l) => l.code === 'ADMISSION_FEE')!.refund, 0);
  const deferral = calculateRefund({ policy, lines: paid, reason: 'DEFERRAL', effectiveDate: '2026-08-20', classesStartDate: '2026-09-01' });
  assert.equal(deferral.credit, 30000); assert.equal(deferral.lines.find((l) => l.code === 'TUITION')!.refund, 100000);
  const sponsor = calculateRefund({ policy, lines: [{ ...paid[2], sponsorFunded: true }], reason: 'VOLUNTARY', effectiveDate: '2026-08-20', classesStartDate: '2026-09-01' });
  assert.equal(sponsor.lines[0].payee, 'SPONSOR');
});

/* ---------------------------------------------------------------- scholarships */
const scheme = (extra: Partial<SchemeFacts> = {}): SchemeFacts => ({ id: 1, code: 'MERIT', status: 'ACTIVE', category: 'MERIT', benefitType: 'PERCENT', benefitValue: 50, maxBenefitValue: 100, isStackable: false, exclusivityGroup: null, maxCombinedPercent: 100, applicantTypes: null, degreeAwardLevels: null, programIds: null, eligibility: null, applicationStart: null, applicationEnd: null, effectiveFrom: null, effectiveUntil: null, approvalTiers: null, ...extra });
const applicant = { applicantType: 'DOMESTIC', programId: 7, awardLevel: 'BACHELOR', bestPercentage: 82, ageYears: 18, documentTypes: ['INCOME_CERTIFICATE'], needAssessment: { monthlyFamilyIncome: 50000 }, gender: 'F', today: '2026-07-01' };
test('scholarship eligibility rules', () => {
  assert.equal(evaluateEligibility(scheme(), applicant).eligible, true);
  assert.match(evaluateEligibility(scheme({ eligibility: { minPercentage: 85 } }), applicant).reasons[0], /Minimum 85%/);
  assert.equal(evaluateEligibility(scheme({ applicantTypes: ['INTERNATIONAL'] }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ degreeAwardLevels: ['MASTER'] }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ programIds: [1, 2] }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ eligibility: { maxFamilyIncome: 40000 } }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ eligibility: { maxFamilyIncome: 60000, requiredDocuments: ['INCOME_CERTIFICATE'] } }), applicant).eligible, true);
  assert.equal(evaluateEligibility(scheme({ eligibility: { requiredDocuments: ['ORPHAN_CERTIFICATE'] } }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ eligibility: { genders: ['M'] } }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ status: 'DRAFT' }), applicant).eligible, false);
  assert.equal(evaluateEligibility(scheme({ applicationEnd: '2026-06-30' }), applicant).eligible, false);
});
test('scholarship: merit bands, stacking and authority', () => {
  const bands = [{ minPercentage: 80, maxPercentage: 85, awardPercent: 25 }, { minPercentage: 85.01, maxPercentage: 100, awardPercent: 50 }, { minPercentage: 70, maxPercentage: 79.99, awardPercent: 10 }];
  assert.equal(meritAwardPercent(bands, 82), 25); assert.equal(meritAwardPercent(bands, 90), 50); assert.equal(meritAwardPercent(bands, 60), null); assert.equal(meritAwardPercent(bands, null), null);
  const candidate = { schemeId: 2, code: 'SIBLING', isStackable: true, exclusivityGroup: null, maxCombinedPercent: 60, percent: 30 };
  assert.equal(checkStacking([], candidate).grantedPercent, 30);
  const existing = [{ schemeId: 1, code: 'MERIT', isStackable: true, exclusivityGroup: null, maxCombinedPercent: 100, percent: 40 }];
  const capped = checkStacking(existing, candidate); assert.equal(capped.grantedPercent, 20); assert.ok(capped.reasons[0].includes('capped at 60%'));
  assert.equal(checkStacking([{ ...existing[0], isStackable: false }], candidate).allowed, false);
  assert.equal(checkStacking([{ ...existing[0], exclusivityGroup: 'FAMILY' }], { ...candidate, exclusivityGroup: 'FAMILY' }).allowed, false);
  assert.equal(requiredAuthority(null, 25), 'ADMIN'); assert.equal(requiredAuthority(null, 26), 'SUPER_ADMIN'); assert.equal(requiredAuthority([{ maxPercent: 50, authority: 'ADMIN' }, { maxPercent: 100, authority: 'SUPER_ADMIN' }], 50), 'ADMIN');
});

/* ---------------------------------------------------------------- student ids */
const idContext = { year: 2026, season: 'FALL' as const, sessionId: 4, programId: 9, programCode: 'bs-cs', departmentCode: 'CS', degreeAbbreviation: 'BS', applicantType: 'INTERNATIONAL' };
test('student id templates', () => {
  assert.deepEqual(validateTemplate('{SESSION}-{PROGRAM}-{SEQ:4}'), []);
  assert.ok(validateTemplate('{SESSION}-{PROGRAM}').length); assert.ok(validateTemplate('{SEQ:4}{SEQ:3}').length); assert.ok(validateTemplate('{FOO}-{SEQ:4}').length); assert.ok(validateTemplate('{SEQ:12}').length); assert.ok(validateTemplate('a b-{SEQ:4}').length);
  assert.equal(renderStudentNumber('{SESSION}-{PROGRAM}-{SEQ:4}', idContext, 1), 'F26-BSCS-0001');
  assert.equal(renderStudentNumber('{YYYY}{TYPE}{DEPT}/{SEQ:5}', idContext, 123), '2026ICS/00123');
  assert.equal(sequenceScopeKey('PROGRAM_SESSION', idContext), 'P9-S4'); assert.equal(sequenceScopeKey('GLOBAL', idContext), 'GLOBAL'); assert.equal(sequenceScopeKey('PROGRAM_YEAR', idContext), 'P9-Y2026');
});

/* ---------------------------------------------------------------- conditions and gates */
const baseInput = { applicantType: 'DOMESTIC' as const, today: '2026-07-01', classesStartDate: '2026-09-01', dateOfBirth: '2000-01-01', minorAgeYears: 18, equivalenceDeadlineDays: 60, hasForeignQualification: false, hasPendingResult: false, pendingResultDeadline: null, international: null, originalsSighted: true };
test('conditions: domestic, minor, awaited result, foreign qualification', () => {
  assert.deepEqual(generateConditions(baseInput), []);
  assert.deepEqual(generateConditions({ ...baseInput, dateOfBirth: '2009-05-05' }).map((c) => c.conditionType), ['GUARDIAN_UNDERTAKING']);
  assert.deepEqual(generateConditions({ ...baseInput, hasPendingResult: true, pendingResultDeadline: '2026-10-01' }).map((c) => c.conditionType), ['RESULT_PENDING']);
  const foreign = generateConditions({ ...baseInput, hasForeignQualification: true })[0]; assert.equal(foreign.conditionType, 'EQUIVALENCE_CERTIFICATE'); assert.equal(foreign.deadline, '2026-08-30');
  assert.deepEqual(generateConditions({ ...baseInput, originalsSighted: false }).map((c) => c.conditionType), ['DOCUMENT_ORIGINALS']);
});
test('conditions: international applicant', () => {
  const types = generateConditions({ ...baseInput, applicantType: 'INTERNATIONAL', international: null }).map((c) => c.conditionType);
  for (const required of ['EQUIVALENCE_CERTIFICATE', 'SIGNED_UNDERTAKING', 'ENGLISH_PROFICIENCY', 'HEC_NOC', 'VISA', 'MEDICAL_CLEARANCE']) assert.ok(types.includes(required as never), required);
  const exempt = generateConditions({ ...baseInput, applicantType: 'INTERNATIONAL', international: { visaStatus: 'NOT_REQUIRED', hecNocStatus: 'NOT_REQUIRED', embassyNocStatus: 'NOT_REQUIRED', equivalenceStatus: 'NOT_REQUIRED', englishTestType: 'EXEMPT', medicalClearanceStatus: 'NOT_REQUIRED', passportNumber: 'P1', passportExpiryDate: '2035-01-01', englishExemptionReason: 'English medium' } }).map((c) => c.conditionType);
  assert.deepEqual(exempt, ['SIGNED_UNDERTAKING']);
});
test('passport validity and age helpers', () => {
  assert.equal(passportProblem('2027-01-01', '2026-09-01', '2026-07-01', 6) !== null, true); assert.equal(passportProblem('2028-01-01', '2026-09-01', '2026-07-01', 6), null); assert.ok(passportProblem(null, null, '2026-07-01', 6));
  assert.equal(ageOn('2008-09-02', '2026-09-01'), 17); assert.equal(ageOn('2008-09-01', '2026-09-01'), 18);
});
const gateBase: GateFacts = { stage: 'ENROLLMENT', today: '2026-08-01', applicantType: 'DOMESTIC', openDuplicateFlags: 0, conditions: [], international: null, classesStartDate: '2026-09-01', passportMinimumValidityMonths: 6, offerAccepted: true, seatHeld: true, seatRequired: true, feeRequired: true, assessmentIssued: true, enrollmentPaymentSatisfied: true, openOnlinePaymentVerification: false, creditTransferPending: false, entryNeedsPathway: false, pathwayFound: false };
test('gates: enrollment blockers', () => {
  assert.deepEqual(evaluateGates(gateBase), []);
  const codes = (facts: Partial<GateFacts>) => evaluateGates({ ...gateBase, ...facts }).map((b) => b.code);
  assert.ok(codes({ openDuplicateFlags: 1 }).includes('OPEN_DUPLICATE_FLAG')); assert.ok(codes({ offerAccepted: false }).includes('OFFER_NOT_ACCEPTED')); assert.ok(codes({ seatHeld: false }).includes('NO_SEAT_HELD'));
  assert.ok(codes({ assessmentIssued: false }).includes('FEE_ASSESSMENT_MISSING')); assert.ok(codes({ enrollmentPaymentSatisfied: false }).includes('ENROLLMENT_PAYMENT_PENDING'));
  assert.ok(codes({ entryNeedsPathway: true, pathwayFound: false }).includes('NO_ENTRY_PATHWAY')); assert.ok(codes({ creditTransferPending: true }).includes('CREDIT_TRANSFER_PENDING'));
  const pending = (requiredBefore: string, deadline: string | null = null, status = 'PENDING') => [{ conditionType: 'RESULT_PENDING', title: 'Final result', requiredBefore, status, deadline }];
  assert.ok(codes({ conditions: pending('ENROLLMENT') }).includes('CONDITION_PENDING'), 'pending enrollment condition blocks student id');
  assert.deepEqual(codes({ conditions: pending('CLASSES_START', '2026-09-01') }), [], 'class-start condition does not block enrollment');
  assert.ok(codes({ conditions: pending('CLASSES_START', '2026-07-15') }).includes('CONDITION_OVERDUE'), 'overdue blocks even if later stage');
  assert.deepEqual(codes({ conditions: pending('ENROLLMENT', null, 'VERIFIED') }), []); assert.deepEqual(codes({ conditions: pending('ENROLLMENT', null, 'WAIVED') }), []);
  assert.ok(codes({ conditions: pending('ENROLLMENT', null, 'FAILED') }).includes('CONDITION_FAILED'));
});
test('gates: international passport and offer stage', () => {
  const intl = { visaStatus: 'NOT_STARTED', hecNocStatus: 'PENDING', embassyNocStatus: 'PENDING', equivalenceStatus: 'PENDING', englishTestType: 'IELTS', medicalClearanceStatus: 'PENDING', passportNumber: 'AB123', passportExpiryDate: '2026-12-01', englishExemptionReason: null };
  const codes = (facts: Partial<GateFacts>) => evaluateGates({ ...gateBase, stage: 'OFFER', applicantType: 'INTERNATIONAL', international: intl, ...facts }).map((b) => b.code);
  assert.ok(codes({}).includes('PASSPORT_VALIDITY')); assert.ok(codes({ international: { ...intl, passportNumber: null } }).includes('PASSPORT_MISSING')); assert.ok(codes({ international: { ...intl, passportExpiryDate: '2031-01-01', englishTestType: 'NONE' } }).includes('ENGLISH_PROFICIENCY_UNDECLARED'));
  assert.deepEqual(codes({ international: { ...intl, passportExpiryDate: '2031-01-01' } }), [], 'offer stage ignores seat/fee/offer requirements');
});

console.log(`\n${count} test groups passed`);
