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
| Admissions and applicant lifecycle | Existing; connected |
| Academic organisation, programmes and curriculum | Day 2 hardening; connected |
| Course catalogue, offerings and registration | Existing; ownership hardening |
| Student academic records, attendance, progression and GPA | Existing; policy-driven |
| HR employee master, appointments, contracts and payroll | Existing; connected |
| Teacher identity linked to HR | Day 1 implementation |
| Public departments, programmes, calendar, fees, scholarships and careers | Existing endpoints; publication audit |
| Public news/events/FAQ content | Day 1 implementation |
| Notifications and email outbox | Existing; outbox standard |
| Finance | Existing integration surface; Day 4 fine sink |
| Library | Day 3 implementation; student borrowing blocked until SIS status is available |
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
| Admissions | auth, programmes, fees | students and finance | connected |
| SIS/registration | students, offerings, curriculum | attendance, grades, GPA | connected |
| Library | SIS student status, HR active employees | Finance fines, graduation/exam clearance | Day 3; academic-course reading lists |
| Public content | admin, audit | public website | Day 1 |

| Academic backbone | admissions, HR, SIS/registration | admission windows, registration, timetable, exams, results | Day 2 hardening |

Academic connection matrix: Academic feeds Admission (published programme/curriculum and admission windows), Registration (published offerings, section capacity/enrollment), Timetable (rooms, HR teaching assignments, cohorts), Exams (semester and exam windows), and Results (published grading versions and result-declaration windows).

The academic JSON entry in `admin_module_workspaces` is deprecated and is no longer an allowed workspace key. SIS remains supported temporarily through that generic route until SIS moves to relational endpoints.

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

## Daily handoff

Record changed files, migration names, endpoint contracts, verification commands/results, and unresolved blockers here. Never modify or delete an applied migration.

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
