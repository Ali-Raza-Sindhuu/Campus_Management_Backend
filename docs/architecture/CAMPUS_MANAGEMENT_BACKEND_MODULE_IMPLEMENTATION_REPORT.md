# Campus Management Backend — Module-wise Implementation Report

**Prepared:** 2026-11-20  
**Purpose:** Plan backend work from the frontend page/field inventory, while separating existing backend foundations from proposed work. This report does not implement endpoints or change the schema.

## 1. Executive summary

The frontend inventory contains **258 screen rows across 21 areas**. It describes a multi-workspace campus system: public website and applicant access, a central Admin workspace, Campus ERP, SIS, HRMS, Finance, student and teacher portals/LMS, and campus support services.

The requested starting point—secure administrator credentials, access control, and user creation—is the correct first implementation slice. There is already backend groundwork to build on:

- The backend uses Express, TypeScript, Sequelize, MySQL, ordered migrations, and controller/service separation.
- A Super Administrator is initialized from environment configuration; the seed is idempotent and existing credentials are not overwritten.
- Cookie-based user sessions and admin/student/admission authentication are present.
- The database already has shared users and roles, student/staff account tables, session tables, permission-related tables, and audit-log storage.
- Academic structure/course/curriculum, admissions, student academic workflows, and a broad HR module already have backend routes or services.

The major immediate gap is not a new credentials database. It is to complete and verify the backend-controlled **admin user lifecycle and general access-control API**, then connect the frontend's local demo access and account screens to it. Do not treat frontend route guards, role preview, or localStorage as authorization.

## 2. Inventory and interpretation

### CSV status totals

The CSV has 116 rows labelled **“Complete (user-confirmed)”** and 142 labelled **“Not specified.”** Those are inventory annotations, not an independent backend/API test result:

| CSV area | Screens | CSV backend annotation |
|---|---:|---|
| Academic Management (Campus ERP) | 14 | Complete (user-confirmed) |
| Admissions Management | 8 | Complete (user-confirmed) |
| Applicant & Student Access | 13 | 12 complete; Student Portal Login not specified |
| HRMS | 82 | Complete (user-confirmed) |
| Access Control | 4 | Not specified |
| Admin Workspace | 3 | Not specified |
| Campus Administration | 7 | Not specified |
| Finance | 18 | Not specified |
| Hostel Management | 6 | Not specified |
| Library Management | 6 | Not specified |
| Public Website | 23 | Not specified |
| Reports & Insights | 1 | Not specified |
| Student Information System (SIS) | 21 | Not specified |
| Student Portal | 8 | Not specified |
| Student Portal & LMS | 9 | Not specified |
| Student Portal Workspace | 1 | Not specified |
| Teacher Access | 1 | Not specified |
| Teacher Portal | 13 | Not specified |
| Teacher Portal & LMS | 13 | Not specified |
| Teacher Portal Workspace | 1 | Not specified |
| Transport Management | 6 | Not specified |
| **Total** | **258** | |

“Not specified” must not be interpreted as “no backend exists.” Likewise, “Complete (user-confirmed)” should not replace route, persistence, authorization, and workflow verification. The existing backend has substantial academic, admission, student-academic, and HR work, but the CSV alone does not prove that every listed screen is connected to it.

### What the CSV fields tell us

- **Admin and access control:** staff name/email, temporary and reset password, role assignment, role/page search, and the five frontend permission actions (view, create, edit, delete, export).
- **Admissions/applicant:** identity and contact information, programme/session, education history, guardian, payment/bank details, documents, review decisions, offers, and enrollment.
- **Academic/SIS:** academic sessions, programmes, courses, sections, grading policies, timetable, attendance, marks, progression, document review, discipline, and graduation.
- **Finance:** voucher/reference, currency amount, payment method, accounts, fee management, journal/ledger, receivables, vendors, concessions, and audit trail.
- **HRMS:** employee and faculty records, recruitment, contracts, qualifications, attendance/leave, workload, payroll, performance, reports, and settings.
- **Campus services:** the CSV’s shared operations renderer currently exposes generic “Name; Location / assignment; Details; Search records” fields for Campus Administration, Hostel, Library, and Transport.
- **Portals/LMS:** the CSV uses generic “Record name; Details; Status; Search records” for many admin portal/LMS screens. The student and teacher workspaces also have in-app screens which need their own real user-facing API contract.
- **Public website:** most pages have no form fields detected. Contact, FAQ, programme search, and vacancy/application flows are visible, but most public content should be treated as read-only content until editing requirements are confirmed.

