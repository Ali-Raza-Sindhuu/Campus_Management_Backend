import { A, define } from '../../people/models/define.js';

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
  status: A.en(['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED'], false, 'DRAFT'),
  staffingSnapshot: A.json('staffingSnapshot'),
  gradeId: A.uint(),
  academicRank: A.str(60),
  requiredQualification: A.text(),
  requiredExperience: A.text(),
  requiredSkills: A.text(),
  vacancyRequirements: A.text(),
  jobResponsibilities: A.text(),
  preferredJoiningDate: A.date(),
  applicationClosingDate: A.date(),
  remarks: A.text(),
  submittedAt: A.dt(),
  submittedBy: A.uint(),
  rejectionReason: A.text(),
  returnReason: A.text(),
  cancellationReason: A.text(),
  staffingWarnings: A.json('staffingWarnings'),
  currentApprovalStage: A.uint(),
  approvalCycle: A.uint(false, 1),
  approvalChainSnapshot: A.json('approvalChainSnapshot'),
  currentApproverUserId: A.uint(),
  approvalBlockReason: A.text(),
  approvedBy: A.uint(),
  approvedAt: A.dt(),
  closesOn: A.date(),
});

export const HrVacancy = define('HrVacancy', 'hr_vacancies', {
  id: A.id, requisitionId: A.uint(false), slug: A.str(180, false), publicTitle: A.str(255, false),
  description: A.text(false), responsibilities: A.text(), qualifications: A.text(), experience: A.text(), skills: A.text(),
  employmentType: A.str(60, false), gradeLabel: A.str(80), departmentLabel: A.str(180), facultyLabel: A.str(180),
  salaryInformation: A.text(), applicationInstructions: A.text(false), requiredDocuments: A.text(),
  openingDate: A.date(false), closingDate: A.date(false),
  status: A.en(['DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'UNPUBLISHED', 'EXPIRED'], false, 'DRAFT'),
  publishedAt: A.dt(), unpublishedAt: A.dt(), createdBy: A.uint(), updatedBy: A.uint(),
});
export const HrVacancyAttachment = define('HrVacancyAttachment', 'hr_vacancy_attachments', {
  id: A.id, vacancyId: A.uint(false), attachmentType: A.en(['BANNER', 'PUBLIC_DOCUMENT'], false, 'PUBLIC_DOCUMENT'),
  originalName: A.str(255, false), storagePath: A.str(500, false), mimeType: A.str(100, false), sizeBytes: A.uint(false, 0),
});
export const HrVacancyPublicationHistory = define('HrVacancyPublicationHistory', 'hr_vacancy_publication_history', {
  id: A.id, vacancyId: A.uint(false), fromStatus: A.str(40), toStatus: A.str(40, false), actorId: A.uint(), remarks: A.text(), metadata: A.json('metadata'),
});

export const HrRequisitionApprovalChain = define('HrRequisitionApprovalChain', 'hr_requisition_approval_chains', {
  id: A.id,
  scopeType: A.en(['UNIVERSITY', 'DEPARTMENT', 'ACADEMIC_UNIT', 'DESIGNATION'], false, 'UNIVERSITY'),
  scopeId: A.uint(),
  stageNo: A.uint(false, 1),
  roleName: A.str(60, false),
  isActive: A.bool(true),
});

export const HrRequisitionApprovalDecision = define('HrRequisitionApprovalDecision', 'hr_requisition_approval_decisions', {
  id: A.id,
  requisitionId: A.uint(false),
  approvalCycle: A.uint(false, 1),
  stageNo: A.uint(false, 1),
  roleName: A.str(60, false),
  approverId: A.uint(),
  decision: A.en(['APPROVED', 'REJECTED', 'RETURNED'], false),
  remarks: A.text(),
  decidedAt: A.dt(false),
});

export const HrCandidate = define('HrCandidate', 'hr_candidates', {
  id: A.id,
  requisitionId: A.uint(false),
  applicationNumber: A.str(60, false),
  applicationTokenHash: A.str(64),
  privacyConsentAt: A.dt(),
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
    'ELIGIBLE',
    'SHORTLISTED',
    'INTERVIEWING',
    'SELECTED',
    'RESERVED',
    'OFFERED',
    'OFFER_ACCEPTED',
    'OFFER_DECLINED',
    'REJECTED',
    'WITHDRAWN',
    'ONBOARDING',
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
  verificationStatus: A.en(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
  verificationRemarks: A.text(),
  verifiedBy: A.uint(),
  verifiedAt: A.dt(),
});

export const HrInterviewRound = define('HrInterviewRound', 'hr_interview_rounds', {
  id: A.id,
  candidateId: A.uint(false),
  roundNo: A.uint(false, 1),
  roundType: A.en(['INTERVIEW', 'RESEARCH_SEMINAR', 'TEACHING_DEMONSTRATION'], false, 'INTERVIEW'),
  scheduledAt: A.dt(false),
  mode: A.en(['IN_PERSON', 'ONLINE', 'HYBRID'], false, 'IN_PERSON'),
  location: A.str(255),
  meetingUrl: A.str(1000),
  status: A.en(['SCHEDULED', 'COMPLETED', 'CANCELLED'], false, 'SCHEDULED'),
  cancellationReason: A.text(),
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

export const HrInterviewRoundEvent = define('HrInterviewRoundEvent', 'hr_interview_round_events', {
  id: A.id,
  roundId: A.uint(false),
  eventType: A.en(['SCHEDULED', 'RESCHEDULED', 'CANCELLED', 'COMPLETED'], false),
  previousScheduledAt: A.dt(),
  scheduledAt: A.dt(),
  remarks: A.text(),
  actorId: A.uint(),
}, { updatedAt: false });

export const HrCandidateStageHistory = define('HrCandidateStageHistory', 'hr_candidate_stage_history', {
  id: A.id,
  candidateId: A.uint(false),
  fromStatus: A.en([
    'APPLIED', 'SCREENED_OUT', 'ELIGIBLE', 'SHORTLISTED', 'INTERVIEWING', 'SELECTED', 'RESERVED',
    'OFFERED', 'OFFER_ACCEPTED', 'OFFER_DECLINED', 'REJECTED', 'WITHDRAWN', 'ONBOARDING', 'HIRED',
  ], true),
  toStatus: A.en([
    'APPLIED', 'SCREENED_OUT', 'ELIGIBLE', 'SHORTLISTED', 'INTERVIEWING', 'SELECTED', 'RESERVED',
    'OFFERED', 'OFFER_ACCEPTED', 'OFFER_DECLINED', 'REJECTED', 'WITHDRAWN', 'ONBOARDING', 'HIRED',
  ], false),
  actorId: A.uint(),
  reason: A.text(),
}, { updatedAt: false });

export const HrCandidateSelectionDecision = define('HrCandidateSelectionDecision', 'hr_candidate_selection_decisions', {
  id: A.id,
  candidateId: A.uint(false),
  decision: A.en(['SELECTED', 'RESERVED', 'REJECTED'], false),
  boardMembers: A.json('boardMembers', false),
  rationale: A.text(false),
  decidedBy: A.uint(),
  decidedAt: A.dt(false),
}, { updatedAt: false });

export const HrCandidateNotification = define('HrCandidateNotification', 'hr_candidate_notifications', {
  id: A.id,
  candidateId: A.uint(false),
  eventType: A.str(60, false),
  recipientEmail: A.str(150, false),
  subject: A.str(255, false),
  message: A.text(false),
  deliveryStatus: A.en(['QUEUED', 'SENT', 'FAILED', 'SKIPPED'], false, 'QUEUED'),
  sentAt: A.dt(),
}, { updatedAt: false });

export const HrOffer = define('HrOffer', 'hr_offers', {
  id: A.id,
  candidateId: A.uint(false),
  designationId: A.uint(false),
  gradeId: A.uint(),
  startDate: A.date(false),
  expiresOn: A.date(false),
  proposedSalary: A.dec('proposedSalary', 14, 2),
  status: A.en(['DRAFT', 'APPROVED', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'], false, 'DRAFT'),
  letterId: A.uint(),
  approvalRemarks: A.text(),
  approvedBy: A.uint(),
  approvedAt: A.dt(),
  offerTokenHash: A.str(64),
  issuedAt: A.dt(),
  decisionAt: A.dt(),
  decisionRemarks: A.text(),
  onboardingTemplateId: A.uint(),
  createdBy: A.uint(),
});

export const HrOnboardingTemplate = define('HrOnboardingTemplate', 'hr_onboarding_templates', {
  id: A.id,
  code: A.str(60, false),
  name: A.str(150, false),
  items: A.json('items'),
});

export const HrOnboardingTask = define('HrOnboardingTask', 'hr_onboarding_tasks', {
  id: A.id,
  employeeId: A.uint(),
  candidateId: A.uint(),
  isRequired: A.bool(true),
  completionRemarks: A.text(),
  task: A.str(255, false),
  ownerRole: A.str(60, false),
  dueDate: A.date(),
  status: A.en(['PENDING', 'DONE', 'WAIVED'], false, 'PENDING'),
  completedBy: A.uint(),
  completedAt: A.dt(),
});
