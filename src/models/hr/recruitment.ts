import { A, define } from './define.js';

export const HrStaffingNorm = define('HrStaffingNorm', 'hr_staffing_norms', {
  id: A.id,
  scopeType: A.en(['UNIVERSITY', 'DEPARTMENT', 'PROGRAMME']),
  scopeId: A.uint(),
  normType: A.en(['STUDENT_FACULTY_RATIO', 'PHD_SHARE_MIN', 'VISITING_SHARE_MAX']),
  value: A.dec('value', 5, 2),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
});

export const HrRequisition = define('HrRequisition', 'hr_requisitions', {
  id: A.id,
  requisitionNumber: A.str(80, false),
  designationId: A.uint(false),
  positionId: A.uint(),
  departmentId: A.uint(),
  academicUnitId: A.uint(),
  officeId: A.uint(),
  requestedPositions: A.uint(false, 1),
  employmentType: A.en(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
  justification: A.text(false),
  requiredRank: A.str(60),
  disciplineGroup: A.str(60),
  requestedBy: A.uint(),
  status: A.en(['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED'], false, 'DRAFT'),
  staffingSnapshot: A.json('staffingSnapshot'),
  approvedBy: A.uint(),
  approvedAt: A.dt(),
  closesOn: A.date(),
});

export const HrCandidate = define('HrCandidate', 'hr_candidates', {
  id: A.id,
  requisitionId: A.uint(false),
  firstName: A.str(80, false),
  lastName: A.str(80, false),
  cnic: A.str(13),
  email: A.str(150, false),
  phone: A.str(40),
  nationality: A.str(2, false, 'PK'),
  source: A.str(80),
  status: A.en([
    'APPLIED',
    'SCREENED_OUT',
    'SHORTLISTED',
    'INTERVIEWING',
    'SELECTED',
    'OFFERED',
    'OFFER_ACCEPTED',
    'OFFER_DECLINED',
    'REJECTED',
    'WITHDRAWN',
    'HIRED',
  ], false, 'APPLIED'),
  profile: A.json('profile'),
  eligibilityResult: A.json('eligibilityResult'),
  hiredEmployeeId: A.uint(),
});

export const HrCandidateDocument = define('HrCandidateDocument', 'hr_candidate_documents', {
  id: A.id,
  candidateId: A.uint(false),
  documentType: A.str(60, false),
  filePath: A.str(255, false),
  originalName: A.str(255, false),
  mimeType: A.str(100, false),
  sizeBytes: A.uint(false, 0),
});

export const HrInterviewRound = define('HrInterviewRound', 'hr_interview_rounds', {
  id: A.id,
  candidateId: A.uint(false),
  roundNo: A.uint(false, 1),
  scheduledAt: A.dt(false),
  mode: A.en(['IN_PERSON', 'ONLINE', 'HYBRID'], false, 'IN_PERSON'),
  status: A.en(['SCHEDULED', 'COMPLETED', 'CANCELLED'], false, 'SCHEDULED'),
});

export const HrInterviewPanelist = define('HrInterviewPanelist', 'hr_interview_panelists', {
  id: A.id,
  roundId: A.uint(false),
  employeeId: A.uint(false),
});

export const HrInterviewScore = define('HrInterviewScore', 'hr_interview_scores', {
  id: A.id,
  roundId: A.uint(false),
  panelistEmployeeId: A.uint(false),
  criteria: A.json('criteria'),
  totalScore: A.dec('totalScore', 5, 2),
  recommendation: A.en(['STRONG_HIRE', 'HIRE', 'RESERVE', 'REJECT']),
  notes: A.text(),
});

export const HrOffer = define('HrOffer', 'hr_offers', {
  id: A.id,
  candidateId: A.uint(false),
  designationId: A.uint(false),
  gradeId: A.uint(),
  startDate: A.date(false),
  expiresOn: A.date(false),
  proposedSalary: A.dec('proposedSalary', 14, 2),
  status: A.en(['DRAFT', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'], false, 'DRAFT'),
  letterId: A.uint(),
});

export const HrOnboardingTemplate = define('HrOnboardingTemplate', 'hr_onboarding_templates', {
  id: A.id,
  code: A.str(60, false),
  name: A.str(150, false),
  items: A.json('items'),
});

export const HrOnboardingTask = define('HrOnboardingTask', 'hr_onboarding_tasks', {
  id: A.id,
  employeeId: A.uint(false),
  task: A.str(255, false),
  ownerRole: A.str(60, false),
  dueDate: A.date(),
  status: A.en(['PENDING', 'DONE', 'WAIVED'], false, 'PENDING'),
  completedBy: A.uint(),
  completedAt: A.dt(),
});
