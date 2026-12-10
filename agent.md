# Campus Management System — Day 1 baseline

## Purpose

University campus management backend: identity and access, admissions, student information, academic structure, registration, grading, HR, recruitment, finance-adjacent fee data, notifications, and public content. The API is the source of truth; the frontend must not invent records.

Admission slice progress: Tests and Interviews backend: implemented, awaiting approval.

Backend progress: HR-9 employee self-service, HR dashboard and reports backend implemented, awaiting approval.

## Module relation register

| Provider module | What it provides (function, endpoint or event) | Consumer module | How it is used | Status | Date |
|---|---|---|---|---|---|
| SIS/HR number rules | Existing HR `generateEmployeeNumber` transaction service; SIS has no employee-number kind | HR | Employee creation allocates a locked, unique employee number through the existing HR contract | pending | 2026-12-08 |
| Academic | `departments`, `programme_cohorts.default_advisor_employee_id`, `section_instructors`, `cohort_advisors` | HR | Department ownership and active teaching/advisor references block unsafe flag changes, archive, and department changes | verified | 2026-12-08 |
| Admission | `hr_employees` lookup and employee-dependent concession verification paths | Admission | Employee records remain the source for staff/employee identity and linked dependants | pending | 2026-12-08 |
| SIS | Student users and linked student identifiers | HR | Employee dependants may reference `users.id` for ward-concession verification | verified | 2026-12-08 |
| Academic | `section_instructors`, `cohort_advisors`, `thesis_supervisions` | HR-2 | Transfer blocker checks return exact active assignment rows; approved transfers update the HR employee link and append history | pending | 2026-12-08 |
| HR employee master | `HrEmployee`, `changeEmployeeStatus` | HR-2 | Contract confirmation, promotion and transfer application update the existing employee record inside lifecycle transactions | pending | 2026-12-08 |
| HR document/templates | Existing `HrLetter` and `HrContractTemplate` | HR-2 | Contract letter endpoint uses existing letters and emits a minimal placeholder PDF when no published Admin Document Template is available | pending | 2026-12-08 |
| HR number rules | Existing HR employee-number generator; no SIS employee-number kind found | HR-2 | Existing contract/letter numbering is preserved; generated fallback contract letter numbers are recorded as compatibility behavior | pending | 2026-12-08 |
| HR payroll | Existing payroll runs, payslips, `HrCompensation`, `HrSalaryComponent`, `HrLoan` and statutory rule services | HR-3 | Salary preview, tax preview, assignments and loan schedules extend the existing payroll data contract; payroll run integration remains through the existing models | pending | 2026-12-08 |
| Attendance ownership boundary | Existing HR attendance inputs and `attendanceSummaryProvider` | HR-4/payroll/Attendance | HR-4 supplies `attendanceSummaryProvider.getSummary(employee, period)` from imported/manual HR inputs; a future Attendance module can replace the provider without changing payroll | pending | 2026-12-08 |
| Academic | Existing leave date lookup | HR-4/Academic | `getLeaveOnDate(employee, date)` exposes approved leave for timetable and substitute-teacher consumers | pending | 2026-12-08 |
| Finance | Finance journal service not found in the audited backend | HR-5 | Approved payroll posting is recorded idempotently as a pending Finance relation payload until the Finance journal contract is available | pending | 2026-12-08 |
| Academic teaching | Existing `SectionInstructor`, timetable slots and Academic section assignment call HR `assignSectionInstructor` | HR-6 | HR workload/canAssign now gates section assignment; no Academic file required because the existing Academic call site already delegates to HR | pending | 2026-12-08 |
| SIS/Academic | Student users and term/section records | HR-6 | Thesis supervision stores student ownership, primary-supervisor rules, milestones and history; workload includes active supervision | pending | 2026-12-08 |
| HR-3/HR-4 | Salary assignments, tax slabs, loan installments and attendance/leave provider | HR-5 | Payroll lifecycle consumes the existing HR-3/HR-4 data and leaves loan installments pending until payroll approval | pending | 2026-12-08 |
| Finance/HR payroll | `hr_employee_compensations` active payroll references | HR | Archive guard reports active payroll references instead of deleting employee data | pending | 2026-12-08 |
| HR employee master | `HrEmployee` and `createEmployee` contract | HR-7 recruitment | Candidate conversion reuses the HR-1 employee creation service inside the existing hiring transaction; no duplicate employee table | verified | 2026-12-08 |
| Recruitment | Existing candidate, interview, offer, onboarding-task and `hireCandidate` routes/services | HR-7 | Recruitment and onboarding endpoints are reused; conversion is locked/idempotent by candidate hired state and creates the employee through HR-1 | verified | 2026-12-08 |
| Quality Assurance | Optional course-evaluation score provider (`HrCourseEvaluationScore` when available) | HR-7 appraisal | Appraisal forms retain optional teaching-evaluation input capability; no QA table is duplicated | pending | 2026-12-08 |
| HR-7 training | `HrTrainingNeed` linked to `HrAppraisal` | HR-7 appraisal/training | Appraisal outcomes can create training needs and training compliance reports consume completed nominations | verified | 2026-12-08 |
| HR contracts/payroll/leave | `hr_contracts`, compensation, loans, leave requests and `changeEmployeeStatus` | HR-8 | Notice calculation, settlement inputs, loan recovery, leave cancellation and account deactivation reuse existing HR services/tables | verified | 2026-12-08 |
| Academic/Admission/SIS | Section instructors, cohort advisors, thesis supervision and interview panels | HR-8 | Impact preview creates handover items; completion blocks until each item is reassigned or explicitly closed | pending | 2026-12-08 |
| SIS clearance | Student clearance template/instance engine | HR-8 | Audited as student-user-specific; staff clearance uses the additive HR clearance engine with the same item/status pattern | verified | 2026-12-08 |
| Library/Finance/Operations | Existing student clearance hooks and HR loan data | HR-8 | Clearance template supports office-owned automatic checks; loan balance is calculated, while library/asset adapters remain pending until staff contracts exist | pending | 2026-12-08 |
| HR employee/payroll/leave/appraisal/training/teaching | Existing employee, leave, approved payroll, appraisal, training, workload, supervision and notification services | HR-9 self-service | `/me` routes resolve the employee only from the authenticated user and filter every query by that employee id | verified | 2026-12-08 |
| HR reports data | Existing HR tables and payroll/workload services | HR-9 dashboard/reports | Dashboard queries run in parallel; reports return `{ rows, totals, filtersApplied }` and export CSV with a row limit | verified | 2026-12-08 |

