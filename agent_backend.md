# Campus Management System — Backend Handoff

**Report date:** 2026-11-07 (Asia/Karachi)  
**Repository:** `Campus_Management_Backend`  
**Working tree:** dirty. Existing modifications include Academic 4G/admission/payment work. Do not overwrite or reset them. See `git status --short` before editing.

## Project overview

This repository is an Express 5 API written in TypeScript/ES modules. Sequelize 6 connects to MySQL; Zod validates request payloads; bcryptjs hashes passwords; Multer handles admission uploads. `src/app.ts` mounts versioned APIs and middleware; `src/server.ts` validates configuration, listens, connects to MySQL, and initializes the configured admin. Migrations are explicit in `src/db/migrate.ts`; startup runs them only when `RUN_MIGRATIONS_ON_STARTUP=true`.

Frontend API origin is configured by `VITE_API_BASE_URL` (README default `http://localhost:8000`); API version defaults to `/api/v1`. The API uses credentialed cookies for admin/student sessions and a separate admission-account session. CORS is restricted to `FRONTEND_ORIGIN`. DB settings are `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`. Never print `.env` secrets.

The configured `.env` was inspected for safe connection-target fields only: it points to `campus_management` at `127.0.0.1:3306` as `root`; admin email is configured. The actual password and email were not recorded. This is not an isolated test database. Do not start the API against it for QA without explicit environment confirmation: server startup can create/initialize an administrator. `.env.test.example` contains placeholder credentials and a separate `campus_management_test` target; it is not evidence that a test DB exists or is safe/ready.

## Identity and permissions

`roles` in `src/models/index.ts` are `SUPER_ADMIN`, `ADMIN`, and `STUDENT`. Admission applicants use `AdmissionAccount` and admission-session middleware separately from student authentication. Admin route groups generally apply `requireAuth` + `requireRoles('SUPER_ADMIN','ADMIN')`; admission-owned endpoints apply `requireAdmissionAuth`. The backend has no teacher role in the `Role` enum despite teacher-facing frontend screens. Confirm each route guard in `src/routes/*.ts` before adding endpoints.

## Academic Module status

The codebase has meaningful academic master-data and policy/curriculum configuration APIs. The existence of these handlers does not establish a successful live workflow: no authenticated real API/browser testing was completed in this session.

| Feature | Source status | Verification / limitations |
|---|---|---|
| Departments, degrees, programs | Implemented CRUD/list routes in `src/routes/academicRoutes.ts`, `src/controllers/academicController.ts`; FK links programs to departments/degrees | Implemented, unverified against live API/DB |
| Academic units and degree types | Implemented admin list/create/update/detail handlers and migrations 013–016 | Implemented, unverified; front-end structure page says backend support is unavailable (review mismatch) |
| Admission sessions and program offerings | Implemented, including public listings and admin configuration | Implemented, unverified; these are admission cycles, distinct from academic terms |
| Academic years, semesters, calendar events | `academicCalendarController.ts`, migration files 017–019; corresponding admin routes | Implemented, unverified |
| Course catalog/categories, prerequisites, equivalencies | `courseController.ts`, routes and migrations 020–021 | Implemented, unverified |
| Curriculum, versioning, semesters/electives/course mappings, validation/review/publish | `curriculumController.ts`, routes, migration 022 | Implemented, unverified; no real API integration test evidence |
| Grading systems, grade scales, policy versions and workflows | `gradingPolicyController.ts`, migrations 023 and later academic version tables | Implemented, unverified |
| Students/student profiles | Identity/profile foundation and admission provisioning references exist | No course enrollment/progression API was found in academic routes; enrollment integration unverified/incomplete |
| Teacher management/assignments | Account foundation only; no teacher profile/course assignment schema or academic API verified | Not implemented in backend as a teaching assignment workflow |
| Sections/classes, student course enrollment, timetable, attendance, academic examinations/assessments/results | Not found in the inspected backend academic route set/schema inventory | Not implemented/UNVERIFIED outside this route set. Do not mistake admission tests for academic examinations. Preserve regular academic examinations if added elsewhere in the existing frontend/dummy-card work. |
| Academic records/progression/reports | Application qualification records exist; no verified enrolled-student progression/records/reporting APIs in `academicRoutes.ts` | Admission qualifications are not academic course history; broader workflow missing/unverified |

