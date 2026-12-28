# 04 — Backend Structure, Rules & Cleanup Plan

> Status: **FINAL v1.0** — 2026-12-13. Supersedes `agent.md`, `refactor_plan.md`, `academic_report.md`, `admission_report.md`, `*_FRONTEND_HANDOFF.md` (removed; see git history).

## 1. Stack (locked)

Node.js 22+ · **plain JavaScript (ES modules, `.js` files, `"type": "module"`, no TypeScript)** · JSDoc comments for shapes where helpful · Express 5 · Sequelize 6 + mysql2 · MySQL 8.4 / MariaDB 10.6+ · Zod 4 (runtime validation replaces compile-time types) · bcryptjs · helmet · express-rate-limit · multer · nodemailer · pdfkit · `node --test` · `node --watch` for dev.

> **Decision 2026-12-13:** fresh start, JavaScript only. All legacy TypeScript code was removed; a full backup is in `../recovery-artifacts/legacy-ts-2026-12-13/`. Migration strategy = **Option A** (§6). Build order: **public website first** (doc 01 §8, P1a).

## 2. Target folder structure

```
src/
  server.js                    # process entry: connect DB, start outbox worker, listen
  app.js                       # express composition: security → parsers → routers → 404 → error handler
  config/env.js                # the ONLY reader of process.env (zod-validated)
  db/
    connection.js              # the ONLY Sequelize instance
    migrate.js                 # runner (umzug-style) + status
    migrations/                # NNNN-name.js, 4-digit, strictly increasing, immutable once merged
    seeds/                     # permissions sync, system roles, reference data, dev fixtures (dev only)
  shared/
    http/                      # envelope helpers (ok, created, paginated), asyncHandler, validate(zod)
    errors/                    # AppError + subclasses with codes from doc 03 §4; error handler
    auth/                      # requireSession, requirePortal, requirePermission, session service
    rbac/                      # permission registry, scope filter helpers, SoD guard
    audit/                     # audit(actor, action, entity, before, after)
    events/                    # outbox publish(), worker, consumer registry
    files/                     # storage, signed download, mime/size validation
    sequences/                 # number_sequences allocator (FOR UPDATE)
    mail/ pdf/ logger/ concurrency/ idempotency/ listQuery/
  modules/
    <module>/                  # identity, settings, campus, academic, admissions, students, registration,
      index.js                 #   examination, finance, hr, library, hostel, transport, content, comms, reports
      permissions.js           # permission codes declared here (synced at boot)
      events.js                # events produced + consumers registered
      routes/                  # admin.routes.js, student.routes.js, teacher.routes.js, public.routes.js, applicant.routes.js
      controllers/             # thin: parse → call service → envelope
      services/                # business rules + transactions (the only layer that touches models)
      models/                  # Sequelize models for tables this module OWNS
      validators/              # zod schemas (request bodies, queries)
      tests/
      README.md                # 1 page: owns which tables, exposes which services/events
```

### 2.1 Rules

