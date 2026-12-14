# Backend Module Refactor Plan — M1

## Scope and conventions

- Planning only: no files were moved, deleted, or edited other than creating this plan.
- Inventory: 423 TypeScript files under `src/` and 14 top-level test files.
- The table groups files that share one proposed destination directory. Each listed file keeps its basename unless an explicit destination is shown.
- `src/db/migrations/*.ts` denotes all 145 current migration files, each staying at its exact current path. Do not rename, renumber, reorder, or move them.
- Feature folders will use `controllers/`, `services/`, `routes/`, `models/`, `validators/`, and `tests/` as applicable. No validator extraction is proposed; validators currently embedded in other files remain there under the move-only constraint.

## Proposed top-level layout

```text
src/
  app.ts                         # application composition root
  server.ts                      # process entry point
  db/                            # database infrastructure; migrations remain here
  modules/
    academic/
      structure/
      curriculum/
      calendar/
      teaching/
      registration/
      assessment/
      catalog/
      dashboard/
      index.ts                   # public exports and route registration
      README.md
    admissions/
    examination/
    auth/
    hr/
    finance/
    operations/
    library/
    content/
  shared/
    auth/
    audit/
    config/
    errors/
    lib/
    middleware/
    models/
    notifications/
    permissions/
    students/
    utils/
    index.ts                     # shared public API
```

Each listed module will receive its own `index.ts` and `README.md`. Academic's existing route aggregator is the proposed starting point for `academic/index.ts`; HR's route aggregator is the proposed starting point for `hr/index.ts`. The other module indexes are new route/API facades to be added in later batches.

## Current path → proposed path

| Current path(s) | Proposed path |
|---|---|
| `src/app.ts`; `src/server.ts` | Keep at `src/` as application composition and process entry points |
| `src/db/connection.ts`; `src/db/connectionErrors.ts`; `src/db/developmentDatabaseSetup.ts`; `src/db/hrConnection.ts`; `src/db/hrMigrationHelpers.ts`; `src/db/hrMigrations.ts`; `src/db/inspectCandidateEligibility.ts`; `src/db/inspectPersistentRecruitment.ts`; `src/db/inspectRecruitmentStaffing.ts`; `src/db/inspectRecruitmentStatus.ts`; `src/db/migrate.ts`; `src/db/migrationHelpers.ts`; `src/db/migrationStatus.ts`; `src/db/runMigrations.ts`; `src/db/seedAdmin.ts`; `src/db/startDevelopment.ts`; `src/db/updateAdmin.ts` | Keep at their current `src/db/` paths |
| `src/db/migrations/*.ts` — all 145 migration files | Keep every file at its exact current `src/db/migrations/` path |
| `src/db/jsonAttribute.ts` | `src/shared/utils/jsonAttribute.ts` |
| `src/constants/admissionReference.ts`; `src/constants/hecReference.ts` | `src/db/reference/` (migration-only reference data; migration files stay put) |
| `src/constants/accessControl.ts`; `src/constants/hrPermissions.ts` | `src/shared/permissions/` |
| `src/constants/curriculumLifecycle.ts` | `src/modules/academic/curriculum/constants/` |
| `src/config/env.ts` | `src/shared/config/env.ts` |
| `src/lib/apiHelpers.ts`; `src/lib/concurrency.ts`; `src/lib/errors.ts`; `src/lib/listQuery.ts`; `src/lib/logger.ts` | `src/shared/lib/` |
| `src/lib/authSessionCookieOptions.ts`; `src/lib/passwordPolicy.ts` | `src/shared/auth/` |
| `src/lib/hrHttp.ts` | `src/modules/hr/access/services/` |
| `src/lib/publicAdmissionApplyTarget.ts` | `src/modules/academic/catalog/services/` |
| `src/middlewares/auth.ts`; `src/middlewares/enforcePasswordChange.ts`; `src/middlewares/hrPermissions.ts`; `src/middlewares/idempotency.ts` | `src/shared/middleware/` |

