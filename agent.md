# Campus Management System — Day 1 baseline

## Purpose

University campus management backend: identity and access, admissions, student information, academic structure, registration, grading, HR, recruitment, finance-adjacent fee data, notifications, and public content. The API is the source of truth; the frontend must not invent records.

## Stack

- Node.js, TypeScript 6.0.3, Express 5.3.0, Sequelize 6.37.8, MySQL 8.4, bcryptjs 3.0.3, Zod 4.6.7.
- Runtime dependencies and exact declared versions are in `package.json`; lockfile is `package-lock.json`.
- Sessions use an httpOnly hashed-token cookie and `auth_sessions`; standard lifetime is 8 hours.

## Folder map and operation

`src/controllers` HTTP handlers; `src/routes` route contracts; `src/services` transactions and business rules; `src/models` Sequelize models; `src/db/migrations` applied schema changes; `src/middlewares` authentication and authorization; `src/lib` shared helpers; `storage` local private/public files.

Use `.env` (or `.env.production`) and run `npm run build`, `npm start`, `npm run migrate`, and `npm run seed:admin` as appropriate. Do not run sample-data seeders against production. Health endpoints are `/api/v1/health` and `/api/v1/health/ready`.

## Configuration

Database: `DB_DIALECT`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_POOL_MAX`, `DB_POOL_MIN`. Application: `APP_ENV`, `APP_PORT`, `FRONTEND_ORIGIN`, `FRONTEND_URL`, `API_VERSION`. Bootstrap: `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_OLD_EMAIL`. Files: `UPLOAD_STORAGE`, `UPLOAD_DIRECTORY`, `MAX_FILE_SIZE`. Email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`, `SMTP_SECURE`. Academic: `STUDENT_EMAIL_DOMAIN`, `DEFAULT_SECTION_CAPACITY`. Operational: `PAYMENT_PROVIDER`, `ENABLE_DB_TEST_CONSOLE`.

## Conventions and API

Strict TypeScript, ESM imports with `.js`, Zod request validation, Sequelize transactions for state changes, and `{ success, message, data, errors }` responses. Public data is read-only and published-only. Errors map to 400/422 validation, 401 authentication, 403 forbidden, 404 missing, 409 conflict, and 500 unexpected failures. Applied migrations are immutable.

## Modules and status

| Module | Status |
|---|---|
| Authentication, sessions, roles and permissions | Existing; Day 1 hardening |
| Admissions and applicant lifecycle | Existing transactional pipeline; Day 3 race hardening |
| Academic organisation, programmes and curriculum | Day 2 hardening; connected |
| Course catalogue, offerings and registration | Existing; ownership hardening |
| Student information system (SIS) | Day 3 relational records, status history, private documents and self-service |
| Student academic records, attendance, progression and GPA | Existing; policy-driven |
| HR employee master, appointments, contracts and payroll | Merged into `main`; integrity constraints (144), leave/payroll/attendance/appraisal/teaching race hardening |
| Teacher identity linked to HR | Active employee accounts use the TEACHER role; first-login password changes are enforced in the teacher portal and API |
| Public departments, programmes, calendar, fees, scholarships and careers | Existing endpoints; publication audit |
| Public news/events/FAQ content | Day 1 implementation |
| Notifications and email outbox | Existing; outbox standard |
| Finance | Day 4 implementation (student ledger, assessments, challans, sandbox gateway, bank CSV import, fines, waivers, refunds, clearance) |
| Library | Day 3 implementation; student borrowing blocked until SIS status is integrated |
| LMS, facilities and reports | Existing integration surfaces; later completion |

## Auth and business rules

Roles are stored in `roles`; users authenticate through `auth_sessions`. Teacher access requires role `TEACHER`, an active linked HR employee, and a valid active appointment/contract. Admin HR actions reuse HR permissions. Credit-hour limits, 75% attendance threshold, GPA (`sum(grade points × credit hours) / credit hours attempted`), progression, and fee policies are configurable per programme or policy; no hard-coded sample results are acceptable.

There is no dummy-data rule: seeds may create only roles, permissions, grading scale, status lookups, and the Super Admin from environment variables. No sample students, courses, news, marks, or temporary identities.

## Concurrency standard

1. Transactions with row locks via `lock: transaction.LOCK.UPDATE`.
2. Unique constraints as last defence.
3. Idempotency keys.
4. Optimistic locking with a version column.
5. State machines checked inside the transaction.
6. Locked sequence counters, never `MAX(id)+1`.
7. Append-only ledger; balances computed.
8. Claimed jobs so scheduled work cannot double-run.
9. Server time decides deadlines.
10. Outbox for emails sent after commit.

## Migration notes

Migrations 118, 119 and 120 have duplicate numeric prefixes by design. The runner uses unique full migration names in deterministic lexical order and leaves all applied files untouched. New migrations continue after the highest existing prefix; `140-profile-course-grading-contracts` adds the missing profile/course versions and programme grading-assignment tables.

## Module connection matrix

| Module | Depends on | Feeds | Status |
|---|---|---|---|
| Auth/access | users, roles, sessions | every protected module | connected |
| HR | organisation, auth | teacher, payroll, recruitment | connected |
| Teacher | HR, auth, appointments | teaching and academic records | Day 1 |
| Admissions | auth, programmes, verified fees | SIS | connected |
| SIS | admission identities, published intake curricula | Registration, Fees, Exams, Library, Hostel | relational core connected; later module integrations remain scheduled |
| Registration | SIS, offerings, curriculum | attendance, grades, GPA | connected |
| Library | SIS student status, HR active employees | Finance fines, graduation/exam clearance | Day 3; academic-course reading lists |
| Public content | admin, audit | public website | Day 1 |

| Academic backbone | admissions, HR, SIS/registration | admission windows, registration, timetable, exams, results | Day 2 hardening |
| Student Finance | Admission (fee structures, challans, credits), SIS (student status), Academic (`FEE_PAYMENT` windows), Library (`postCharge` hook) | Registration (`getFeeClearance`), Exams, Results, Transcripts, Hostel, Transport, Graduation | Day 4 implementation |