1. **Ownership:** a module's models are imported only inside that module. Others call `modules/<x>/index.js` exports or listen to events.
2. **Layering:** route → middleware → controller → service → model. Controllers never touch models; services never touch `req/res`.
3. **Every write** runs in a transaction, writes `audit_logs`, and bumps `version` on **[v]** tables.
4. **State changes** go through explicit service functions (`approveCurriculum`) that check the allowed transition table; no generic status PATCH.
5. **Validation:** every route has a zod schema for params/query/body; unknown keys stripped.
6. **Responses** only through `shared/http` helpers (envelope from doc 03 §3).
7. **Mounting:** each module exports one router per namespace; `app.js` mounts them once under `/api/v1/<namespace>`. No `/api` aliases.
8. **Migrations:** one runner, one helper file, 4-digit numbers, one concern per file, `up` and `down`. `tableExists` guards are not allowed in new migrations (they hide drift).
9. **Seeds** are idempotent. The runner writes each applied file to `schema_seeds` (name, applied_at) and never runs it again; a database that was seeded before this table existed gets the files up to `0310` marked as applied. Demo seeds 0400 and later go through the module services, so demo records obey the same rules as real ones; each part runs only while its table is empty, and a part that cannot run says why and does not stop the rest. Production seeds = permissions, system roles, reference data (degree levels, quota types, fee heads, features). Never sample people.
9a. **Website content pack (2026-12-21, replaces seeds 0220 and 0270)** — `src/db/content/siteContent.js` holds the public website's content: home banners, news, notices, events, FAQs, leadership, testimonials and the CMS pages (`history`, `campus-life`, `research`, `hostel`, `transport`, `international-students`, `privacy`, `terms`, generated `image-credits`), plus photo assignments for demo faculties, departments, programmes and buildings. Assets are versioned in `src/db/content/assets/site/`: 64 Wikimedia Commons photos (open licences, `credits.json`); the 7 in `people/` sit beside leadership messages and testimonials and show the role with no recognisable face (an academic gown, a pen, a coin, mortarboards), because those names are fictional and a real stranger's face must not be shown as them. **`npm run migrate` applies it after the schema and identity bootstrap**, so a production (cPanel) deploy shows a finished website without running seeds; `seeds/0270-site-content.js` (`productionSafe = true`) applies it again after demo academics exist. Rules: photos are copied to `<PUBLIC_STORAGE_DIR>/site/` only when missing; each item is placed once and recorded in `site_content_log` (migration 0043), so an item an administrator later edits or deletes is never restored; a later correction of the pack has its own key (`fix:…`) and changes only text nobody edited; an existing row with the same key (title, slug, question, name) is adopted, not duplicated; image columns are filled only when empty or still a demo path (`/media/site/…`, `/images/…`); an existing CMS page is upgraded only while `version = 1`; academic image assignments are retried until the record exists. Event times in the pack are Pakistan time and stored as UTC. To change shipped content, edit the pack and give the item a new key, or edit it in the database. Test: `tests/site-content.test.js`.
10. **Tests:** each service has unit tests for rules and an HTTP test for its routes (auth, permission, validation, happy path).
11. **Files ≤ 400 lines.** Split services by aggregate (`room.service.js`, `building.service.js`).

### 2.1 Current state (P1a, public website)
Each module is flat for now: `modules/<x>/index.js` exports `publicRouter` and its service functions, and `<x>.service.js` holds the SQL. Services use `shared/db/query.js` (`select`, `selectOne`, `insertRow`, `toApi` camel-casing). Validation is zod in `index.js`. A module grows into the full `routes/ controllers/ services/ models/` layout when it gets admin, student or teacher endpoints, and must not grow it before. Other modules import a module only through its `index.js`.

Admin (P1a) adds two modules in the same flat style:
- `modules/identity/` — `permissions.catalog.js` (all `module.resource.action` codes), `roles.catalog.js` (system roles as wildcard grants), `crypto.js` (scrypt hashes, session tokens), `bootstrap.js` (run by `npm run migrate`), `auth.service.js`, `guards.js` (`requireSession → requirePortal → requirePermission`), `index.js` (`authRouter` at `/api/v1/auth`). Tables from migration `0010-identity.js`: `users, roles, permissions, role_permissions, user_roles, auth_sessions, password_reset_tokens, login_attempts, audit_logs` (doc 02 M01).
- `modules/reports/` — `dashboard.service.js` and `adminRouter` (`GET /api/v1/admin/dashboard`).
All `/api/v1/admin/*` routes are mounted behind `requireSession()` + `requirePortal('admin')` in `app.js`.

## 3. Legacy audit (2026-12-13, code since removed — kept to explain decisions)