Routes are in `src/routes/academicRoutes.ts`, with public lookup endpoints under `/api/v1/public/...` and admin endpoints under `/api/v1/admin/...`. Admin master-data endpoints include `/departments`, `/degrees`, `/programs`, `/academic-years`, `/semesters`, `/calendar-events`, `/courses`, `/programs/:programId/curricula`, `/grading-systems`, and `/academic-policies`.

## Admission Module status — direct admission only

The intended direct path is: application → admin review/document checks/eligibility → direct decision → offer → applicant response → bank evidence/payment verification → enrollment review → student account activation. Do not add entrance exams, admission-test allocation, merit lists, ranking, or test-based routes. Existing academic examinations for enrolled students are a separate concern.

| Stage | Backend source status | Known gap / verification |
|---|---|---|
| Public sessions/options, applicant registration/login, draft/submit | Implemented in admission/auth controllers and routes | Not real API tested. Admission auth and student auth are distinct. |
| Application history/status, admin review | Implemented in `admissionController.ts`; status/history models | No end-to-end verification. Some legacy status enums remain in migration history. |
| Document/photo upload and staff verification/rejection | Multer routes; file checks/private retrieval; review history added by migration 028 | Size limit configured (default 5 MiB); MIME/signature and authorization need live tests. |
| Eligibility/readiness | `src/services/admissionReadiness.ts` and readiness tests; qualifications, payment timing, offering availability and required docs feed readiness | Unit tests exist; persistence/workflow not end-to-end tested. |
| Direct admission decision and offer create/respond | `directAdmissionController.ts`; decision history, readiness guard, accepted/declined/expired states | Applicant response only resolves applications attached to authenticated `AdmissionAccount`. No browser/API test. |
| Bank details/evidence/payment verification | `AdmissionBankSettings`, bank instructions/evidence and verify/reject routes in admission controller | No external gateway configured (`PAYMENT_PROVIDER=none`). Existing simulated card route is explicitly simulation; it must not be represented as real payment. Existing payment functionality/dummy-card work must be preserved. |
| Enrollment request and approval | Enrollment records are unique by application and offer; approval verifies accepted offer, decision and readiness | There is an approval endpoint but no enrollment rejection endpoint found in admission routes. Staff-assisted records with no `admissionAccountId` currently hit a hard block in `approveEnrollment`: “Manual applicant account activation must be arranged before final student provisioning”. |
| Student account provision/activation | Online applicant account is validated for student role; `StudentsUser`, profile, guardian, enrollment and history are created transactionally; activation sets a new password | Manual applicant without applicant account cannot complete this path. Manual activation channel/credentials are not implemented. Duplicate checks rely on existing unique user/student constraints and transaction-level checks; concurrent/race behavior is untested. |
| Notifications | A new `Notification` model, `notifyApplication` service and additive migration 029 are present in current uncommitted tree. Calls cover direct decision, offer issuance/response, enrollment approval, activation. | No backend notification read/list endpoint found, frontend notifications are demo/local only. No notification wiring for payment verification/rejection, enrollment rejection, or direct decision rejection for unowned manual applications. Migration 029 is not live-verified. |
| Manual/staff-assisted applications | Admin routes create/save/submit applications with profile/guardian/academics and documents | Application schema permits no applicant account. Downstream offer response/enrollment APIs require admission auth, so staff-assisted journey remains incomplete. |

Main files: `src/controllers/admissionController.ts`, `src/controllers/directAdmissionController.ts`, `src/routes/admissionRoutes.ts`, `src/services/admissionReadiness.ts`, `src/services/admissionNotifications.ts`, `src/models/admissionWorkflow.ts`, `src/models/index.ts`.

## Database and migration state

Sequelize targets one MySQL DB. The project schema inventory at `docs/DATABASE_SCHEMA_INVENTORY.md` says its live inspection was verified on 2026-11-04 and documents shared `users`/`roles`, student/teacher/admin domain tables, academic masters, admission applications, academic qualification rows, documents, vouchers, payments, and status history. Its addendum says migrations through 010 were pending reinspection at that time; it does not establish current application of 011–029.