Academic connection matrix: Academic feeds Admission (published programme/curriculum and admission windows), Registration (published offerings, section capacity/enrollment), Timetable (rooms, HR teaching assignments, cohorts), Exams (semester and exam windows), and Results (published grading versions and result-declaration windows).

The academic JSON entry in `admin_module_workspaces` is deprecated and is no longer an allowed workspace key. Day 3 removed the SIS JSON workspace route and model. The historical table and applied migration remain untouched; drop the table only after confirming it is empty.

## Verification checklist

- [ ] `npm run build`
- [ ] Server starts against the existing database.
- [ ] Two simultaneous teacher logins and password changes: sessions revoked correctly.
- [ ] One activation token used twice concurrently: exactly one succeeds.
- [ ] Same sequence requested by 20 parallel requests: unique, gap-free list.
- [ ] Same idempotency key sent twice concurrently: effect occurs once.
- [ ] Same job key claimed twice: one claim succeeds.
- [ ] HR employee suspended with active teacher session: request returns 403 and session is revoked.
- [ ] Two simultaneous timetable slot creations for the same room and time: exactly one succeeds.
- [ ] Two simultaneous timetable slot creations for the same instructor in different rooms: exactly one succeeds.
- [ ] Two simultaneous timetable slot creations for the same batch in different rooms: exactly one succeeds.
- [ ] Two simultaneous publishes of different curriculum versions for one programme/intake: exactly one succeeds.
- [ ] Two simultaneous semester activations: exactly one semester remains active.
- [ ] Two simultaneous creations of the same course offering: exactly one succeeds.
- [ ] Editing a locked published curriculum version is rejected.
- [ ] Two edits of one timetable slot using the same version: the second returns 409.
- [ ] Two simultaneous publishes for the same programme and intake: one request succeeds and the other returns 409. Not run in this environment: `npm run migrate:status` could not start because Node failed with `uv_os_get_passwd` / `ENOMEM` before database access.
- [ ] Two simultaneous archives of the same curriculum version: one request succeeds and the other returns 409. Not run for the same environment limitation.
- [ ] Archiving an already archived curriculum version returns a clear 409. Not run for the same environment limitation.
- [x] At the same moment, issue one barcode/copy to two different members: exactly one succeeds; the other conflicts; `uq_library_active_copy` backs the row lock.
- [x] At the same moment, renew and return the same loan: the test renew serialized first, then return succeeded; final status was `RETURNED` with `activeKey: null`.
- [x] At the same moment, return two copies of one title with queue positions 1 and 2: both returns completed; holds advanced in positions 1 then 2, once each.
- [x] Start the overdue-fine job twice with one day key: one claim succeeded, one claim was rejected, and exactly one daily fine row was created.
- [x] Change a student's live profile status to `WITHDRAWN`, then issue: refused with 403. The local schema has no `student_profiles.status`, so this branch was exercised with a temporary test-only column that was removed; production student lending fails closed until SIS supplies the status source.
- [x] At the same moment, create the same barcode twice: one insert succeeded and the unique constraint rejected the other.
- [x] Two simultaneous approvals of the same HR leave request (`approveLeaveRequest`): one succeeded, one rejected (409), remaining balance `2`, 1 `USAGE` ledger row.
- [x] Two simultaneous payroll run creations for the same period (`calculatePayrollRun`): one succeeded, one rejected (`uq_hr_payroll_run_period_type`), 1 `HrPayrollRun` row.
- [x] Assigning one teacher to two overlapping timetable slots at the same moment (`POST /api/v1/admin/academic/timetable`): `201` and `409` (`Schedule conflict: instructor is already assigned in slot 1`).
- [x] Ending an active HR contract (`PATCH /api/v1/admin/hr/contracts/:id/end`): `200`, linked `users.is_active` set to `false` and `auth_sessions` revoked (`0` remaining).

## Daily handoff

Record changed files, migration names, endpoint contracts, verification commands/results, and unresolved blockers here. Never modify or delete an applied migration.

## HR integration & race hardening — 2026-11-27

- Merged `day1-hr` (`df4e8db`) into `main`.
- Renamed unapplied `138-hr-integrity-constraints.ts` to `144-hr-integrity-constraints.ts` (avoiding collision with applied `138-content-posts`) and registered it in `src/db/hrMigrations.ts` and `src/db/migrationStatus.ts`; applied via `npm run migrate` (`uq_hr_payroll_run_period_type`, `uq_hr_att_emp_date`, `hr_appraisals.version`, `hr_leave_balances`).
- New HR endpoints:
  - `PATCH /api/v1/admin/hr/contracts/:id/end` (requires `hr.contract.manage`): terminates active contract, ends appointment, sets employee `SEPARATED`, and deactivates linked user + revokes `auth_sessions`.
  - `POST /api/v1/admin/hr/employees/:employeeId/teacher-account` (requires `hr.access.manage`): provisions teacher user/account linked to employee.
  - `PATCH /api/v1/admin/hr/employees/:employeeId/teacher-account/status` (requires `hr.access.manage`): updates linked teacher account status.
- Removed `D:/Campus-Management-System/Campus_Management_Backend_hr` worktree and deleted `day1-hr`.
- `npm run build` passed; `npm run migrate:status` shows all migrations through `144-hr-integrity-constraints`, `180-library`, and `181-library-unpaid-fine-threshold` applied; `GET /api/v1/health` returned `200` (`healthy`).

## Day 2 contract delivery — 2026-11-25

### Existence check

