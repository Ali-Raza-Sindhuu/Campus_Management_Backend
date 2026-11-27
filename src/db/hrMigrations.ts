import type { QueryInterface } from 'sequelize';
import { up as hrFoundation, down as hrFoundationDown } from './migrations/100-hr-foundation.js';
import { up as hrPermissionsRoles, down as hrPermissionsRolesDown } from './migrations/101-hr-permissions-roles.js';
import { up as hrEmployeesCore, down as hrEmployeesCoreDown } from './migrations/102-hr-employees-core.js';
import { up as hrEmployeeDetails, down as hrEmployeeDetailsDown } from './migrations/103-hr-employee-details.js';
import { up as hrQualificationsEligibility, down as hrQualificationsEligibilityDown } from './migrations/104-hr-qualifications-eligibility.js';
import { up as hrAppointmentsContracts, down as hrAppointmentsContractsDown } from './migrations/105-hr-appointments-contracts.js';
import { up as hrRolesLetters, down as hrRolesLettersDown } from './migrations/106-hr-roles-letters.js';
import { up as hrRecruitment, down as hrRecruitmentDown } from './migrations/107-hr-recruitment.js';
import { up as hrTeachingAssignments, down as hrTeachingAssignmentsDown } from './migrations/108-hr-teaching-assignments.js';
import { up as hrWorkloadSupervision, down as hrWorkloadSupervisionDown } from './migrations/109-hr-workload-supervision.js';
import { up as hrLeave, down as hrLeaveDown } from './migrations/110-hr-leave.js';
import { up as hrAttendance, down as hrAttendanceDown } from './migrations/111-hr-attendance.js';
import { up as hrAppraisalTenure, down as hrAppraisalTenureDown } from './migrations/112-hr-appraisal-tenure.js';
import { up as hrPayrollConfig, down as hrPayrollConfigDown } from './migrations/113-hr-payroll-config.js';
import { up as hrPayrollRuns, down as hrPayrollRunsDown } from './migrations/114-hr-payroll-runs.js';
import { up as hrPayrollOutputs, down as hrPayrollOutputsDown } from './migrations/115-hr-payroll-outputs.js';
import { up as hrReports, down as hrReportsDown } from './migrations/116-hr-reports.js';
import { up as hrNotifications, down as hrNotificationsDown } from './migrations/117-hr-notifications.js';
import { up as hrPerformancePlanning, down as hrPerformancePlanningDown } from './migrations/118-hr-performance-planning.js';
import { up as hrContractTemplates, down as hrContractTemplatesDown } from './migrations/119-hr-contract-templates.js';
import { up as hrRequisitionWorkflow, down as hrRequisitionWorkflowDown } from './migrations/120-hr-requisition-workflow.js';
import { up as hrQaEnvironment, down as hrQaEnvironmentDown } from './migrations/126-hr-qa-environment.js';
import { up as hrApprovalCycles, down as hrApprovalCyclesDown } from './migrations/127-hr-approval-cycles.js';
import { up as hrRequisitionApprovalPermission, down as hrRequisitionApprovalPermissionDown } from './migrations/128-hr-requisition-approval-permission.js';
import { up as hrRecruitmentLifecycle, down as hrRecruitmentLifecycleDown } from './migrations/129-hr-recruitment-lifecycle.js';
import { up as hrRecruitmentOnboardingTemplate, down as hrRecruitmentOnboardingTemplateDown } from './migrations/130-hr-recruitment-onboarding-template.js';
import { up as hrRecruitmentOfferSeparation, down as hrRecruitmentOfferSeparationDown } from './migrations/131-hr-recruitment-offer-separation.js';
import { up as hrOnboardingCompletionRemarks, down as hrOnboardingCompletionRemarksDown } from './migrations/132-hr-onboarding-completion-remarks.js';
import { up as hrCandidateOnboardingEmployeeNullability, down as hrCandidateOnboardingEmployeeNullabilityDown } from './migrations/133-hr-candidate-onboarding-employee-nullability.js';
import { up as hrInterviewScoreUniquePanelist, down as hrInterviewScoreUniquePanelistDown } from './migrations/134-hr-interview-score-unique-panelist.js';
import { up as hrApprovalInboxNotifications, down as hrApprovalInboxNotificationsDown } from './migrations/135-hr-approval-inbox-notifications.js';
import { up as hrVacancyPublishing, down as hrVacancyPublishingDown } from './migrations/136-hr-vacancy-publishing.js';
import { up as hrIntegrityConstraints, down as hrIntegrityConstraintsDown } from './migrations/138-hr-integrity-constraints.js';