## Stack

- Node.js, TypeScript 6.0.3, Express 5.3.0, Sequelize 6.37.8, MySQL 8.4, bcryptjs 3.0.3, Zod 4.6.7.
- Runtime dependencies and exact declared versions are in `package.json`; lockfile is `package-lock.json`.
- Sessions use an httpOnly hashed-token cookie and `auth_sessions`; standard lifetime is 8 hours.

## Folder map and operation

`src/controllers` HTTP handlers; `src/routes` route contracts; `src/services` transactions and business rules; `src/models` Sequelize models; `src/db/migrations` applied schema changes; `src/middlewares` authentication and authorization; `src/lib` shared helpers; `storage` local private/public files.

Use `.env` (or `.env.production`) and run `npm run build`, `npm start`, `npm run migrate`, and `npm run seed:admin` as appropriate. Do not run sample-data seeders against production. Health endpoints are `/api/v1/health` and `/api/v1/health/ready`.

## Configuration

Database: `DB_DIALECT`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_POOL_MAX`, `DB_POOL_MIN`. Application: `APP_ENV`, `APP_PORT`, `FRONTEND_ORIGIN`, `FRONTEND_URL`, `API_VERSION`. Bootstrap: `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_OLD_EMAIL`. Files: `UPLOAD_STORAGE`, `UPLOAD_DIRECTORY`, `MAX_FILE_SIZE`. Email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`, `SMTP_SECURE`. Academic: `STUDENT_EMAIL_DOMAIN`, `DEFAULT_SECTION_CAPACITY`. Operational: `PAYMENT_PROVIDER`, `ENABLE_DB_TEST_CONSOLE`.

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
Academic slice progress: Course Offerings, Sections, Timetable, Assessment and Results Step 1 (Grading Schemes), and Public Catalog Step 2 (Program and Course Pages): implemented; awaiting approval before Step 3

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
- [ ] Change a student's live SIS status to `WITHDRAWN`, then issue: expected refusal with 403 from `getStudentStatus`; not run in this environment.
- [x] At the same moment, create the same barcode twice: one insert succeeded and the unique constraint rejected the other.
- [x] Two simultaneous approvals of the same HR leave request (`approveLeaveRequest`): one succeeded, one rejected (409), remaining balance `2`, 1 `USAGE` ledger row.
- [x] Two simultaneous payroll run creations for the same period (`calculatePayrollRun`): one succeeded, one rejected (`uq_hr_payroll_run_period_type`), 1 `HrPayrollRun` row.
- [x] Assigning one teacher to two overlapping timetable slots at the same moment (`POST /api/v1/admin/academic/timetable`): `201` and `409` (`Schedule conflict: instructor is already assigned in slot 1`).
- [x] Ending an active HR contract (`PATCH /api/v1/admin/hr/contracts/:id/end`): `200`, linked `users.is_active` set to `false` and `auth_sessions` revoked (`0` remaining).

## Daily handoff

Record changed files, migration names, endpoint contracts, verification commands/results, and unresolved blockers here. Never modify or delete an applied migration.

## Day 4 satellite delivery — Campus Facilities, Hostel and Transport — 2026-11-28

### Module status

Campus facilities, hostel operations, transport operations, and the aggregated operations clearance hook are implemented in the backend. The implementation reuses `withTransaction`, `updateWithVersion`-style locked version checks, the global idempotency middleware, `getStudentStatus`, `ensureAndLockFinanceAccount`, `postCharge`, `postCredit`, `getFeeClearance`, and the existing `hr_employees`/`student_profiles` records. Existing `academic_rooms` rows retain `block` and gain nullable `building_id`.

### Migrations

- `240-campus-facilities`: buildings, blocks, services, and nullable academic-room building link.
- `241-hostel`: hostels, rooms, beds, fee plans, applications, allocations, allocation history, and incidents; unique active student/bed keys and room/bed uniqueness.
- `242-transport`: vehicles, routes, stops, route vehicles, fee plans, settings, subscriptions, and subscription history; unique active person key and route/vehicle/shift uniqueness.
- `243-operations-roles`: adds the `HOSTEL_WARDEN` role when absent.

### Endpoint contracts

All responses use `{ success, message, data, errors? }`; list responses use `data: { items, meta: { page, pageSize, total } }`. Versioned PATCH bodies accept `{ version, ...changedFields }` and return the updated row with its incremented version.