| Finding | Evidence | Severity |
|---|---|---|
| Type-check passes; working tree clean in git | `tsc --noEmit` exit 0, `git status` clean | ✅ baseline |
| ~240 migrations with **duplicate numbers** | `118-admission-scholarship-types` + `118-hr-performance-planning`; two `119-*`; two `120-*` | 🔴 ordering ambiguity |
| **Two migration systems** | `db/migrate.ts`+`migrationHelpers.ts` and `db/hrMigrations.ts`+`hrMigrationHelpers.ts`; plus `hrConnection.ts` (alias of same connection) | 🔴 |
| **Overlapping tables for the same concept** | rooms: `academic_rooms`, `hostel_rooms`, `admission_test_venue_rooms`, `campus_buildings`/`campus_blocks`, `academic_buildings` · terms: `semesters` (018) **and** `terms` (336) · years: `017-academic-years` **and** `335-academic-years` · degrees: `degrees`, `degree_types`, `degree_levels` · catalogue: `020-course-catalogue` **and** `332-course-catalog` · curricula: `022-curriculum-management`, `334-curricula`, `curriculum_versions`, `345-curriculum-canonical-lifecycle` · admission flows: `026/027/028-direct-admission-*` **and** `350–373` full pipeline · students: `student_profiles` **and** `374-sis-student-master` · cohorts: `programme_cohorts` **and** `batches` | 🔴 |
| **Four session systems** | `auth_sessions`, `admission_auth_sessions`, `applicant_auth_sessions`, `sis_guardian_portal_sessions` | 🔴 |
| **Four permission systems** | `roles/role_permissions/user_role_assignments`, `access_groups/*` (+ page-path codes `admin.page:<path>:<action>`), `system_permissions`, HR `constants/hrPermissions.ts` + `middlewares/hrPermissions.ts` | 🔴 |
| Every router mounted twice | `app.use('/api/v1', …)` and `app.use('/api', …)` in `app.ts` | 🟠 |
| Mixed layout | Legacy `src/controllers`, `src/routes`, `src/services`, `src/models` (library, operations, content, access control) alongside `src/modules/*` | 🟠 |
| Debug scripts in `db/` | `inspectCandidateEligibility.ts`, `inspectPersistentRecruitment.ts`, `inspectRecruitmentStaffing.ts`, `inspectRecruitmentStatus.ts`, `databaseTestingController` + `db_test_*` tables | 🟡 move to `scripts/` or delete |
| `dist/` present in working dir | build output | 🟡 gitignore |
| Docs drift | 6 root markdown reports written by different agents with conflicting status | 🟠 → archived |

## 4. Old → new module mapping (legacy reference)

| Current location | Target module |
|---|---|
| `modules/auth`, `controllers/accessControlController`, `routes/accessControlRoutes`, `services/accessControlService`, `constants/accessControl.ts`, `middlewares/auth.ts`, `middlewares/enforcePasswordChange.ts`, `modules/hr/access`, `constants/hrPermissions.ts`, `middlewares/hrPermissions.ts` | `identity` + `shared/auth` + `shared/rbac` |
| `routes/operationsRoutes`, `controllers/operationsController`, `services/operationsService` (facilities part), `academic_rooms` model in `modules/academic/teaching/models/academicScheduling.ts` | `campus` |
| … (hostel part / transport part of operations) | `hostel`, `transport` |
| `modules/academic/structure`, `catalog`, `curriculum` | `academic` (catalogue services) |
| `modules/academic/calendar`, `teaching` | `academic` (operations services) |
| `modules/academic/registration`, `services/courseRegistration/*` | `registration` |
| `modules/academic/assessment`, `modules/examination/*`, `services/grading*` | `examination` |
| `modules/admissions/{admin,applications,catalog,notifications}` | `admissions` |
| `modules/admissions/{fees,scholarships,refunds}` | `finance` |
| `modules/admissions/{student-identity,student-records}`, `models/studentSIS.ts`, `services/studentStatus.ts`, guardian portal routes | `students` |
| `modules/finance/ledger` | `finance` |
| `modules/hr/*` (minus access) | `hr` |
| `controllers/library`, `routes/library`, `services/library`, `models/library` | `library` |
| `controllers/contentController`, `routes/contentRoutes` | `content` |
| `controllers/notificationController`, admission email outbox | `comms` |
| `modules/academic/dashboard`, `services/hr/reportService` | `reports` (+ module-local dashboards) |
| `lib/*`, `utils/*`, `middlewares/idempotency.ts` | `shared/*` |

## 5. Table consolidation (old → final names in doc 02)

