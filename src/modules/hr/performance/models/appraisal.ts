import { A, define } from '../../people/models/define.js';

export const HrRatingScale = define('HrRatingScale', 'hr_rating_scales', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(120, false),
  levels: A.json('levels'),
});

export const HrAppraisalTemplate = define('HrAppraisalTemplate', 'hr_appraisal_templates', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(150, false),
  appliesToCategory: A.str(40),
  sections: A.json('sections'),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
});

export const HrAppraisalCycle = define('HrAppraisalCycle', 'hr_appraisal_cycles', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(150, false),
  periodStart: A.date(false),
  periodEnd: A.date(false),
  templateId: A.uint(false),
  ratingScaleId: A.uint(false),
  status: A.en(['DRAFT', 'OPEN', 'IN_REVIEW', 'CALIBRATION', 'CLOSED'], false, 'DRAFT'),
});

export const HrAppraisal = define('HrAppraisal', 'hr_appraisals', {
  id: A.id,
  version: A.uint(false, 0),
  cycleId: A.uint(false),
  employeeId: A.uint(false),
  reviewerEmployeeId: A.uint(),
  status: A.en([
    'NOT_STARTED',
    'SELF_REVIEW',
    'MANAGER_REVIEW',
    'COMMITTEE',
    'CALIBRATED',
    'FINAL',
    'ACKNOWLEDGED',
    'DISPUTED',
  ], false, 'NOT_STARTED'),
  selfScores: A.json('selfScores'),
  managerScores: A.json('managerScores'),
  finalScores: A.json('finalScores'),
  overallScore: A.dec('overallScore', 5, 2),
  ratingLabel: A.str(60),
  recommendation: A.en(['NONE', 'INCREMENT', 'PROMOTION', 'TENURE', 'IMPROVEMENT_PLAN', 'NO_ACTION'], false, 'NONE'),
  comments: A.json('comments'),
  acknowledgedAt: A.dt(),
});

export const HrCourseEvaluationImport = define('HrCourseEvaluationImport', 'hr_course_evaluation_imports', {
  id: A.id,
  fileName: A.str(255, false),
  rows: A.uint(false, 0),
  status: A.en(['COMPLETED', 'FAILED'], false, 'COMPLETED'),
  importedBy: A.uint(),
});

export const HrCourseEvaluationScore = define('HrCourseEvaluationScore', 'hr_course_evaluation_scores', {
  id: A.id,
  employeeId: A.uint(false),
  sectionInstructorId: A.uint(),
  semesterId: A.uint(),
  responseCount: A.uint(false, 0),
  meanScore: A.dec('meanScore', 4, 2, false),
  scaleMax: A.dec('scaleMax', 4, 2, false, 5.0),
  importId: A.uint(),
});

export const HrTenureReview = define('HrTenureReview', 'hr_tenure_reviews', {
  id: A.id,
  employeeId: A.uint(false),
  milestone: A.en(['MID_TERM', 'FINAL']),
  dueDate: A.date(false),
  status: A.en(['SCHEDULED', 'IN_REVIEW', 'DECIDED'], false, 'SCHEDULED'),
  decision: A.en(['PENDING', 'TENURED', 'EXTENDED', 'NOT_RENEWED'], false, 'PENDING'),
  committeeNotes: A.json('committeeNotes'),
  decidedBy: A.uint(),
  decidedAt: A.dt(),
});

export const HrPerformanceGoal = define('HrPerformanceGoal', 'hr_performance_goals', {
  id: A.id,
  employeeId: A.uint(false),
  title: A.str(200, false),
  category: A.str(80, false),
  target: A.text(),
  progress: A.uint(false, 0),
  status: A.en(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'], false, 'NOT_STARTED'),
  dueDate: A.date(false),
  createdBy: A.uint(),
});

export const HrDevelopmentPlan = define('HrDevelopmentPlan', 'hr_development_plans', {
  id: A.id,
  employeeId: A.uint(false),
  objective: A.str(200, false),
  activity: A.text(false),
  owner: A.str(80, false),
  targetDate: A.date(false),
  status: A.en(['PLANNED', 'IN_PROGRESS', 'COMPLETED'], false, 'PLANNED'),
  createdBy: A.uint(),
});

export const HrFeedback360 = define('HrFeedback360', 'hr_feedback_360', {
  id: A.id,
  employeeId: A.uint(false),
  reviewerEmployeeId: A.uint(),
  relationship: A.en(['MANAGER', 'PEER', 'DIRECT_REPORT', 'SELF']),
  strengths: A.text(false),
  improvement: A.text(false),
  visibility: A.en(['PRIVATE', 'REVIEWERS', 'HR'], false, 'HR'),
  createdBy: A.uint(),
});