Current migration list in `src/db/migrate.ts` includes 001–029; migration status script includes 001–029. Live status and current database schema are **UNVERIFIED**. A safe read-only `npm.cmd run migrate:status` attempt failed before DB inspection with Node error `SystemError [ERR_SYSTEM_ERROR]: A system error occurred: uv_os_get_passwd returned ENOMEM (not enough memory)` (`syscall: getpwuid`). Do not infer applied/pending from source files or the stale inventory.

- **027 `direct-admission-only`:** renames test/merit/seat-allocation tables to `legacy_*` (preserves their rows if rename succeeds), updates existing non-direct `program_admission_sessions.admission_mode` rows to `DIRECT_ADMISSION`, narrows enum, and changes offer source to a direct-decision string. Up path is guarded for table/column existence but rename target collisions and live schema/data were not inspected. Its `down` restores table names only when target names are absent and broadens enums; reversal is not a safe cleanup plan.
- **028 `direct-admission-lifecycle`:** adds enrollment columns/status values and creates document review, payment verification, provisioning history, and bank settings tables when absent. `down` unconditionally drops those four tables and removes columns; **never run down on a DB with data**. Existing status values and constraints must be checked before any enum alteration. Some table-existence checks do not protect all `down` operations.
- **029 `admission-notifications` (uncommitted):** additive `notifications` table with `user_id → users.id`, unique `event_key`, read timestamp and user/time index. Not applied/verified. It is included in the runner/status list in this worktree.
- 024–026 also appear as uncommitted migration files. 026 creates admission-test/merit/seat allocation tables, then 027 archives them. Review migration ledger/order and exact live tables before any apply. This transient source history must not surface as an active test-based admission workflow.

Potential integrity concerns from source review: admission application schema/model has account ownership and manual source; historical `student_user_id` points at `users.id` for compatibility; duplicate uniqueness scope and migration compatibility depend on live constraints. `AdmissionEnrollment` uniqueness on application/offer/student user prevents many duplicates but does not alone establish safe retries under all concurrent DB conditions. No DB mutation was performed for this handoff.

## Tests and verification evidence

Recorded in this session before handoff request:

- Backend `npm.cmd run type-check`: passed.
- Backend `npm.cmd run build`: passed.
- Backend `npm.cmd run lint`: passed.
- Backend `npm.cmd test`: passed, **10 files / 44 tests**. These are automated tests, not real API or DB workflow tests; most coverage is unit/readiness/auth-oriented.
- Backend `git diff --check`: passed.
- Frontend `npm.cmd run lint`: passed (exit 0).
- Frontend `npm.cmd run build`: passed (exit 0).
- Frontend type-check was started but completion was not captured before the turn was interrupted; mark **UNVERIFIED**, not passed.
- Frontend has no `test` script/test framework in `package.json`; no frontend automated tests are available in the current setup.
- Frontend `git diff --check`: exit 0 with a line-ending warning for `AdminProgrammeOfferingsPage.tsx` (LF will be converted to CRLF by Git).
- A Vite frontend server started at `http://127.0.0.1:5173/`; browser provider list was empty (`Browser is not available: iab`, `listBrowsers()` returned `[]`). UI interaction, screenshots, responsive testing, and console/network inspection were not possible.
- No real backend API, DB mutation, or end-to-end browser workflow was tested. API startup was deliberately avoided because configured `.env` targets the primary `campus_management` DB and startup initializes admin credentials.

## Known issues and risk classification

These are source-confirmed limitations, not claims of runtime exploitation:

- **HIGH / MISSING:** manual applicants without admission accounts cannot pass enrollment approval/offer-response flow; exact approval error above. Need a secure activation/invitation path and ownership link.
- **HIGH / MISSING:** no enrollment rejection API/history notification route found.
- **MEDIUM / MISSING:** notification storage has no recipient-facing read/list API; frontend notification center/settings are demo-only. Payment review and rejection events are not wired in the added notifier.
- **MEDIUM / UNVERIFIED:** migration 027/028 compatibility with actual DB is unknown; status command failed before querying.
- **MEDIUM / UNVERIFIED:** routes, file boundaries, IDOR protections, duplicate/concurrent submissions, role restrictions, and transaction behavior have not been exercised against MySQL.
- **LOW / MISMATCH:** `AdminAcademicUnavailablePage` states academic structure requires backend support while academic unit endpoints exist; investigate UI integration.