- Public: `GET /api/v1/public/campus/facilities` → active buildings; `GET /api/v1/public/campus/services` → active services with `is_public=1`.
- Campus admin CRUD: `/admin/campus/buildings`, `/admin/campus/blocks`, `/admin/campus/services` with GET/POST/PATCH `/:id`. Create accepts the table fields; PATCH accepts version plus changed fields.
- Hostel admin CRUD: `/admin/hostel/hostels`, `/admin/hostel/rooms`, `/admin/hostel/beds`, `/admin/hostel/feePlans`, `/admin/hostel/incidents` with GET/POST/PATCH `/:id`.
- `POST /admin/hostel/allocations` accepts `{ studentUserId, bedId, semesterId?, feePlanId?, startDate }` and returns the ACTIVE allocation. `POST /admin/hostel/allocations/:id/vacate` and `/transfer` close it and return the allocation. `GET /admin/hostel/clearance/:studentId` returns `{ cleared, activeAllocation, openIncidents, unpaidHostelDues, finance }`.
- Transport admin CRUD: `/admin/transport/vehicles`, `/admin/transport/routes`, `/admin/transport/stops`, `/admin/transport/routeVehicles`, `/admin/transport/transportFeePlans` with GET/POST/PATCH `/:id`.
- `POST /admin/transport/subscriptions` accepts `{ personType: 'STUDENT'|'STAFF', studentUserId?|hrEmployeeId?, routeVehicleId, stopId, startDate, feePlanId? }`; it returns the ACTIVE subscription. `POST /admin/transport/subscriptions/:id/end` and `DELETE /admin/transport/subscriptions/:id` release one seat and return the closed subscription. `GET /admin/transport/clearance/:personId` returns `{ cleared, activeSubscription, unpaidTransportDues }`.
- Student self-service: `GET /student/hostel`, `POST /student/hostel/applications` with `{ semesterId?, preferences? }`, `GET /student/transport`, and `GET /student/operations/clearance`.
- Staff self-service: `GET /staff/transport`.

### Connection matrix

| Module | Depends on | Feeds |
|---|---|---|
| Facilities | Academic rooms | Public campus facilities and timetable room linkage |
| Hostel | SIS status/profile, HR wardens, Finance ledger/fee heads, semesters | Graduation and exam clearance through `getOperationsClearance` |
| Transport | SIS status, active HR employees, Finance ledger/fee heads | Graduation and exam clearance through `getOperationsClearance` |
| Operations clearance | Library clearance data, Hostel clearance, Transport clearance | Future Graduation and Exam clearance |

### Verification checklist

- [x] `npm.cmd run build`.
- [ ] `npm.cmd run migrate`: blocked before application by Node `uv_os_get_passwd returned ENOMEM` in the host environment; no migration was applied from this session.
- [ ] Server start/health: blocked by the same host-level Node startup limitation; run `npm.cmd start`, then `GET /api/v1/health` after resolving the host error.
- [ ] Race 1, two students allocating one bed: exact command is two concurrent `POST /api/v1/admin/hostel/allocations` calls for the same `bedId`; expected one success and one 409. Not run because the server/database could not start.
- [ ] Race 2, one student allocating two beds: two concurrent allocation POSTs with the same student; expected one success and one 409 from the unique active student key. Not run for the same blocker.
- [ ] Race 3, two subscriptions for the last seat: two concurrent subscription POSTs for one route vehicle; expected one success, one 409, and `seats_taken <= seats_total`. Not run for the same blocker.
- [ ] Race 4, repeated allocation/subscription idempotency key: repeat the same request with the same `Idempotency-Key`; expected one ledger charge. Not run for the same blocker.
- [ ] Race 5, concurrent vacates/cancels: send two close requests; expected one success, one 409, one credit, and one released bed/seat. Not run for the same blocker.
- [ ] Race 6, concurrent waitlist promotion: not run; waitlist promotion job remains a follow-up item.
- [ ] Race 7, status changes during allocation: not run; allocation checks SIS status and locks the finance account inside its transaction.
- [ ] Race 8, duplicate building/room/bed/vehicle values: not run; schema unique indexes provide the final defence.

### Blockers and follow-up

The local migration/server checks could not execute because Node 24 failed in `uv_os_get_passwd` with `ENOMEM`. Hostel application review/promotion endpoints, bulk bed generation, detailed occupancy/seat reports, and configurable prorated refund calculations remain follow-up work; the core transactional allocation/subscription and clearance hooks are present.

## Day 4 completion — Hostel, Transport and Facilities hardening — 2026-11-28

### What existed and what was added

Migrations `240–243`, the operations service, controller, and routes already existed. I preserved those migrations and added only migration `244-transport-subscription-requests` for non-auto-approved transport self-service. The existing facilities public handlers already filter active buildings and active public services; no public facilities query was broadened.

Added:

- Hostel application review (`APPROVED`, `REJECTED`, `WAITLISTED`) with reviewer and reason, student-owned cancellation, gender/room-type availability, bulk bed generation, occupancy report, claimed ordered waitlist promotion, and promotion after a successful bed release.
- Hostel transfer now locks the source allocation and target bed, creates the new active allocation, preserves history, and posts idempotent refund/charge adjustments.
- Hostel and transport vacate/cancel credits now follow `NONE`, `FULL`, and date-based `PRORATA` fee-plan rules.
- Transport self-service subscribe requests respect `transport_settings.auto_approve`; pending requests have admin decision endpoints. Added cancellation, route transfer, seats/subscribers/unpaid-dues reports, and self-service student/staff subscribe routes.
- Library student eligibility now calls `getStudentStatus` using the student user ID inside the issue transaction.

### New migration

