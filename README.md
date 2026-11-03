# University CMS API

## Setup

From `Campus_Management_Backend`:

```powershell
npm.cmd install
```

Copy `.env.example` to `.env`, create the `campus_management` database in XAMPP/phpMyAdmin, and update the credentials. Sequelize connects to MySQL and synchronizes the Phase 2 schema on startup. Never commit `.env`.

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

Administrator academic creation endpoints require an authenticated `ADMIN` or `SUPER_ADMIN` cookie:

- `POST /api/v1/admin/departments`
- `POST /api/v1/admin/degrees`
- `POST /api/v1/admin/programs`
- `POST /api/v1/admin/admission-sessions`
- `POST /api/v1/admin/admission-sessions/:sessionId/programs/:programId`

The initial administrator is seeded idempotently from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Passwords must be at least 12 characters. Student registration creates only a user and student profile; it does not create an admission application.

Both endpoints return JSON with `success`, `message`, and `data` fields. CORS allows only the configured `FRONTEND_ORIGIN` and supports credentials.

## Verification

```powershell
Invoke-RestMethod http://localhost:8000/api/v1/health | ConvertTo-Json
Invoke-RestMethod http://localhost:8000/api/v1/health/ready | ConvertTo-Json
```

The development-only frontend indicator uses the existing centralized Axios client and polls the health endpoint every 30 seconds.

This phase intentionally does not implement admission applications, payments, documents, merit lists, enrollment, or other admission business logic.