### Academic — structure

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicController.ts`; `src/controllers/academicModuleController.ts`; `src/controllers/academicOutcomeMappingController.ts`; `src/controllers/academicStructureController.ts`; `src/controllers/academicStructureWorkflowController.ts`; `src/controllers/courseCatalogController.ts`; `src/controllers/courseController.ts`; `src/controllers/degreeLevelController.ts`; `src/controllers/programController.ts`; `src/controllers/programmeRequirementController.ts` | `src/modules/academic/structure/controllers/` |
| `src/models/academicStructure.ts` | `src/modules/academic/structure/models/` |
| `src/services/academicDegreeLevel.ts`; `src/services/academicOutcomeMappingService.ts`; `src/services/academicStructureWorkflowService.ts`; `src/services/courseService.ts`; `src/services/hecCompliance.ts`; `src/services/programmeRequirements.ts`; `src/services/programMinimumCgpa.ts` | `src/modules/academic/structure/services/` |

### Academic — curriculum

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/courseOutlineController.ts`; `src/controllers/curriculumController.ts`; `src/controllers/curriculumControllerV2.ts`; `src/controllers/prerequisiteController.ts` | `src/modules/academic/curriculum/controllers/` |
| `src/services/courseOutline.ts`; `src/services/curriculumService.ts`; `src/services/prerequisiteService.ts` | `src/modules/academic/curriculum/services/` |

### Academic — calendar

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicCalendarController.ts`; `src/controllers/academicCalendarSupportController.ts`; `src/controllers/academicYearController.ts`; `src/controllers/termController.ts` | `src/modules/academic/calendar/controllers/` |
| `src/services/academicCalendarService.ts`; `src/services/academicCalendarSupportService.ts`; `src/services/academicYearService.ts`; `src/services/termService.ts` | `src/modules/academic/calendar/services/` |

### Academic — teaching

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicSchedulingController.ts`; `src/controllers/courseOfferingController.ts`; `src/controllers/offeringController.ts`; `src/controllers/sectionController.ts`; `src/controllers/teacherController.ts` | `src/modules/academic/teaching/controllers/` |
| `src/models/academicScheduling.ts` | `src/modules/academic/teaching/models/` |
| `src/routes/teacherRoutes.ts` | `src/modules/academic/teaching/routes/` |
| `src/services/academic/timetablePolicy.ts`; `src/services/offeringService.ts`; `src/services/sectionService.ts` | `src/modules/academic/teaching/services/` |

### Academic — registration

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/addDropAdvisorController.ts`; `src/controllers/addDropAdvisorControllerV2.ts`; `src/controllers/batchController.ts`; `src/controllers/courseRegistrationController.ts`; `src/controllers/registrationWindowController.ts` | `src/modules/academic/registration/controllers/` |
| `src/models/studentRegistration.ts` | `src/modules/academic/registration/models/` |
| `src/routes/courseRegistrationRoutes.ts` | `src/modules/academic/registration/routes/` |
| `src/services/addDropAdvisorService.ts`; `src/services/addDropAdvisorServiceV2.ts`; `src/services/batchService.ts`; `src/services/courseRegistration/completionEngine.ts`; `src/services/courseRegistration/eligibilityService.ts`; `src/services/courseRegistration/overloadEngine.ts`; `src/services/courseRegistration/prerequisiteEngine.ts`; `src/services/courseRegistration/progressionEngine.ts`; `src/services/courseRegistration/registrationService.ts`; `src/services/registrationWindowService.ts` | `src/modules/academic/registration/services/` |

### Academic — assessment

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicAssessmentResultController.ts`; `src/controllers/attendanceAssessmentController.ts`; `src/controllers/gradingAssignmentController.ts`; `src/controllers/gradingPolicyController.ts`; `src/controllers/gradingSchemeController.ts` | `src/modules/academic/assessment/controllers/` |
| `src/routes/academicAssessmentResultRoutes.ts`; `src/routes/attendanceAssessmentRoutes.ts` | `src/modules/academic/assessment/routes/` |
| `src/services/academicAssessmentResultService.ts`; `src/services/assessmentMarksCsv.ts`; `src/services/attendanceAssessmentService.ts`; `src/services/gradingSchemeService.ts` | `src/modules/academic/assessment/services/` |

