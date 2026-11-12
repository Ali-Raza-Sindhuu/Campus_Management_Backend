# SECTION 1 OF 12: FOUNDATION (access control, staff authentication, organisation, employee numbers)

Read `docs/hr/HR_00_CONVENTIONS.md` first. Migrations 100 and 101. Prerequisites: none (this is the first section). Check: `npx tsc --noEmit` is clean and the academic end-to-end suite passes before you start, so you know the baseline.

## Goal
Everything later sections need: a permission-based access layer on the existing `system_permissions` and `role_permissions` tables, HR roles, data scoping, staff authentication, the organisation structure (offices, designations, grades, establishment), a configurable employee number generator, HR settings, a sensitive-access log, and the shared helpers and test tooling the other sections reuse.

## Shared helpers to create (used by all later sections)
- `src/models/hr/define.ts` as described in the conventions.
- `src/services/hr/dates.ts`: `todayIso()`, `addDays`, `addMonths`, `daysBetween`, `overlaps(aFrom, aUntil, bFrom, bUntil)` (null until means open-ended), `ageOn(dob, date)`, `monthRange(year, month)`, `isWeekend`, `isoWeekday`. Pure, unit-tested.
- `src/lib/paginate.ts`: parses `limit` (default 25, max 200) and `offset`, returns `{ limit, offset }` and a helper that builds `{ data, meta: { total, limit, offset } }`.
- `src/services/hr/hrErrors.ts`: `HrError(message, status, details?)` base class.
- `src/services/hr/sensitiveAccess.ts`: `logSensitiveAccess(request, { resourceType, resourceId, fieldGroup, action })` writing to `hr_sensitive_access_log`.
- `src/services/hr/permissionSeeding.ts`: `seedPermissions(queryInterface, permissions[], rolePermissionMap)`, idempotent; creates missing roles (not ADMIN or SUPER_ADMIN) and role-permission rows. Every later section's migration uses it for its new permission codes.
- `tests/hr/e2e_helpers.py`, `tests/hr/migrate-roundtrip.ts`, `tests/hr/make-second-admin.ts` as described in the conventions.

## Migration 100: `100-hr-foundation.ts`
Tables (all with timestamps):
- `hr_settings` (id TINYINT PK, one row seeded with id 1): `allow_self_approval` bool default false; `document_expiry_warning_days` uint default 30; `contract_expiry_warning_days` uint default 60; `probation_warning_days` uint default 30; `retirement_age` uint NULL; `default_notice_period_days` uint NULL; `standard_weekly_hours` uint NULL; `visiting_faculty_fte_weight` decimal(4,2) NULL; `staff_password_min_length` uint default 10; `updated_by` fk users. Leave retirement age, notice period, weekly hours and the visiting weight empty (unseeded).
- `org_offices`: `code` unique, `name`, `parent_office_id` self fk NULL, `office_type` enum(ADMINISTRATIVE, SERVICE, RESEARCH_CENTRE, OTHER), `head_user_id` fk users NULL, `is_active`.
- `hr_grades`: `code` unique, `name`, `category` enum(FACULTY, ADMINISTRATIVE, TECHNICAL, SUPPORT, MANAGEMENT), `level_order` uint, `is_active`.
- `hr_designations`: `code` unique, `title`, `category` same enum, `academic_rank` enum(LECTURER, ASSISTANT_PROFESSOR, ASSOCIATE_PROFESSOR, PROFESSOR, INSTRUCTOR, LAB_ENGINEER, RESEARCH_ASSOCIATE, TEACHING_ASSISTANT, VISITING_FACULTY, ADJUNCT_FACULTY) NULL, `default_grade_id` fk NULL, `is_teaching` bool, `is_active`.
- `hr_positions` (establishment): `code` unique, `designation_id` fk, `department_id` fk NULL, `academic_unit_id` fk NULL, `office_id` fk NULL, `grade_id` fk NULL, `sanctioned_headcount` uint default 1, `status` enum(PLANNED, APPROVED, FROZEN, ABOLISHED), `reports_to_position_id` self fk NULL, `effective_from` date, `effective_until` date NULL, `notes`. A position must belong to at least one of department, academic unit or office (validate in the service).
- `hr_employee_number_formats`, `hr_employee_number_sequences`, `hr_employee_number_registry`: copy the structure and behaviour of `student_id_formats`, `student_id_sequences`, `student_id_registry` (read `studentIdTemplate.ts` and `studentIdService.ts` first). Format fields: `code` unique, `name`, `template`, `sequence_scope` enum(GLOBAL, YEAR, CATEGORY, CATEGORY_YEAR), `sequence_start`, `applies_to_categories` json NULL, `effective_from`, `effective_until`, `status` enum(DRAFT, PUBLISHED, ARCHIVED). Registry: `employee_number` unique, `format_id`, `scope_key`, `sequence_value`, `employee_id` uint NULL (a foreign key is added in section 2), `status` enum(ASSIGNED, VOID), `void_reason`, `issued_by`, `issued_at`. Tokens: `{YYYY}`, `{YY}`, `{CAT}` (F, A, T, S, M), `{DEPT}`, `{SEQ:n}`; exactly one `{SEQ:n}`, n between 3 and 8, characters limited to letters, digits and `- _ / .`.
- `hr_sensitive_access_log`: `actor_user_id` fk, `resource_type`, `resource_id`, `field_group` enum(SALARY, BANK, IDENTITY, MEDICAL, DISCIPLINARY), `action`, `ip` varchar(64), `created_at` only. Index on actor and on resource.
- Alter `users`: add `must_change_password` bool default false, `password_changed_at` datetime NULL.
Seed: the single `hr_settings` row; one PUBLISHED employee number format `EMP-{YYYY}-{SEQ:4}` scope YEAR effective 2023-01-01. No other seed.