### Inventory limitations to account for

The inventory is a page/field discovery aid, not a normalized domain model. Shared page renderers repeat generic fields across unrelated modules; some rows represent dashboards with no detected fields; portal records are duplicated between workspace and admin-management views. Before defining tables, review the actual form and workflow for each page, especially the shared operational, finance, SIS, and LMS renderers.

## 3. Backend baseline observed in this repository

This is a repository-level review of source and documentation, not a fresh live-system or screen-by-screen acceptance test.

### Identity, sessions, and administrator bootstrap

- `src/db/seedAdmin.ts` invokes `initializeAdmin` using configured admin name, email, and password. The README documents this seed as idempotent and states that it does not overwrite existing admin credentials.
- `src/controllers/authController.ts` implements administrator login/current-user/logout alongside student and admission-account flows. `src/routes/authRoutes.ts` exposes `/admin/login`, `/admin/me`, student and admission auth, and logout routes.
- `src/middlewares/auth.ts` resolves the cookie session to a user and role, checks account activity, and has role-based route guards.
- `users` stores a password hash, active state, role reference, and basic identity fields. There are also account/profile tables such as `administration_user`, `students_user`, and `teachers_user`.
- No teacher login/me endpoints appear in the inspected `authRoutes.ts`; the frontend has teacher API references, so this is a contract gap to verify and resolve before promising a live teacher portal.

### Permissions and admin user management

- The frontend admin user page and access matrix currently use `localStorage` through `src/admin/access/adminUsers.ts` and `src/admin/access/adminAccess.ts`. The page itself describes the account list as created in the browser demo. Password hashing in the browser does not turn browser storage or client-side guards into a server security boundary.
- Frontend role preview and page guards are UX features only. A caller can bypass them; every protected API request must be authorized by backend middleware and service-level scope checks.
- The backend has HR permission codes, role seeding, and `requirePermission` middleware. Migration `101-hr-permissions-roles.ts` seeds HR permissions and default HR roles/permissions.
- Migration `003-domain-account-foundation.ts` creates `system_permissions`, `role_permissions`, `user_role_assignments`, and `audit_logs`; migration `002-auth-sessions.ts` creates auth sessions.
- The inspected general `adminRoutes.ts` exposes dashboard and restricted database-testing endpoints, not a complete staff-user CRUD/access-matrix API. HR authorization is not by itself a complete general Admin access-control feature.
- `users.roleId` is a single-role field while the schema also contains `user_role_assignments`. Decide which model is authoritative before adding role assignment behavior; avoid maintaining conflicting sources of truth.

### Existing academic, admissions, student, and HR backend

- Academic routes already cover academic years/semesters, calendars, academic units, departments, degrees, programmes, courses and relationships, curricula/version workflows, grading/policy workflows, cohorts/pathways, offerings, and related structure.
- Admissions routes/services cover applicant accounts and applications, private documents, payment verification, admission configuration/workflows, and student handover. Admissions depends on academic programme/session data.
- Student academic routes cover attendance, examinations/marks, GPA, transcripts, course registrations, grading, progression, waitlists, and completion checks. The exact implemented business rules still require workflow validation.
- The backend has a substantial HR route/service/migration set for employee, recruitment, appointment, teaching, attendance, appraisal, payroll, and reports. The CSV’s 82 HRMS rows are marked user-confirmed; preserve and verify that work rather than creating duplicate HR modules.
- No equivalent complete general Finance, Library, Hostel, Transport, campus-operations, teacher LMS, student LMS, or content-management API was identified from the reviewed backend route inventory. Treat those as planning candidates and confirm coverage before implementation.

