# Examination module

The examination module owns exam scheduling and results, student academic records and transcripts, graduation applications, and convocation. `index.ts` is its public API and route-registration entry point; the application mounts its router at both `/api/v1` and `/api`.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| Examination results | `results/` | `POST /admin/exams/sessions`; `GET /student/results`; `POST /student/graduation/apply` |
| Student academic records | `records/` | `GET /student/academic/marks`; `GET /student/academic/transcript`; `GET /student/academic/transcript/pdf` |
| Convocation | `convocation/` | `GET /admin/convocations`; `POST /admin/convocations/:eventId/invitations/generate`; `GET /student/convocations` |

Feature code is grouped into `controllers/`, `models/`, `routes/`, `services/`, and `tests/` as applicable. The module index composes the existing records, results, and convocation routers.

## Public API and dependencies

Other modules should import examination functionality through `index.ts`. It currently exposes `StudentMark`, which admissions uses when preparing student records. Examination services consume academic attendance, curriculum, and transcript functionality through the academic public API. The central Sequelize model registry retains a direct convocation-model import as a bootstrap exception to avoid loading route modules during model initialization.

The module uses shared database, authentication, permission, and audit infrastructure currently located under `src/`. Admissions provides student-record dependencies for SIS integration.

## Examination migrations

Migrations remain in `src/db/migrations/`; none are moved or renumbered.

| Migration files |
|---|
| `320-examination-scheduling.ts`, `322-transcripts-graduation.ts`, `323-exam-controller-role.ts`, `349-convocation.ts` |

## Tests

Run the full backend suite from the repository root with `npm test`. Focus examination tests with:

```powershell
node --import tsx --test src/modules/examination/**/*.test.ts
```