### Academic — catalog

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicPublishingController.ts`; `src/controllers/catalogPageController.ts` | `src/modules/academic/catalog/controllers/` |
| `src/routes/academicPublishingRoutes.ts` | `src/modules/academic/catalog/routes/` |
| `src/services/academicPublishingService.ts`; `src/services/catalogPageService.ts` | `src/modules/academic/catalog/services/` |

### Academic — dashboard and module route registration

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/academicDashboardController.ts`; `src/routes/academicDashboardRoutes.ts`; `src/services/academicDashboardService.ts` | `src/modules/academic/dashboard/{controllers,routes,services}/` respectively |
| `src/routes/academicRoutes.ts` | `src/modules/academic/index.ts` (module API and route registration; preserve its current router export) |

### Admissions

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/admissionController.ts`; `src/controllers/directAdmissionController.ts` | `src/modules/admissions/applications/controllers/` |
| `src/models/admissionWorkflow.ts` | `src/modules/admissions/applications/models/` |
| `src/routes/admissionConfigRoutes.ts`; `src/routes/admissionManagementRoutes.ts`; `src/routes/admissionRoutes.ts`; `src/routes/admissionWorkflowRoutes.ts` | `src/modules/admissions/applications/routes/` |
| `src/services/admission/admissionContext.ts`; `src/services/admission/admissionRules.ts`; `src/services/admission/conditionService.ts`; `src/services/admission/duplicateService.ts`; `src/services/admission/flowService.ts`; `src/services/admission/gateService.ts`; `src/services/admission/letterService.ts`; `src/services/admission/seatService.ts` | `src/modules/admissions/applications/services/` |
| `src/models/admissionManagement.ts`; `src/routes/studentSISRoutes.ts` | `src/modules/admissions/student-records/{models,routes}/` respectively |
| `src/services/admission/activationSummary.ts`; `src/services/admission/academicHandoverService.ts`; `src/services/admissionReadiness.ts` | `src/modules/admissions/student-records/services/` |
| `src/controllers/admissionAdvertisementController.ts`; `src/routes/admissionAdvertisementRoutes.ts`; `src/services/admissionAdvertisementService.ts` | `src/modules/admissions/catalog/{controllers,routes,services}/` respectively |
| `src/routes/admissionFineRoutes.ts`; `src/services/admission/feeEngine.ts`; `src/services/admission/feeService.ts`; `src/services/admission/lateFeeService.ts`; `src/services/admission/money.ts` | `src/modules/admissions/fees/{routes,services}/` (route under `routes/`; services under `services/`) |
| `src/services/admission/refundEngine.ts`; `src/services/admission/refundService.ts` | `src/modules/admissions/refunds/services/` |
| `src/services/admission/scholarshipEngine.ts`; `src/services/admission/scholarshipService.ts` | `src/modules/admissions/scholarships/services/` |
| `src/services/admission/studentIdService.ts`; `src/services/admission/studentIdTemplate.ts` | `src/modules/admissions/student-identity/services/` |
| `src/services/admissionEmailService.ts`; `src/services/admissionNotifications.ts` | `src/modules/admissions/notifications/services/` |
| `src/controllers/adminController.ts`; `src/routes/adminRoutes.ts` | `src/modules/admissions/admin/{controllers,routes}/` respectively; database-testing handlers remain shared |

### Examination

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/examinationResultsController.ts`; `src/routes/examinationResultsRoutes.ts`; `src/services/examinationResultsService.ts` | `src/modules/examination/results/{controllers,routes,services}/` respectively |
| `src/controllers/convocationController.ts`; `src/models/convocation.ts`; `src/routes/convocationRoutes.ts`; `src/services/convocationService.ts` | `src/modules/examination/convocation/{controllers,models,routes,services}/` respectively |
| `src/controllers/studentAcademicController.ts`; `src/models/studentAcademic.ts`; `src/routes/studentAcademicRoutes.ts`; `src/services/studentTranscriptPdfService.ts` | `src/modules/examination/records/{controllers,models,routes,services}/` respectively |