## 4. Recommended delivery order

Build backend slices in dependency order. Keep the requested first slice—admin bootstrap, access policy, and staff account provisioning—small enough to verify end-to-end before expanding into the campus domains.

| Phase | Module / outcome | Main dependencies | Priority |
|---|---|---|---|
| 0 | Confirm data ownership, status vocabulary, role matrix, field requirements, and page-to-API mapping | CSV plus source-page review and policy decisions | Required planning gate |
| 1 | Administrator bootstrap, authentication, sessions, recovery, and account lifecycle foundation | Existing `users`, `roles`, `auth_sessions`, seed and auth service | **Start here** |
| 2 | General RBAC: role/permission administration, page/module/action mapping, data scope, and access audit | Phase 1; reconcile existing HR and permission tables | **Start here** |
| 3 | Admin/staff user provisioning: create/invite, assign roles, suspend/reactivate, reset credentials, revoke sessions | Phases 1–2; staff/organization identity rules | **Start here** |
| 4 | Organization and academic master data | Existing academic structure, programme, course, calendar, and HR organization models | Existing base; integrate/complete |
| 5 | Admissions and applicant-to-student handover | Phases 1–4; fee/payment policies | Existing base; verify and complete |
| 6 | Finance core and reconciliation | Student/application identities, admission fee records, chart-of-accounts decisions | High; needed to unify finance beyond admission fees |
| 7 | SIS lifecycle and student self-service | Academic structure, admissions handover, finance; existing student academic APIs | Existing base; verify and extend |
| 8 | Faculty/teacher identity and teaching/LMS workflows | Staff identity, course offerings/sections, SIS | High; teacher auth gap first |
| 9 | HRMS integration and verification | Phases 1–2 plus existing HR domain | Preserve existing backend; integrate staff identities/RBAC |
| 10 | Campus Administration, Library, Hostel, and Transport | Shared identity, organization/locations, SIS, and finance where relevant | Separate modules; shared platform services |
| 11 | Public website/content and contact handling | Public catalogue and content ownership/publishing requirements | Implement only dynamic/managed content |
| 12 | Cross-module reports, notifications, exports, and audit | Stable domain APIs and permission rules from prior phases | Last, with per-module reports delivered incrementally |

### Immediate MVP: phases 1–3

The first backend milestone should allow a seeded Super Administrator to sign in, create another staff account, assign an approved role, and have the API enforce that role on protected operations. It should also allow the administrator to suspend an account, reset its password, and see an audit record. Test with two roles and two users; verify denied requests directly against the API, not only through the browser.

## 5. Phase details and expected backend contracts

### Phase 1 — Administrator credentials and session lifecycle

**Reuse:** the current environment-driven Super Administrator seed, shared `users`/`roles`, password hashing, cookie sessions, and auth middleware. Confirm `seedSuperAdmin` semantics and deployment handling before changing anything.

**Complete/verify:**

1. Keep the initial Super Administrator as a controlled bootstrap account, not a browser-created account or a hard-coded default credential.
2. Keep the initial secret in deployment configuration, never return it in API responses or logs, and require a secure credential rotation process after provisioning.
3. Ensure passwords are hashed only on the server; enforce the selected password policy consistently in seed, create, reset, and change-password flows.
4. Verify session expiry, logout/revocation, inactive-account rejection, cookie security settings, rate limiting, and authenticated current-user retrieval.
5. Add documented recovery and administrator lockout procedures before enabling account management in production.

**Target API surface** (illustrative; reconcile with existing routes before adding aliases):

- Existing: `POST /api/v1/admin/login`, `GET /api/v1/admin/me`, `POST /api/v1/logout`.
- Add only if needed: authenticated password change, administrator session listing/revocation, and password-reset/invitation flows.