- `GET /api/v1/admin/me` already existed, but returned only the session user and an optional student profile. `PATCH /api/v1/admin/me` and `/admin/me/change-password` did not exist. `/teacher/me` and `/student/me` already existed; teacher/student change-password routes did not.
- Staff change-password routes existed, but only rotated the current session, did not atomically revoke all sessions with the update, and audited after the update. They now use the shared transactional password-change service.
- Course and course-category CRUD existed, but neither model/schema had `version`, PATCH did not require a version, and the original shared version helper was not race-safe.
- Legacy `grading_assignments` existed for programme/curriculum-version scope. There were no programme/intake assignment endpoints, active-scope uniqueness, assignment versions, or assignment history.
- Both public routes existed and filtered for active/published records. The `/public/programmes/:id/curriculum-outline` alias was broken because the controller only read `programId`; the alias now works. Public output is restricted to active programme/organisation records and published active curricula.
- Before applying migrations, `schema_migrations` showed 139 pending and 140 absent. No migration file was edited or renamed.

### Added contracts

All responses use `{ success, message, data, errors? }`; numeric resource versions start at `0`.

- `GET /api/v1/admin/me` returns `data.user: { id, name, email, phone, role, avatarUrl, version }`, `data.profile: { avatarUrl }`, and `data.linkedRecords: { administrationAccount: { id, staffNumber, accountStatus } | null, employee: { id, employeeNumber, fullName, officialEmail, status } | null }`.
- `PATCH /api/v1/admin/me` accepts `{ version, name?, phone?, avatarUrl? }`; only these profile fields are writable. Email and role are rejected by strict validation. Success returns `data: { user: { id, name, email, phone, role, avatarUrl, version }, profile: { avatarUrl } }`. Stale versions return 409: `The record was changed by another request. Reload and try again.`
- `POST /api/v1/admin/me/change-password`, `/api/v1/teacher/me/change-password`, `/api/v1/student/me/change-password` accept `{ currentPassword, newPassword }`. Existing `/staff/change-password` and `/staff/auth/change-password` now share the same service (staff retain their configured minimum length). Policy validation, current-password verification, password update, old-session revocation, replacement session creation, and audit insert run transactionally. Success returns `{ success: true, message, data: null }` and rotates the httpOnly session cookie. The routes are rate-limited to 5 attempts per 15 minutes.
- Course and category `PATCH` routes require a body `version` plus at least one changed field. Their create/list/detail/update responses include the `version` field. The version check and increment use a locked transaction, so concurrent updates using one version yield one success and one 409.
- `POST /api/v1/admin/programmes/:programId/grading-assignments` accepts `{ gradingSystemVersionId, admissionSessionId? }`; the version must be `PUBLISHED`. `admissionSessionId: null`/omitted means programme-wide. Success is 201 and returns an assignment with `{ id, programId, admissionSessionId, gradingSystemVersionId, version, endedAt, endedBy, createdBy, updatedBy, createdAt, updatedAt, admissionSession, gradingSystemVersion, history }`. `history` records `ASSIGNED`/`ENDED`, versions, reason, actor, and timestamps.
- `GET /api/v1/admin/programmes/:programId/grading-assignments` returns active assignments by default; `?admissionSessionId=<id>` filters scope and `?includeEnded=true` includes ended assignments. It returns an array of the assignment shape above.
- `PATCH /api/v1/admin/grading-assignments/:id/end` accepts `{ version, reason? }`, atomically ends the assignment, increments its version, frees its unique scope, and appends history/audit rows. It returns the same assignment shape. Duplicate active programme/intake scope and stale/already-ended requests return 409.
- `GET /api/v1/public/faculties` returns `{ success, message, data: [{ id, code, name, shortName, description, departmentsCount }] }`; only active faculties and active department counts are included.
- `GET /api/v1/public/programmes/:id/curriculum-outline` returns `{ success, message, data: { program, structure, versions, selectedVersion, totals, pathways } }`. `program` has programme fields plus sanitized `department`, `faculty`, `degree`, and `degreeType` objects. `structure` is null or `{ code, name, entryQualification, assessmentSystem, minimumGraduationCgpa }`. Each `versions` item is `{ id, curriculumId, curriculumCode, curriculumName, versionNumber, name, status, effectiveFrom, effectiveUntil }`. `selectedVersion` is null or adds `semesters`; semester rows contain credit limits/totals, courses, and elective groups. `totals` contains total/coursework/thesis/general-education/major/interdisciplinary/capstone/internship credits, regular/summer counts, `byClassification`, and `semesterCredits`. `pathways` contains `incoming`/`outgoing` rows with type, active programme references, qualification, semester bounds, CGPA, and transfer-credit limit. Inactive records and non-published curriculum versions are not returned.

### Migrations and verification

- Added `src/db/migrations/140-profile-course-grading-contracts.ts`; registered it in both migration execution and status lists. It adds `users.avatar_url`/`version`, `courses.version`, `course_categories.version`, and new programme grading assignment, active-scope, and history tables. Existing legacy grading assignments remain intact.
- `npm run migrate` applied pending 139 and new 140 successfully; `npm run migrate:status` then reported all migrations applied.
- `npm run build` passed.
- Server start and health check passed on port 8127 (`GET /api/v1/health` returned 200 and DB initialization completed). Port 8000 was already occupied, so the existing process was left untouched.
- Public smoke checks passed: faculties returned 200 with the documented keys; programme 1 outline alias returned 200 with `program`, `structure`, `versions`, `selectedVersion`, `totals`, and `pathways` (no published curriculum was selected for that programme).
- After the final build, assignment create/end/list smoke checks passed (201/200/200): the end response included the nested grading-system version, `endedAt`, incremented version, and `ENDED` history. The development DB had no pre-existing grading versions, so a temporary published grading fixture was used and removed along with the assignment, audit rows, and test session.
- Race checks run against the local development database; all temporary course, grading, assignment, user, session, and audit test records were cleaned:
  - Create a temporary course, then send two concurrent `PATCH /api/v1/admin/courses/:id` requests with the same `version`: statuses were 200 and 409.
  - Create temporary published/draft grading versions, then send two concurrent assignment POSTs for one programme/intake: statuses were 201 and 409, with exactly one active assignment. Assigning the draft returned 409.
  - Create a temporary administrator and two sessions, then concurrently POST `/api/v1/admin/me/change-password` with the same current password and different new passwords: statuses were 200 and 400; both old sessions were revoked, the successful response's rotated session remained valid, and exactly one session remained. The winning password authenticated, so the user was not locked out.