## Migration 101: `101-hr-permissions-roles.ts`
Use `seedPermissions`. Permission codes (name and description required; group by prefix):
`hr.org.read, hr.org.manage, hr.config.read, hr.config.manage, hr.access.manage, hr.employee.read, hr.employee.create, hr.employee.update, hr.employee.status, hr.employee.identity.read, hr.employee.bank.read, hr.employee.bank.update, hr.document.read, hr.document.manage, hr.document.verify, hr.qualification.manage, hr.qualification.verify, hr.eligibility.evaluate, hr.eligibility.override, hr.appointment.read, hr.appointment.create, hr.appointment.approve, hr.contract.manage, hr.promotion.request, hr.promotion.decide, hr.roleassignment.manage, hr.recruitment.requisition.create, hr.recruitment.requisition.approve, hr.recruitment.candidate.manage, hr.recruitment.interview.score, hr.recruitment.hire, hr.teaching.read, hr.teaching.assign, hr.teaching.override, hr.workload.read, hr.workload.config, hr.overload.approve, hr.supervision.manage, hr.advisor.manage, hr.leave.config, hr.leave.approve.manager, hr.leave.approve.hr, hr.leave.adjust, hr.attendance.read, hr.attendance.manage, hr.attendance.import, hr.holiday.manage, hr.appraisal.config, hr.appraisal.manage, hr.appraisal.review, hr.appraisal.calibrate, hr.payroll.config, hr.payroll.prepare, hr.payroll.approve, hr.payroll.lock, hr.payroll.view_all, hr.salary.read, hr.salary.update, hr.loan.manage, hr.separation.initiate, hr.separation.approve, hr.settlement.approve, hr.clearance.manage, hr.report.read, hr.report.export, hr.self.read, hr.self.update, hr.self.leave, hr.self.payslip, hr.self.attendance, hr.self.appraisal`.
Roles (each at most 30 characters): HR_MANAGER, HR_OFFICER, PAYROLL_OFFICER, DEPARTMENT_HEAD, DEAN, FACULTY, STAFF, ADMISSION_OFFICER, FINANCE_OFFICER, SCHOLARSHIP_COMMITTEE.
Default role mapping (document it in `HR_API.md`; SUPER_ADMIN holds everything implicitly in code; map the ADMIN role to every code except `hr.access.manage` only if that role row already exists):
- HR_MANAGER: all org, config, employee, document, qualification, eligibility, appointment, contract, promotion, roleassignment, recruitment, teaching.read, workload, overload.approve, leave (config, approve.hr, adjust), attendance, holiday, appraisal (config, manage, calibrate), payroll.approve, payroll.lock, payroll.view_all, salary.read, salary.update, separation, settlement.approve, clearance, report, self codes.
- HR_OFFICER: org.read, employee.read/create/update, document.read/manage, qualification.manage, appointment.read/create, recruitment.requisition.create, recruitment.candidate.manage, teaching.read, leave.approve.hr, attendance.read/manage/import, holiday.manage, separation.initiate, clearance.manage, report.read, self codes.
- PAYROLL_OFFICER: org.read, employee.read, payroll.config, payroll.prepare, payroll.view_all, salary.read, loan.manage, report.read, report.export, self codes.
- DEPARTMENT_HEAD: org.read, employee.read, teaching.read/assign, workload.read, supervision.manage, advisor.manage, leave.approve.manager, attendance.read, appraisal.review, recruitment.requisition.create, recruitment.interview.score, promotion.request, report.read, self codes.
- DEAN: everything DEPARTMENT_HEAD has plus overload.approve and recruitment.requisition.approve.
- FACULTY and STAFF: self codes only. ADMISSION_OFFICER, FINANCE_OFFICER, SCHOLARSHIP_COMMITTEE: self codes only (their admission and finance permissions are defined by the admission module later; note this in the docs).