### Phase 2 — Server-enforced access control

Create one canonical permission model used by all modules, not a second HR-only or frontend-only matrix.

**Required concepts:**

- Stable permission identifiers, for example `sis.students.view`, `finance.journals.approve`, and `access.users.manage`.
- Role-to-permission assignments with explicit actions; the CSV frontend models view/create/edit/delete/export. Add approve/review/configure only when a real workflow needs them.
- Scope constraints where applicable (institution, faculty, department, programme, assigned course, or own record); role membership alone must not expose every record.
- A protected Super Administrator role that cannot be granted by ordinary user-management requests. Keep the emergency bootstrap/recovery process separate from normal role assignment.
- Server-side checks for list, detail, create, edit, delete, export, and workflow transitions. Filter data within the service/query, not only after fetching it.
- Audited changes to roles, permissions, assignments, and denials where required by policy. Do not store an editable browser copy as the source of truth.

**Target API surface:** role list/detail, permission catalog, role permission read/update, and access-audit list. The frontend’s role selector and page/action matrix should call these endpoints; role preview must never impersonate authority on the server.

**Schema decision:** reconcile `users.roleId`, `user_role_assignments`, `system_permissions`, `role_permissions`, and HR permission tables first. Prefer extending/normalizing the existing records and adapters over introducing parallel `admin_users`, `admin_roles`, or duplicate permission tables. If multiple roles per user are desired, make the assignment table authoritative and update authentication consistently.

### Phase 3 — Staff account creation and administration

**Initial scope from the UI:** full name, staff email, temporary password/invitation, assigned role, search, active/suspended state, password reset.

**Backend behavior:**

- Normalize email and enforce uniqueness; validate role existence and the actor’s authority to assign it.
- Provision a shared user identity and staff/administration profile transactionally. Do not create a second password store for each module.
- Prefer a one-time invitation or temporary credential requiring change at first sign-in over sending a reusable password.
- Support search/pagination, profile update, role assignment, account suspension/reactivation, forced password reset/change, and session revocation.
- Prevent accidental lockout of the last active Super Administrator; audit actor, target, action, result, and timestamp. Never log passwords, reset tokens, or sensitive profile values.
- Keep account lifecycle status separate from employment status and student/admission lifecycle status.

**Target API surface** (proposed):

- `GET /api/v1/admin/users` with search, role, status, and pagination filters.
- `POST /api/v1/admin/users` for controlled invitation/provisioning.
- `GET /api/v1/admin/users/:id` and `PATCH /api/v1/admin/users/:id` for permitted profile/role changes.
- `POST /api/v1/admin/users/:id/{suspend,activate,reset-password}` for explicit lifecycle actions.
- Access-control APIs for role/permission configuration, separately protected from ordinary user CRUD.

These are proposed contracts, not claims that the routes exist. Use the repository’s normal `{success,message,data}` response envelope, validation, centralized errors, authorization middleware, transactions, and migration conventions.

### Phases 4–12 — Domain build notes

