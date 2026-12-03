# HR module

The HR module manages employee records and the staff lifecycle, including recruitment, appointments, teaching assignments, attendance, performance, payroll, reporting, and staff access. `index.ts` is its public API and route-registration entry point; the application mounts its router at both `/api/v1` and `/api`.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| People and organization | `people/` | `GET /admin/hr/employees`; `GET /admin/hr/org/positions`; `POST /staff/login` |
| Appointments | `appointments/` | `GET /admin/hr/appointments`; appointment approval routes |
| Recruitment | `recruitment/` | `GET /public/hr/recruitment/vacancies`; `POST /admin/hr/recruitment/requisitions/:id/submit`; candidate and vacancy workflows |
| Attendance and leave | `attendance/` | `GET /admin/hr/attendance`; `POST /admin/hr/leave/requests` |
| Performance | `performance/` | `GET /admin/hr/appraisals`; `GET /admin/hr/goals` |
| Payroll | `payroll/` | `GET /admin/hr/payroll/periods`; `POST /admin/hr/payroll/periods/:periodId/calculate` |
| Quality assurance | `quality/` | `GET /admin/hr/qa/overview`; `POST /admin/hr/qa/runs` |
| Reports and notifications | `reports/` | `GET /admin/hr/reports`; `GET /admin/hr/notifications` |
| Teaching and workload | `teaching/` | `GET /admin/hr/teaching/workload`; `POST /admin/hr/teaching/sections/assign` |
| Staff access | `access/` | `GET /admin/hr/access/permissions`; staff authentication and account routes |

Feature code is grouped into `controllers/`, `models/`, `routes/`, and `services/` as applicable. The existing HR route aggregator is retained as `index.ts`; its route paths and registration order are unchanged.

## Public API and dependencies

Other modules should consume HR functionality through `index.ts`. Its cross-module exports include HR error and permission helpers, employee and teaching models, section-instructor assignment, and the pagination and date helpers used by existing callers.

HR uses shared application infrastructure currently located under `src/`: authentication and permission middleware, database connections, environment configuration, common errors and API helpers, and audit support. Academic code consumes HR's teaching, permission, and error APIs through this index. The auth controller retains a direct `HrEmployee` model import because importing the route-bearing HR index there creates an auth-to-HR route cycle. `src/db/inspectCandidateEligibility.ts` also keeps narrow HR model/service imports so database inspection does not load the route aggregator. The shared `src/services/hr/scope.ts` and `src/services/hr/hrErrors.ts` remain outside this module in this batch.

## HR migrations

Migrations remain in `src/db/migrations/`; none are moved or renumbered.

| Migration files |
|---|
| `100-hr-foundation.ts`, `101-hr-permissions-roles.ts`, `102-hr-employees-core.ts`, `103-hr-employee-details.ts`, `104-hr-qualifications-eligibility.ts`, `105-hr-appointments-contracts.ts`, `106-hr-roles-letters.ts`, `107-hr-recruitment.ts`, `108-hr-teaching-assignments.ts`, `109-hr-workload-supervision.ts`, `110-hr-leave.ts`, `111-hr-attendance.ts`, `112-hr-appraisal-tenure.ts`, `113-hr-payroll-config.ts`, `114-hr-payroll-runs.ts`, `115-hr-payroll-outputs.ts`, `116-hr-reports.ts`, `117-hr-notifications.ts`, `118-hr-performance-planning.ts`, `119-hr-contract-templates.ts`, `120-hr-requisition-workflow.ts`, `126-hr-qa-environment.ts`, `127-hr-approval-cycles.ts`, `128-hr-requisition-approval-permission.ts`, `129-hr-recruitment-lifecycle.ts`, `130-hr-recruitment-onboarding-template.ts`, `131-hr-recruitment-offer-separation.ts`, `132-hr-onboarding-completion-remarks.ts`, `133-hr-candidate-onboarding-employee-nullability.ts`, `134-hr-interview-score-unique-panelist.ts`, `135-hr-approval-inbox-notifications.ts`, `136-hr-vacancy-publishing.ts`, `144-hr-integrity-constraints.ts` |

## Tests

Run the full backend suite from the repository root with `npm test`. No HR-specific test files are currently mapped in the test suite.
