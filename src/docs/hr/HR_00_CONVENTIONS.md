# HR MODULE: SHARED CONVENTIONS (read before every section)

Save this file as `docs/hr/HR_00_CONVENTIONS.md` in the backend repo. Every section prompt (`HR_01` to `HR_12`) assumes you have read it. Sections are implemented one per session, in order. Each section delivers migrations, models, services, controllers, routes, tests and documentation for that section only. The frontend is a separate later task; each section appends its endpoint contract to `docs/hr/HR_API.md` so the frontend can be built from it.

## 1. How to work
1. Read this file, then the section prompt, then the code it points to. Check the section's prerequisites by running the commands it lists; if a prerequisite is missing, stop and say so.
2. Work in this order: migrations, models, pure engines with unit tests, database services, controllers, routes, end-to-end test, documentation.
3. After each step run `npx tsc --noEmit`. Never leave type errors.
4. Finish with the verification protocol in section 9 and the report in section 11. Never claim something works unless you ran it.
5. Do not change existing academic or admission code except at the connection points the section names. Do not rename existing tables or columns.

## 2. Existing backend map (verify before relying on it)
```
src/app.ts                      express setup, route mounting, global error handler
src/config/env.ts               environment parsing
src/db/connection.ts            Sequelize instance (define: { underscored: true, timestamps: true })
src/db/migrate.ts               ordered migration list + runner (file uses CRLF line endings)
src/db/runMigrations.ts         CLI entry for migrations
src/db/migrationHelpers.ts      createTable, addColumns, dropTables, dropColumns, fk, actor, money, percent, str, enumOf, bool, uint, date, dateTime, text, json, currency, idColumn, timestamps
src/db/jsonAttribute.ts         parseJsonAttribute (use as the getter for JSON columns)
src/db/migrations/NNN-name.ts   each exports up(queryInterface) and down(queryInterface)
src/lib/apiHelpers.ts           idSchema, paramId, actorId, ok, fail, notFound, conflict, optionalQueryId, optionalQueryString, dateOnly, nullableUint, pickKnown
src/middlewares/auth.ts         requireAuth, requireRoles, requireAdmissionAuth
src/models/index.ts             core models (User, Role, Department, AcademicUnit, Program, Course, Semester, ...), CRLF line endings
src/models/admissionManagement.ts  define()/attribute-builder pattern for loosely typed models (copy this style)
src/models/academicStructure.ts    effective-dated rules, offerings, cohorts, pathways
src/services/hecCompliance.ts      pure rule engine with advisory/strict enforcement (pattern to copy)
src/services/admission/*           money.ts, auditLog.ts, studentIdTemplate.ts, studentIdService.ts, letterService.ts, scholarshipService.ts (maker-checker), feeService.ts
src/controllers/academicStructureController.ts  rules CRUD, published rules locked, publish/archive
src/routes/*.ts                 authRoutes, academicRoutes, admissionRoutes, adminRoutes
tests/                          admission-engines.test.ts (tsx + node:assert), academic-e2e.py (python requests)
docs/                           ACADEMIC_STRUCTURE.md, ADMISSION_STATUS_AND_DESIGN.md, ADMISSION_API.md (if present)
```
Facts about the running system:
- Sessions: cookie `campus_session`. `requireAuth` sets `request.authenticatedUser` (User) and `request.authenticatedRole` (Role, use `.name`). Passwords use bcryptjs (`hash(password, 12)`).
- `roles.name` is VARCHAR(30) and unique; role names must fit. Roles are created lazily with `findOrCreate`; only SUPER_ADMIN is guaranteed to exist.
- `system_permissions(id, code unique, name, description)` and `role_permissions(role_id, permission_id)` exist and are empty and unused.
- `notifications(user_id, event_key UNIQUE, event_type, title, message, read_at)`. `event_key` is unique, which makes notification creation idempotent: build keys like `hr:doc-expiry:<documentId>:<date>`.
- `audit_logs(actor_user_id, action, entity_type, entity_id, metadata json)`; use `audit()` from `services/admission/auditLog.ts`.
- Express 5: rejected promises in async handlers reach the global error handler, which maps UniqueConstraintError and ForeignKeyConstraintError to 409.
- MySQL returns DECIMAL as strings: give every DECIMAL attribute a getter that returns Number. JSON columns need `parseJsonAttribute` getters.
- Existing admin routes use `requireRoles('SUPER_ADMIN','ADMIN')`. `/admin/login` admits only those two roles until section 1 changes it.
- Existing route files contain catch-all patterns (for example `POST /admin/admissions/applications/:id/:action`). Mount new routers before existing ones and keep all HR paths under `/admin/hr/...` and `/staff/...`.

