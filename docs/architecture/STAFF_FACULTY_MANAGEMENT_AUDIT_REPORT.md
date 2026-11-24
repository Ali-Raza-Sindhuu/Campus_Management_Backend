# Staff and Faculty Management — Phase 4 Audit Report

Date: 2026-11-13

## Initial audit findings

The backend already contained a substantial HR implementation. It includes employee records, employee-number generation, status history, change logs, addresses, emergency contacts, dependants, encrypted bank accounts, documents, foreign-national conditions, qualifications, professional experience, appointments, contracts, role assignments, recruitment, leave, attendance, teaching competencies, section instructors, workload rules, overload requests, appraisals, payroll, reports, notifications, and HR permissions.

The existing HR attendance tables are separate from student attendance and were retained. Academic faculties are represented by the existing AcademicUnit/Department structure; no duplicate Faculty entity was created. Course section teaching assignments already use `section_instructors` linked to `course_offering_sections`.

## Feature classification

### COMPLETE AND VERIFIED (automated verification)

- Staff employee CRUD with generated unique employee numbers.
- Personal/contact data, employment category/type/status, joining date, department/office assignment, manager assignment, and masked sensitive identity data.
- Employee activation, separation, retirement, archival, rehire, status history, login deactivation, and audit logs.
- Employee addresses, emergency contacts, dependants, encrypted bank account storage, documents, foreign details, and activation conditions.
- Qualification, experience, publication, professional registration, eligibility, and appointment foundations.
- Search, filtering, scoped access, pagination, and masked employee listings.
- Existing AcademicUnit and Department relationships reused for faculty and departmental scope.
- Faculty employee category, academic designations/ranks, teaching areas, course competencies, and faculty profile data are supported through existing HR models.
- Faculty competency approval and instructor assignment to CourseOfferingSection.
- Primary and additional instructor roles, including lead, co-instructor, lab instructor, and teaching assistant.
- Active-employee and faculty-category validation before instructor assignment.
- Section existence and cancellation validation.
- Duplicate active assignment prevention and one active lead-instructor rule per section.
- Approved course-competency validation with an explicit override reason where required.
- Staff attendance remains separate from student attendance.
- Staff leave types, configurable leave policies, leave applications, approval workflow, leave ledger/balances, and leave reports are already present.
- Teaching workload rules, workload summaries, overload requests/approval, supervision, and HR reports are already present.
- Existing HR permission infrastructure is reused; no duplicate authentication or permission system was introduced.
- HR Manager, HR Officer, Department Head, Dean, Faculty, Staff, Payroll Officer, and other existing HR role mappings are retained.

### IMPLEMENTED BUT NOT VERIFIED AGAINST LIVE MYSQL

- Teaching workload now filters section assignments by the requested semester instead of summing assignments from all semesters.
- Instructor assignment now executes in a transaction with row locking, validates the target section, prevents duplicate active assignments, and prevents multiple active lead instructors.
- Staff attendance now validates employee status and uses the employee's effective configured shift when calculating attendance status; the documented default shift remains only a fallback when no shift is assigned.
- Existing leave balance and attendance correction behavior requires live database fixtures to verify policy and approval edge cases.
- Department/academic-unit scope enforcement depends on HR role-assignment data populated in the target environment.
- Existing reports and paginated employee queries require live data verification for all filters and scope combinations.

### NOT IMPLEMENTED

- A separate `Faculty` table/entity; it is intentionally unnecessary because faculty members are HR employees and faculties/departments are existing academic structures.
- Faculty-to-course assignment through a new duplicate model; existing `section_instructors` is the assignment model.
- Frontend implementation.
- Faculty/instructor self-service academic APIs beyond the existing HR self-service foundation.
- Isolated MySQL integration/concurrency tests in this workspace.

## Existing functionality reused

- `HrEmployee` and related HR employee-detail models.
- `SectionInstructor`, `HrCourseCompetency`, and `HrWorkloadRule`.
- Existing `CourseOfferingSection` and `CourseOffering` academic models.
- Existing HR attendance and leave models/services.
- Existing HR permission seeding, `requirePermission`, scope resolution, sensitive-access logging, and audit service.
- Existing employee-number, account, privacy, status-transition, leave, attendance, workload, and reporting services.

## Modified files

- `src/services/hr/teachingService.ts`
  - Added semester-aware workload filtering.
  - Added transactional section validation, active-faculty validation, duplicate protection, lead-instructor protection, and competency checks.
- `src/controllers/hr/attendanceController.ts`
  - Added employee status validation.
  - Uses effective employee shifts for attendance calculation.
- `STAFF_FACULTY_MANAGEMENT_AUDIT_REPORT.md`

No new employee, faculty, department, attendance, authentication, or permission tables were created.

## Migrations

No new migration was required for the fixes in this phase. Existing HR migrations `100` through `117` already provide the required employee, attendance, leave, teaching, workload, permission, report, and audit structures.

## API coverage

Existing HR routes provide APIs for:

- `/api/v1/admin/hr/employees`
- `/api/v1/admin/hr/employees/:id/...` profile, documents, status, account, qualification, appointment, and history operations
- `/api/v1/admin/hr/teaching/sections/assign`
- `/api/v1/admin/hr/teaching/sections/instructors`
- `/api/v1/admin/hr/teaching/workload`
- `/api/v1/admin/hr/teaching/overload/...`
- `/api/v1/admin/hr/attendance/...`
- `/api/v1/admin/hr/leave/...`
- `/api/v1/admin/hr/reports/...`
- `/api/v1/admin/hr/access/...`

All are mounted through the existing `/api/v1` and `/api` application prefixes.

## RBAC and security

- HR endpoints use the existing `requireAuth`, password-change enforcement, `requirePermission`, and HR scope middleware.
- Staff records are filtered through resolved HR scope where applicable.
- Sensitive identity and bank fields use masking/encryption and sensitive-access logging.
- Instructor assignment requires `hr.teaching.assign`; workload reads require `hr.workload.read`.
- Attendance and leave operations use distinct HR permissions.
- No broad academic role was granted unrestricted HR access.

## Verification

- TypeScript type-check: PASS
- ESLint: PASS
- Existing automated tests: PASS — 13 files, 85 tests
- Live MySQL migration test: NOT RUN; the configured database contains existing institutional data and no migration was needed for this audit.
- Legacy HR data migration test: NOT RUN against a database copy.
- Concurrent instructor-assignment test: NOT RUN against MySQL row locks.
- SMTP, payroll, and production verification: NOT CLAIMED.

## Exact commands

```text
npm.cmd run migrate
npm.cmd run type-check
npm.cmd run lint
npm.cmd test
```

Use only the configured CMS database. Routine tests must not apply migrations or alter existing records. Any future database-backed integration/concurrency test must be explicitly opted into, restricted to the configured local non-production database, and use unique fictional fixtures with precise cleanup; do not provision an alternate test database.