| Domain | Backend scope driven by the frontend | Key dependencies / controls |
|---|---|---|
| Organization and academic setup | Institution profile, academic units/faculties/departments, degrees/programmes, academic sessions/calendar, courses/prerequisites, curriculum, sections, grading, timetable | Existing academic APIs/models; stable IDs; effective-dated versions; validate conflicts and policy before publishing |
| Admissions | Sessions/capacity, applications, documents, payment evidence/verification, offers, decisions, enrollment, manual applications, applicant account | Existing admission APIs; state transitions and concurrency; private file access; approval history; do not mark a payment paid from a client assertion |
| Finance | Chart of accounts, accounting periods, student accounts, fees, vouchers, payments/receipts, journals/ledger, receivables, concessions, vendors, procurement, disbursements, reports | Define accounting and approval rules; immutable posted transactions; reconciliation and idempotent payment handling; tightly restricted bank/account data |
| SIS | Student directory/records, enrollment, registration, marks/transcripts, progression, attendance, conduct, documents, graduation | Existing student-academic/registration APIs; ownership and academic-unit scope; immutable grade history/corrections; private documents |
| Teacher portal and LMS | Teacher identity, assigned courses, roster, timetable, attendance, assignments/materials, assessments, submissions, marks, communications | Teacher authentication contract is missing from the inspected auth router; authorize against active teaching assignments and course/section |
| HRMS | Employees/faculty, recruitment, appointments/contracts, documents, qualifications, leave/attendance, teaching load, payroll, performance, reports/settings | Extensive existing backend; verify role integration, employee/account mapping, sensitive-field access, and workflow coverage rather than rebuilding |
| Campus Administration | Buildings/rooms/assets, maintenance, security incidents, utilities/services | Reuse a shared location/building vocabulary, but use domain tables and workflows rather than the CSV’s generic shared fields |
| Library | Catalogue, inventory/acquisitions, members, circulation, fines/overdues | Define copy/item identity, loan rules, holds, fines, and student/staff membership mapping |
| Hostel | Buildings/rooms/beds, residents/allocations, charges, complaints/requests | Define capacity/occupancy and allocation constraints; connect resident records to student/staff identity |
| Transport | Fleet/vehicles, routes/stops, student assignments, fuel/expenses, maintenance | Define seat capacity, route eligibility, assignment dates, vehicle status, and links to finance/assets |
| Public website | Managed institutional/programme/calendar content, announcements/events, FAQ, vacancies, contact enquiries, scholarships/fees content | Keep public read endpoints separate from admin write endpoints; publish workflow and spam controls for submissions |
| Reports and insights | Filtered report catalog, exports, schedules, dashboards, HR/SIS/finance/admission reports | Build reports on authorized domain queries; apply row/field permissions before aggregation/export; audit sensitive exports |

## 6. Shared domain and data design rules

1. **One identity, domain profiles.** Keep a common user/session identity with staff, student, and applicant-specific records as appropriate. Do not duplicate credentials for each portal. Confirm whether teacher is a staff subtype or separate account profile.
2. **Foreign-key-backed relationships.** Link admission-to-student handover, staff-to-employee, teacher-to-teaching assignment, student-to-programme/cohort/section, and finance-to-student/application with stable IDs.
3. **Explicit lifecycle states.** Define permitted transitions and transition actors for admissions, accounts, enrolment, payroll, finance postings, leave, and LMS submissions. Preserve history for consequential decisions.
4. **Transactions and idempotency.** Use database transactions for multi-record provisioning, payment posting, enrollment, payroll, and other all-or-nothing work. Protect retryable external or client requests against duplicate effects.
5. **Sensitive data minimization.** The UI inventory includes identity numbers, passports, addresses, guardian contacts, bank/IBAN values, compensation, and private documents. Classify them, restrict field-level access, mask where appropriate, encrypt selected high-risk values/files per project policy, and audit privileged reads/exports.
6. **Private files stay private.** Store document metadata separately from file bytes; use non-public storage, authorized download handlers, file validation, and retention rules. Never expose a storage path as authorization.
7. **Consistent API behavior.** Use typed validation, pagination/filtering, stable error codes, explicit conflict responses for stale or invalid state transitions, and the repository’s central error/response conventions.
8. **Auditable but non-sensitive logs.** Record who changed what and when, with safe identifiers and reason fields. Exclude credentials, tokens, full bank details, and document contents.
9. **Schema changes are migration-led.** The backend uses ordered Sequelize migrations as the schema authority. Reconcile existing migrations/models first; preserve historical migrations and use forward-only changes with safe backfills.

## 7. Immediate implementation checklist

### Before coding

