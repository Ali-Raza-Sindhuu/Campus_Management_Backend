# Auth module

The auth module owns staff, student, and admission-account authentication, sessions, registration, profile endpoints, and password changes. Its `index.ts` exposes the module API and composes the routes mounted by the application at `/api/v1` and `/api`.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| Accounts and sessions | `accounts/` | `POST /admin/login`; `POST /student/register`; `POST /student/login`; `POST /admission/register`; `POST /admission/login`; `GET /me`; `POST /logout` |
| Account management | `accounts/` | `GET/PATCH /admin/me`; `POST /admin/me/change-password`; `PATCH /student/me`; `POST /student/me/change-password` |

Feature code is organized into `controllers/`, `routes/`, and `services/`. Other modules should consume auth APIs through this module's `index.ts`.

## Public API and dependencies

The public API exports the auth router, session and authentication helpers, registration helpers, password-change operations, and the admin initializer used during startup.

Auth depends on the central user/session models, database connection, environment and password configuration, and shared middleware and audit helpers currently under `src/`. The admission audit writer and HR error type remain at their existing paths pending the shared-code move. The auth controller retains a direct import of the HR employee model to avoid a cycle through the route-bearing HR index. HR's staff-auth controller and foundation routes retain direct auth-internal imports because importing the route-bearing auth index there creates an initialization cycle; academic callers use the auth index.

This module owns no migrations. Database migrations remain in `src/db/migrations/`.

## Tests

Run the full backend suite from the repository root with `npm test`.