### HR

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/hr/employeeController.ts`; `src/controllers/hr/foundationController.ts`; `src/controllers/hr/qualificationsController.ts`; `src/models/hr/define.ts`; `src/models/hr/employee.ts`; `src/models/hr/foundation.ts`; `src/models/hr/qualifications.ts`; `src/routes/hr/employeeRoutes.ts`; `src/routes/hr/foundationRoutes.ts`; `src/routes/hr/qualificationsRoutes.ts` | `src/modules/hr/people/{controllers,models,routes}/` (each file remains in its matching component folder) |
| `src/controllers/hr/appointmentController.ts`; `src/models/hr/appointments.ts`; `src/routes/hr/appointmentRoutes.ts`; `src/services/hr/appointmentService.ts` | `src/modules/hr/appointments/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/recruitmentController.ts`; `src/controllers/hr/recruitmentLifecycleController.ts`; `src/controllers/hr/recruitmentPublicController.ts`; `src/controllers/hr/vacancyController.ts`; `src/models/hr/recruitment.ts`; `src/routes/hr/recruitmentRoutes.ts`; `src/services/hr/recruitmentService.ts`; `src/services/hr/eligibilityEngine.ts`; `src/services/hr/eligibilityService.ts`; `src/services/hr/foreignConditionsEngine.ts` | `src/modules/hr/recruitment/{controllers,models,routes,services}/` (each file remains in its matching component folder) |
| `src/controllers/hr/appraisalController.ts`; `src/controllers/hr/performancePlanningController.ts`; `src/models/hr/appraisal.ts`; `src/routes/hr/appraisalRoutes.ts`; `src/routes/hr/performancePlanningRoutes.ts`; `src/services/hr/appraisalEngine.ts` | `src/modules/hr/performance/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/attendanceController.ts`; `src/models/hr/attendance.ts`; `src/routes/hr/attendanceRoutes.ts`; `src/services/hr/attendanceEngine.ts`; `src/services/hr/leaveEngine.ts`; `src/services/hr/leaveService.ts` | `src/modules/hr/attendance/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/payrollController.ts`; `src/models/hr/payroll.ts`; `src/routes/hr/payrollRoutes.ts`; `src/services/hr/payrollEngine.ts`; `src/services/hr/payrollService.ts` | `src/modules/hr/payroll/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/qaController.ts`; `src/models/hr/qa.ts`; `src/routes/hr/qaRoutes.ts` | `src/modules/hr/quality/{controllers,models,routes}/` respectively |
| `src/controllers/hr/reportsController.ts`; `src/models/hr/reports.ts`; `src/routes/hr/reportsRoutes.ts`; `src/services/hr/reportsService.ts` | `src/modules/hr/reports/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/teachingController.ts`; `src/models/hr/teaching.ts`; `src/routes/hr/teachingRoutes.ts`; `src/services/hr/teachingService.ts`; `src/services/hr/workloadEngine.ts` | `src/modules/hr/teaching/{controllers,models,routes,services}/` respectively |
| `src/controllers/hr/staffAuthController.ts`; `src/services/hr/accessService.ts`; `src/services/hr/accountService.ts`; `src/services/hr/cryptoService.ts`; `src/services/hr/privacy.ts`; `src/services/hr/sensitiveAccess.ts`; `src/services/hr/settingsService.ts`; `src/middlewares/hrDevelopmentActor.ts` | `src/modules/hr/access/` with each file in its matching component folder |
| `src/services/hr/employeeNumberService.ts`; `src/services/hr/employeeNumberTemplate.ts`; `src/services/hr/employeeQuery.ts`; `src/services/hr/employeeService.ts`; `src/services/hr/employeeStatusEngine.ts`; `src/services/hr/orgService.ts`; `src/services/hr/dates.ts` | `src/modules/hr/people/services/` |
| `src/services/hr/audit.ts` | `src/modules/hr/audit/services/` (HR-specific audit behavior; distinct from shared audit logging) |
| `src/routes/hrRoutes.ts` | `src/modules/hr/index.ts` (module API and route registration; preserve its current router export) |

### Finance, operations, library, content, and auth

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/finance/financeController.ts`; `src/models/finance/index.ts`; `src/routes/finance/financeRoutes.ts`; `src/services/finance/adjustmentService.ts`; `src/services/finance/assessmentService.ts`; `src/services/finance/challanService.ts`; `src/services/finance/clearanceService.ts`; `src/services/finance/ledgerService.ts`; `src/services/finance/paymentService.ts` | `src/modules/finance/ledger/{controllers,models,routes,services}/` (each file remains in its matching component folder) |
| `src/controllers/operationsController.ts`; `src/routes/operationsRoutes.ts`; `src/services/operationsService.ts` | `src/modules/operations/campus/{controllers,routes,services}/` respectively |
| `src/controllers/library/libraryController.ts`; `src/models/library/index.ts`; `src/routes/library/libraryRoutes.ts`; `src/services/library/libraryService.ts` | `src/modules/library/catalog/{controllers,models,routes,services}/` respectively |
| `src/controllers/contentController.ts`; `src/routes/contentRoutes.ts` | `src/modules/content/posts/{controllers,routes}/` respectively |
| `src/controllers/authController.ts`; `src/routes/authRoutes.ts`; `src/services/authService.ts`; `src/services/passwordChangeService.ts` | `src/modules/auth/accounts/{controllers,routes,services}/` respectively |

