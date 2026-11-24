# Backend Architecture

## Repository layout

```text
Campus_Management_Backend/
├── src/
│   ├── config/          Environment and application configuration
│   ├── constants/       Reference data and permission constants
│   ├── controllers/     HTTP handlers and response mapping
│   ├── db/              Connection, migrations, seeds and database helpers
│   ├── lib/             Shared HTTP/API helpers
│   ├── middlewares/     Authentication, RBAC, password and request middleware
│   ├── models/          Sequelize models and associations
│   ├── routes/          Versioned API route definitions
│   └── services/        Domain workflows and business rules
├── docs/
│   ├── architecture/    Architecture and audit documentation
│   └── hr/              HR module documentation
├── scripts/             QA and development scripts
├── tests/               Automated unit/API tests and database test helpers
├── storage/             Runtime upload storage
├── package.json         Scripts and dependencies
├── tsconfig.json        TypeScript build configuration
└── README.md            Setup and operational instructions
```

Historical migrations remain in `src/db/migrations` and are never removed as part of cleanup. Module audit reports are kept under `docs/architecture`.

## Startup flow

`src/server.ts` creates the HTTP server from `src/app.ts`, validates environment configuration, connects to MySQL, optionally runs migrations when `RUN_MIGRATIONS_ON_STARTUP=true`, initializes the administrator, marks database readiness, and starts the retryable admission-email delivery interval. SIGINT and SIGTERM close the HTTP server and database connection.

`src/app.ts` configures Helmet, CORS, origin protection, JSON parsing, cookies, request logging, health endpoints, API route registration, and the centralized error handler. It does not contain domain workflows.

## Database initialization

`src/db/connection.ts` owns the Sequelize connection. `src/db/migrate.ts` imports the ordered forward migrations and records applied migration names in `schema_migrations`. `src/db/hrMigrations.ts` groups the HR migration sequence while preserving the same migration runner. Seeds are explicit scripts under `src/db`.

Models are imported by application modules and define their Sequelize associations in the model modules. The application does not use `sequelize.sync()` for schema management; migrations are authoritative.

## Request flow

```text
route → authentication/password middleware → permission/scope middleware
      → controller validation and response mapping
      → service transaction/business workflow
      → Sequelize model/repository operation
      → consistent JSON response or centralized error handler
```

Controllers should remain responsible for HTTP concerns. Services contain business rules and transactions. Models define persistence and relationships. Shared validation/response helpers live in `src/lib`; domain-specific validation remains beside the relevant controller or service until a shared validator is genuinely reused.

## Authentication and authorization

Campus sessions are cookie-based and resolved by `src/middlewares/auth.ts`. HR endpoints additionally use `requirePermission` from `src/middlewares/hrPermissions.ts`, which loads seeded role permissions and attaches the resolved HR scope. Admission and academic role aliases remain in the existing middleware for compatibility. Sensitive HR identity/bank access is logged through the HR sensitive-access service.

## Error handling and logging

Controllers use the existing response helpers and domain errors. `src/app.ts` maps validation/domain database errors to JSON responses and prevents raw secrets from being returned. Request completion logging is centralized in the app middleware. Background email delivery logs configuration/error messages without credentials or tokens.

## Migrations and deployment

```powershell
npm.cmd ci
npm.cmd run migrate
npm.cmd run migrate:status
npm.cmd run seed:admin
npm.cmd run build
npm.cmd start
```

All application modules, including HRMS, use the single Sequelize instance in `src/db/connection.ts`; `src/db/hrConnection.ts` re-exports that instance. Environment configuration is loaded from the process environment and the backend `.env` only; no test-specific file or alternate database is selected. Do not create or switch to a separate QA/test database. Database-backed HR tests are opt-in with `CMS_ENABLE_DB_TESTS=true`, restricted to the configured local non-production database, and must use unique fictional fixtures with cleanup limited to their own rows. Routine tests do not connect to MySQL.

## Tests and build

Unit/API tests live under `tests/`; HR database round-trip helpers are under `tests/hr`. The supported verification commands are:

```powershell
npm.cmd run type-check
npm.cmd run lint
npm.cmd test
npm.cmd run build
```

## Cleanup decisions

- The verified duplicate `src/src` HR tree was removed. Its files were byte-for-byte duplicates of active `src` files, unreferenced, and excluded from TypeScript.
- Historical migrations were retained.
- No duplicate repositories or empty architectural layers were introduced.
- Existing API paths and module boundaries were preserved.