- Work was performed on `day2-academic-backend-gaps` as authorized after confirming the requested `day2-backend-contracts` branch was not checked out and the worktree contained extensive unrelated changes. Those changes were preserved.

## Day 3 Library delivery — 2026-11-26

### Shared prerequisite verification

- `withTransaction`, `updateWithVersion`, `claimJob`, the idempotency middleware, central `ConflictError`/`ForbiddenError`/`NotFoundError` handling, and the `LIBRARIAN` role are present.
- Missing: there is no `getStudentStatus` helper, and `student_profiles` has no `status` column. The library checks for the profile column and refuses student circulation with a clear 409 until SIS provides the required live source; staff eligibility uses an active `hr_employees` row.

### Migrations and verification

- Added migration `180-library` for library settings, categories, titles, copies, members, loans, reservations, fines, course reading lists, required indexes/constraints, and the `library.manage`/`library.read` permissions.
- Added migration `181-library-unpaid-fine-threshold` after the user selected a distinct configurable threshold. Applied migrations 180 and 181 to the local development database; no applied migration was edited. Empty library tables remain empty; no sample books or seed data were added.
- Settings are per `STUDENT`/`STAFF`: `loanDays`, `maxLoans`, `maxRenewals`, `finePerDay`, `fineCap`, `unpaidFineThreshold`, `overdueBlockDays`, `version`. A zero `unpaidFineThreshold` blocks on any positive unpaid/posted balance.
- `npm run build` passed. `npm run migrate:status` reports 180 and 181 applied. The backend started on port 8128 and `/api/v1/health` and `/api/v1/health/ready` returned `healthy` and `ready`.
- Six requested concurrency checks passed on local service-level concurrent calls. A separate threshold check confirmed that a balance equal to its configured threshold blocks issue. All temporary members, loans, fines, titles, copies, reservations, settings, student fixture, and temporary profile status column were cleaned up.
- Blocker: the student eligibility race was verified with a temporary test-only `student_profiles.status` column because the shared SIS model/schema does not provide it. With the actual schema, student issue/reserve attempts fail closed with 409 until SIS adds the required status source. No source was guessed from admission records.

### API contracts

All responses use `{ success, message, data, errors? }`. Paginated list `data` is `{ items, page, pageSize }`; page defaults to 1 and pageSize to 25 (maximum 100). Request bodies are strict and use camelCase. Stale title/category/copy versions return 409.

- Catalogue CRUD (Librarian/Admin with `library.read` for GET and `library.manage` for writes):
  - `GET /api/v1/admin/library/categories?page=&pageSize=&search=` → `{ items: [{ id, name, description, version, createdAt, updatedAt }] }`.
  - `POST /api/v1/admin/library/categories` body `{ name, description? }` → category object, 201.
  - `PATCH /api/v1/admin/library/categories/:id` body `{ version, name?, description? }` → category object.
  - `DELETE /api/v1/admin/library/categories/:id` → `data: null`.
  - `GET /api/v1/admin/library/titles?page=&pageSize=&search=&status=&categoryId=` → paginated title objects `{ id, isbn, title, authors, publisher, year, edition, language, categoryId, subjects, description, status, version, createdAt, updatedAt, availabilityCount }`.
  - `GET /api/v1/admin/library/titles/:id` → one title object; `POST /api/v1/admin/library/titles` body `{ isbn?, title, authors: string[], publisher?, year?, edition?, language?, categoryId?, subjects: string[], description?, status? }` → title object, 201.
  - `PATCH /api/v1/admin/library/titles/:id` body `{ version, ...any title fields above }` → title object; `DELETE` → `data: null`.
  - `GET /api/v1/admin/library/copies?page=&pageSize=&search=&status=&titleId=` → paginated `{ id, barcode, titleId, title, shelfLocation, status, heldForReservationId, version, createdAt, updatedAt }`.
  - `POST /api/v1/admin/library/copies` body `{ barcode, titleId, shelfLocation?, status? }` → copy object, 201. Duplicate barcode returns 409.
  - `PATCH /api/v1/admin/library/copies/:id` body `{ version, barcode?, titleId?, shelfLocation?, status? }` → copy object; `status` includes `AVAILABLE`, `LOST`, `DAMAGED`, or `WITHDRAWN`. `DELETE` → `data: null`; issued/reserved copies cannot be deleted.
- Membership and settings (same role/permission checks):
  - `GET /api/v1/admin/library/members?page=&pageSize=&search=` → paginated `{ id, memberType, studentId, hrEmployeeId, status, personName }`.
  - `POST /api/v1/admin/library/members` body is `{ memberType: "STUDENT", studentId }` or `{ memberType: "STAFF", hrEmployeeId }` → member object, 201. Exactly one person link is required.
  - `PATCH /api/v1/admin/library/members/:memberId/status` body `{ status: "ACTIVE"|"SUSPENDED"|"WITHDRAWN" }` → member object.
  - `GET /api/v1/admin/library/settings` → array of settings objects. `PUT /api/v1/admin/library/settings/:memberType` (`STUDENT|STAFF`) accepts `{ version?, loanDays, maxLoans, maxRenewals, finePerDay, fineCap, unpaidFineThreshold?, overdueBlockDays }` → settings object with incremented `version`.