## 3. Migrations
- File: `src/db/migrations/NNN-kebab-name.ts`, exporting `up` and `down`. Use `migrationHelpers.ts`. Idempotent: check `tableExists` and column existence, insert seed rows only if absent (look up by `code`).
- HR migrations use numbers 100 and above so they cannot collide with admission follow-up work. The number is a label; execution order is the order of entries in `migrate.ts`.
- Register each migration in `src/db/migrate.ts`: an import line plus an array entry `{ name: 'NNN-name', run: fn }`. Preserve the file's CRLF line endings. Add to the end of the array.
- Foreign keys reference `INT UNSIGNED` ids. Choose ON DELETE deliberately: RESTRICT for history and money, CASCADE for owned child rows, SET NULL for optional links.
- Add unique and lookup indexes for every natural key and every frequently filtered column. Name indexes explicitly.
- Reserved number ranges: section 1 uses 100-101, section 2 uses 102-103, section 3 uses 104, section 4 uses 105-106, section 5 uses 107, section 6 uses 108-109, section 7 uses 110-111, section 8 uses 112, section 9 uses 113-115, section 10 uses 116, section 11 uses 117, section 12 uses 118.

## 4. Models
- Section 1 creates `src/models/hr/define.ts` exporting the attribute builders and `define()` helper (copy the style of `models/admissionManagement.ts`: `A.id`, `A.uint`, `A.str`, `A.text`, `A.bool`, `A.date`, `A.dt`, `A.en`, `A.cur`, `A.dec`, `A.json`, plus `money()` and `pct()` helpers and the `Row` and `RowModel` types). Do not edit `admissionManagement.ts`.
- Each section adds `src/models/hr/<area>.ts` that imports from `../index.js` and `./define.js`, defines its models and associations. Never import a section model file from `models/index.ts` (circular import). Because Sequelize uses `underscored: true`, write camelCase attribute names without `field`.

## 5. Services
- Location `src/services/hr/`. Split pure engines (`*Engine.ts`, no database access, unit-tested) from database services (`*Service.ts`, take a `Transaction`).
- Typed error classes with an HTTP status (pattern: `FeeError`, `ScholarshipError`). Controllers map them to the envelope.
- Money uses `services/admission/money.ts` (`toMinor`, `fromMinor`, `allocate`) and `DECIMAL(14,2)` columns. Dates are ISO strings `YYYY-MM-DD`; section 1 creates `services/hr/dates.ts` (today, add days, difference, overlap, age on a date, month ranges) so no section reimplements it.
- Every state change: validate current state, run in one transaction, call `audit()`, return 409 for illegal transitions.
- Effective-dated records carry `effective_from` and `effective_until`; history is never overwritten.
- Configuration tables (rules, policies, norms, formats) are versioned: `status` DRAFT, PUBLISHED, ARCHIVED; `enforcement_mode` ADVISORY or STRICT where a rule can block; `source_note`. Published rows are immutable except status, end date, enforcement mode, description and source note. Follow `controllers/academicStructureController.ts` exactly for create, update, publish, archive and overlap checks.
- Never hard-code statutory or regulatory values (tax slabs, social security and EOBI rates, leave entitlements, retirement age, notice periods, HEC thresholds, workload limits, ratios). Put them in configuration tables. Seed a value only if the section says to or `docs/hr/FACULTY_STAFF_RESEARCH_BRIEF.md` gives it with HIGH confidence; mark everything else unseeded.
- Maker-checker: the approver must differ from the requester unless `hr_settings.allow_self_approval` is true (default false). Approval authority is a permission, never a role name. Copy `decideAdjustment` in `scholarshipService.ts`.

## 6. Controllers and routes
- Controllers in `src/controllers/hr/<area>Controller.ts`, thin: parse with zod `.strict()`, call a service, respond with the existing envelope `{ success, message, data, errors }` using `lib/apiHelpers.ts`. Validate every id parameter. Lists accept `limit`, `offset` and filters and return `{ data: rows, meta: { total, limit, offset } }`; section 1 adds a shared `paginate()` helper.
- Routes in `src/routes/hr/<area>Routes.ts` exporting a Router. Section 1 creates `src/routes/hrRoutes.ts` aggregating them and mounts it in `app.ts` before the existing routers, on every prefix the existing routers use. Later sections add their router to the aggregator.
- Every route uses `requireAuth` then `requirePermission('code')` (created in section 1) and applies data scoping from `services/hr/scope.ts` to queries.
- Paths: admin and HR `/admin/hr/...`, configuration `/admin/hr/config/...`, self-service `/staff/...` (section 12 wires these; earlier sections write service functions that already take the acting employee id so self-service reuses them).

## 7. Privacy and security
- Salary, bank, CNIC, passport, medical and disciplinary data need explicit permissions. Mask CNIC (`35202-*******-1`), passport and bank account numbers in list responses and for users without the unmask permission.
- Encrypt bank account and IBAN values at rest with AES-256-GCM using an environment key (`HR_DATA_KEY`, 32 bytes base64). Section 2 builds `services/hr/cryptoService.ts`. In production a missing key stops the server from saving those fields; in development it warns.
- Reading salary, bank or unmasked identity data writes a row to `hr_sensitive_access_log` (section 1) through `logSensitiveAccess()`.
- Department heads and deans see only their scope. Applicants and ordinary employees can never see other people's data.
- Never put sensitive values in audit metadata or logs; store field names and masked values only.

