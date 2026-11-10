/**
 * Reference data seeded for admission finance. All rows are editable through the admin API.
 * The refund schedule below is a conservative starting point drawn from the pattern used by Pakistani
 * universities that follow the HEC National Fee Refund Policy (admission fee non-refundable, security
 * refundable on clearance, tuition refunded on a sliding schedule from the first day of classes).
 * The exact percentages differ between universities and policy revisions: confirm them against the
 * refund policy approved by your own academic council before relying on them.
 */
export interface FeeHeadSeed { code: string; name: string; category: string; refundClass: string; isScholarshipEligible: boolean; displayOrder: number }
export const FEE_HEAD_SEEDS: FeeHeadSeed[] = [
  { code: 'ADMISSION_FEE', name: 'Admission fee', category: 'ADMISSION', refundClass: 'NON_REFUNDABLE', isScholarshipEligible: false, displayOrder: 10 },
  { code: 'SECURITY_DEPOSIT', name: 'Security deposit (refundable)', category: 'SECURITY', refundClass: 'REFUNDABLE_ON_CLEARANCE', isScholarshipEligible: false, displayOrder: 20 },
  { code: 'REGISTRATION_FEE', name: 'Semester registration fee', category: 'REGISTRATION', refundClass: 'SCHEDULE', isScholarshipEligible: false, displayOrder: 30 },
  { code: 'TUITION_FEE', name: 'Tuition fee', category: 'TUITION', refundClass: 'SCHEDULE', isScholarshipEligible: true, displayOrder: 40 },
  { code: 'LAB_FEE', name: 'Laboratory fee', category: 'LAB', refundClass: 'SCHEDULE', isScholarshipEligible: false, displayOrder: 50 },
  { code: 'LIBRARY_FEE', name: 'Library fee', category: 'LIBRARY', refundClass: 'SCHEDULE', isScholarshipEligible: false, displayOrder: 60 },
  { code: 'EXAM_FEE', name: 'Examination fee', category: 'EXAM', refundClass: 'FULL_BEFORE_CLASSES', isScholarshipEligible: false, displayOrder: 70 },
  { code: 'TRANSPORT_FEE', name: 'Transport fee (optional)', category: 'TRANSPORT', refundClass: 'PRO_RATA', isScholarshipEligible: false, displayOrder: 80 },
  { code: 'HOSTEL_FEE', name: 'Hostel / residence fee (optional)', category: 'HOSTEL', refundClass: 'FULL_BEFORE_CLASSES', isScholarshipEligible: false, displayOrder: 90 },
  { code: 'UTILITIES_FEE', name: 'Utilities and services fee', category: 'UTILITIES', refundClass: 'PRO_RATA', isScholarshipEligible: false, displayOrder: 100 },
  { code: 'INSTALLMENT_SURCHARGE', name: 'Installment plan surcharge', category: 'OTHER', refundClass: 'NON_REFUNDABLE', isScholarshipEligible: false, displayOrder: 120 },
  { code: 'ADVANCE_TAX', name: 'Advance tax collected on fee', category: 'TAX', refundClass: 'NON_REFUNDABLE', isScholarshipEligible: false, displayOrder: 110 },
];
export const DEFAULT_REFUND_POLICY = {
  code: 'DEFAULT-REFUND-POLICY', name: 'Default admission fee refund policy', effectiveFrom: '2023-08-01',
  tuitionSchedule: [{ untilDay: 7, percent: 100 }, { untilDay: 15, percent: 50 }, { untilDay: 36500, percent: 0 }],
  nonRefundableCategories: ['ADMISSION', 'TAX'], deferralRetainedCategories: ['ADMISSION', 'SECURITY'],
  notes: 'Starting default. Day 0 is the first day of classes; negative days are before classes. Replace with your university approved refund policy (HEC National Fee Refund Policy as adopted by the academic council) before use.',
};
export const DEFAULT_STUDENT_ID_FORMAT = { code: 'DEFAULT', name: 'Default student number', template: '{SESSION}-{PROGRAM}-{SEQ:4}', sequenceScope: 'PROGRAM_SESSION', effectiveFrom: '2023-08-01' };