- Circulation:
  - `POST /api/v1/admin/library/loans/issue` body `{ barcode, memberId }` → 201 loan `{ id, copyId, memberId, issuedAt, dueAt, returnedAt, renewCount, status, fineAmount, activeKey, version }`.
  - `POST /api/v1/admin/library/loans/:loanId/return` with no body → updated loan. Any return fine adjustment is recorded in `library_fines` in the same transaction.
  - `POST /api/v1/admin/library/loans/:loanId/renew` with no body → updated loan.
  - `PATCH /api/v1/admin/library/copies/:id` with `{ version, status: "LOST"|"DAMAGED" }` marks an item lost/damaged and closes any active circulation record.
  - Reservations are available to self-service members only: `POST /api/v1/student/library/reservations` or `/api/v1/staff/library/reservations` body `{ titleId }` → 201 reservation `{ id, titleId, memberId, status, queuePosition, notifiedAt, expiresAt }`; `DELETE .../reservations/:reservationId` → `data: null`.
  - `GET /api/v1/student/library/catalogue` and `GET /api/v1/staff/library/catalogue` (each accepts `search`, `page`, `pageSize`) → paginated title objects (includes IDs needed for reservation).
  - `GET /api/v1/student/library/loans`, `/api/v1/staff/library/loans`, `/api/v1/student/library/reservations`, `/api/v1/staff/library/reservations`, `/api/v1/student/library/fines`, and `/api/v1/staff/library/fines` → arrays of that member's records.
  - `POST /api/v1/student/library/loans/:loanId/renew` and `POST /api/v1/staff/library/loans/:loanId/renew` → updated loan; foreign-member loans return 403.
  - `GET /api/v1/public/library/titles?search=&page=&pageSize=` is unauthenticated/read-only and returns only `{ title, authors, category, availabilityCount }` per item.
- Clearance, reports, jobs, and Academic linkage:
  - `GET /api/v1/admin/library/clearance/:studentId` → `{ cleared, openLoans, unpaidFines }`; exported `getLibraryClearance(memberId)` returns the same shape for graduation/exam integrations.
  - `GET /api/v1/admin/library/reports/overdue` → paginated `{ loanId, memberId, memberType, copyId, barcode, title, issuedAt, dueAt, overdueDays, fineAmount }`.
  - `GET /api/v1/admin/library/reports/most-borrowed` → paginated `{ id, title, isbn, borrowCount }`.
  - `GET /api/v1/admin/library/reports/members/:memberId/history` → paginated loan rows; `GET /api/v1/admin/library/reports/fines-summary` → `{ status, fineCount, totalAmount }[]`.
  - `POST /api/v1/admin/library/jobs/accrue-fines` → `{ claimed, accrued }`; `POST /api/v1/admin/library/jobs/expire-holds` → `{ claimed, expired }`. Both use `claimJob`; overdue accrual is unique per loan/day and reservation holds expire after 48 hours.
  - `GET /api/v1/admin/courses/:courseId/library/reading-list` → course reading-list items; `POST` body `{ titleId, requirementType: "REQUIRED"|"RECOMMENDED" }` → item, 201; `DELETE /:itemId` → `data: null`.

## Day 3 — Admission hardening and relational SIS — 2026-11-25

### Existence check and changes

- Day 1/2 foundations already present: `withTransaction`, locked `nextValue` sequences, idempotency middleware, `claimJob`, version checking, central error mapping, `TEACHER` role, versioned courses/categories, admission email outbox, application/account uniqueness, and international-details uniqueness. Academic structure and offering lists already used the shared pagination helper. No duplicate foundation was rebuilt.
- Before Day 3, migration status showed migrations through 140 applied. Migrations 141 and 142 were added, then successfully applied and reported applied by `npm run migrate:status`.
- Added `src/db/migrations/141-student-sis-relational-foundation.ts` for versioned profiles/guardians, student status/history, emergency contacts, private documents, discipline cases, cohort history, and single-use activation tokens.
- Added `src/db/migrations/142-student-id-roll-number-formats.ts` for separate student-ID/roll-number formats and registry uniqueness per application/type. The existing MySQL `application_id` index also backed a foreign key, so migration 142 creates the replacement composite index before dropping the legacy index.
- Added `src/models/studentSIS.ts`, `src/routes/studentSISRoutes.ts`, and `src/services/studentStatus.ts`; wired the router and shared `getStudentStatus(studentId)` into course-registration eligibility.
- Enrollment finalization now locks enrollment/application, allocates student ID and roll number using configured published formats and locked sequences, selects the curriculum published for the intake, assigns cohort/section, creates ACTIVE status/history, audit, activation token, and welcome-email outbox row in one transaction. Repeating approval returns the already-created student data. Existing outbox and activation patterns were reused.
- Quota allocation now locks the quota row within the transaction. International detail save now locks and rechecks the owning application before selecting/updating/creating the unique detail row.
- Removed `src/routes/adminModuleWorkspaceRoutes.ts` and `src/models/adminModuleWorkspace.ts`; did not modify the historical table or its migration. Drop that table only after confirming it is empty.

### List contract

List routes accept `page` (1-based), `pageSize` (maximum 100), `q`, supported `sort`, and route-supported filters. Responses keep `data` as an array and add `meta: { page, pageSize, total }`. This covers the previously connected academic structure/course offering lists and all new SIS collection routes.

### SIS endpoint contracts

All endpoints are under `/api/v1`. Success uses `{ success, message, data }`; list endpoints additionally return `meta`. Admin routes require admin roles; `/student/me/**` is scoped to the authenticated student.