### Shared code and cross-cutting infrastructure

| Current path(s) | Proposed path |
|---|---|
| `src/controllers/accessControlController.ts`; `src/routes/accessControlRoutes.ts`; `src/services/accessControlService.ts`; `src/services/hr/permissionService.ts`; `src/services/hr/scope.ts`; `src/services/hr/permissionSeeding.ts` | `src/shared/permissions/` with each file in its matching `controllers/`, `routes/`, or `services/` folder |
| `src/services/admission/auditLog.ts` | `src/shared/audit/auditLog.ts` |
| `src/services/hr/hrErrors.ts` | `src/shared/errors/hrErrors.ts` |
| `src/controllers/notificationController.ts` | `src/shared/notifications/controllers/` |
| `src/controllers/databaseTestingController.ts` | `src/shared/admin/controllers/` |
| `src/models/index.ts`; `src/models/studentSIS.ts` | `src/shared/models/` |
| `src/services/studentStatus.ts` | `src/shared/students/services/` |

### Tests outside `src/`

These are included because the destination feature layout provides `tests/`. This table lists each top-level test file exactly once.

| Current path | Proposed path |
|---|---|
| `tests/academicOutcomeMapping.test.ts`; `tests/academicStructureRules.test.ts`; `tests/programController.test.ts`; `tests/programMinimumCgpa.test.ts`; `tests/programMinimumCgpaMigration.test.ts` | `src/modules/academic/structure/tests/` |
| `tests/curriculumLifecycle.test.ts` | `src/modules/academic/curriculum/tests/` |
| `tests/weeklyTimetableGrid.test.ts` | `src/modules/academic/teaching/tests/` |
| `tests/addDropRuleChecks.test.ts`; `tests/registrationRegression.test.ts` | `src/modules/academic/registration/tests/` |
| `tests/assessmentResults.test.ts`; `tests/degreeAudit.test.ts` | `src/modules/academic/assessment/tests/` |
| `tests/publicCatalog.test.ts` | `src/modules/academic/catalog/tests/` |
| `tests/convocation.test.ts` | `src/modules/examination/convocation/tests/` |
| `tests/studentTranscriptPdf.test.ts` | `src/modules/examination/records/tests/` |

## Shared-placement rationale

The static relative-import scan found 1,270 internal import edges across the 423 source files and no strongly connected import components. High-fan-out candidates include the model registry (`src/models/index.ts`, 62 import edges), database connection (`src/db/connection.ts`, 94), configuration (`src/config/env.ts`, 23), auth middleware (`src/middlewares/auth.ts`, 37), common errors (`src/lib/errors.ts`, 38), API helpers (`src/lib/apiHelpers.ts`, 34), and concurrency helpers (`src/lib/concurrency.ts`, 23). Counts are import edges, not unique importing files.

Shared is for cross-cutting APIs: authentication/session helpers, permission checks, general audit logging, common middleware, configuration, and utilities. Domain services remain owned by their domain and must be exported through that module's `index.ts` when another module needs them. In particular:

- The admission audit writer is used by admissions and academic/auth code, so it belongs in `src/shared/audit/`.
- HR permission lookup and scope helpers are used by both HR and academic code, so they belong in `src/shared/permissions/`.
- HR teaching assignment logic remains owned by HR; academic teaching should consume it through `src/modules/hr/index.ts`.
- `src/db/connection.ts` is widely imported but remains in `src/db/` as explicitly required database infrastructure.
- `src/models/index.ts` is the central Sequelize registry/association entry point. Move it as-is to `src/shared/models/index.ts` first; do not split or rewrite model initialization in a move-only batch.

