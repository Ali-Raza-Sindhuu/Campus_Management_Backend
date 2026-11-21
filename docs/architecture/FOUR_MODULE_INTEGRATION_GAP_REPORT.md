# Admission, Academic, SIS, and HRMS Integration Gap Report

**Review date:** 2026-11-21  
**Scope:** Frontend pages and services, backend routes/controllers, and database models/migrations in the Campus Management System repositories.

## Executive summary

The four modules are **not all verified end-to-end**.

| Module | Frontend status | Backend/database status | Assessment |
|---|---|---|---|
| Admission | Admin/applicant services and the public inquiry form call backend routes. The admin inquiry queue reads and updates the same backend records. | Extensive admission routes, domain controllers/models, and migrations are present; the inquiry schema migration is applied in the configured database. | Core workflows are API-wired, including inquiries. A real inquiry write/read cycle was not run against the configured database. |
| Academic | Academic pages primarily read and update Redux state. `ModuleWorkspaceSync` persists selected slices as a JSON workspace. | Normalized academic APIs and database migrations exist. | Partially persisted, not integrated with the normalized academic APIs used by the backend. |
| SIS | SIS pages primarily read and update Redux state; selected slices use the same JSON workspace endpoint. | Student academic, registration, progression, and attendance APIs/models exist. Several SIS-specific screens have no matching UI-to-API integration. | Partial snapshot persistence, not a complete SIS domain integration. |
| HRMS | Employee and dashboard screens use dedicated APIs. Most other HRMS routes are rendered through a shared generic API page. | Broad HR routes and HR migrations exist. | Backend coverage is broad, but UI workflows are uneven and backend type-check currently fails. |

An API route or migration existing in source does not establish that the live frontend can successfully use it. A read-only migration status check connected to the configured database, but no live inquiry write/read cycle or authenticated browser-to-database smoke test was performed.

## Findings by module

### Admission

**Present**

- `src/admin/admissions/services/adminAdmissionService.ts` uses backend endpoints for admission sessions, applications, decisions, offers, enrollments, payment review, and configuration when `VITE_ADMISSION_API_ENABLED` is not `false`.
- Applicant-facing API services and the corresponding admission/auth routes are present.
- Backend admission routes are mounted from `src/app.ts`; admission schema and lifecycle migrations are registered through `src/db/migrate.ts`.
- The existing `AdmissionInquiry` model/table from migration `037-admission-applicant-intake` is reused for public contact inquiries.
- The public contact form submits to a validated, rate-limited `POST /admission/inquiries` endpoint; the admin queue lists and updates inquiry status/follow-up through authenticated endpoints.
- The Admissions workspace header now displays the active session returned by the backend, and `.env.example` enables the admission API.

**Gaps**

- The new inquiry create/list/update path was covered by route tests (the create test stubs the model); it was not exercised with a real database write.
- The configured database reports `037-admission-applicant-intake` as applied, but no authenticated browser-level workflow or full applicant lifecycle write was run.

**Assessment:** Admission is now API-wired across the public inquiry form and admin inquiry queue, in addition to its existing applicant lifecycle. It is not yet certified end-to-end against the configured database/browser.

### Academic

**Present**

- Backend academic routes and normalized domain controllers cover academic structure, programs, curriculum, courses, terms, grading/policies, rooms, timetables, examination/marks, attendance, and academic progression.
- Related domain migrations are registered in the migration runner.
- The frontend has a workspace persistence service and `ModuleWorkspaceSync` boundary.

**Gaps**

- `isAcademicApiEnabled` is declared in `src/lib/dataMode.ts` but is not used to select or gate the academic page data path.
- Academic page actions such as grading and timetable edits dispatch Redux actions; they do not call the existing academic domain endpoints directly.
- The new workspace endpoint stores selected Redux slices as one JSON document per module. It does not create/update the normalized academic entities managed by the backend academic APIs.
- The frontend `.env.example` and `.env.production` set `VITE_ACADEMIC_API_ENABLED=false`; this setting is currently misleading because the workspace sync wrapper still runs independently of the flag.
- No live migration or page-to-domain-API smoke test was performed.

**Assessment:** Academic data may persist through the generic workspace endpoint, but the academic screens are not wired end-to-end to the academic domain model/API. Workspace snapshots should not be treated as equivalent to normalized academic records.

### SIS

**Present**

- SIS workspace state is included in the Academic/SIS workspace GET/PUT synchronization.
- Backend APIs exist for student registration, course registration, grades/marks, attendance, transcript/GPA, progression, and completion checks. Related database migrations exist.
- The SIS pages provide UI for student records, enrollment, academic records, attendance, progression, documents, discipline, graduation, and reports/settings.

**Gaps**

- The SIS pages reviewed read and update Redux state; they do not call the corresponding backend domain APIs. The only server persistence path identified for their slices is the JSON workspace endpoint.
- Student identities and records edited in the workspace are not thereby inserted into or reconciled with the normalized student/registration/academic tables.
- SIS documents explicitly store filename/type/size metadata only; file bytes are not uploaded or persisted.
- Discipline UI explicitly lacks confidential case-level permissions, evidence storage, hearing, and appeals workflows.
- Screens or workflows called out as planned in `SISModulePage.tsx` remain unfinished; the planned list includes richer student record, progression, attendance, document verification, graduation, and audit/report workflows.
- No live database or frontend-to-backend SIS transaction was verified.