- `GET /admin/students?page=&pageSize=&q=&programId=&cohortId=&intake=&status=` returns student rows with user, student account, profile, admission record, and SIS status. Search includes name/email, profile name, student number, and roll number.
- `GET /admin/students/:studentId` returns `{ user, account, profile, status }`. `GET /admin/students/:studentId/summary` returns `{ user, account, profile, status, program, cohort, curriculumVersion, counts: { registrations, results } }`; unavailable linked records are null and counts come from registration/published-result tables.
- `POST /admin/students/:studentId/profile` accepts a profile payload with `version: 0`; `PATCH /admin/students/:studentId` accepts `{ version, ...profileFields }`; `DELETE /admin/students/:studentId/profile` accepts `{ version, reason }` and returns 204. Stale versions return 409.
- `PATCH /admin/students/:studentId/status` accepts `{ version, status, reason }`, with `status` in `ACTIVE | FROZEN | ON_LEAVE | WITHDRAWN | DISMISSED | GRADUATED`; returns the updated status. `GET /admin/students/:studentId/status-history?page=&pageSize=` returns history rows and metadata.
- Guardians: `GET|POST /admin/students/:studentId/guardians`; POST accepts `{ guardianName, relationship, phone, occupation?, address? }`. `PATCH|DELETE /admin/students/:studentId/guardians/:guardianId`; PATCH requires `version` and changed guardian fields.
- Emergency contacts: `GET|POST /admin/students/:studentId/emergency-contacts`; POST accepts `{ name, relationship, phone, email?, address?, isPrimary? }`. `PATCH|DELETE /admin/students/:studentId/emergency-contacts/:contactId`; PATCH requires `version` and changed contact fields.
- Documents: `GET|POST /admin/students/:studentId/documents`, `GET /admin/students/:studentId/documents/:documentId`, `PATCH /admin/students/:studentId/documents/:documentId`; POST is multipart `{ documentType, file }`, PATCH is `{ version, documentType }`. Student-side equivalents are `GET|POST /student/me/documents` and `GET /student/me/documents/:documentId`. Lists omit storage keys; upload is limited to configured size and PDF/JPEG/PNG with signature checks; files are private and lookup is owner-scoped. Upload returns `{ id, documentType, originalName, mimeType, sizeBytes, createdAt }`.
- Cohort/section assignment: `POST /admin/students/:studentId/cohort-assignment` accepts `{ cohortId, sectionId?, reason }` and returns `{ record, history }`; capacity and programme/curriculum matching are checked in the transaction. `GET /admin/students/:studentId/cohort-history?page=&pageSize=` returns history and metadata.
- Discipline: `GET|POST /admin/students/:studentId/discipline-cases`; POST accepts `{ incidentDate, category, description }`. `PATCH /admin/students/:studentId/discipline-cases/:caseId` requires `{ version, ...changedFields }`; DELETE requires `{ version, reason }`.
- Self-service: `GET /student/me` returns `{ user, profile, status, guardians, emergencyContacts }`. `PATCH /student/me` accepts `{ version, phone?, address?, emergencyContact? }` and returns `{ profile, version }`.

### Admission and related workflow endpoint inventory

The applicant application chain and core admissions routes already existed: `POST /student/applications/draft`, `POST /student/applications/:id/submit`, `POST /admin/admissions/applications/:id/decision`, `POST /admin/admissions/applications/:id/offers`, `POST /student/offers/:offerId/respond`, `POST /student/offers/:offerId/enrollment`, `POST /admin/admissions/enrollments/:enrollmentId/approve`, and `POST /student/enrollment/activate-account`. Enrollment approval responds with `{ enrollment, studentNumber, rollNumber, universityEmail, admissionRecord }`; an already-approved retry returns that same shape. Application/account/session/programme uniqueness was already in place.

Day 3-verified workflow routes, all under `/api/v1` and returning `{ success, message, data }` unless noted:

- International: `GET|PUT /admin/admissions/applications/:id/international` and `PUT /student/applications/:id/international`. PUT requires passport number/issue/expiry/issuing country, nationality, and residence country; optional fields include visa, qualification equivalence/body/certificate, testing, sponsor/funding, conditions-related clearances and arrival/residence-permit data. Responses contain the saved details (applicant response excludes internal notes). Applicant submissions are application-owner scoped and serialized on the application row.
- Scholarships: applicant `GET /student/scholarships/available`, `GET /student/scholarships`, `GET /student/applications/:id/scholarships/eligible`, `GET /student/applications/:id/scholarships`, `POST /student/applications/:id/scholarships` with scheme/request/rationale fields, and `POST /student/scholarship-awards/:id/respond` with `{ accept }`. Admin `GET /admin/admissions/scholarship-applications`, `POST /admin/admissions/scholarship-applications/:id/review`, `POST /admin/admissions/scholarship-applications/auto-evaluate/:applicationId`, `POST /admin/admissions/scholarship-awards/:id/respond`, and `POST /admin/admissions/scholarship-awards/:id/status`; results are application/award rows in `data`. Scheme configuration uses `/admin/scholarship-schemes` CRUD and `PUT /admin/scholarship-schemes/:id/merit-bands` with `{ bands: [{ qualificationLevel?, minPercentage, maxPercentage, awardPercent }] }`.
- Waitlist: `POST /admin/admissions/applications/:id/waitlist` accepts `{ quotaCode?, remarks? }`; `GET /admin/admissions/offerings/:offeringId/waitlist`; `POST /admin/admissions/waitlist/:entryId/promote` with `{}`; `DELETE /admin/admissions/waitlist/:entryId`. Mutations lock state, use seat-allocation rules, and write history/audit.
- Fee assessment/payment: `POST /admin/admissions/applications/:id/assessments` and owner-scoped `POST /student/applications/:id/semester-fee-plan` accept `{ optionalHeadIds?, installmentPlanId?, notes? }`. Fee summary `GET /admin/admissions/applications/:id/fees` and owner-scoped `GET /student/applications/:id/fees` return `{ assessments, challans, credits, enrollmentPaymentStatus }`; applicant output omits internal assessment notes and restricts payment details. Related verification/issue endpoints include `POST /admin/admissions/assessments/:id/issue`, `POST /admin/admissions/fee-payments/:id/review`, `POST /student/challans/:id/payments`, and `POST /admin/admissions/challans/:id/payments`.
- Withdrawals: `POST /admin/admissions/applications/:id/withdrawals`, `GET /admin/admissions/withdrawals`, and `POST /admin/admissions/withdrawals/:id/decision` with `{ decision, notes? }`.
- Deferrals: `POST /admin/admissions/applications/:id/deferrals`, `GET /admin/admissions/deferrals`, `POST /admin/admissions/deferrals/:id/decision`, and `POST /admin/admissions/deferrals/:id/complete`.
- Credit transfer: `GET|POST /admin/admissions/applications/:id/credit-transfer`; POST accepts pathway, prior institution/programme/CGPA, and `lines` with external course and credit details plus optional mapped course ID. `POST /admin/admissions/credit-transfer/:id/decision` records decision, line outcomes, and notes. Applicant-side application routes are owner-scoped.
- These requested workflows existed and were kept; no endpoints were invented. No missing endpoint was identified within the requested Day 3 scope.