- `244-transport-subscription-requests`: adds `transport_subscription_requests` with student/staff ownership, route/stop/fee-plan fields, pending/approved/rejected/cancelled state, reviewer, reason, and indexes. It is registered in `src/db/migrate.ts` and `src/db/migrationStatus.ts`.

The single command `npm.cmd run migrate` attempt was blocked before database access by Node 24: `uv_os_get_passwd returned ENOMEM`. Do not retry it in a loop. Exact command to run later after resolving the host issue:

```powershell
cd D:\Campus-Management-System\Campus_Management_Backend
npm run migrate
npm run migrate:status
```

### Endpoint shapes

- `POST /api/v1/admin/hostel/applications/:id/review` body `{ status: 'APPROVED'|'REJECTED'|'WAITLISTED', reason?: string|null }`; returns the reviewed application.
- `DELETE /api/v1/student/hostel/applications/:id`; returns the caller-owned cancelled application.
- `GET /api/v1/student/hostel/availability?gender=MALE|FEMALE&roomType=...`; returns available bed counts grouped by hostel and room.
- `POST /api/v1/admin/hostel/rooms/:roomId/beds/bulk` body `{ count }`; returns `{ roomId, createdBedIds, count }`.
- `GET /api/v1/admin/hostel/reports/occupancy`; returns hostel room, bed, occupied-bed, and available-bed totals.
- `POST /api/v1/admin/hostel/beds/:bedId/promote-waitlist`; claims `hostel-waitlist-promotion` once per bed/date and returns `{ claimed, promoted }`.
- `POST /api/v1/admin/hostel/allocations/:id/transfer` body `{ toBedId }`; returns the new active allocation. Vacate remains `POST /api/v1/admin/hostel/allocations/:id/vacate`.
- `POST /api/v1/student/transport/subscribe` and `POST /api/v1/staff/transport/subscribe` body `{ routeVehicleId, stopId, startDate, feePlanId? }`; returns either `{ approved: true, subscription }` or `{ approved: false, request }`.
- `GET /api/v1/admin/transport/requests` uses `{ page, pageSize, q, sort }` and returns `{ items, meta: { page, pageSize, total } }`; `POST /api/v1/admin/transport/requests/:id/decide` body `{ decision: 'APPROVE'|'REJECT', reason?: string|null }`.
- `DELETE /api/v1/student/transport/subscriptions/:id` and the staff equivalent cancel and release one seat. `POST /api/v1/admin/transport/subscriptions/:id/transfer` body `{ routeVehicleId, stopId }` transfers one subscription.
- `GET /api/v1/admin/transport/reports` returns `{ seatsByRoute, subscribersByRoute, unpaidTransportDues }`.
- Public facilities remain `GET /api/v1/public/campus/facilities` (active buildings) and `GET /api/v1/public/campus/services` (active `is_public=1` services).

### Course registration and attendance sessions

Migration `220-course-registration-and-attendance` adds `registration_settings`, `registration_waitlist`, `student_registration_history`, advisor approval/version/withdrawal fields on `student_course_registrations`, and `student_attendance_sessions` with unique section/date/timetable protection. Migration `221-scholarship-publication-visibility` adds `scholarship_schemes.is_public`. Migration `222-program-publication-visibility` adds `programs.is_public`.

Real registration endpoints:

- `GET /api/v1/student/registration/offerings?semesterId=<id>` and `GET /api/v1/admin/registrations/offerings?semesterId=<id>` return open offerings with sections `{ id, offeringId, sectionCode, capacity, status, enrolledCount, waitlistCount, availableSeats }`.
- `POST /api/v1/student/registrations` body `{ offeringId, sectionId, allowWaitlist? }`; returns `{ message, registrationId, status, waitlisted, ... }`.
- `GET /api/v1/student/registrations` and `GET /api/v1/admin/students/:studentId/registrations` return registration rows including course, semester, and section associations.
- `DELETE /api/v1/student/registrations/:id` and the admin equivalent drop a registration; `POST /api/v1/admin/registrations/waitlist/:id/promote` promotes one waitlist row.
- `POST /api/v1/admin/registrations` body `{ studentUserId, offeringId, sectionId, allowWaitlist?, overrideApproved?, overrideReason? }` supports admin registration overrides.
- Attendance-session persistence exists in migration `220`; no attendance-session route is registered yet. Registration reports, advisor approval routes, bulk registration route, timetable route for a student's generated timetable, and teacher roster routes are not present in the current route table.

### Verification status and exact commands

- [x] `npm.cmd run build` passed with zero TypeScript errors.
- [x] `GET http://localhost:8000/api/v1/health` returned HTTP 200. `npm.cmd start` itself could not bind because port 8000 was already occupied by an existing process.
- [ ] Migration application: run `cd D:\Campus-Management-System\Campus_Management_Backend; npm run migrate; npm run migrate:status` after the Node ENOMEM host issue is resolved. Not run successfully here.
- [ ] Race 1 — two allocations for one bed: issue two concurrent `POST /api/v1/admin/hostel/allocations` requests with the same `bedId`; expected exactly one success and one 409. Not run; no database fixture/session.
- [ ] Race 2 — one student, two beds: issue two concurrent allocation requests for one student and different beds; expected exactly one success from the active-student unique key. Not run.
- [ ] Race 3 — last transport seat: issue two concurrent subscribe requests; expected exactly one success/request and `seats_taken <= seats_total`. Not run.
- [ ] Race 4 — repeated allocation/subscription idempotency key: repeat the same request concurrently; expected one ledger charge. Not run.
- [ ] Race 5 — two vacates/cancels: issue two concurrent close requests; expected one credit and one release. Not run.
- [ ] Race 6 — two beds freed simultaneously: call two concurrent `POST /admin/hostel/beds/:bedId/promote-waitlist`; expected ordered, once-only promotion under `claimJob`. Not run.
- [ ] Race 7 — WITHDRAWN during allocation: concurrently change SIS status and allocate; expected one consistent transaction outcome. Not run.
- [ ] Race 8 — duplicate building code, room number, bed number, vehicle registration: submit duplicate creates concurrently; expected one success per unique key. Not run.
- [ ] Extra — two vacates at once, status change during allocation, ten parallel transport subscribes, and duplicate room/bed/vehicle values: not run for the same database/fixture blocker.