- [ ] Confirm the target deployment’s Super Administrator bootstrap and password-rotation procedure.
- [ ] Decide whether users may hold multiple roles; resolve `users.roleId` versus `user_role_assignments`.
- [ ] Approve the global role list, default grants, permission action vocabulary, and scope boundaries.
- [ ] Confirm whether account creation uses invitation email, administrator-issued temporary password, or both.
- [ ] Confirm status vocabulary and separation between login account status and HR/student/admission status.
- [ ] Review the Admin access/users pages and replace their localStorage-backed persistence only after the backend contract is agreed.

### Phase 1–3 acceptance checks

- [ ] Seed creates exactly one initial Super Administrator and never silently resets an existing password.
- [ ] Login uses a server hash and server session; inactive users and expired/revoked sessions are rejected.
- [ ] Unauthorized users cannot call user-management or permission APIs even if they manually invoke the routes.
- [ ] A permitted administrator can create a staff account and assign only roles allowed by their own authority.
- [ ] Duplicate email, invalid role, weak password, and forbidden elevation return explicit errors without partial records.
- [ ] Suspend/reset/revoke changes take effect on existing sessions as defined by policy.
- [ ] Attempts to remove or suspend the final active Super Administrator are safely rejected or require the approved recovery flow.
- [ ] Every successful/denied access-management action has an auditable event without secrets.
- [ ] Automated tests cover role grants/denials, cross-user access, duplicate requests, transactions, and session invalidation; API checks verify server enforcement independently of the React UI.

## 8. Decisions still needed from the product owner

1. Is one role per user sufficient, or can a person be a Finance Officer and Academic Officer at once?
2. What is the approved first-run Super Administrator creation and recovery process for each environment?
3. Should access be page-level, action-level, data-scope-level, or all three? Which actions require approval rather than ordinary edit access?
4. Should staff receive an email invitation, temporary password, or both? Is MFA required for privileged users?
5. What institution/faculty/department/record scopes should each role see?
6. Which CSV pages are production requirements versus demo placeholders, particularly the generic operations, finance, and portal/LMS screens?
7. Which policies govern accounting, privacy/retention, admission status transitions, grading/progression, library loans, hostel allocation, and transport assignment?

## 9. Source references reviewed

- Frontend page/field inventory: `Campus_Management_Frontend/Campus_Management_Module_Page_Fields.csv`
- Frontend access matrix and browser demo accounts: `Campus_Management_Frontend/src/admin/access/adminAccess.ts`, `Campus_Management_Frontend/src/admin/access/adminUsers.ts`, `Campus_Management_Frontend/src/admin/access/AdminAccessUsersPage.tsx`
- Frontend admin routes and auth service: `Campus_Management_Frontend/src/admin/routes/AdminRoutes.tsx`, `Campus_Management_Frontend/src/services/authService.ts`
- Backend architecture and current coverage notes: `Campus_Management_Backend/docs/architecture/BACKEND_ARCHITECTURE.md`, `Campus_Management_Backend/docs/FRONTEND_COVERAGE.md`
- Bootstrap/auth/authorization: `Campus_Management_Backend/src/db/seedAdmin.ts`, `Campus_Management_Backend/src/controllers/authController.ts`, `Campus_Management_Backend/src/services/authService.ts`, `Campus_Management_Backend/src/middlewares/auth.ts`, `Campus_Management_Backend/src/middlewares/hrPermissions.ts`
- Existing identity and permissions migrations: `Campus_Management_Backend/src/db/migrations/002-auth-sessions.ts`, `Campus_Management_Backend/src/db/migrations/003-domain-account-foundation.ts`, `Campus_Management_Backend/src/db/migrations/101-hr-permissions-roles.ts`
- Existing domain route families: `Campus_Management_Backend/src/routes/academicRoutes.ts`, `Campus_Management_Backend/src/routes/admissionRoutes.ts`, `Campus_Management_Backend/src/routes/studentAcademicRoutes.ts`, `Campus_Management_Backend/src/routes/courseRegistrationRoutes.ts`, `Campus_Management_Backend/src/routes/hrRoutes.ts`

