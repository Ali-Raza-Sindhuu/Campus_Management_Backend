# University CMS API

## Setup

Copy `.env.example` to `.env`, provide local database credentials, and keep `.env` uncommitted. The backend accepts only the MySQL dialect; both XAMPP and Docker are configured using `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`.

See the project [README](../README.md) for full XAMPP and Docker instructions. For XAMPP, create the database in phpMyAdmin. For Docker, use the PowerShell Docker CLI script documented in `docs/DATABASE_SETUP.md` and connect from the host to `127.0.0.1` on the published port.

See [`docs/architecture/BACKEND_ARCHITECTURE.md`](docs/architecture/BACKEND_ARCHITECTURE.md) for the backend folder responsibilities, startup flow, migration flow, authentication/RBAC flow, and verification commands.

Install the locked dependencies and run schema setup explicitly:

```powershell
npm.cmd ci
npm.cmd run migrate
npm.cmd run migrate:status
npm.cmd run seed:admin
```

The initial administrator is created idempotently from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` when the API starts. Passwords must be at least 6 characters and include an uppercase letter plus a special character. Existing administrator credentials are not overwritten.

## Run

```powershell
npm.cmd run dev
```

The API listens on `http://localhost:8000` by default. The existing frontend runs on `http://localhost:5173` and uses `VITE_API_BASE_URL=http://localhost:8000`.

## Health endpoints

- `GET /api/v1/health` — service status, environment, version, and timestamp.
- `GET /api/v1/health/ready` — application and MySQL database readiness.

Authentication endpoints:

- `POST /api/v1/admin/login`
- `GET /api/v1/admin/me`
- `POST /api/v1/student/register`
- `POST /api/v1/student/login`
- `GET /api/v1/student/me`
- `POST /api/v1/logout`

Public academic endpoints:

- `GET /api/v1/public/departments`
- `GET /api/v1/public/degrees`
- `GET /api/v1/public/programs`
- `GET /api/v1/public/admission-sessions`
- `GET /api/v1/public/admission-sessions/:id/programs`

Administrator academic endpoints require an authenticated `ADMIN` or `SUPER_ADMIN` cookie. Admission application list supports `search`, `applicationStatus`, `paymentStatus`, `programId`, `sessionId`, `dateFrom`, `dateTo`, `page`, and `pageSize` query parameters. Application details and private documents require administrator authorization. Pending payments can be verified by an administrator; student payment submissions remain pending until verified.

- `POST /api/v1/admin/departments`
- `POST /api/v1/admin/degrees`
- `POST /api/v1/admin/programs`
- `POST /api/v1/admin/admission-sessions`
- `POST /api/v1/admin/admission-sessions/:sessionId/programs/:programId`

The initial administrator is seeded idempotently from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Passwords must be at least 6 characters and include an uppercase letter plus a special character. Student registration creates only a user and student profile; it does not create an admission application.

Both endpoints return JSON with `success`, `message`, and `data` fields. CORS allows only the configured `FRONTEND_ORIGIN` and supports credentials.

## Verification

```powershell
Invoke-RestMethod http://localhost:8000/api/v1/health | ConvertTo-Json
Invoke-RestMethod http://localhost:8000/api/v1/health/ready | ConvertTo-Json
```

For a production-style build and start:

```powershell
npm.cmd run type-check
npm.cmd run lint
npm.cmd test
npm.cmd run build
npm.cmd start
```

Admission applications support student drafts, submission, private document uploads, voucher creation, and administrator review. Payment gateway callbacks, identity verification, and the broader merit/enrollment/reporting modules remain future work; an uploaded payment claim is not treated as a confirmed payment.

## Database testing console

The administrator database-testing console is disabled unless `APP_ENV=test`, `DB_TEST_ENV=test`, `ENABLE_DB_TEST_CONSOLE=true`, and `DB_NAME` ends with `_test`. Copy `.env.test.example` to a separate test environment, create that database and user, then run `npm.cmd run migrate` and `npm.cmd run seed:admin` using only that environment. The console exposes schema inspection and registry-scoped test records; it never exposes arbitrary SQL and is disabled in production.

