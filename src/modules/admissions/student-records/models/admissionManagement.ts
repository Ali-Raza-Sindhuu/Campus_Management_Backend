import { DataTypes, Model, type ModelAttributes, type ModelStatic } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';
import { AdmissionApplication, AdmissionSession, Course, Program, ProgramAdmissionSession } from '../../../../models/index.js';

/**
 * Models for the admission-to-student pipeline added in migrations 037-043. They are intentionally loosely typed
 * (Row) because most of the business rules live in the pure services under src/services/admission*, which
 * work on plain values. Column names are snake_case in the database (the Sequelize instance uses underscored).
 */
export type Row = Model & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type RowModel = ModelStatic<Row>;

const A = {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  uint: (allowNull = true, defaultValue?: number) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  str: (length: number, allowNull = true, defaultValue?: string) => ({ type: DataTypes.STRING(length), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  text: (allowNull = true) => ({ type: DataTypes.TEXT, allowNull }),
  bool: (defaultValue = false) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue }),
  date: (allowNull = true) => ({ type: DataTypes.DATEONLY, allowNull }),
  dt: (allowNull = true) => ({ type: DataTypes.DATE, allowNull }),
  en: (values: readonly string[], allowNull = false, defaultValue?: string) => ({ type: DataTypes.ENUM(...values), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}) }),
  cur: (defaultValue = 'PKR') => ({ type: DataTypes.CHAR(3), allowNull: false, defaultValue }),
  dec: (name: string, precision: number, scale: number, allowNull = true, defaultValue?: number) => ({
    type: DataTypes.DECIMAL(precision, scale), allowNull, ...(defaultValue !== undefined ? { defaultValue } : {}),
    get(this: Model) { const value = this.getDataValue(name) as unknown; return value == null ? null : Number(value); },
  }),
  json: (name: string, allowNull = true) => ({ type: DataTypes.JSON, allowNull, get(this: Model) { return parseJsonAttribute(this.getDataValue(name)); } }),
};
const money = (name: string, allowNull = true, defaultValue?: number) => A.dec(name, 14, 2, allowNull, defaultValue);
const pct = (name: string, allowNull = true, defaultValue?: number) => A.dec(name, 5, 2, allowNull, defaultValue);

function define(name: string, tableName: string, attributes: ModelAttributes, options: Record<string, unknown> = {}): RowModel {
  const model = class extends Model {} as unknown as RowModel;
  Object.defineProperty(model, 'name', { value: name });
  model.init(attributes, { sequelize, tableName, ...options });
  return model;
}

