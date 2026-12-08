import { A, define } from '../../people/models/define.js';

export const HrAppointment = define('HrAppointment', 'hr_appointments', {
  id: A.id,
  employeeId: A.uint(false),
  positionId: A.uint(),
  designationId: A.uint(false),
  departmentId: A.uint(),
  academicUnitId: A.uint(),
  officeId: A.uint(),
  gradeId: A.uint(),
  employmentType: A.en(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
  startDate: A.date(false),
  endDate: A.date(),
  probationEndDate: A.date(),
  status: A.en(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'ENDED', 'CANCELLED'], false, 'DRAFT'),
  reportingManagerEmployeeId: A.uint(),
  workingPattern: A.en(['FULL_TIME', 'PART_TIME', 'HOURLY'], false, 'FULL_TIME'),
  weeklyHours: A.uint(),
  isPrimary: A.bool(true),
  createdBy: A.uint(),
  approvedBy: A.uint(),
  approvedAt: A.dt(),
  eligibilityResult: A.json('eligibilityResult'),
  overrideId: A.uint(),
});

export const HrContract = define('HrContract', 'hr_contracts', {
  id: A.id,
  appointmentId: A.uint(false),
  contractNumber: A.str(80, false),
  startDate: A.date(false),
  endDate: A.date(false),
  renewalOfContractId: A.uint(),
  status: A.en(['DRAFT', 'ACTIVE', 'EXPIRED', 'TERMINATED', 'RENEWED'], false, 'DRAFT'),
  contractType: A.en(['PERMANENT', 'FIXED_TERM', 'VISITING', 'PROBATION'], false, 'FIXED_TERM'),
  idempotencyKey: A.str(190),
  versionNumber: A.uint(false, 1),
  previousVersionId: A.uint(),
  terms: A.json('terms'),
  signedAt: A.dt(),
  letterId: A.uint(),
});

export const HrContractTemplate = define('HrContractTemplate', 'hr_contract_templates', {
  id: A.id,
  code: A.str(60, false),
  name: A.str(180, false),
  employmentType: A.en(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
  terms: A.json('terms'),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
  createdBy: A.uint(),
});

export const HrProbation = define('HrProbation', 'hr_probations', {
  id: A.id,
  appointmentId: A.uint(false),
  startDate: A.date(false),
  endDate: A.date(false),
  status: A.en(['RUNNING', 'CONFIRMED', 'EXTENDED', 'FAILED'], false, 'RUNNING'),
  extendedUntil: A.date(),
  decidedBy: A.uint(),
  decidedAt: A.dt(),
  notes: A.text(),
  recommendedBy: A.uint(), recommendation: A.text(), approvedBy: A.uint(), effectiveDate: A.date(),
});

export const HrRankHistory = define('HrRankHistory', 'hr_rank_history', {
  id: A.id,
  employeeId: A.uint(false),
  rank: A.str(60, false),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  promotionId: A.uint(),
  source: A.str(80, false, 'INITIAL'),
});

export const HrPromotion = define('HrPromotion', 'hr_promotions', {
  id: A.id,
  employeeId: A.uint(false),
  fromRank: A.str(60, false),
  toRank: A.str(60, false),
  status: A.en(['DRAFT', 'REQUESTED', 'ELIGIBILITY_FAILED', 'UNDER_REVIEW', 'RECOMMENDED', 'APPROVED', 'REJECTED', 'EFFECTIVE', 'CANCELLED'], false, 'DRAFT'),
  requestedBy: A.uint(),
  effectiveDate: A.date(false),
  eligibilityResult: A.json('eligibilityResult'),
  overrideId: A.uint(),
  committeeNotes: A.text(),
  decidedBy: A.uint(),
  decidedAt: A.dt(),
  fromDesignationId: A.uint(), toDesignationId: A.uint(), fromPayScale: A.str(80), toPayScale: A.str(80), reason: A.text(), approvalChain: A.json('approvalChain'), requestId: A.str(190), appliedAt: A.dt(),
});

export const HrTransfer = define('HrTransfer', 'hr_transfers', {
  id: A.id,
  employeeId: A.uint(false),
  fromDepartmentId: A.uint(),
  toDepartmentId: A.uint(),
  fromUnitId: A.uint(),
  toUnitId: A.uint(),
  fromOfficeId: A.uint(),
  toOfficeId: A.uint(),
  effectiveDate: A.date(false),
  status: A.en(['REQUESTED', 'APPROVED', 'EFFECTIVE', 'REJECTED'], false, 'REQUESTED'),
  reason: A.text(),
  approvedBy: A.uint(),
  toOrgUnitId: A.uint(), handoverPlan: A.text(), approvalChain: A.json('approvalChain'), requestId: A.str(190), appliedAt: A.dt(),
});

export const HrContractExpiryAlert = define('HrContractExpiryAlert', 'hr_contract_expiry_alerts', { id: A.id, contractId: A.uint(false), alertDate: A.date(false), status: A.en(['OPEN', 'ACKNOWLEDGED'], false, 'OPEN'), acknowledgedBy: A.uint(), acknowledgedAt: A.dt() });
export const HrEmploymentHistory = define('HrEmploymentHistory', 'hr_employment_history', { id: A.id, employeeId: A.uint(false), eventType: A.str(60, false), fromValue: A.json('fromValue'), toValue: A.json('toValue'), effectiveDate: A.date(false), actorUserId: A.uint(), requestId: A.str(190) });

export const HrRoleAssignment = define('HrRoleAssignment', 'hr_role_assignments', {
  id: A.id,
  employeeId: A.uint(false),
  roleType: A.en(['HEAD_OF_DEPARTMENT', 'DEAN', 'PROGRAMME_COORDINATOR', 'COMMITTEE_MEMBER', 'COMMITTEE_CHAIR', 'DIRECTOR', 'OTHER']),
  scopeType: A.en(['DEPARTMENT', 'ACADEMIC_UNIT', 'OFFICE', 'PROGRAMME', 'COMMITTEE']),
  scopeId: A.uint(),
  committeeCode: A.str(60),
  startDate: A.date(false),
  endDate: A.date(),
  workloadReliefCreditHours: A.dec('workloadReliefCreditHours', 5, 2),
  status: A.en(['ACTIVE', 'ENDED'], false, 'ACTIVE'),
});

export const HrLetter = define('HrLetter', 'hr_letters', {
  id: A.id,
  employeeId: A.uint(false),
  letterType: A.en(['APPOINTMENT', 'CONTRACT', 'CONFIRMATION', 'EXTENSION', 'PROMOTION', 'TRANSFER', 'EXPERIENCE', 'RELIEVING', 'OFFER', 'WARNING', 'OTHER']),
  letterNumber: A.str(80, false),
  subject: A.str(255, false),
  bodyHtml: A.text(false),
  data: A.json('data'),
  status: A.en(['ISSUED', 'REVOKED'], false, 'ISSUED'),
  issuedBy: A.uint(),
  issuedAt: A.dt(false),
});