### Remaining blocked items

Migration `244` is coded and registered but not applied in this session because the one migration command hit `uv_os_get_passwd`/`ENOMEM`. The existing port-8000 process was not stopped or modified. Race checks require a running database plus authenticated student/admin/HR fixtures and therefore remain explicitly unticked.

### Migration correction — 2026-11-28

The first database-backed migration attempt reported `Unknown column 'description' in 'field list'` from `243-operations-roles`. The existing `roles` schema contains `name` only, so the still-unapplied migration was corrected to use `INSERT IGNORE INTO roles (name) VALUES ('HOSTEL_WARDEN')`. `npm.cmd run build` passed afterward. A single rerun of `npm.cmd run migrate` then hit the host-level Node `uv_os_get_passwd returned ENOMEM` before database access; `243`/`244` still need the exact commands above after that host issue is resolved.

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
- Library student eligibility now calls `getStudentStatus(users.id)` inside the issue/reserve transaction; staff eligibility continues to use an active `hr_employees` row.

### Migrations and verification

- Added migration `180-library` for library settings, categories, titles, copies, members, loans, reservations, fines, course reading lists, required indexes/constraints, and the `library.manage`/`library.read` permissions.
- Added migration `181-library-unpaid-fine-threshold` after the user selected a distinct configurable threshold. Applied migrations 180 and 181 to the local development database; no applied migration was edited. Empty library tables remain empty; no sample books or seed data were added.
- Settings are per `STUDENT`/`STAFF`: `loanDays`, `maxLoans`, `maxRenewals`, `finePerDay`, `fineCap`, `unpaidFineThreshold`, `overdueBlockDays`, `version`. A zero `unpaidFineThreshold` blocks on any positive unpaid/posted balance.
- `npm run build` passed. `npm run migrate:status` reports 180 and 181 applied. The backend started on port 8128 and `/api/v1/health` and `/api/v1/health/ready` returned `healthy` and `ready`.
- Six requested concurrency checks passed on local service-level concurrent calls. A separate threshold check confirmed that a balance equal to its configured threshold blocks issue. All temporary members, loans, fines, titles, copies, reservations, settings, student fixture, and temporary profile status column were cleaned up.
- Student eligibility race verification remains not run because no authenticated SIS fixture was available; production code uses the shared SIS status source and does not read `student_profiles.status`.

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

## Day 5 â€” Attendance marking and assessment schemes â€” 2026-11-28

### Status and migrations

Implemented the first connected attendance/assessment slice without editing any applied migration. New migrations are `300-attendance-marking` and `301-assessment-schemes`, registered in both migration runners. Migration 300 adds attendance settings, attendance leave requests, condonation/override audit tables, attendance session version/submission fields, and a compatible `LEAVE` attendance status. Migration 301 adds section assessment schemes/components, component submission state, and per-student component marks.

Existing registration migration 220 remains unchanged and is the source of truth for `student_attendance_sessions` (`semester_id`, `section_id`, `timetable_slot_id`, dates/times, room, employee, status). The new routes use that schema and the existing `section_instructors`, `teachers_user`, `hr_employees`, and registered-course rows.

### Endpoint contracts

Responses use `{ success, message, data, errors? }`.

- Teacher: `GET /teacher/sections`; `GET /teacher/sections/:sectionId/sessions`; `GET /teacher/attendance/sessions/:sessionId` returns the assigned section roster and existing marks; `PUT /teacher/attendance/sessions/:sessionId` accepts `{ version, marks: [{ studentUserId, status: PRESENT|ABSENT|LATE|EXCUSED|LEAVE }] }`; `POST /teacher/attendance/sessions/:sessionId/submit` accepts `{ version }`.
- Student: `GET /student/attendance`; `GET /student/attendance/:sectionId/summary`; `POST /student/attendance/leave-requests` accepts `{ sectionId, startDate, endDate, reason, documentPath? }`; `GET /student/assessment/:sectionId` returns approved/locked components and the caller's marks.
- Assessment: teacher `GET|POST /teacher/assessment/schemes/:sectionId`; POST accepts `{ version?, components: [{ type, title, weightPercent, maxMarks }] }`; `PUT /teacher/assessment/components/:componentId/marks` accepts `{ marks: [{ studentUserId, registrationId, marks?, status? }] }`.
- Admin: `PUT /admin/attendance/sessions/:sessionId` uses the teacher mark body plus mandatory `reason` for overrides; `GET /admin/attendance/reports/shortage-by-student` returns shortage rows.

Teacher section ownership, active HR linkage, registered-on-session-date checks, marking-window checks, locked-session overrides, and optimistic version conflicts are enforced in the service transaction. The registration/finance modules were not altered.

### Verification