export const hrMigrations: Array<{ name: string; run: (queryInterface: QueryInterface) => Promise<void>; down?: (queryInterface: QueryInterface) => Promise<void> }> = [
  { name: '100-hr-foundation', run: hrFoundation, down: hrFoundationDown },
  { name: '101-hr-permissions-roles', run: hrPermissionsRoles, down: hrPermissionsRolesDown },
  { name: '102-hr-employees-core', run: hrEmployeesCore, down: hrEmployeesCoreDown },
  { name: '103-hr-employee-details', run: hrEmployeeDetails, down: hrEmployeeDetailsDown },
  { name: '104-hr-qualifications-eligibility', run: hrQualificationsEligibility, down: hrQualificationsEligibilityDown },
  { name: '105-hr-appointments-contracts', run: hrAppointmentsContracts, down: hrAppointmentsContractsDown },
  { name: '106-hr-roles-letters', run: hrRolesLetters, down: hrRolesLettersDown },
  { name: '107-hr-recruitment', run: hrRecruitment, down: hrRecruitmentDown },
  { name: '108-hr-teaching-assignments', run: hrTeachingAssignments, down: hrTeachingAssignmentsDown },
  { name: '109-hr-workload-supervision', run: hrWorkloadSupervision, down: hrWorkloadSupervisionDown },
  { name: '110-hr-leave', run: hrLeave, down: hrLeaveDown },
  { name: '111-hr-attendance', run: hrAttendance, down: hrAttendanceDown },
  { name: '112-hr-appraisal-tenure', run: hrAppraisalTenure, down: hrAppraisalTenureDown },
  { name: '113-hr-payroll-config', run: hrPayrollConfig, down: hrPayrollConfigDown },
  { name: '114-hr-payroll-runs', run: hrPayrollRuns, down: hrPayrollRunsDown },
  { name: '115-hr-payroll-outputs', run: hrPayrollOutputs, down: hrPayrollOutputsDown },
  { name: '116-hr-reports', run: hrReports, down: hrReportsDown },
  { name: '117-hr-notifications', run: hrNotifications, down: hrNotificationsDown },
  { name: '118-hr-performance-planning', run: hrPerformancePlanning, down: hrPerformancePlanningDown },
  { name: '119-hr-contract-templates', run: hrContractTemplates, down: hrContractTemplatesDown },
  { name: '120-hr-requisition-workflow', run: hrRequisitionWorkflow, down: hrRequisitionWorkflowDown },
  { name: '126-hr-qa-environment', run: hrQaEnvironment, down: hrQaEnvironmentDown },
  { name: '127-hr-approval-cycles', run: hrApprovalCycles, down: hrApprovalCyclesDown },
  { name: '128-hr-requisition-approval-permission', run: hrRequisitionApprovalPermission, down: hrRequisitionApprovalPermissionDown },
  { name: '129-hr-recruitment-lifecycle', run: hrRecruitmentLifecycle, down: hrRecruitmentLifecycleDown },
  { name: '130-hr-recruitment-onboarding-template', run: hrRecruitmentOnboardingTemplate, down: hrRecruitmentOnboardingTemplateDown },
  { name: '131-hr-recruitment-offer-separation', run: hrRecruitmentOfferSeparation, down: hrRecruitmentOfferSeparationDown },
  { name: '132-hr-onboarding-completion-remarks', run: hrOnboardingCompletionRemarks, down: hrOnboardingCompletionRemarksDown },
  { name: '133-hr-candidate-onboarding-employee-nullability', run: hrCandidateOnboardingEmployeeNullability, down: hrCandidateOnboardingEmployeeNullabilityDown },
  { name: '134-hr-interview-score-unique-panelist', run: hrInterviewScoreUniquePanelist, down: hrInterviewScoreUniquePanelistDown },
  { name: '135-hr-approval-inbox-notifications', run: hrApprovalInboxNotifications, down: hrApprovalInboxNotificationsDown },
  { name: '136-hr-vacancy-publishing', run: hrVacancyPublishing, down: hrVacancyPublishingDown },
  { name: '138-hr-integrity-constraints', run: hrIntegrityConstraints, down: hrIntegrityConstraintsDown },
];