**Assessment:** SIS is only snapshot-persisted for the current Redux workspace. The existence of student academic APIs does not make the present SIS screens domain-integrated.

### HRMS

**Present**

- HR route groups are mounted in `src/app.ts` through `src/routes/hrRoutes.ts`.
- HR models/migrations cover employee, appointment, recruitment, attendance/leave, payroll, appraisal/performance, and reporting areas.
- Employee directory/create/edit/profile/documents use dedicated API client code; the HRMS dashboard has an API-backed implementation.
- Most registered HRMS pages are routed through `HrmsApiWorkspacePage` and `hrmsApiResources.ts`, which bind selected pages to backend endpoints and provide generic list/form/action controls.

**Gaps**

- Most HRMS pages do not render their page-specific workflow UI when API mode is enabled: `HRMSModulePage.tsx` substitutes the generic backend workspace for registered pages other than the dedicated employee screens and role-permission page. Backend connectivity exists for many of these paths, but the generic screen is not equivalent to the original tailored workflow.
- The generic page displays a limited set of returned fields and offers only the resource mapping's configured create/update/action controls. Complex workflows, validation guidance, reporting, and attachments need page-level verification and may be absent.
- The HRMS API flag defaults on in source, but setting `VITE_HRMS_API_ENABLED=false` restores demo pages, including browser-backed dashboard data.
- Backend TypeScript validation fails in `src/controllers/hr/employeeController.ts` at line 30: `HrEmployee` is used as a type although it resolves to a value. This blocks a clean backend build/type-check until corrected.
- The configured database migration status reports `118-hr-performance-planning` and `119-hr-contract-templates` as pending.
- Live HRMS page-to-database workflows have not been verified.

**Assessment:** HRMS has broad backend/database support and partial frontend API wiring. It is not fully complete or build-verified.

## Cross-module blockers and risks

1. **Database state is mixed:** the read-only migration status check succeeded; core admission migrations are applied, while two HR migrations (`118-hr-performance-planning`, `119-hr-contract-templates`) are pending. The check did not validate data writes or all application workflows.
2. **Backend build blocker:** the `HrEmployee` type errors currently prevent a clean TypeScript type-check.
3. **Snapshot/domain mismatch:** Academic and SIS JSON snapshots can diverge from the normalized tables used by admission, registration, academic, and HR workflows. The workspace revision check detects stale writes but does not merge or reconcile domain data.
4. **Environment configuration mismatch:** API flags in frontend example/production files do not consistently reflect intended integration behavior; Academic's flag is currently unused by the snapshot sync boundary.
5. **No live end-to-end proof:** passing frontend compilation or backend unit tests does not validate auth, CORS, environment configuration, migrations, foreign keys, uploads, or real database transactions.

## Recommended remediation order

### P0 - establish a runnable integration baseline

- Fix the `HrEmployee` typing issue and require a clean backend type-check/build.
- Confirm the target database and safely apply the registered migrations in that environment.
- Run an authenticated smoke test for each module that covers read, create/update, and a failure case, including migration/schema readiness.
- Align `.env.example` and deployment flags with the actual expected API mode; either use `VITE_ACADEMIC_API_ENABLED` consistently or remove it.

### P1 - complete module data paths

- **Admission:** the browser-only inquiry path and fixed session label have been replaced. Run a real DB-backed public submission followed by authenticated admin list/status update before calling the workflow live-verified.
- **Academic:** connect the academic pages to existing normalized APIs and map API records into the UI, rather than treating a Redux snapshot as the authoritative academic database.
- **SIS:** connect each supported SIS screen to student/registration/academic APIs. Add or explicitly scope missing backend endpoints for student document storage/verification, discipline-case authorization/workflows, and SIS-specific reporting/settings.
- **HRMS:** replace generic workspaces with page-specific workflows for high-value areas (attendance/leave, recruitment, faculty, contracts, payroll, performance, reports); verify every resource mapping against its actual route and role requirements.

### P2 - retire demo and incomplete workflows

- Remove or clearly label remaining demo-only UI/data paths in production, including HRMS demo fallback and Admission inquiry storage.
- Confirm all file/document workflows use authorized persistent storage and expose appropriate review/audit metadata.
- Add integration tests for the core module flows and migrations.

## Evidence and verification notes

- Reviewed frontend module entry points, services, route pages, data mode flags, Redux workspace sync, backend app/router mounts, migration registry, and the HRMS page-resource map.
- Added admission inquiry route tests; the test uses a stubbed model create, and authentication tests cover the protected admin inquiry routes.
- `npm run migrate:status` connected successfully and reported admission migration `037-admission-applicant-intake` applied; HR migrations `118-hr-performance-planning` and `119-hr-contract-templates` are pending.
- After the inquiry integration, the frontend production build passed and the full backend suite passed (16 test files, 94 tests); targeted ESLint passed.
- The backend test suite previously completed with 15 test files and 91 passing tests; the frontend production build previously passed.
- Backend `npm run type-check` previously failed with the `HrEmployee` type errors described above.
- Those build/test results do not prove that the configured database is migrated or that a live authenticated end-to-end module workflow succeeds.