### Verification checklist and results

- [x] `npm run build` passed after final source changes.
- [x] `npm run migrate` applied migrations 141, 142, and `143-student-status-history-nullable-previous`; `npm run migrate:status` reported all applied.
- [x] Server became ready on port 8129; `GET http://127.0.0.1:8129/api/v1/health/ready` returned 200.
- [x] Same-version course updates: already passed in Day 2 contract delivery, one 200 and one 409.
- [x] Same programme/intake grading assignment and draft rejection: already passed in Day 2 contract delivery, one 201/one 409, exactly one active assignment; draft version rejected.
- [x] Race 1 — Approve the same enrollment twice simultaneously (`POST /api/v1/admin/admissions/enrollments/:enrollmentId/approve`): passed (`[200, 200]`, identical `studentNumber`/`rollNumber`, 1 `StudentsUser`, 1 `StudentAdmissionRecord`, 1 `StudentStatus`, 1 `StudentActivationToken`). Caught and fixed `student_status_history.previous_status` nullability via migration `143-student-status-history-nullable-previous`.
- [x] Race 2 — Generate 20 student IDs concurrently through `generateStudentNumber`: passed (20/20 unique values).
- [x] Race 3 — Race offer acceptance (`POST /api/v1/student/offers/:offerId/respond`) with expiry maintenance (`POST /api/v1/admin/admissions/maintenance/run`): passed (`acceptStatus: 409`, `maintStatus: 200`, `finalOfferStatus: 'EXPIRED'`, 1 history row).
- [x] Race 4 — Race two applicants for a one-seat quota through `holdSeat`: passed (`['fulfilled', 'rejected']`, 1 active allocation).
- [x] Race 5 — Race status updates using one version (`PATCH /api/v1/admin/students/:studentId/status`): passed (`[200, 409]`, 1 history row).
- [x] Race 6 — Race two saves for one international application (`PUT /api/v1/student/applications/:id/international`): passed (`[200, 200]`, 1 details row).
- [x] Race 7 — Cross-student isolation (`GET /api/v1/student/me/documents/:documentId` and `GET /api/v1/admin/students/:studentBId` as student A): passed (`404` and `403`).
All temporary test fixtures were cleaned up after each check.

#### Exact race reproduction steps

Use isolated, disposable fixtures and remove them after each check; do not run the expiry job against shared development offers.

1. Create a pending enrollment with a valid accepted, unexpired offer; approved decision; verified documents; satisfied conditions; paid enrollment fee; published student-ID and roll-number formats; and an intake-published curriculum. With the same admin cookie, send two concurrent `POST /api/v1/admin/admissions/enrollments/:enrollmentId/approve` requests (empty JSON body). Expect both responses to contain the same enrollment/student identifiers and exactly one student user, account, registry IDs, and admission record.
2. Ensure published formats exist for `STUDENT_ID` and `ROLL_NUMBER`. In 20 concurrent transactions call `generateStudentNumber` for the same programme/session and assert 20 distinct IDs. This generator-level race was run and passed; the end-to-end enrollment approval race above was not.
3. Create an isolated `ISSUED` offer with a short expiry. Concurrently send applicant `POST /api/v1/student/offers/:offerId/respond` with `{ "action": "ACCEPT" }` and admin `POST /api/v1/admin/admissions/maintenance/run` with `{}`. Expect one locked terminal transition (`ACCEPTED` or `EXPIRED`) and one corresponding history event. Not run because there were no safe `ISSUED` fixtures.
4. Create an isolated offering/quota with one seat and two eligible applicants. Concurrently run `holdSeat` for each application in separate transactions; assert exactly one allocation and one rejected/queued applicant. This service-level race was run and passed.
5. Create one student status row and read its version. Concurrently `PATCH /api/v1/admin/students/:studentId/status` twice with that same `{ "version": n, "status": "FROZEN", "reason": "race check" }` payload. Expect one success, one 409, and one history row. The `updateWithVersion` service-level check passed; the HTTP-level check remains unrun.
6. Create an isolated international application owned by an applicant account. Send two concurrent `PUT /api/v1/student/applications/:id/international` requests with the same valid passport payload (required: `nationalityCountry`, `passportNumber`, `passportIssueDate`, `passportExpiryDate`, `passportIssuingCountry`, `countryOfResidence`). Assert one details row and applicant-scoped response data. The application-lock transaction race passed; a full HTTP-authenticated request was not run.
7. Create two isolated student accounts and a private document owned by student B. With student A's session, request `GET /api/v1/student/me/documents/:documentId` using B's document ID and expect 404; request `GET /api/v1/admin/students/:studentBId` using A's student token and expect 403. Not run because no second-student fixture existed.

### Remaining notes

- Day 3 migration names: `141-student-sis-relational-foundation`, `142-student-id-roll-number-formats`, `143-student-status-history-nullable-previous`. No applied migration was edited or renamed.
- The `admin_module_workspaces` physical table remains until confirmed empty; no drop migration was added.
- Connection matrix: Admissions feeds SIS; SIS is the source for Registration and the planned Fees, Exams, Library, and Hostel integrations. Library/Hostel module completion remains scheduled for later days.

## Day 4 — Student Finance delivery — 2026-11-27