No confirmed runtime API failure or security exploit was observed because the API was not started. No frontend console errors were observed because a browser could not be attached.

## Prioritized roadmap

### P0 — unblock core workflows

- [ ] Complete staff-assisted provisioning in `directAdmissionController.ts`, auth service/routes and account models: define a safe applicant identity/activation/invitation path, link it to the original application, preserve history, require accepted offer/payment/readiness, and make retries idempotent. **Depends on:** agreed activation identity model and a safe test DB. **Expected:** manual and online pathways follow the same approval and duplicate protections. **Verify:** isolated MySQL integration tests plus login/activation journey.
- [ ] Add enrollment rejection state/action/history/notification with role checks in `admissionWorkflow.ts`, `directAdmissionController.ts`, `admissionRoutes.ts`. **Verify:** pending-only rejection, reason, retries and applicant-visible result.
- [ ] Complete notifications in `admissionNotifications.ts` and controllers for payment verification/rejection and all requested lifecycle outcomes; add authenticated retrieval/read endpoint and connect frontend. **Verify:** DB row uniqueness/idempotency and correct owner visibility.
- [ ] Establish isolated test DB and inspect its migration ledger/schema read-only before migration review; do not run migrations on primary. **Verify:** report exact ledger and `describeTable`/index results.

### P1 — required module completion

- [ ] Integration tests for full direct-admission and academic workflows (readiness through activation; master data/courses/curriculum/grading). Relevant `tests/`, controllers, routes, models. **Depends on:** isolated DB + fixtures. **Expected:** persisted state and role ownership asserted. **Verify:** real MySQL-backed API tests.
- [ ] Decide/implement Academic enrollment, class/section, teacher assignment, timetable, attendance, assessment/results, progression/reporting based on product scope. **Files:** academic route/controller/model/migration layers and frontend pages. **Expected:** consistent student/course relationships. **Verify:** test workflows and cross-check admission-enrolled students.
- [ ] Bring frontend admission and academic services out of demo/local-only pathways where a backend endpoint exists; identify missing endpoint for every unmatched UI action. **Verify:** API request and stored state, not mock result.

### P2 — validation, security and integration

- [ ] Audit per-record ownership and role guards for every admission/student/course/document/teacher endpoint; test IDOR with two users and wrong roles. **Verify:** 401/403/404 without data leakage.
- [ ] Test upload extension/MIME/signature/size/path traversal/private retrieval, payment evidence duplicates, malformed fields, XSS payload rendering, and session expiry. **Verify:** negative API tests and sanitized UI.
- [ ] Review enum/status transition compatibility and concurrent writes/unique constraints against inspected schema; add safe forward-only migrations only after backup/impact plan. **Verify:** migration dry-run on a copy and integration tests.

### P3 — UI/UX and operations

- [ ] Add browser-level workflow coverage if a light framework can be used without large dependency burden; responsive, loading/error/empty state, history and notification coverage.
- [ ] Align academic navigation/page availability with implemented APIs; improve reports and pagination/filter behavior after core record workflows exist.
- [ ] Maintain schema inventory and these handoff notes whenever migration or workflow status changes.

## Instructions for future AI agents

1. Read `agent_backend.md` and `agent_frontend.md` before starting work.
2. Inspect the current working tree before modifying anything.
3. Continue from the existing implementation rather than rebuilding completed features.
4. Preserve all existing uncommitted changes.
5. Do not reset, stash, revert, or overwrite existing work.
6. Do not commit unless explicitly instructed.
7. Do not execute unverified migrations or reset the database.
8. Use real backend APIs for integration testing, not mocks or demo data.
9. Maintain consistency between frontend, backend, and database.
10. Update both reports whenever meaningful functionality, bugs, migrations, or implementation status changes.
11. Keep Admission direct-only.
12. Preserve regular Academic Examination functionality.