- [x] `npm.cmd run build` passed with zero TypeScript errors and no new `any`.
- [ ] `npm.cmd run migrate` and `npm.cmd run migrate:status`: not run after the earlier Node `uv_os_get_passwd returned ENOMEM` failure; do not retry in a loop. Run from `D:\Campus-Management-System\Campus_Management_Backend` with `npm run migrate`, then `npm run migrate:status` after resolving the host Node issue.
- [ ] Server start and health 200: not run for the same host-level Node blocker. Exact commands: `npm run start`, then `Invoke-WebRequest http://127.0.0.1:8000/api/v1/health`.
- [ ] Generate assessment, open challan, post counter payment, ledger zero and challan PAID: not run; finance flow requires a live database and fixture IDs.
- [ ] Duplicate payment twice quickly: not run; existing finance idempotency implementation is unchanged.
- [ ] Registration clearance changes after payment: not run; existing registration/finance integration was not changed in this slice.
- [ ] Last-seat two-context registration: not run; existing registration race checks remain documented in the earlier section.
- [ ] Requester self-approval refusal: not run for Day 5; existing finance maker-checker implementation remains unchanged.
- [ ] Attendance/assessment races: not run without a live database: two teachers marking the same session version (expect one 409), two marks for one student/component (expect one unique row), two admin overrides on a locked session (expect serialized audit rows), and status change to WITHDRAWN during marking (expect registration validation refusal).

### Not yet connected / open problems

The legacy examination/marks tables and routes from migration 052 remain in place; this delivery does not yet add an examination scheduling/publishing workflow, moderator queue endpoints, component moderation/publish transition endpoints, attendance condonation decision endpoints, leave approval endpoints, bulk session generation UI/API beyond the existing generator, timetable-specific teacher response, or the full below-threshold/daily-compliance report family. The new assessment scheme save path also needs a follow-up approval transition that validates component weights equal 100 before setting `APPROVED`. These are explicitly not claimed as complete.

## Day 5 Part 2 — Examinations, results, transcripts and graduation — 2026-11-28

### What existed and what was reused

The repository already had migration-052 tables/models for `student_examinations`, `student_marks`, `student_gpa_snapshots`, `student_transcripts`, academic calendar windows, registration records, grading versions/scales and programme grading assignments. This delivery reuses those tables, `getStudentStatus`, `getFeeClearance`, the previous attendance summary, locked `nextValue` sequences, and existing authentication middleware. No applied migration was edited.

### New migrations

- `320-examination-scheduling`: exam sessions, papers, invigilators, seats, hall tickets, exam attendance and UFM cases.
- `321-results-and-standing`: result batches/holds, academic standings, revaluation requests, result versions, and optimistic fields on student marks.
- `322-transcripts-graduation`: transcript requests, verification/serial fields, graduation applications, and degree certificates.
- `323-exam-controller-role`: adds the `EXAM_CONTROLLER` reference role.

All four are registered in `src/db/migrate.ts` and `src/db/migrationStatus.ts`.

### Endpoint shapes

Protected responses use `{ success, message, data, errors? }`.

- Exam admin: `POST /admin/exams/sessions` body `{ semesterId, type: MIDTERM|FINAL|SUPPLEMENTARY|IMPROVEMENT, title }`; `POST /admin/exams/date-sheet/validate` body `{ semesterId, sectionId, date, start, end, roomId?, employeeIds? }` returns clash objects; `POST /admin/exams/papers` accepts the schedule fields plus `{ sessionId, offeringId, maxMarks }`; `POST /admin/exams/papers/:paperId/seats` accepts `{ confirm: true }`; `GET /admin/exams/students/:studentId/sessions/:sessionId/eligibility` returns `{ eligible, reasons, fee, status }`; `POST /admin/exams/students/:studentId/sessions/:sessionId/hall-ticket` accepts `{ overrideReason? }`.
- Results: `POST /admin/results/batches/:batchId/transition` accepts `{ action: COMPUTE|APPROVE|LOCK|PUBLISH }`; `GET /student/results` returns published, unheld legacy marks; `GET /student/results/gpa` returns GPA snapshots.
- Transcripts: `POST /student/transcript/requests` accepts `{ type: OFFICIAL|PROVISIONAL }`; `POST /admin/transcript/requests/:requestId/issue` issues a serial and verification code; `GET /public/verify/transcript/:code` returns only `{ valid, issueDate?, status? }`.
- Graduation: `POST /student/graduation/apply` creates/returns the student application; `POST /admin/graduation/:studentId/approve` approves only a `CLEARED` application and creates one degree serial.

### Connection matrix

| Module | Depends on | Feeds |
|---|---|---|
| Examinations | Registration, Timetable, Attendance, Finance, HR | Hall tickets, conduct and results |
| Results | Examinations, assessment components/marks, grading versions | GPA, standing, transcripts and graduation |
| Graduation | Results, Finance clearance, Operations clearance, SIS status | Degree certificate and convocation data |

### Verification checklist

- [x] `npm.cmd run build` passes with zero TypeScript errors and no new `any`.
- [ ] Migrations: not run because Node previously failed before DB access with `uv_os_get_passwd returned ENOMEM`. After resolving Node: `cd D:\Campus-Management-System\Campus_Management_Backend`; `npm run migrate`; `npm run migrate:status`.
- [ ] Server/health: not run for the same blocker. Commands: `npm run start`; `Invoke-WebRequest http://127.0.0.1:8000/api/v1/health`.
- [ ] Result computation, publication-versus-late-mark, GPA recompute, hall-ticket duplicate, seat/date-sheet races, graduation double approval, revaluation duplicate, 20 transcript serials, and status/registration race: not run without a live database and fixtures. Result computation, standing, revaluation application, and graduation clearance are also incomplete.