## Awkward spots to account for

- `src/models/index.ts` is a large central registry (235 lines) that initializes models and associations across domains. Moving it as-is is lower risk than splitting it during this refactor.
- `src/controllers/academicController.ts` (1,212 lines) combines academic-unit, department, degree/program, and related structure operations.
- `src/routes/academicRoutes.ts` (661 lines) aggregates many academic features. Its proposed `academic/index.ts` role should be route registration only; route handlers remain in feature route files as they are separated in later batches.
- `src/services/academicAssessmentResultService.ts` (566 lines) combines marks/results workflows with transcript and degree-audit operations.
- `src/routes/studentSISRoutes.ts` is a 45.8 KB file mixing route declarations, validation, authorization, file handling, and persistence. It is assigned to admissions/student records for this plan, but should not be split under the move-only rule.
- `src/routes/adminRoutes.ts` combines admission-oriented admin dashboards with database-testing endpoints. Keep the existing route behavior; its database-testing controller is proposed under shared admin.
- V1/V2 duplicates coexist: `addDropAdvisorController.ts` / `addDropAdvisorControllerV2.ts` and `addDropAdvisorService.ts` / `addDropAdvisorServiceV2.ts`; `curriculumController.ts` / `curriculumControllerV2.ts` also coexist. Keep each version and its route wiring unchanged.
- `src/services/hr/reportService.ts` and `src/services/hr/reportsService.ts` are similarly named; the former is a dead-file candidate below, while the latter is referenced by the HR reports controller.
- The existing root `app.ts` mounts route modules at both `/api/v1` and `/api`; preserve both mount prefixes when changing module registration.
- `tsconfig.json` currently includes the old source directories explicitly, and `package.json` runs only `tests/*.test.ts`. Later move batches must update these path lists to cover `src/modules/**/*.ts`, `src/shared/**/*.ts`, and every relocated test, without narrowing the full test suite.

## Import-boundary exceptions and review points

- No non-fixable exception has been confirmed. Existing cross-domain imports that can be handled without behavior changes are planned as shared APIs or module-index exports: the admission audit writer, HR permissions/scope, HR error class, and HR teaching assignment service.
- The shared model registry may need to import model-definition files from module internals to preserve Sequelize initialization order. Treat this as a deliberate bootstrap exception unless a later, separately approved design proves module-index re-exports safe.
- `src/db/inspectCandidateEligibility.ts` and migration code are database infrastructure, not feature modules; they currently import HR models/services. Review whether those tools should use HR's public index or retain narrow infrastructure-only imports. Do not make them load all HR routes as a side effect.
- `src/app.ts` is the composition root and should import each module's `index.ts`, not feature internals.
- Verify all module-index exports against real cross-module call sites during each move batch. The current static scan covers relative TypeScript imports; it does not prove the absence of runtime reflection or out-of-repository consumers.

## Dead-file candidates — list only

No action is proposed for these files. The static import scan found no internal importers, and a repository-wide symbol/name search found no other references. Recheck before any M4 deletion:

- `src/services/courseRegistration/attendanceSessionService.ts`
- `src/services/gradingCalculations.ts`
- `src/services/gradingPolicyService.ts`
- `src/services/hr/money.ts`
- `src/services/hr/reportService.ts`

## M1 completion record

- Files moved: none.
- Files deleted: none.
- Import fixes: none.
- Plan file created: `refactor_plan.md`.
- Raw inventory/import checks: 423 files under `src/`, including 145 migrations; 273 non-migration source files assigned exactly once; 5 dead-file candidates intentionally left without a destination; 14 top-level test files mapped exactly once; 1,270 internal import edges; 0 static import cycles.
- Build, lint, and tests were not run because M1 changes documentation only. No commit was made for this planning-only chunk.
- UNSURE: confirm whether database inspection tooling may consume the HR module index without loading routes; confirm the central model registry exception; validate current runtime or out-of-repository consumers of the five dead-file candidates before M4.
