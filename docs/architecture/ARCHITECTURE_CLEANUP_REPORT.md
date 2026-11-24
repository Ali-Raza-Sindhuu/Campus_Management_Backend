# Backend Architecture Cleanup Report

Date: 2026-11-13
Branch: `backend-architecture-cleanup`

## Original structure and problems

- The active backend lived under `src`, but a second `src/src` tree contained byte-for-byte duplicate HR constants, helpers, models, services, and migrations.
- `src/src` was unreferenced and excluded by `tsconfig.json`, creating ambiguity about the maintained source tree.
- Module audit reports and technical architecture notes were mixed into the repository root.
- HR design documents were under `src/docs/hr`, although they describe the backend and are not source code.
- `tsconfig.json` contained stale exclusions for the duplicate tree and frontend-only paths not present in this backend.

No confirmed duplicate active controllers, routes, migrations, or business services were removed. Historical migrations were preserved.

## Final structure

The maintained source tree is `src/`, organized by configuration, constants, controllers, database, shared libraries, middleware, models, routes, and services. Backend architecture and module audit reports are under `docs/architecture`; HR design documents are under `docs/hr`. Runtime storage remains under `storage`, scripts remain under `scripts`, and tests remain under `tests`.

See [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md) for the complete tree and request/startup/database flows.

## Files moved

- Root academic/admission/curriculum/student/HR audit reports and `Academic_Structure.md` → `docs/architecture/`.
- `src/docs/hr/*` → `docs/hr/`.

These moves do not affect runtime imports. Internal documentation references already use the canonical `docs/hr` paths.

## Files safely removed

The following duplicate tree was removed:

- `src/src/constants/hrPermissions.ts`
- `src/src/db/hrMigrationHelpers.ts`
- `src/src/db/migrations/100-hr-foundation.ts`
- `src/src/db/migrations/101-hr-permissions-roles.ts`
- `src/src/lib/hrHttp.ts`
- `src/src/models/hr/define.ts`
- `src/src/models/hr/foundation.ts`
- `src/src/services/hr/*` duplicate helper files

The files were byte-for-byte identical to active `src` files, were not referenced by source/scripts/tests, and were excluded from TypeScript. No active migration or runtime data was removed.

## Consolidation and configuration

- No duplicate business implementation required consolidation after the source/reference audit.
- `app.ts` remains responsible for Express middleware and route registration.
- `server.ts` remains responsible for startup, database initialization, readiness, email delivery scheduling, and graceful shutdown.
- `src/db/migrate.ts` remains the single ordered migration runner; HR migrations remain grouped in `src/db/hrMigrations.ts`.
- `tsconfig.json` now excludes only `node_modules`, `dist`, and `tests`; the active include patterns define the source boundary.
- No dependency was removed. Existing dependencies remain used by runtime, scripts, migrations, uploads, email, or tests.

## Verification

- TypeScript type-check: PASS
- ESLint: PASS
- Automated tests: PASS — 13 files, 85 tests
- Production build: PASS (`npm.cmd run build`)
- Diff whitespace check: PASS
- Runtime server startup against a database: NOT RUN, to avoid touching the configured non-isolated environment.
- Migration/concurrency verification: NOT RUN; the configured CMS database was preserved and no alternate database was created.

## Remaining cleanup issues

- `dist/` is retained as a runtime/build output directory; it should be regenerated during deployment rather than committed.
- The worktree contains pre-existing feature changes from the admission, academic, student, and HR phases; they were preserved and not rebased or discarded.
- Full route smoke testing and migration round-trip testing still require an isolated MySQL environment.

## Reproduction commands

```powershell
npm.cmd ci
npm.cmd run type-check
npm.cmd run lint
npm.cmd test
npm.cmd run build
npm.cmd run migrate
npm.cmd start
```

Use only the configured CMS database. Do not provision an isolated database for integration verification; any DB-backed test requires explicit opt-in, a non-production local connection, and fixtures that clean up only their own rows.