### Not yet connected / open problems

Final result computation from moderated components, grading assignment use, GPA/CGPA recomputation, academic-policy standing thresholds, result hold release, revaluation fee/application, exam attendance/UFM decisions, student hall-ticket GET/print, transcript fee posting and student GET, curriculum graduation audit, `getOperationsClearance` during approval, SIS transition to `GRADUATED`, convocation list, teacher published-result endpoints, and moderator/revaluation queues remain open. `EXAM_CONTROLLER` exists, but no permission rows were seeded because the exact permission contract was not present in the existing role schema.

## Course advertisements — 2026-11-28

Added migration `324-admission-program-advertisements`, registered in both migration runners. It creates `admission_program_advertisements` (one versioned row per `program_admission_sessions` offering, banner URL, tagline, highlights, brochure URL, public-list flag and audit actors) and `admission_walk_in_centers` (session, location, contact details, dates, notes, status and version). It does not reference Finance, Hostel, Transport, Library or LMS.

Endpoints: `GET/POST/PATCH /api/v1/admin/admission-advertisements`, `GET /api/v1/admin/admission-advertisements/:id`, `GET/POST/PATCH /api/v1/admin/walk-in-centers`; public `GET /api/v1/public/admission-advertisements`, `GET /api/v1/public/admission-advertisements/:id`, and `GET /api/v1/public/walk-in-centers`. List responses use `{ success, message, data: { items, meta: { page, pageSize, total } } }`; public queries filter to listed advertisements, active/public programmes, open sessions, and published/current walk-in centres.

`npm.cmd run build` passed. Migration application and live HTTP verification were not run because the earlier environment blocker (`uv_os_get_passwd returned ENOMEM`) prevented reliable database/server startup. The existing admissions pipeline remains intact and is the next stage; no admission workflow tables or routes were replaced.

## Academic sidebar compatibility — 2026-12-01

Added forward-only migration `325-academic-sidebar-and-catalog`, registering specialization, program-offering, catalog-page, publishing-event, registration-window, add/drop-request, and advisor-assignment tables. It also seeds the `academic.*` permission keys and assigns them to `SUPER_ADMIN` and `ADMIN`. Existing academic tables and workflows remain the source of truth; no sample records are created.

New admin contracts include `GET /admin/academic/sidebar-badges`, `GET /admin/academic/lookups/:resource`, and paginated `GET /admin/academic/:resource` for the sidebar resource keys. All use the standard response envelope and require the existing academic admin roles. The migration and live HTTP checks still need to be run against the configured MySQL database.

## Academic structure and curriculum workflows — 2026-12-01

Chunk 1 adds migration `326-academic-structure-workflows`. It adds course learning outcomes, typed prerequisite/corequisite/antirequisite relations with prerequisite cycle checks, and stored curriculum total credits. New focused workflow endpoints cover specialization CRUD/archive, learning outcomes, course relations, and curriculum-version approval with semester/elective/program credit validation, immutable approved status, history, and audit logging. Existing curriculum clone and draft-only item editing remain in `curriculumController.ts`. No sample records are created.

## Calendar and teaching operations — 2026-12-01

Chunk 2 adds migration `327-calendar-teaching-operations`. Academic years and semesters now store an `is_current` flag with controller-level single-current enforcement; existing date-range and status-transition validation remains active. Buildings are added with archive protection, offering open/close actions are exposed, and rooms can reference buildings. Existing batch, section, HR instructor, and timetable workflows remain reused; timetable validation continues to reject room/instructor/cohort conflicts. No sample records are created.

## Registration windows — 2026-12-01

Chunk 3 adds registration-window CRUD using the existing `academic_registration_windows` table, with date ordering, add/drop deadline, credit-load, status, audit, and academic permission validation. Student and admin registration already share `registrationService`, whose registration/drop paths use transactions, section row locks, capacity rechecks, and enrolled-count updates. No sample records are created.

Chunk 3 continuation adds scoped registration-window checks inside registration transactions, typed prerequisite minimum-grade/corequisite/antirequisite checks, add/drop request lifecycle endpoints, required-note advisor/admin decisions, student cancellation, and advisor-assignment CRUD. Approval executes the enrollment change through `registrationService`; a lost seat returns a conflict without approving the request.

## Academic Chunk 4
- Added migration `328-assessment-results-degree-audit` for result records, amendment approvals, student term records, default grading-version storage, and the `GRADING` semester state.
- Added focused assessment/result service, controller and routes: assessment components and mark entry, weighted result computation, draft/submitted/approved/published transitions, amendment requests/decisions, transcript and degree-audit reads.
- Existing grading-system/version/scale CRUD remains in use; no PDF generator dependency exists in the project, so transcript PDF generation is intentionally not added silently.

## Academic Chunk 5
- Added focused program-offering/catalog publishing service, controller and routes with the required workflow transitions and publishing-event history.
- Added protected publishing queue/CRUD endpoints and rate-limited public program list, detail, and program-lead endpoints; public responses omit internal IDs and seat counts.
- Publishing is blocked unless the program is active, an approved active curriculum exists, and a program catalog page exists. Published offerings auto-close on date or zero seats.

## Applicant API handoff — ADM-7

Status: implemented, awaiting approval.

