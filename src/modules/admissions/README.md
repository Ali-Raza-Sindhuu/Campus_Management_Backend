# Admissions module

The admissions module owns applicant intake and decisions, enrollment handover, student records, fees, refunds, scholarships, student identity, communications, and admissions administration. `index.ts` is its public API and route-registration entry point; the application mounts its router at both `/api/v1` and `/api`.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| Applications and enrollment | `applications/` | `GET /admission/options`; `GET /student/applications`; `GET /admin/admissions/applications`; application, offer, and enrollment workflows |
| Student records | `student-records/` | Student SIS and admissions-to-academic handover routes |
| Public catalog | `catalog/` | Public admission-advertisement and walk-in-center routes |
| Fees | `fees/` | Admission fine and late-fee routes |
| Refunds | `refunds/` | Admission withdrawal and refund request workflows |
| Scholarships | `scholarships/` | Scholarship application, award, and adjustment workflows |
| Student identity | `student-identity/` | Student ID format and number generation services |
| Notifications | `notifications/` | Admission email queueing and delivery services |
| Admin | `admin/` | Admissions administration and dashboard routes |

Feature code is grouped into `controllers/`, `models/`, `routes/`, and `services/` as applicable. The module index composes the existing routers in their prior admissions order.

## Public API and dependencies

Other modules should import admissions models and services through `index.ts`. The public API includes the admissions workflow and student-record models, student activation summary, and admission email queue/delivery functions. Academic consumes admission records and inquiry models; finance consumes admissions fee-related models and email queueing.

Admissions depends on shared authentication and permission middleware, database/configuration utilities, and audit support currently located in `src/services/admission/auditLog.ts`. That audit writer is classified as shared in the refactor plan and remains a direct-import exception until the shared-code batch. `src/models/index.ts` retains direct model-definition imports as a Sequelize bootstrap exception; database tooling likewise keeps narrow model imports rather than loading this route-bearing index.

## Admissions migrations

Migrations remain in `src/db/migrations/`; none are moved or renumbered.

| Migration files |
|---|
| `004-admission-schema.ts`, `006-admission-wizard-fields.ts`, `007-admission-requirements-and-payment-review.ts`, `008-manual-admissions.ts`, `011-admission-accounts.ts`, `012-admission-application-ownership.ts`, `025-program-admission-pathway.ts`, `026-admission-selection-and-enrollment.ts`, `027-direct-admission-only.ts`, `028-direct-admission-lifecycle.ts`, `029-admission-notifications.ts`, `030-enrollment-rejection.ts`, `032-manual-applicant-activation.ts`, `037-admission-applicant-intake.ts`, `038-admission-seats-waitlist.ts`, `039-admission-fees-core.ts`, `040-admission-scholarships.ts`, `041-admission-refunds-deferrals-transfers-letters.ts`, `042-student-id-and-admission-records.ts`, `043-admission-reference-data.ts`, `045-admission-policy-alignment.ts`, `046-admission-fine-ledger.ts`, `047-admission-email-outbox.ts`, `049-admission-academic-handover.ts`, `118-admission-scholarship-types.ts`, `141-student-sis-relational-foundation.ts`, `221-scholarship-publication-visibility.ts`, `324-admission-program-advertisements.ts` |

## Tests

Run the full backend suite from the repository root with `npm test`. No admissions-specific test files are currently mapped in the test suite.