## 8. Shared data dictionary (names later sections rely on)
Core existing: `users`, `roles`, `departments`, `academic_units(head_user_id)`, `programs`, `courses`, `semesters`, `course_offerings`, `course_offering_sections`, `programme_cohorts`, `student_admission_records`, `notifications`, `audit_logs`.
Section 1: `hr_settings`, `org_offices`, `hr_grades`, `hr_designations`, `hr_positions`, `hr_employee_number_formats`, `hr_employee_number_sequences`, `hr_employee_number_registry`, `hr_sensitive_access_log`; `users.must_change_password`, `users.password_changed_at`.
Section 2: `hr_employees`, `hr_employee_addresses`, `hr_emergency_contacts`, `hr_dependants`, `hr_bank_accounts`, `hr_employee_documents`, `hr_employee_conditions`, `hr_foreign_details`, `hr_employee_change_log`, `hr_employee_status_history`.
Section 3: `hr_qualifications`, `hr_experiences`, `hr_publications`, `hr_professional_registrations`, `hr_research_profiles`, `hr_eligibility_rules`, `hr_supervision_rules`, `hr_eligibility_overrides`.
Section 4: `hr_appointments`, `hr_contracts`, `hr_probations`, `hr_rank_history`, `hr_promotions`, `hr_transfers`, `hr_role_assignments`, `hr_letters`; `departments.head_employee_id`.
Section 5: `hr_requisitions`, `hr_candidates`, `hr_candidate_documents`, `hr_interview_rounds`, `hr_interview_panelists`, `hr_interview_scores`, `hr_offers`, `hr_onboarding_templates`, `hr_onboarding_tasks`, `hr_staffing_norms`.
Section 6: `hr_teaching_areas`, `hr_course_competencies`, `section_instructors`, `hr_workload_rules`, `hr_overload_requests`, `thesis_supervisions`, `cohort_advisors`.
Section 7: `hr_leave_types`, `hr_leave_policies`, `hr_leave_ledger`, `hr_leave_requests`, `hr_leave_approvals`, `hr_holidays`, `hr_shifts`, `hr_employee_shifts`, `hr_attendance`, `hr_attendance_imports`, `hr_attendance_regularizations`, `hr_teaching_attendance`.
Section 8: `hr_rating_scales`, `hr_appraisal_templates`, `hr_appraisal_cycles`, `hr_appraisals`, `hr_course_evaluation_imports`, `hr_course_evaluation_scores`, `hr_tenure_reviews`.
Section 9: `hr_salary_components`, `hr_salary_structures`, `hr_salary_structure_items`, `hr_compensations`, `hr_statutory_rule_sets`, `hr_loans`, `hr_loan_installments`, `hr_payroll_periods`, `hr_payroll_runs`, `hr_payroll_run_employees`, `hr_payroll_run_lines`, `hr_payroll_inputs`, `hr_payslips`, `hr_payroll_exports`.
Section 10: `hr_separations`, `hr_clearance_items`, `hr_settlements`, `hr_exit_interviews`.
Section 11: `hr_job_runs`, `hr_report_exports`.
Section 12: `hr_change_requests`, `hr_announcements`.
If an earlier section used a different name, follow what exists in the code and record the difference in `docs/hr/HR_PROGRESS.md`.

## 9. Verification protocol (every section)
1. `npx tsc --noEmit` has zero errors.
2. Unit tests for every pure engine in `tests/hr/<area>.test.ts`, run with `npx tsx tests/hr/<area>.test.ts` (node:assert, no database).
3. End-to-end script `tests/hr/<area>-e2e.py` (Python `requests`, same style as `tests/academic-e2e.py`) against a freshly migrated empty database and a running server. Section 1 creates `tests/hr/e2e_helpers.py` (login, `call`, `check`, summary) and a script that creates a second admin user directly in the database with a bcrypt hash, so maker-checker rules can be tested with two people.
4. Migration round trip: on a fresh database apply all migrations; run the section's `down` functions in reverse and confirm the tables are gone; add legacy-style rows to existing tables the section touches; apply the section's migrations again and confirm backfills. Section 1 creates `tests/hr/migrate-roundtrip.ts` parameterised by migration names.
5. Regression: the academic end-to-end suite (257 checks) and `tests/admission-engines.test.ts` still pass. If admission end-to-end tests exist, run them too.
6. Negative tests: missing permission returns 403, wrong scope returns 403 or 404, illegal state transition returns 409, unknown body field returns 400.
7. Update `docs/hr/HR_API.md` (endpoint, permission, body, response, errors, example) and `docs/hr/HR_PROGRESS.md`.

## 10. Do not
Do not build frontend in these sections. Do not invent integrations (no biometric device, bank API, e-mail or SMS exists; use file import and export). Do not add libraries without need. Do not weaken existing validation. Do not seed statutory values you cannot source. Do not use `any` outside the loosely typed model helper.

## 11. Report format (end of every section)
Files created and changed; migrations added; endpoints implemented against the section list (and any not done with the reason); permissions seeded; tests with counts and results (including regression); assumptions; configuration values left unseeded; problems found in earlier sections; what the next section needs from this one. Be blunt about failures.