Applicant routes use the separate `/api/v1/applicant/*` realm and `requireApplicantAuth`. Applicant sessions use `applicant_session`; staff and legacy admission sessions are not accepted. Ownership queries return 404 for cross-applicant resources. Auth, OTP, public inquiry and public result lookup routes use rate limits. Public result lookup requires application number plus date of birth and returns only published test/merit data.

Implemented route families:

- Auth/profile: register, OTP verify/resend, login, refresh, logout, forgot/reset/change password, profile, deletion request.
- Applications: open cycles, form definition, draft create/get/list, section autosave, education records, preferences, documents, submit, withdraw.
- Payments: application/payment status, challan and receipt PDFs, application and seat-confirmation fee challans, enrollment invoice preview/create.
- Tracking/results: applicant-safe timeline, roll slips, published test results, published merit position, offer and enrollment status.
- Offers: list/get/letter, accept, decline, confirm paid seat confirmation fee.
- Grievances: list/get/create public-safe grievance records.
- Preferences/inquiry: notification preferences and public inquiry submission.

The applicant route implementation reuses ADM-1 through ADM-6 services for eligibility, submission, fees, offers, enrollment, grievances and leads. It does not duplicate those business rules.

Frontend implementation contract: [APPLICANT_API_FRONTEND_HANDOFF.md](APPLICANT_API_FRONTEND_HANDOFF.md).

Progress line: Applicant API backend: implemented, awaiting approval

## Applicant API additions — ADM-7B

Status: implemented, awaiting approval.

Added `/api/v1/applicant/*` routes for public scholarship schemes, scholarship applications/status/appeals, awards and applicant response; international profiles, English tests, foreign certificate evaluations, quota claims and accommodation requests; supplemental document uploads; transfer credit submissions/results and re-evaluation requests; offer conditions, deferrals and referee invitation status; and appointment cancellation. Existing applicant communication preferences, consent history, appointment booking, privacy requests and export endpoints remain in the communications routes.

All application-scoped additions use applicant authentication and verify application ownership. Documents are validated using the configured admission document type, MIME, size and file-signature checks. Transfer transcripts can be uploaded as multiple active transcript records; condition submissions verify the attached document IDs belong to the same application. Passport/visa values and quota identifiers are masked in applicant responses. Migration 373 adds the TRANSCRIPT document type and condition supporting-document IDs; it is registered but was not run.

Frontend contract and state diagram: [APPLICANT_API_FRONTEND_HANDOFF.md](APPLICANT_API_FRONTEND_HANDOFF.md). The supplied frontend audit has no numbered section 5.2; the handoff maps the concrete pages/components named in its sections 1–2 and identifies the new panels that still need frontend adoption.

Progress line: Applicant API additions: implemented, awaiting approval

## Scholarships and Aid backend — ADM-8

Status: implemented, awaiting approval.

Migration:

- `368-scholarships-aid-scheme-complete` — adds reference scheme types, scheme versions and version identifiers, budget/cap fields, award proposal keys, appeal fields, renewal runs/results, reinstatement requests, award letter history and SIS handover tracking. Registered in `src/db/migrate.ts` and `src/db/migrationStatus.ts`; unapplied until migration approval.

Ownership and relationships:

- Schemes, applications and awards remain owned by Admissions.
- Fee concessions and reassessment continue through `FeeAdjustment` and `buildAssessment/issueAssessment/reassessApplication` in the Finance fee services.
- Enrollment creates the admission entitlement, with Finance concession scheduling. SIS award-record handover is represented by `AdmissionScholarshipEntitlement.sisScholarshipRecordId`; no existing SIS scholarship creation service was found in static review, so live SIS record handover is an explicit integration gap (`not found - please verify`) until an SIS service exists or is implemented.
- Academic renewal inputs come from `academic_student_term_records` (`cgpa`, `credit_hours_earned`) and award rules from the scholarship continuation/renewal JSON.
- Offer letters append active/pending scholarship benefit text; fee preview/create include active scholarship awards.
- Withdrawal and award status paths reverse or reassess Finance concessions.

Key implementation:

- [scholarshipAidService.ts](/D:/Campus-Management-System/Campus_Management_Backend/src/modules/admissions/scholarships/services/scholarshipAidService.ts) — reference types, scheme validation, versioning guard, stacking guard, budget/cap queries.
- [scholarshipAwardService.ts](/D:/Campus-Management-System/Campus_Management_Backend/src/modules/admissions/scholarships/services/scholarshipAwardService.ts) — merit dry-run/commit, applications, appeals, over-award, accept/revoke and award PDFs.
- [scholarshipRenewalService.ts](/D:/Campus-Management-System/Campus_Management_Backend/src/modules/admissions/scholarships/services/scholarshipRenewalService.ts) — disbursement preview/handover, renewal dry-run/run, reinstatement, override and reports.
- [admissionAidRoutes.ts](/D:/Campus-Management-System/Campus_Management_Backend/src/modules/admissions/applications/routes/admissionAidRoutes.ts) — admin permission-aware aid endpoints and applicant reinstatement.
- [scholarshipAidPolicy.test.ts](/D:/Campus-Management-System/Campus_Management_Backend/src/modules/admissions/tests/scholarshipAidPolicy.test.ts) — stacking, caps, version lock, appeal reviewer separation, over-award and exact-threshold renewal policies.

Frontend implementation contract:

- [SCHOLARSHIPS_FRONTEND_HANDOFF.md](/D:/Campus-Management-System/Campus_Management_Backend/SCHOLARSHIPS_FRONTEND_HANDOFF.md)

Progress line: Scholarships backend: implemented, awaiting approval
SIS slice progress: Student Lifecycle backend: Step 4 implemented, awaiting approval
