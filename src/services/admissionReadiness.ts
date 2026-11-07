export type PaymentTiming = 'BEFORE_SUBMISSION' | 'AFTER_SUBMISSION';

export interface DirectAdmissionReadinessInput {
  applicationStatus: string;
  paymentStatus: string;
  paymentTiming: PaymentTiming;
  offeringAvailable: boolean;
  minimumPercentage: number | null;
  requiredQualifications: string[];
  academicRecords: Array<{ qualificationLevel: string; obtainedMarks: number; totalMarks: number }>;
  requiredDocuments: Array<{ documentType: string; required: boolean; verificationStatus: string }>;
}

export function evaluateDirectAdmissionReadiness(input: DirectAdmissionReadinessInput) {
  const submitted = !['DRAFT', 'WITHDRAWN'].includes(input.applicationStatus);
  const paymentSatisfied = ['PAID', 'WAIVED'].includes(input.paymentStatus);
  const offeringAvailable = input.offeringAvailable;
  const missingQualifications = input.requiredQualifications.filter((level) => !input.academicRecords.some((row) => row.qualificationLevel === level));
  const invalidAcademicRecord = input.academicRecords.some((row) => !Number.isFinite(row.obtainedMarks) || !Number.isFinite(row.totalMarks) || row.totalMarks <= 0 || row.obtainedMarks < 0 || row.obtainedMarks > row.totalMarks);
  const belowMinimum = input.minimumPercentage != null && input.requiredQualifications.some((level) => {
    const record = input.academicRecords.find((row) => row.qualificationLevel === level);
    return record && (record.obtainedMarks / record.totalMarks) * 100 < input.minimumPercentage!;
  });
  const missingDocuments = input.requiredDocuments.filter((item) => item.required && item.verificationStatus !== 'VERIFIED').map((item) => item.documentType);
  const hasQualifications = input.requiredQualifications.length > 0 && missingQualifications.length === 0;
  const eligibility = hasQualifications && !invalidAcademicRecord && !belowMinimum;
  const checks = { submitted, paymentSatisfied, offeringAvailable, eligibility, requiredDocumentsVerified: missingDocuments.length === 0 };
  const blockers = [
    ...(!submitted ? ['APPLICATION_NOT_SUBMITTED'] : []),
    ...(!paymentSatisfied ? ['PROCESSING_FEE_NOT_SATISFIED'] : []),
    ...(!offeringAvailable ? ['PROGRAMME_OFFERING_UNAVAILABLE'] : []),
    ...(input.requiredQualifications.length === 0 ? ['ELIGIBILITY_REQUIREMENTS_NOT_CONFIGURED'] : []),
    ...(missingQualifications.length ? [`QUALIFICATIONS_MISSING:${missingQualifications.join(',')}`] : []),
    ...(invalidAcademicRecord ? ['ACADEMIC_RECORD_INVALID'] : []),
    ...(belowMinimum ? ['MINIMUM_PERCENTAGE_NOT_MET'] : []),
    ...missingDocuments.map((documentType) => `DOCUMENT_NOT_VERIFIED:${documentType}`),
  ];
  return { ready: Object.values(checks).every(Boolean), stage: 'ADMIN_REVIEW_READINESS' as const, checks, blockers, missingQualifications, missingDocuments };
}

/** Compatibility adapter for the application's existing review detail response. */
export function getAdmissionReadiness(input: {
  paymentTiming: PaymentTiming;
  applicationStatus: string;
  paymentStatus: string;
  eligibilityPassed: boolean;
  requiredDocuments: Array<{ required: boolean; verificationStatus: string }>;
}) {
  const checks = {
    submitted: !['DRAFT', 'WITHDRAWN'].includes(input.applicationStatus),
    paymentSatisfied: ['PAID', 'WAIVED'].includes(input.paymentStatus),
    eligibility: input.eligibilityPassed,
    documentsVerified: input.requiredDocuments.every((document) => !document.required || document.verificationStatus === 'VERIFIED'),
  };
  return {
    ready: Object.values(checks).every(Boolean),
    stage: 'ADMIN_REVIEW_READINESS' as const,
    checks,
    blockers: Object.entries(checks).filter(([, passed]) => !passed).map(([check]) => check),
  };
}
