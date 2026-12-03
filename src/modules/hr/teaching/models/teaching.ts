import { A, define } from '../../people/models/define.js';

export const HrTeachingArea = define('HrTeachingArea', 'hr_teaching_areas', {
  id: A.id,
  employeeId: A.uint(false),
  area: A.str(150, false),
  level: A.en(['UNDERGRADUATE', 'GRADUATE', 'POSTGRADUATE'], false, 'UNDERGRADUATE'),
});

export const HrCourseCompetency = define('HrCourseCompetency', 'hr_course_competencies', {
  id: A.id,
  employeeId: A.uint(false),
  courseId: A.uint(false),
  status: A.en(['PROPOSED', 'APPROVED', 'REVOKED'], false, 'PROPOSED'),
  approvedBy: A.uint(),
  approvedAt: A.date(),
});

export const SectionInstructor = define('SectionInstructor', 'section_instructors', {
  id: A.id,
  sectionId: A.uint(false),
  employeeId: A.uint(false),
  role: A.en(['LEAD', 'CO_INSTRUCTOR', 'LAB_INSTRUCTOR', 'TEACHING_ASSISTANT'], false, 'LEAD'),
  isPrimary: A.bool(),
  creditShare: A.dec('creditShare', 5, 2, false, 3.0),
  contactHoursPerWeek: A.dec('contactHoursPerWeek', 4, 1),
  status: A.en(['PLANNED', 'CONFIRMED', 'REPLACED', 'CANCELLED'], false, 'PLANNED'),
  replacedById: A.uint(),
  startDate: A.date(false),
  endDate: A.date(),
  overrideReason: A.str(255),
  overrideBy: A.uint(),
  createdBy: A.uint(),
});

export const HrWorkloadRule = define('HrWorkloadRule', 'hr_workload_rules', {
  id: A.id,
  code: A.str(60, false),
  academicRank: A.str(60),
  employmentType: A.str(40),
  minCreditHours: A.dec('minCreditHours', 4, 2),
  maxCreditHours: A.dec('maxCreditHours', 4, 2),
  overloadThreshold: A.dec('overloadThreshold', 4, 2),
  supervisionCredit: A.json('supervisionCredit'),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
});

export const HrOverloadRequest = define('HrOverloadRequest', 'hr_overload_requests', {
  id: A.id,
  employeeId: A.uint(false),
  semesterId: A.uint(false),
  requestedCreditHours: A.dec('requestedCreditHours', 4, 2, false),
  reason: A.text(false),
  status: A.en(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'], false, 'REQUESTED'),
  decidedBy: A.uint(),
  decidedAt: A.date(),
});

export const ThesisSupervision = define('ThesisSupervision', 'thesis_supervisions', {
  id: A.id,
  employeeId: A.uint(false),
  supervisionRole: A.en(['SUPERVISOR', 'CO_SUPERVISOR'], false, 'SUPERVISOR'),
  level: A.en(['MS_MPHIL', 'PHD']),
  studentUserId: A.uint(),
  studentAdmissionRecordId: A.uint(),
  thesisTitle: A.str(255, false),
  startDate: A.date(false),
  endDate: A.date(),
  status: A.en(['ACTIVE', 'COMPLETED', 'WITHDRAWN', 'REASSIGNED'], false, 'ACTIVE'),
  creditHoursPerSemester: A.dec('creditHoursPerSemester', 4, 2, true, 1.5),
});

export const CohortAdvisor = define('CohortAdvisor', 'cohort_advisors', {
  id: A.id,
  cohortId: A.uint(false),
  employeeId: A.uint(false),
  startDate: A.date(false),
  endDate: A.date(),
  status: A.en(['ACTIVE', 'ENDED'], false, 'ACTIVE'),
  maxStudents: A.uint(),
});
