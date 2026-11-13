# HR (Faculty and Staff) backend: status at hand-off

The module is being built as **add-only**: new files plus a small installer that patches two shared files. It depends only on the core tables and auth of the existing backend, and optionally on the academic and admission tables (connected with existence checks so the module also installs without them). No academic or admission code is in it.

Roughly 12% is done: the shared building blocks and the first half of section 1 (the data and service layer). There is no HTTP surface yet: nothing is mounted, no controllers or routes exist, and the migrations are not registered in `migrate.ts`.

## Done and verified
- `npx tsc --noEmit` is clean on the current tree.
- Migrations `100-hr-foundation` and `101-hr-permissions-roles` apply on a database that has all existing migrations, roll back (9 HR tables, then 0, then 9 again) and re-apply. Verified with `tests/hr/migrate-roundtrip.ts` against MySQL.
- Seed results confirmed in the database: 71 permission codes, the HR roles with their default permission mapping, one `hr_settings` row, one published default employee number format `EMP-{YYYY}-{SEQ:4}`.
- A real bug was found and fixed during the check: the session table is `auth_sessions`, not `sessions` (used when a user's role changes).

## Done but not yet tested (compiles only)
These files are written and type-check, but no unit test or HTTP test has exercised them yet. Expect bugs.

| File | Purpose |
|---|---|
| `src/db/hrMigrationHelpers.ts` | Column builders, idempotent `createTable`, `optionalFk` (foreign key only when the referenced table exists) |
| `src/models/hr/define.ts` | Loosely typed model helper (`A`, `define`, `money`, `pct`, `Row`) |
| `src/models/hr/foundation.ts` | Models for settings, offices, grades, designations, positions, employee number formats, sequences, registry, sensitive access log |
| `src/constants/hrPermissions.ts` | 71 permission codes, 10 roles, default role mapping, staff login roles |
| `src/lib/hrHttp.ts` | Envelope helpers, zod parsing, pagination, `hrErrorHandler` (router-level error middleware that must be mounted last in the HR router) |
| `src/services/hr/hrErrors.ts` | `HrError` with HTTP status |
| `src/services/hr/dates.ts`, `money.ts`, `audit.ts` | Date helpers, integer minor-unit money, writes to `audit_logs` |
| `src/services/hr/permissionSeeding.ts` | Idempotent permission and role seeding used by migrations |
| `src/services/hr/permissionService.ts` | Role permission lookup with cache (SUPER_ADMIN is wildcard) |
| `src/services/hr/scope.ts` | Data scoping: ALL, UNIT (deans), DEPARTMENT (heads), SELF |
| `src/services/hr/settingsService.ts`, `sensitiveAccess.ts` | Settings loader, sensitive access logging |
| `src/services/hr/employeeNumberTemplate.ts`, `employeeNumberService.ts` | Template engine and locked-sequence number generation (pattern copied from student IDs) |
| `src/services/hr/accessService.ts` | Role-permission editing and user role assignment with protections |
| `tests/hr/migrate-roundtrip.ts` | Migration round-trip tool (used above) |
| `src/db/migrations/100-*.ts`, `101-*.ts` | Foundation tables, permissions and roles |

## Not started
**Rest of section 1:** `middlewares/permissions.ts` (`requirePermission`, attaches the scope), `middlewares/enforcePasswordChange.ts`, `services/hr/orgService.ts`, a generic CRUD factory, the foundation controller and routes (settings, access, organisation, number formats), the staff authentication controller and routes (`/staff/login`, `/staff/me`, `/staff/change-password`, `/staff/logout`), the router aggregator and mounting, registration of migrations through `src/db/hrMigrations.ts`, the installer script, unit tests, end-to-end tests and the test helpers.

**Sections 2 to 12 (nothing written):** employee master and documents, qualifications and HEC eligibility, appointments and promotions, recruitment, teaching assignment and workload, leave and attendance, appraisal, payroll, separation, reports and maintenance jobs, self-service endpoints.

## Design decisions already taken
1. Add-only module; shared files patched by an installer: `src/db/migrate.ts` (one import plus `...hrMigrations,` before the closing `];`) and `src/app.ts` (one import plus two mount lines before the first router mount). `src/db/hrMigrations.ts` exports the ordered HR migration list. No change to the authentication controller: HR roles sign in through `/staff/login`; existing `/admin/login` is unchanged.
2. Own copies of the helpers it needs (migration helpers, model helper, HTTP helpers, money, dates, audit) so it does not depend on the academic or admission modules.
3. All rules in effective-dated configuration tables (draft, published, archived; advisory or strict); nothing statutory is hard-coded or seeded.
4. Permission-based access built on the existing but empty `system_permissions` and `role_permissions` tables; SUPER_ADMIN is a wildcard in code.
5. Maker-checker through a `hr_settings.allow_self_approval` flag (default off).

## Facts about the existing backend that the next agent must respect
- `roles.name` is at most 30 characters. `users.is_active` exists. Sessions live in `auth_sessions(id, user_id, expires_at)`.
- `notifications.event_key` is unique (use keys like `hr:doc-expiry:<id>:<date>` for idempotence). `audit_logs(actor_user_id, action, entity_type, entity_id, metadata)`.
- `req.authenticatedUser` and `req.authenticatedRole` (a Role, use `.name`) are set by `requireAuth`. Sessions use the cookie `campus_session`.
- Express 5: async errors reach error middleware; the global handler maps unique and foreign-key violations to 409.
- Sequelize uses `underscored: true`. DECIMAL values come back as strings (use getters). `migrate.ts` and `models/index.ts` use CRLF line endings.
- The old `teachers_user` table is an unused stub (section 2 migrates it).

## Known gaps to check first
- `scope.ts` queries `hr_employees` and `hr_role_assignments`, which are created in sections 2 and 4; until then the queries are caught and return nothing.
- `orgService` does not exist yet, so the headcount check (`getFilledCount`) and designation or office deactivation rules are missing.
- Role-permission and number-format endpoints do not exist yet, so none of the foundation behaviour has been tested over HTTP.