## Services
`src/services/hr/permissionService.ts`: `getPermissionsForRole(roleName)` (SUPER_ADMIN returns a wildcard), small in-process cache invalidated whenever role-permission rows change, `hasPermission(roleName, code)`. Pure helper `roleHasPermission(permissionSet, code)` unit-tested.
`src/services/hr/scope.ts`: `resolveScope(user, role)` returning `{ level: 'ALL' | 'UNIT' | 'DEPARTMENT' | 'SELF', academicUnitIds, departmentIds, officeIds, employeeId }`. ALL for SUPER_ADMIN, ADMIN, HR_MANAGER, HR_OFFICER, PAYROLL_OFFICER; UNIT for DEAN (academic units where `head_user_id` is the user, plus the departments in them, plus units below them); DEPARTMENT for DEPARTMENT_HEAD (section 4 supplies the departments from role assignments; until then return an empty list and say so in the docs); SELF otherwise. Pure `scopeAllows(scope, target)` and `applyScopeFilter` that later sections use for employee queries.
`src/services/hr/employeeNumberService.ts` and a pure `employeeNumberTemplate.ts` (render, validate, scope key), same locking approach as `studentIdService.ts` (lock the sequence row inside the caller's transaction; the registry makes numbers never reusable, even when voided).
`src/services/hr/orgService.ts`: position rules (at least one owner unit, effective dates ordered, cannot abolish a position that later sections show as filled: expose a `getFilledCount(positionId)` that returns 0 until section 4).
`src/services/hr/accessService.ts`: change a role's permissions and a user's role with audit entries; rules: cannot remove permissions from SUPER_ADMIN; only SUPER_ADMIN can grant `hr.access.manage` or assign SUPER_ADMIN or ADMIN; nobody can change their own role; permission changes take effect on the next request.

## Middleware and authentication
- `src/middlewares/permissions.ts`: `requirePermission(code)` and `requireAnyPermission(...codes)`; must run after `requireAuth`; 403 envelope on failure; attaches `request.hrScope` lazily via `resolveScope`.
- `src/middlewares/enforcePasswordChange.ts`: when `must_change_password` is true, allow only `/staff/change-password`, `/staff/me`, logout; everything else returns 403 with code `PASSWORD_CHANGE_REQUIRED`.
- `src/constants/hrRoles.ts`: `STAFF_LOGIN_ROLES` (all roles created in migration 101) and `getAdminPanelRoles()` reading env `ADMIN_PANEL_ROLES` (comma list, default `SUPER_ADMIN,ADMIN`). Update `src/config/env.ts` and `.env.example`.
- Routes `/staff/login`, `/staff/auth/login` (rate limited like the existing logins, uses `authenticate(emailOrPhone, password, STAFF_LOGIN_ROLES)`), `/staff/me` (user, role, permissions, `mustChangePassword`), `/staff/change-password` (current password, new password at least `staff_password_min_length`, not equal to the old one, sets `password_changed_at`, clears `must_change_password`, rotates the session), `/staff/logout`.
- Change the existing `/admin/login` and `/admin/me` to use `getAdminPanelRoles()` instead of the hard-coded pair. The existing admin routes keep `requireRoles('SUPER_ADMIN','ADMIN')`, so an HR role that signs in to the admin panel can only reach HR routes protected by permissions. Add a test that proves this and write the risk into the docs.

## Controllers and routes (all under `/admin/hr`, router file `src/routes/hr/foundationRoutes.ts`, aggregator `src/routes/hrRoutes.ts`, mounted in `app.ts`)
```
GET   /admin/hr/settings                       hr.config.read
PATCH /admin/hr/settings                       hr.config.manage
GET   /admin/hr/access/permissions             hr.access.manage
GET   /admin/hr/access/roles                   hr.access.manage     (roles with permission counts and user counts)
GET   /admin/hr/access/roles/:roleId/permissions   hr.access.manage
PUT   /admin/hr/access/roles/:roleId/permissions   hr.access.manage (body: permissionCodes[])
POST  /admin/hr/access/users/:userId/role      hr.access.manage     (body: roleName)
GET   /admin/hr/org/tree                       hr.org.read          (academic units, departments, offices, with positions and filled counts)
GET/POST   /admin/hr/org/offices               hr.org.read / hr.org.manage
GET/PATCH  /admin/hr/org/offices/:id           hr.org.read / hr.org.manage
GET/POST   /admin/hr/org/grades                hr.org.read / hr.org.manage
PATCH      /admin/hr/org/grades/:id            hr.org.manage
GET/POST   /admin/hr/org/designations          hr.org.read / hr.org.manage
PATCH      /admin/hr/org/designations/:id      hr.org.manage
GET/POST   /admin/hr/org/positions             hr.org.read / hr.org.manage   (filters: departmentId, academicUnitId, officeId, status)
GET/PATCH  /admin/hr/org/positions/:id         hr.org.read / hr.org.manage
GET/POST   /admin/hr/config/employee-number-formats      hr.config.read / hr.config.manage
PATCH      /admin/hr/config/employee-number-formats/:id  hr.config.manage (draft only)
POST       /admin/hr/config/employee-number-formats/:id/publish   hr.config.manage (no overlapping published format for the same categories)
POST       /admin/hr/config/employee-number-formats/preview       hr.config.read (template, category, department, date, sample sequence returns a sample number or the validation messages)
GET   /admin/hr/employee-numbers               hr.employee.read     (registry list)
POST  /admin/hr/employee-numbers/:id/void      hr.config.manage     (reason required)
POST  /staff/login, GET /staff/me, POST /staff/change-password, POST /staff/logout
```
Deactivating a designation, grade or office that is referenced returns 409 (later sections extend the check through `orgService`).

## Edge cases to handle
Role names over 30 characters; permissions cache staleness; removing the last holder of `hr.access.manage`; a user whose role is changed while logged in; a deactivated user session; position headcount reduced below the filled count (use the section 4 hook); overlapping published number formats; two simultaneous number generations (use a transaction and row lock; the test must prove it).

## Tests
- Unit (`tests/hr/foundation.test.ts`): dates helpers, permission set resolution, scope allows and filter, employee number template validation and rendering, scope keys, pagination parsing.
- E2E (`tests/hr/foundation-e2e.py`): super admin can do everything; HR_OFFICER cannot manage access or config; roles without a permission get 403; permission change takes effect immediately; cannot remove SUPER_ADMIN permissions; nobody can change their own role; ADMIN cannot grant `hr.access.manage`; `/staff/login` works for an HR role and rejects STUDENT; forced password change blocks other routes until changed; `/admin/login` with `ADMIN_PANEL_ROLES` including HR_MANAGER lets that user in but existing admin routes still return 403; org CRUD with duplicate codes (409), position validation, org tree; number format publish overlap, preview, void; 20 concurrent number generations through a test-only call produce 20 distinct numbers (add an internal route guarded by `NODE_ENV=test` or call the service from a script).
- Migration round trip, regression suites as in the conventions.

## Definition of done
Migrations 100-101 apply on fresh and legacy databases and roll back; all endpoints above work with correct permissions and scoping; staff authentication works and the admin login change is tested; helpers and test tooling exist for later sections; `HR_API.md` and `HR_PROGRESS.md` created; every verification step passes. Report as in the conventions.