| Final table | Absorbs |
|---|---|
| `buildings`, `floors`, `rooms` | `campus_buildings`, `campus_blocks`, `academic_buildings`, `academic_rooms`, `hostels`, `hostel_rooms`, `admission_test_venue_rooms` |
| `room_bookings` | `academic_timetable_slots` room usage, admission test venue usage |
| `terms` | `semesters`, `terms` |
| `academic_years` | both `academic_years` definitions |
| `degree_levels` | `degrees`, `degree_types`, `degree_levels` |
| `courses` | course catalogue tables from 020/021 and 332 |
| `curricula`, `curriculum_courses` | `curricula`, `curriculum_versions`, `curriculum_semesters`, `curriculum_courses`, `programme_requirements`, `programme_requirement_courses`, `programme_structure_rules` |
| `batches`, `batch_sections` | `programme_cohorts`, `programme_cohort_sections`, `batches` |
| `students` | `student_profiles`, SIS student master (374) |
| `applicant_accounts` | `admission_accounts`, `applicant_auth_profiles` |
| `auth_sessions` | `auth_sessions`, `admission_auth_sessions`, `applicant_auth_sessions`, `sis_guardian_portal_sessions` |
| `roles`, `permissions`, `role_permissions`, `user_roles` | `roles`, `role_permissions`, `user_role_assignments`, `access_groups`, `access_group_members`, `access_group_permissions`, `system_permissions`, HR permission tables |
| `admission_applications` (one pipeline) | direct-admission tables (`direct_admission_decisions`, 026–032) + `admission_applications` |
| `invoices`, `invoice_lines`, `payments` | `admission_fee_vouchers`, `payments`, finance ledger tables, hostel/transport fee tables (as fee heads) |
| `audit_logs` | `audit_logs` + module audit tables (`admission/auditLog`, `hr/audit`) |
| `outbox_events` + `email_outbox` | `admission_email_outbox`, `applicant_message_outbox`, `job_runs` |
| *(deleted)* | `db_test_records`, `db_test_runs` (database testing console) |

## 6. Migration strategy

**Decision required from the project owner:** does any environment hold data that must be kept?

- **A — No real data yet (recommended if true):** freeze current migrations in `db/migrations-legacy/` (kept for reference), write a fresh baseline `0001-identity.ts … 0017-reports.ts` (one migration per module, exactly doc 02), drop & recreate dev databases, re-seed.
- **B — Data must be kept:** keep legacy migrations as the history, then add forward migrations `0500+` that create final tables, copy data (`INSERT … SELECT`), switch code, and finally drop old tables after a release. Slower; each consolidation row in §5 becomes one migration + one data check script.

## 7. Cleanup sequence (each step = one commit, `npm test` green)

| Step | Work | Done when |
|---|---|---|
| B0 | Branch `cleanup/backend`; move old root docs to `docs/archive/` (done in this change) | Single source of truth in `docs/` |
| B1 | Remove `/api` duplicate mounts (keep `/api/v1`); move `inspect*.ts` to `scripts/`; delete DB testing console | Frontend still works (it uses `/api/v1`) |
| B2 | Create `shared/` (http, errors, auth, rbac, audit, events, files, sequences) by moving `lib/`, `utils/`, `middlewares/`; one migration helper; delete `hrConnection.ts` | No imports of old paths |
| B3 | **Identity:** one session table with `realm`, one RBAC (permissions declared per module, synced at boot), `GET /auth/me` returns permissions & entitlements; map old access groups → roles | All routes use `requirePermission('<code>')` |
| B4 | **Option A chosen (2026-12-13):** legacy code and migrations removed; new baseline migrations `0001+` written per module as each module is built | Schema = doc 02 |
| B5 | **Campus** module (buildings/floors/rooms/bookings) — first fully compliant module, used as the template for the rest | Endpoints = doc 03 §5 |
| B6 | Move remaining modules into `modules/<x>` in phase order (doc 01 §8), each with README, permissions.ts, events.ts | `src/controllers`, `src/routes`, `src/services`, `src/models` folders deleted |
| B7 | Outbox worker + event consumers for doc 01 §4 events (replace direct cross-module calls) | Admission→SIS→Identity flow passes end-to-end test |
| B8 | Route rename to doc 03 namespaces with temporary 308 redirects for changed paths | Frontend migrated, redirects removed next release |