/* ------------------------------------------------------------------ intake, international, conditions */
export const InternationalApplicantDetails = define('InternationalApplicantDetails', 'international_applicant_details', {
  id: A.id, applicationId: A.uint(false), nationalityCountry: A.str(2), passportNumber: A.str(40), passportIssueDate: A.date(), passportExpiryDate: A.date(), passportIssuingCountry: A.str(2), countryOfResidence: A.str(2),
  nationalityCategory: A.en(['FOREIGN_NATIONAL', 'OVERSEAS_PAKISTANI', 'DUAL_NATIONAL', 'OTHER'], false, 'FOREIGN_NATIONAL'), previousInstructionLanguage: A.str(80), internationalFeeCategoryCode: A.str(40),
  visaStatus: A.en(['NOT_REQUIRED', 'NOT_STARTED', 'APPLIED', 'ISSUED', 'REFUSED', 'EXPIRED'], false, 'NOT_STARTED'), visaType: A.str(60), visaNumber: A.str(60), visaIssueDate: A.date(), visaExpiryDate: A.date(),
  embassyNocStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'PENDING'), hecNocStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'PENDING'),
  equivalenceStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED'], false, 'PENDING'), equivalenceBody: A.en(['NONE', 'IBCC', 'HEC'], false, 'NONE'), equivalenceCertificateNumber: A.str(60), equivalenceDueDate: A.date(),
  englishTestType: A.en(['NONE', 'IELTS', 'TOEFL', 'DET', 'PTE', 'SAT_EBRW', 'MOI_LETTER', 'EXEMPT'], false, 'NONE'), englishScore: A.dec('englishScore', 5, 1), englishTestDate: A.date(), englishExemptionReason: A.str(255),
  standardizedTestType: A.str(30), standardizedTestScore: A.dec('standardizedTestScore', 7, 2),
  fundingSource: A.en(['SELF', 'FAMILY', 'GOVERNMENT_SCHOLARSHIP', 'EMBASSY', 'EMPLOYER', 'OTHER'], false, 'SELF'), sponsorName: A.str(180),
  medicalClearanceStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED'], false, 'PENDING'), translationNotarised: A.bool(false), undertakingSignedAt: A.dt(), arrivalDate: A.date(), residencePermitExpiry: A.date(), notes: A.text(),
});
export const AdmissionInternationalFeeCategory = define('AdmissionInternationalFeeCategory', 'admission_international_fee_categories', {
  id: A.id, code: A.str(40, false), name: A.str(120, false), financeFeeGroup: A.en(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'], false, 'INTERNATIONAL'), isActive: A.bool(true),
});
export const AdmissionInternationalCountryRule = define('AdmissionInternationalCountryRule', 'admission_international_country_rules', {
  id: A.id, countryCode: A.str(2, false), equivalenceRequired: A.bool(false), equivalenceBody: A.en(['NONE', 'IBCC', 'HEC'], false, 'NONE'),
  feeCategoryCode: A.str(40), isActive: A.bool(true), createdBy: A.uint(), updatedBy: A.uint(),
});
export const AdmissionEnglishExemptionRule = define('AdmissionEnglishExemptionRule', 'admission_english_exemption_rules', {
  id: A.id, countryCode: A.str(2), instructionLanguage: A.str(80), note: A.str(500), isActive: A.bool(true), createdBy: A.uint(), updatedBy: A.uint(),
});
export const AdmissionEnglishProficiencyRecord = define('AdmissionEnglishProficiencyRecord', 'admission_english_proficiency_records', {
  id: A.id, applicationId: A.uint(false), testType: A.en(['IELTS', 'TOEFL', 'DET', 'PTE', 'SAT_EBRW', 'MOI_LETTER']), score: A.dec('score', 5, 1),
  testDate: A.date(), expiresAt: A.date(), instructionLanguage: A.str(80), documentId: A.uint(), status: A.en(['SUBMITTED', 'VERIFIED', 'REJECTED'], false, 'SUBMITTED'),
  reviewerId: A.uint(), reviewedAt: A.dt(), reviewNote: A.text(),
});
export const AdmissionForeignCertificateEvaluation = define('AdmissionForeignCertificateEvaluation', 'admission_foreign_certificate_evaluations', {
  id: A.id, applicationId: A.uint(false), academicRecordId: A.uint(), issuingAuthority: A.str(180, false), certificateNumber: A.str(80, false),
  certificateDocumentId: A.uint(), equivalenceRequired: A.bool(false), equivalenceDocumentId: A.uint(), status: A.en(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
  reviewerId: A.uint(), reviewedAt: A.dt(), reviewNote: A.text(),
});
export const AdmissionQuotaClaim = define('AdmissionQuotaClaim', 'admission_quota_claims', {
  id: A.id, applicationId: A.uint(false), quotaTypeId: A.uint(false), verificationMethod: A.en(['SIS_STUDENT', 'HR_EMPLOYEE', 'SUPPORTING_DOCUMENT']),
  referenceRollNumber: A.str(60), employeeNumber: A.str(40), supportingDocumentId: A.uint(), status: A.en(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
  verificationNote: A.text(), verifiedBy: A.uint(), verifiedAt: A.dt(),
});
export const AdmissionAccommodationRequest = define('AdmissionAccommodationRequest', 'admission_accommodation_requests', {
  id: A.id, applicationId: A.uint(false), accommodationType: A.en(['EXTRA_TIME', 'ACCESSIBLE_SEATING', 'OTHER']), details: A.text(),
  status: A.en(['REQUESTED', 'APPROVED', 'REJECTED'], false, 'REQUESTED'), reviewNote: A.text(), reviewedBy: A.uint(), reviewedAt: A.dt(), createdBy: A.uint(),
});
export const AdmissionCondition = define('AdmissionCondition', 'admission_conditions', {
  id: A.id, applicationId: A.uint(false),
  conditionType: A.en(['RESULT_PENDING', 'EQUIVALENCE_CERTIFICATE', 'ENGLISH_PROFICIENCY', 'VISA', 'HEC_NOC', 'EMBASSY_NOC', 'MEDICAL_CLEARANCE', 'GUARDIAN_UNDERTAKING', 'SIGNED_UNDERTAKING', 'DOCUMENT_ORIGINALS', 'OTHER', 'RECONFIRMATION']),
  title: A.str(180, false), description: A.text(), requiredBefore: A.en(['OFFER', 'ENROLLMENT', 'CLASSES_START']), deadline: A.date(),
  status: A.en(['PENDING', 'SUBMITTED', 'VERIFIED', 'WAIVED', 'FAILED', 'EXPIRED'], false, 'PENDING'), autoGenerated: A.bool(false), resolvedBy: A.uint(), resolvedAt: A.dt(), resolutionNotes: A.text(), createdBy: A.uint(), offerId: A.uint(), verifierId: A.uint(),
  supportingDocumentIds: A.json('supportingDocumentIds'),
});
export const AdmissionInquiry = define('AdmissionInquiry', 'admission_inquiries', {
  id: A.id, reference: A.str(30, false), fullName: A.str(150, false), phone: A.str(30), email: A.str(190), applicantType: A.en(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'], false, 'DOMESTIC'), nationality: A.str(80),
  programInterestId: A.uint(), admissionSessionId: A.uint(), source: A.en(['WALK_IN', 'PHONE', 'EMAIL', 'EDUCATION_FAIR', 'SOCIAL_MEDIA', 'REFERRAL', 'AGENT', 'OTHER'], false, 'WALK_IN'), referredBy: A.str(150), notes: A.text(),
  status: A.en(['NEW', 'CONTACTED', 'FOLLOW_UP', 'CONVERTED', 'LOST'], false, 'NEW'), nextFollowUpAt: A.dt(), handledBy: A.uint(), convertedApplicationId: A.uint(), createdBy: A.uint(),
  leadSource: A.str(40), utmSource: A.str(120), utmMedium: A.str(120), utmCampaign: A.str(120), utmTerm: A.str(120), utmContent: A.str(120), referralPartnerId: A.uint(),
  consent: A.bool(false), leadStatus: A.str(40, false, 'NEW'), lostReason: A.str(120), applicantId: A.uint(), firstResponseAt: A.dt(), assignedTo: A.uint(),
});
export const AdmissionDuplicateFlag = define('AdmissionDuplicateFlag', 'admission_duplicate_flags', {
  id: A.id, applicationId: A.uint(false), matchedApplicationId: A.uint(), matchedUserId: A.uint(), matchType: A.en(['CNIC', 'B_FORM', 'PASSPORT', 'PHONE_DOB', 'EMAIL']), matchValueMasked: A.str(60),
  status: A.en(['OPEN', 'CLEARED', 'CONFIRMED_DUPLICATE'], false, 'OPEN'), resolvedBy: A.uint(), resolvedAt: A.dt(), resolutionNotes: A.text(),
});
export const AdmissionSettings = define('AdmissionSettings', 'admission_settings', {
  id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, defaultOfferValidityDays: A.uint(false, 7), passportMinimumValidityMonths: A.uint(false, 6), minorAgeYears: A.uint(false, 18),
  oneAcceptancePerApplicant: A.bool(true), allowSelfApproval: A.bool(false), equivalenceDeadlineDays: A.uint(false, 60), defaultDeadlineGraceDays: A.uint(false, 0),
  adminAdjustmentAuthorityPercent: pct('adminAdjustmentAuthorityPercent', false, 25), refundApprovalThreshold: money('refundApprovalThreshold', false, 0), conditionTemplates: A.json('conditionTemplates'), updatedBy: A.uint(),
  seatConfirmationFee: money('seatConfirmationFee', false, 0), seatConfirmationCurrency: A.cur(),
  enrollmentUndoWindowDays: A.uint(false, 7), sectionAllocationRule: A.en(['FILL_IN_ORDER', 'BALANCE'], false, 'FILL_IN_ORDER'),
});

/* ------------------------------------------------------------------ seats and waitlist */
export const AdmissionQuotaType = define('AdmissionQuotaType', 'admission_quota_types', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(120, false),
  priority: A.uint(false, 100),
  description: A.text(),
  isActive: A.bool(true),
  createdBy: A.uint(),
  updatedBy: A.uint(),
});
export const ProgramSeatQuota = define('ProgramSeatQuota', 'program_seat_quotas', {
  id: A.id, programAdmissionSessionId: A.uint(false), quotaCode: A.str(40, false), quotaTypeId: A.uint(false), name: A.str(120, false), seats: A.uint(false), applicantTypes: A.json('applicantTypes'), minimumPercentageOverride: pct('minimumPercentageOverride'),
  requiresVerification: A.bool(true), unusedSeatsPolicy: A.en(['RELEASE_TO_OPEN', 'LAPSE'], false, 'RELEASE_TO_OPEN'), releaseUnusedFrom: A.date(), releaseAfterRound: A.uint(),
});
export const AdmissionSeatAllocation = define('AdmissionSeatAllocation', 'admission_seat_allocations', {
  id: A.id, applicationId: A.uint(false), programAdmissionSessionId: A.uint(false), quotaCode: A.str(40, false, 'OPEN_MERIT'), status: A.en(['HELD', 'CONFIRMED', 'RELEASED'], false, 'HELD'), sourceOfferId: A.uint(),
  heldAt: A.dt(false), confirmedAt: A.dt(), releasedAt: A.dt(), releaseReason: A.en(['DECLINED', 'EXPIRED', 'WITHDRAWN', 'REJECTED', 'CANCELLED', 'REPLACED', 'OTHER', 'DEFERRED'], true),
});
export const AdmissionSeatEvent = define('AdmissionSeatEvent', 'admission_seat_events', {
  id: A.id, programAdmissionSessionId: A.uint(false), quotaCode: A.str(40, false), applicationId: A.uint(), allocationId: A.uint(), offerId: A.uint(),
  eventType: A.en(['OFFERED', 'CONFIRMED', 'RELEASED', 'PROMOTED', 'CONVERTED_TO_OPEN_MERIT', 'DEFERRED_OUT', 'DEFERRED_IN']), seatDelta: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 0 },
  quantity: A.uint(false, 1), eventKey: A.str(180, false), causedByEventId: A.uint(), actorId: A.uint(), metadata: A.json('metadata'), createdAt: A.dt(false),
}, { underscored: true, timestamps: false });
export const AdmissionWaitlistEntry = define('AdmissionWaitlistEntry', 'admission_waitlist_entries', {
  id: A.id, applicationId: A.uint(false), programAdmissionSessionId: A.uint(false), quotaCode: A.str(40, false, 'OPEN_MERIT'), rankPosition: A.uint(false), meritScore: A.dec('meritScore', 7, 3), status: A.en(['ACTIVE', 'PROMOTED', 'EXPIRED', 'REMOVED', 'SKIPPED'], false, 'ACTIVE'),
  addedBy: A.uint(), promotedOfferId: A.uint(), remarks: A.str(500), meritRunId: A.uint(), meritListEntryId: A.uint(),
});

/* ------------------------------------------------------------------ fees */
export const FeeHead = define('FeeHead', 'fee_heads', {
  id: A.id, code: A.str(40, false), name: A.str(150, false), category: A.en(['ADMISSION', 'REGISTRATION', 'TUITION', 'SECURITY', 'LIBRARY', 'LAB', 'EXAM', 'TRANSPORT', 'HOSTEL', 'UTILITIES', 'INSURANCE', 'TAX', 'OTHER']),
  refundClass: A.en(['NON_REFUNDABLE', 'REFUNDABLE_ON_CLEARANCE', 'SCHEDULE', 'PRO_RATA', 'FULL_BEFORE_CLASSES'], false, 'SCHEDULE'), isScholarshipEligible: A.bool(false), displayOrder: A.uint(false, 100), isActive: A.bool(true), version: A.uint(false, 0),
});
export const ExchangeRate = define('ExchangeRate', 'exchange_rates', { id: A.id, currency: A.cur(), rateToPkr: A.dec('rateToPkr', 14, 4, false), effectiveFrom: A.date(false), source: A.str(120), createdBy: A.uint() });
export const FeeStructure = define('FeeStructure', 'fee_structures', {
  id: A.id, code: A.str(60, false), name: A.str(180, false), programId: A.uint(false), admissionSessionId: A.uint(), academicYearId: A.uint(), semesterNumber: A.uint(), feeGroup: A.en(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'], false, 'DOMESTIC'),
  currency: A.cur(), effectiveFrom: A.date(false), effectiveUntil: A.date(), status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'), firstSemesterCreditHours: A.uint(),
  enrollmentPaymentRule: A.en(['NONE', 'FIRST_CHALLAN', 'PERCENT_OF_NET'], false, 'FIRST_CHALLAN'), enrollmentPaymentPercent: pct('enrollmentPaymentPercent'),
  lateFeePerDay: money('lateFeePerDay', false, 0), lateFeeCap: money('lateFeeCap'), graceDays: A.uint(false, 0), notes: A.text(), version: A.uint(false, 0), createdBy: A.uint(), updatedBy: A.uint(),
});
export const FeeStructureItem = define('FeeStructureItem', 'fee_structure_items', {
  id: A.id, feeStructureId: A.uint(false), feeHeadId: A.uint(false), basis: A.en(['FIXED', 'PER_CREDIT_HOUR', 'PER_COURSE', 'PERCENT_OF_TUITION'], false, 'FIXED'), amount: money('amount', false),
  semesterNumber: A.uint(), internationalAmount: money('internationalAmount'), version: A.uint(false, 0),
  appliesTo: A.en(['ADMISSION_STAGE', 'FIRST_SEMESTER', 'EVERY_SEMESTER', 'SUMMER_SEMESTER', 'ONE_TIME'], false, 'FIRST_SEMESTER'), isOptional: A.bool(false), displayOrder: A.uint(false, 100),
});
export const InstallmentPlan = define('InstallmentPlan', 'installment_plans', {
  id: A.id, code: A.str(40, false), name: A.str(150, false), installments: A.uint(false), schedule: A.json('schedule', false), anchor: A.en(['OFFER_ACCEPTANCE', 'CLASSES_START'], false, 'CLASSES_START'),
  appliesToCategories: A.json('appliesToCategories'), surchargePercent: pct('surchargePercent', false, 0), isActive: A.bool(true),
});
export const FeeSponsor = define('FeeSponsor', 'fee_sponsors', {
  id: A.id, code: A.str(40, false), name: A.str(180, false), sponsorType: A.en(['GOVERNMENT', 'HEC', 'NGO', 'CORPORATE', 'EMBASSY', 'INDIVIDUAL', 'UNIVERSITY_ENDOWMENT']), contactName: A.str(150), email: A.str(190), phone: A.str(30), isActive: A.bool(true),
});
export const FeeAssessment = define('FeeAssessment', 'admission_fee_assessments', {
  id: A.id, applicationId: A.uint(), studentUserId: A.uint(), semesterId: A.uint(), version: A.uint(false, 1), status: A.en(['DRAFT', 'ISSUED', 'SUPERSEDED', 'CANCELLED'], false, 'DRAFT'), feeStructureId: A.uint(false),
  feeGroup: A.en(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL']), currency: A.cur(), exchangeRate: A.dec('exchangeRate', 14, 4), creditHoursAssumed: A.uint(),
  grossAmount: money('grossAmount', false, 0), adjustmentTotal: money('adjustmentTotal', false, 0), sponsorShareTotal: money('sponsorShareTotal', false, 0), scholarshipTotal: money('scholarshipTotal', false, 0), netAmount: money('netAmount', false, 0), installmentPlanId: A.uint(), issuedBy: A.uint(), issuedAt: A.dt(), notes: A.text(),
});
export const FeeAssessmentLine = define('FeeAssessmentLine', 'admission_fee_assessment_lines', {
  id: A.id, assessmentId: A.uint(false), feeHeadId: A.uint(false), description: A.str(255, false), basis: A.en(['FIXED', 'PER_CREDIT_HOUR', 'PER_COURSE', 'PERCENT_OF_TUITION']),
  quantity: A.dec('quantity', 10, 2, false, 1), unitAmount: money('unitAmount', false), grossAmount: money('grossAmount', false), adjustmentAmount: money('adjustmentAmount', false, 0), netAmount: money('netAmount', false),
  refundClass: A.str(30, false), scholarshipEligible: A.bool(false), isOptional: A.bool(false),
});
export const FeeChallan = define('FeeChallan', 'fee_challans', {
  id: A.id, challanNumber: A.str(50, false), challanReference: A.str(60), openPeriodKey: A.str(120), applicationId: A.uint(), studentUserId: A.uint(), semesterId: A.uint(), assessmentId: A.uint(false), challanType: A.en(['APPLICATION_FEE', 'SEAT_CONFIRMATION', 'ENROLLMENT', 'INSTALLMENT', 'ADJUSTMENT', 'LATE_FEE', 'OTHER'], false, 'OTHER'), installmentNumber: A.uint(false, 1),
  currency: A.cur(), amountDue: money('amountDue', false), amountPaid: money('amountPaid', false, 0), lateFeeAccrued: money('lateFeeAccrued', false, 0), dueDate: A.date(false), validUntil: A.date(),
  status: A.en(['UNPAID', 'PARTIAL', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED', 'EXPIRED', 'PENDING_VERIFICATION', 'WAIVED', 'REFUNDED'], false, 'UNPAID'), issuedAt: A.dt(false), cancelledReason: A.str(500),
});
export const FeeChallanLine = define('FeeChallanLine', 'fee_challan_lines', { id: A.id, challanId: A.uint(false), assessmentLineId: A.uint(false), amount: money('amount', false) });
export const ApplicantFeeCredit = define('ApplicantFeeCredit', 'applicant_fee_credits', {
  id: A.id, applicationId: A.uint(false), studentUserId: A.uint(), currency: A.cur(), amount: money('amount', false), remainingAmount: money('remainingAmount', false),
  reason: A.en(['DEFERRAL', 'OVERPAYMENT', 'REFUND_TO_CREDIT', 'TRANSFER', 'ADJUSTMENT']), sourcePaymentId: A.uint(), status: A.en(['AVAILABLE', 'APPLIED', 'EXPIRED', 'CANCELLED'], false, 'AVAILABLE'), expiresAt: A.dt(), notes: A.str(500), createdBy: A.uint(),
});
export const FeePayment = define('FeePayment', 'fee_payments', {
  id: A.id, receiptNumber: A.str(50, false), challanId: A.uint(false), applicationId: A.uint(), studentUserId: A.uint(), amount: money('amount', false), currency: A.cur(), exchangeRate: A.dec('exchangeRate', 14, 4), amountPkr: money('amountPkr'),
  method: A.en(['BANK_DEPOSIT', 'BANK_TRANSFER', 'WIRE_TRANSFER', 'ONLINE_GATEWAY', 'CASH_COUNTER', 'CHEQUE', 'PAY_ORDER', 'DEMAND_DRAFT', 'SPONSOR_PAYMENT', 'CREDIT_ADJUSTMENT']), channel: A.en(['ONLINE', 'OFFLINE'], false, 'OFFLINE'),
  paymentChannel: A.str(30), reference: A.str(120), bankReference: A.str(120), bankName: A.str(120), instrumentNumber: A.str(60), instrumentDate: A.date(), paidAt: A.dt(), depositDate: A.date(), receivedBy: A.uint(), sponsorId: A.uint(), creditId: A.uint(),
  status: A.en(['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'BOUNCED', 'REVERSED'], false, 'PENDING_VERIFICATION'), verifiedBy: A.uint(), verifiedAt: A.dt(), rejectionReason: A.str(500), idempotencyKey: A.str(150), ledgerEntryId: A.uint(),
  gatewayTransactionId: A.str(150), reconciliationStatus: A.en(['PENDING', 'MATCHED', 'MISMATCHED'], false, 'PENDING'), reconciliationReference: A.str(150),
});
export const FeeFinePolicy = define('FeeFinePolicy', 'fee_fine_policies', {
  id: A.id, code: A.str(60, false), name: A.str(180, false), fineType: A.en(['FIXED', 'PERCENT'], false), frequency: A.en(['DAILY', 'WEEKLY', 'MONTHLY'], false),
  graceDays: A.uint(false, 0), rate: money('rate', false), maximumFine: money('maximumFine'), compounding: A.bool(false), admissionSessionId: A.uint(), programId: A.uint(),
  effectiveFrom: A.date(false), effectiveUntil: A.date(), isActive: A.bool(false), createdBy: A.uint(), updatedBy: A.uint(),
});
export const FeeFineLedger = define('FeeFineLedger', 'fee_fine_ledger', {
  id: A.id, challanId: A.uint(false), applicationId: A.uint(), studentUserId: A.uint(), policyId: A.uint(false), periodStart: A.date(false), periodEnd: A.date(false), accrualDate: A.date(),
  overdueUnits: A.uint(false), baseAmount: money('baseAmount', false), rate: money('rate', false), fineAmount: money('fineAmount', false), source: A.en(['SCHEDULED', 'ON_DEMAND', 'REVERSAL'], false), ledgerEntryId: A.uint(), createdBy: A.uint(),
});

/* ------------------------------------------------------------------ scholarships and adjustments */
export const ScholarshipScheme = define('ScholarshipScheme', 'scholarship_schemes', {
  id: A.id, code: A.str(50, false), name: A.str(180, false), description: A.text(),
  category: A.en(['MERIT', 'MERIT_BASED', 'ALUMNI', 'NEED_BASED', 'ORPHAN', 'HAFIZ_QURAN', 'KINSHIP', 'EMPLOYEE_WARD', 'ARMED_FORCES_WARD', 'SPORTS', 'DISABLED', 'GENDER_TARGETED', 'EXTERNAL', 'INTERNATIONAL', 'OTHER']),
  fundingSource: A.en(['UNIVERSITY', 'HEC', 'GOVERNMENT', 'DONOR', 'SPONSOR'], false, 'UNIVERSITY'), sponsorId: A.uint(), benefitType: A.en(['PERCENT', 'FIXED_AMOUNT', 'FULL'], false, 'PERCENT'), benefitValue: money('benefitValue'), maxBenefitValue: money('maxBenefitValue'), currency: A.cur(),
  appliesToCategories: A.json('appliesToCategories'), applicantTypes: A.json('applicantTypes'), degreeAwardLevels: A.json('degreeAwardLevels'), programIds: A.json('programIds'), eligibility: A.json('eligibility'),
  requiresApplication: A.bool(true), autoAward: A.bool(false), durationType: A.en(['ONE_TIME', 'FIRST_SEMESTER', 'STANDARD_DURATION', 'ACADEMIC_YEAR_RENEWABLE'], false, 'STANDARD_DURATION'), durationSemesters: A.uint(), continuation: A.json('continuation'),
  isStackable: A.bool(false), exclusivityGroup: A.str(40), maxCombinedPercent: pct('maxCombinedPercent', false, 100), seatsPerScope: A.uint(), seatScope: A.en(['NONE', 'PER_PROGRAMME', 'PER_SESSION', 'PER_PROGRAMME_SESSION'], false, 'NONE'),
  applicationStart: A.date(), applicationEnd: A.date(), approvalTiers: A.json('approvalTiers'), isPublic: A.bool(false), status: A.en(['DRAFT', 'ACTIVE', 'SUSPENDED', 'CLOSED'], false, 'DRAFT'), effectiveFrom: A.date(), effectiveUntil: A.date(), createdBy: A.uint(), updatedBy: A.uint(),
  versionNumber: A.uint(false, 1), parentSchemeId: A.uint(), typeCode: A.str(40), priority: A.uint(false, 100),
  totalBudget: money('totalBudget'), budgetUsed: money('budgetUsed', false, 0), awardsCap: A.uint(), awardsUsed: A.uint(false, 0),
  singleMeritPerStudent: A.bool(true), renewalRules: A.json('renewalRules'), forfeitureRules: A.json('forfeitureRules'),
});
export const ScholarshipMeritBand = define('ScholarshipMeritBand', 'scholarship_merit_bands', { id: A.id, schemeId: A.uint(false), qualificationLevel: A.str(40), minPercentage: pct('minPercentage', false), maxPercentage: pct('maxPercentage', false, 100), awardPercent: pct('awardPercent', false) });
export const ScholarshipApplication = define('ScholarshipApplication', 'scholarship_applications', {
  id: A.id, applicationId: A.uint(false), schemeId: A.uint(false), status: A.en(['APPLIED', 'UNDER_REVIEW', 'DOCUMENTS_REQUIRED', 'RECOMMENDED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'WAITLISTED'], false, 'APPLIED'),
  requestedPercent: pct('requestedPercent'), recommendedPercent: pct('recommendedPercent'), recommendedAmount: money('recommendedAmount'), approvedPercent: pct('approvedPercent'), approvedAmount: money('approvedAmount'),
  needAssessment: A.json('needAssessment'), rationale: A.text(), requiresEscalation: A.bool(false), recommendedBy: A.uint(), recommendedAt: A.dt(), approvedBy: A.uint(), approvedAt: A.dt(), decisionNotes: A.text(), createdBy: A.uint(),
  appealStatus: A.str(30), appealReason: A.text(), appealDocumentIds: A.json('appealDocumentIds'), appealDecisionNote: A.text(), appealedAt: A.dt(), appealDecidedAt: A.dt(), appealDecidedBy: A.uint(),
});
export const ScholarshipAward = define('ScholarshipAward', 'scholarship_awards', {
  id: A.id, scholarshipApplicationId: A.uint(), applicationId: A.uint(false), schemeId: A.uint(false), studentUserId: A.uint(), benefitType: A.en(['PERCENT', 'FIXED_AMOUNT', 'FULL']), benefitPercent: pct('benefitPercent'), benefitAmount: money('benefitAmount'), currency: A.cur(),
  appliesToCategories: A.json('appliesToCategories'), validFromSemesterNumber: A.uint(false, 1), durationSemesters: A.uint(), status: A.en(['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED', 'COMPLETED', 'DECLINED'], false, 'PENDING_ACCEPTANCE'),
  acceptedAt: A.dt(), awardLetterNumber: A.str(50), continuation: A.json('continuation'), fundingSource: A.str(20), sponsorId: A.uint(), revokedReason: A.str(500), revokedBy: A.uint(), createdBy: A.uint(),
  proposalKey: A.str(160), awardTermSemesterId: A.uint(), letterNumber: A.str(80), letterVersion: A.uint(false, 1),
});
export const FeeAdjustment = define('FeeAdjustment', 'fee_adjustments', {
  id: A.id, applicationId: A.uint(), studentUserId: A.uint(), semesterId: A.uint(), assessmentId: A.uint(), adjustmentType: A.en(['SCHOLARSHIP', 'DISCOUNT', 'WAIVER', 'SURCHARGE', 'LATE_FEE_WAIVER', 'PROCESSING_FEE_WAIVER', 'CORRECTION', 'CREDIT_TRANSFER_REBATE']),
  scholarshipAwardId: A.uint(), schemeId: A.uint(), feeHeadId: A.uint(), calc: A.en(['PERCENT', 'FIXED'], false, 'PERCENT'), value: A.dec('value', 12, 2, false), computedAmount: money('computedAmount'), reason: A.text(false),
  status: A.en(['REQUESTED', 'APPROVED', 'REJECTED', 'APPLIED', 'REVERSED', 'CANCELLED'], false, 'REQUESTED'), requestedBy: A.uint(), approvedBy: A.uint(), approvedAt: A.dt(), decisionNotes: A.text(), appliedAt: A.dt(), fundedBySponsorId: A.uint(), idempotencyKey: A.str(150), ledgerEntryId: A.uint(),
});

/* ------------------------------------------------------------------ refunds, deferrals, transfers, letters */
export const RefundPolicy = define('RefundPolicy', 'refund_policies', {
  id: A.id, code: A.str(50, false), name: A.str(180, false), appliesToAwardLevels: A.json('appliesToAwardLevels'), effectiveFrom: A.date(false), effectiveUntil: A.date(), status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
  tuitionSchedule: A.json('tuitionSchedule', false), nonRefundableCategories: A.json('nonRefundableCategories'), failedConditionTuitionPercent: pct('failedConditionTuitionPercent', false, 100), universityErrorRefundAll: A.bool(true),
  visaRefusalTuitionPercent: pct('visaRefusalTuitionPercent', false, 100), deferralRetainedCategories: A.json('deferralRetainedCategories'), claimWindowDays: A.uint(false, 365), notes: A.text(), createdBy: A.uint(),
});
export const AdmissionWithdrawal = define('AdmissionWithdrawal', 'admission_withdrawals', {
  id: A.id, applicationId: A.uint(false), enrollmentId: A.uint(), reasonType: A.en(['VOLUNTARY', 'FAILED_CONDITIONS', 'VISA_REFUSED', 'UNIVERSITY_ERROR', 'DISCIPLINARY', 'NON_PAYMENT', 'DEATH_OR_ILLNESS', 'DUPLICATE', 'OTHER']), reason: A.text(),
  requestedBy: A.uint(), requestedAt: A.dt(false), effectiveDate: A.date(false), status: A.en(['REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED'], false, 'REQUESTED'), decidedBy: A.uint(), decidedAt: A.dt(), decisionNotes: A.text(), refundRequestId: A.uint(),
});
export const RefundRequest = define('RefundRequest', 'refund_requests', {
  id: A.id, refundNumber: A.str(50, false), applicationId: A.uint(), studentUserId: A.uint(), semesterId: A.uint(), withdrawalId: A.uint(), deferralId: A.uint(), policyId: A.uint(false), currency: A.cur(), grossPaid: money('grossPaid', false), refundableAmount: money('refundableAmount', false), retainedAmount: money('retainedAmount', false),
  status: A.en(['CALCULATED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED'], false, 'CALCULATED'), payoutMethod: A.en(['BANK_TRANSFER', 'CHEQUE', 'CASH', 'CREDIT_TO_DEFERRAL'], true), payoutAccountTitle: A.str(180), payoutAccountNumber: A.str(80), payoutReference: A.str(120),
  reason: A.text(), ledgerEntryId: A.uint(), appliedAt: A.dt(), appliedBy: A.uint(),
  requestedBy: A.uint(), approvedBy: A.uint(), approvedAt: A.dt(), paidBy: A.uint(), paidAt: A.dt(), rejectionReason: A.str(500), calculation: A.json('calculation'),
});
export const RefundRequestLine = define('RefundRequestLine', 'refund_request_lines', { id: A.id, refundId: A.uint(false), feeHeadId: A.uint(), description: A.str(255, false), paidAmount: money('paidAmount', false), refundablePercent: pct('refundablePercent', false, 0), refundAmount: money('refundAmount', false, 0), retainedAmount: money('retainedAmount', false, 0), basis: A.str(200) });
export const AdmissionGatewayEvent = define('AdmissionGatewayEvent', 'admission_gateway_events', {
  id: A.id, applicationId: A.uint(), challanId: A.uint(), gatewayTransactionId: A.str(150, false), gatewayReference: A.str(150),
  challanNumber: A.str(50), status: A.en(['PENDING_CHALLAN', 'SUCCEEDED', 'FAILED', 'LATE_AFTER_EXPIRY'], false, 'PENDING_CHALLAN'),
  amount: money('amount', false), currency: A.cur(), payload: A.json('payload'), processedAt: A.dt(),
});
export const AdmissionDeferral = define('AdmissionDeferral', 'admission_deferrals', {
  id: A.id, applicationId: A.uint(false), fromSessionId: A.uint(false), toSessionId: A.uint(false), reason: A.text(false), status: A.en(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'EXPIRED'], false, 'REQUESTED'),
  retainedCreditId: A.uint(), requestedBy: A.uint(), decidedBy: A.uint(), decidedAt: A.dt(), decisionNotes: A.text(), newApplicationId: A.uint(), expiresAt: A.dt(), targetOfferId: A.uint(), reconfirmBy: A.dt(),
});
export const AdmissionCommitteeRubric = define('AdmissionCommitteeRubric', 'admission_committee_rubrics', {
  id: A.id, programAdmissionSessionId: A.uint(false), criteria: A.json('criteria', false), isHolisticReview: A.bool(true), createdBy: A.uint(), updatedBy: A.uint(),
});
export const AdmissionCommitteeReview = define('AdmissionCommitteeReview', 'admission_committee_reviews', {
  id: A.id, applicationId: A.uint(false), programAdmissionSessionId: A.uint(false), rubricId: A.uint(false),
  status: A.en(['IN_REVIEW', 'CONSOLIDATED', 'DECIDED'], false, 'IN_REVIEW'), consolidatedScore: A.dec('consolidatedScore', 6, 3),
  consolidatedAt: A.dt(), decision: A.en(['ACCEPT', 'REJECT', 'DEFER']), decisionNote: A.text(), decidedBy: A.uint(), decidedAt: A.dt(),
  supervisorEmployeeId: A.uint(), createdBy: A.uint(),
});
export const AdmissionCommitteeReviewer = define('AdmissionCommitteeReviewer', 'admission_committee_reviewers', {
  id: A.id, reviewId: A.uint(false), employeeId: A.uint(false), status: A.en(['ASSIGNED', 'CONFLICTED', 'SCORED'], false, 'ASSIGNED'),
  conflictNote: A.text(), scores: A.json('scores'), totalScore: A.dec('totalScore', 6, 3), comments: A.text(), scoredAt: A.dt(),
});
export const AdmissionRefereeInvitation = define('AdmissionRefereeInvitation', 'admission_referee_invitations', {
  id: A.id, reviewId: A.uint(false), refereeName: A.str(150, false), email: A.str(190, false), relationship: A.str(120),
  tokenHash: A.str(64, false), expiresAt: A.dt(false), submittedAt: A.dt(), letter: A.text(),
  status: A.en(['PENDING', 'SUBMITTED', 'EXPIRED'], false, 'PENDING'), createdBy: A.uint(),
});
export const AdmissionSupervisorProfile = define('AdmissionSupervisorProfile', 'admission_supervisor_profiles', {
  id: A.id, employeeId: A.uint(false), eligible: A.bool(false), maximumSupervisions: A.uint(false, 0), programIds: A.json('programIds'),
  updatedBy: A.uint(),
});
export const AdmissionScholarshipEntitlement = define('AdmissionScholarshipEntitlement', 'admission_scholarship_entitlements', {
  id: A.id, applicationId: A.uint(false), awardId: A.uint(false), schemeId: A.uint(false),
  benefitType: A.en(['PERCENT', 'FIXED_AMOUNT', 'FULL'], false), benefitPercent: pct('benefitPercent'), benefitAmount: money('benefitAmount'),
  currency: A.cur(), status: A.en(['ACTIVE', 'EXPIRED', 'CARRIED', 'REVOKED'], false, 'ACTIVE'), sisScholarshipRecordId: A.uint(), carriedAt: A.dt(), createdBy: A.uint(),
});
export const CreditTransferRequest = define('CreditTransferRequest', 'admission_credit_transfer_requests', {
  id: A.id, applicationId: A.uint(false), pathwayId: A.uint(), previousInstitution: A.str(180, false), previousProgram: A.str(180), previousCgpa: A.dec('previousCgpa', 3, 2), status: A.en(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'], false, 'SUBMITTED'),
  creditsClaimed: A.uint(false, 0), creditsApproved: A.uint(false, 0), decidedBy: A.uint(), decidedAt: A.dt(), notes: A.text(), createdBy: A.uint(),
  transcriptDocumentIds: A.json('transcriptDocumentIds'), evaluationStage: A.en(['PRELIMINARY', 'FULL'], false, 'PRELIMINARY'), evaluatedBy: A.uint(), evaluatedAt: A.dt(), approvedBy: A.uint(), approvedAt: A.dt(),
});
export const CreditTransferLine = define('CreditTransferLine', 'admission_credit_transfer_lines', {
  id: A.id, requestId: A.uint(false), externalCourseCode: A.str(40), externalCourseName: A.str(180, false), externalCredits: A.uint(false), externalGrade: A.str(10), mappedCourseId: A.uint(), approvedCredits: A.uint(false, 0), status: A.en(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'), remarks: A.str(500),
  externalCourseDescription: A.text(), completedAt: A.date(), mappingType: A.en(['ACADEMIC_COURSE', 'ELECTIVE_CREDIT', 'NOT_ACCEPTED'], false, 'ELECTIVE_CREDIT'), requirementType: A.en(['CORE', 'ELECTIVE', 'GENERAL_EDUCATION', 'OTHER']), electiveGroupId: A.uint(), proposedCredits: A.uint(), evaluationStage: A.en(['PRELIMINARY', 'FULL'], false, 'PRELIMINARY'), evaluatedBy: A.uint(),
  reevaluationRequestedBy: A.uint(), reevaluationRequestedAt: A.dt(), reevaluationReason: A.text(), reevaluationDecidedBy: A.uint(), reevaluationDecidedAt: A.dt(), reevaluationDecisionNote: A.text(),
});
export const AdmissionTransferCreditPolicy = define('AdmissionTransferCreditPolicy', 'admission_transfer_credit_policies', {
  id: A.id, programId: A.uint(false), maximumTransferPercent: A.dec('maximumTransferPercent', 5, 2, false, 100), minimumGrade: A.str(10, false, 'C'), maximumCourseAgeYears: A.uint(), createdBy: A.uint(), updatedBy: A.uint(),
});
export const AdmissionLetter = define('AdmissionLetter', 'admission_letters', {
  id: A.id, applicationId: A.uint(false), letterType: A.en(['OFFER', 'CONDITIONAL_OFFER', 'ADMISSION_CONFIRMATION', 'VISA_SUPPORT', 'SCHOLARSHIP_AWARD', 'FEE_ASSESSMENT', 'WAITLIST', 'REJECTION', 'WITHDRAWAL_ACKNOWLEDGEMENT', 'OFFER_CANCELLATION']),
  letterNumber: A.str(50, false), subject: A.str(255, false), bodyHtml: { type: DataTypes.TEXT('long'), allowNull: false }, data: A.json('data'), status: A.en(['ISSUED', 'REVOKED'], false, 'ISSUED'), issuedBy: A.uint(), issuedAt: A.dt(false),
  eventKey: A.str(180), offerId: A.uint(), meritListEntryId: A.uint(), version: { ...A.uint(false, 1), field: 'letter_version' },
});

/* ------------------------------------------------------------------ student id and admission records */
export const StudentIdFormat = define('StudentIdFormat', 'student_id_formats', {
  id: A.id, code: A.str(40, false), name: A.str(150, false), identifierType: A.en(['STUDENT_ID', 'ROLL_NUMBER', 'ID_CARD'], false, 'STUDENT_ID'), template: A.str(160, false), sequenceScope: A.en(['GLOBAL', 'YEAR', 'SESSION', 'PROGRAM_SESSION', 'PROGRAM_YEAR', 'BATCH', 'INTAKE_YEAR'], false, 'PROGRAM_SESSION'), sequenceStart: A.uint(false, 1),
  appliesToAwardLevels: A.json('appliesToAwardLevels'), effectiveFrom: A.date(false), effectiveUntil: A.date(), status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'), createdBy: A.uint(), versionNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1, field: 'version_number' }, supersedesFormatId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'supersedes_format_id' }, issuedCount: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'issued_count' }, resetPolicy: { type: DataTypes.ENUM('NEVER', 'YEARLY'), allowNull: false, defaultValue: 'NEVER', field: 'reset_policy' },
});
export const StudentIdSequence = define('StudentIdSequence', 'student_id_sequences', { id: A.id, formatId: A.uint(false), scopeKey: A.str(120, false), lastValue: A.uint(false, 0) });
export const StudentIdRegistry = define('StudentIdRegistry', 'student_id_registry', {
  id: A.id, studentNumber: A.str(60, false), identifierType: A.en(['STUDENT_ID', 'ROLL_NUMBER'], false, 'STUDENT_ID'), formatId: A.uint(), scopeKey: A.str(120), sequenceValue: A.uint(), userId: A.uint(), applicationId: A.uint(), programId: A.uint(), status: A.en(['ASSIGNED', 'VOID'], false, 'ASSIGNED'), voidReason: A.str(500), issuedBy: A.uint(), issuedAt: A.dt(false),
});
export const StudentAdmissionRecord = define('StudentAdmissionRecord', 'student_admission_records', {
  id: A.id, studentUserId: A.uint(false), applicationId: A.uint(false), enrollmentId: A.uint(), studentNumber: A.str(60, false), rollNumber: A.str(60), programId: A.uint(false), departmentId: A.uint(), degreeId: A.uint(), curriculumVersionId: A.uint(), cohortId: A.uint(),
  admissionSessionId: A.uint(false), entrySemesterId: A.uint(), entrySemesterNumber: A.uint(false, 1), applicantType: A.str(30, false), admissionCategory: A.str(40, false), quotaCode: A.str(40), feeAssessmentId: A.uint(),
  scholarshipAwardIds: A.json('scholarshipAwardIds'), sectionId: A.uint(), admissionDate: A.date(false), status: A.en(['ADMITTED', 'ACTIVE', 'WITHDRAWN', 'DEFERRED'], false, 'ADMITTED'),
});

/* ------------------------------------------------------------------ associations used by services and controllers */
AdmissionApplication.hasOne(InternationalApplicantDetails, { foreignKey: 'applicationId', as: 'international' });
AdmissionApplication.hasMany(AdmissionCondition, { foreignKey: 'applicationId', as: 'conditions' });
AdmissionApplication.hasMany(AdmissionDuplicateFlag, { foreignKey: 'applicationId', as: 'duplicateFlags' });
AdmissionApplication.hasMany(ScholarshipApplication, { foreignKey: 'applicationId', as: 'scholarshipApplications' });
AdmissionApplication.hasMany(FeeAssessment, { foreignKey: 'applicationId', as: 'feeAssessments' });
AdmissionApplication.hasMany(FeeChallan, { foreignKey: 'applicationId', as: 'feeChallans' });
AdmissionApplication.hasOne(AdmissionSeatAllocation, { foreignKey: 'applicationId', as: 'seatAllocation' });
AdmissionApplication.hasOne(AdmissionWaitlistEntry, { foreignKey: 'applicationId', as: 'waitlistEntry' });
ProgramAdmissionSession.hasMany(ProgramSeatQuota, { foreignKey: 'programAdmissionSessionId', as: 'quotas' });
ProgramSeatQuota.belongsTo(AdmissionQuotaType, { foreignKey: 'quotaTypeId', as: 'quotaType' });
AdmissionQuotaType.hasMany(ProgramSeatQuota, { foreignKey: 'quotaTypeId', as: 'programSeatQuotas' });
FeeStructure.hasMany(FeeStructureItem, { foreignKey: 'feeStructureId', as: 'items' });
FeeStructureItem.belongsTo(FeeHead, { foreignKey: 'feeHeadId', as: 'feeHead' });
FeeStructure.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
FeeAssessment.hasMany(FeeAssessmentLine, { foreignKey: 'assessmentId', as: 'lines' });
FeeAssessmentLine.belongsTo(FeeHead, { foreignKey: 'feeHeadId', as: 'feeHead' });
FeeChallan.hasMany(FeeChallanLine, { foreignKey: 'challanId', as: 'lines' });
FeeChallan.hasMany(FeePayment, { foreignKey: 'challanId', as: 'payments' });
FeeChallan.belongsTo(FeeAssessment, { foreignKey: 'assessmentId', as: 'assessment' });
ScholarshipScheme.hasMany(ScholarshipMeritBand, { foreignKey: 'schemeId', as: 'bands' });
ScholarshipApplication.belongsTo(ScholarshipScheme, { foreignKey: 'schemeId', as: 'scheme' });
ScholarshipAward.belongsTo(ScholarshipScheme, { foreignKey: 'schemeId', as: 'scheme' });
RefundRequest.hasMany(RefundRequestLine, { foreignKey: 'refundId', as: 'lines' });
CreditTransferRequest.hasMany(CreditTransferLine, { foreignKey: 'requestId', as: 'lines' });
CreditTransferLine.belongsTo(Course, { foreignKey: 'mappedCourseId', as: 'mappedCourse' });
AdmissionDeferral.belongsTo(AdmissionSession, { foreignKey: 'toSessionId', as: 'toSession' });
export { AdmissionApplication };