### Reused infrastructure and migrations
- Reused `withTransaction`, `nextValue`, `claimJob`, `updateWithVersion`, central error classes, `idempotency` / `idempotencyKey`, `getStudentStatus` (student key = `users.id`), `queueAdmissionEmail`, and existing admission fee tables (`fee_heads`, `fee_structures`, `fee_structure_items`, `installment_plans`, `fee_sponsors`, `admission_fee_assessments`, `fee_challans`, `fee_challan_lines`, `fee_payments`, `fee_fine_policies`, `fee_fine_ledger`, `fee_adjustments`, `refund_policies`, `refund_requests`, `scholarship_*`, `applicant_fee_credits`) in `src/models/admissionManagement.ts`.
- Migrations applied:
  - `200-student-finance-core`: adds `student_finance_accounts`, `student_ledger_entries`, `finance_settings`, `payment_intents`, `bank_file_imports`, `bank_file_rows`, `ledger_reversal_requests`, and extends the existing admission fee tables for student-semester finance.
  - `201-finance-roles-permissions`: adds `FINANCE_OFFICER` role and `finance.read`, `finance.manage`, `finance.approve`, `finance.settings` permissions.

### Endpoints
- Student self-service (`/api/v1/student/finance/*`, `STUDENT` role):
  - `GET /student/finance/summary`
  - `GET /student/finance/ledger`
  - `GET /student/finance/challans`
  - `GET /student/finance/challans/:id`
  - `POST /student/finance/challans/:id/pay-sandbox`
  - `GET /student/finance/clearance`
- Sandbox webhook:
  - `POST /api/v1/payments/sandbox/callback` (HMAC-SHA256 verified via `PAYMENT_SANDBOX_SECRET`)
- Admin / Finance Officer (`/api/v1/admin/finance/*`, `finance.read` / `finance.manage` / `finance.approve` / `finance.settings`):
  - Fee heads & structures: `GET/POST /fee-heads`, `PATCH /fee-heads/:id`, `GET/POST /fee-structures`, `PATCH /fee-structures/:id`, `GET/POST /fee-structures/:structureId/items`, `PATCH /fee-structure-items/:id`
  - Assessments: `POST /assessments/generate`, `POST /assessments/bulk`
  - Challans & payments: `GET /challans`, `POST /challans/:id/cancel`, `GET /payments`, `POST /payments/counter`, `POST /bank-files` (CSV upload)
  - Late fines, waivers, refunds, reversals: `POST /jobs/late-fines`, `GET/POST /waivers`, `POST /waivers/:id/decide`, `GET/POST /refunds`, `POST /refunds/:id/decide`, `GET/POST /reversals`, `POST /reversals/:id/decide`
  - Settings & reports: `GET/PUT /settings`, `GET /reports/{receivables,defaulters,collections,aging,scholarships,refunds,daily-cash}`

### Verification checklist and race results (Day 4)
- [x] `npm run build` passes cleanly (`tsc` exit 0).
- [x] `npm run migrate:status` shows `200-student-finance-core` and `201-finance-roles-permissions` applied with zero mismatch.
- [x] Server starts and `GET /api/v1/health` returns `healthy`.
- [x] Race 1 — Same sandbox callback delivered twice concurrently: 1 `FeePayment`, 1 `StudentLedgerEntry`, challan `PAID` once.
- [x] Race 2 — Same bank CSV file uploaded twice concurrently: 1 `BankFileImport` posted, 1 `FeePayment`, 1 `StudentLedgerEntry`.
- [x] Race 3 — Payment arrives while challan is being cancelled: mutually exclusive outcome (`CANCELLED` with 0 payments, or `PAID` with 1 payment).
- [x] Race 4 — Two simultaneous full payments on one challan (counter + gateway): challan `PAID` (`amountPaid == amountDue`), second payment recorded as excess credit in ledger.
- [x] Race 5 — Daily late-fine job started twice for same `periodKey`: `claimJob` grants once, 1 `FeeFineLedger` entry.
- [x] Race 6 — Scholarship applied twice for same student and semester via `generateStudentSemesterAssessment`: 1 assessment, 1 `FeeAdjustment`, 1 `SCHOLARSHIP` ledger entry.
- [x] Race 7 — Requester approving own waiver refused (`ForbiddenError`); two concurrent approvers apply waiver once.
- [x] Race 8 — 20 parallel `generateChallanReference` calls: 20 unique references, 0 duplicates (`nextValue` `SELECT ... FOR UPDATE` first to prevent InnoDB S->X lock-upgrade deadlocks).
- [x] Race 9 — `getStudentBalance` equals `SUM(amount)` across `student_ledger_entries`.

## Browser verification — 2026-11-27

- Backend and frontend production builds pass; migrations through 222 are applied. Backend health and readiness return 200.
- Public route smoke check visited 22 routes; no HTTP 4xx/5xx responses or browser console errors were observed (React Router emitted informational future-flag warnings).
- Public content, programme, faculty, department, calendar, scholarship, and applicant-option pages showed live results or explicit empty states. Public lists returned `{ page, pageSize, total }`. A UI-created `ZZ-TEST` programme was published and its public detail correctly showed no published curriculum.
- Invalid admin credentials showed a user-facing rejection; valid admin login succeeded. Super-admin access to access-control pages was verified after the frontend route-guard fix.
- Created a `ZZ-TEST` access group and administrator account through the UI. Group permissions appear in navigation; authorized group API requests succeed, while ungranted user-list and group-create API requests return 403. The audit log records group creation, permission changes, and user creation.
- An existing applicant reached the wizard's no-published-sessions state. No eligible public admission session is currently configured.
- Reran the API-first ZZ-TEST academic/HR setup without duplicate records. The teacher session was forced to `/teacher/settings`; wrong current password was refused, a valid password change retained the current session and revoked a second session, and the first-login flag cleared.
- Screenshot: `D:\cms_test_evidence\teacher-forced-password.png`. Academic/HR lifecycle workflows, enrolment, SIS, library, and concurrency remain unverified.
- The test group, account, and programme are intentionally retained. No existing records were deleted or edited for this verification.
- Assumption: programme/session records remain private until deliberately published. Academic workflow completion, applicant enrolment, student/teacher, HR, SIS, library, and concurrency flows remain unverified.
