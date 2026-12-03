# Finance module

The finance module owns student fee accounts, fee assessment, challans, payment posting, clearances, refunds, adjustments, and finance reporting. `index.ts` is its public API and route-registration entry point; the application mounts its router at both `/api/v1` and `/api`.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| Ledger and student accounts | `ledger/` | `GET /student/finance/summary`; `GET /student/finance/ledger`; `GET /student/finance/clearance` |
| Fee setup and assessment | `ledger/` | `GET /admin/finance/fee-heads`; `POST /admin/finance/assessments/generate` |
| Payments and challans | `ledger/` | `GET /admin/finance/challans`; `POST /admin/finance/bank-files`; `POST /payments/sandbox/callback` |
| Clearance and adjustments | `ledger/` | `POST /admin/finance/challans/:id/cancel`; waiver, refund, and reversal review routes |
| Reporting and settings | `ledger/` | `GET /admin/finance/reports/receivables`; `GET /admin/finance/settings` |

Feature code is grouped into `controllers/`, `models/`, `routes/`, and `services/` under `ledger/`. The public API currently exposes the finance models and the clearance and ledger operations consumed by academic registration.

## Public API and dependencies

Other modules should import finance functionality through `index.ts`. Academic registration consumes `getFeeClearance`, `getFeeClearanceReadOnly`, `ensureAndLockFinanceAccount`, `postCharge`, and `postCredit`, along with the finance settings/account models.

Finance uses shared infrastructure currently located under `src/`: database connections, authentication and HR permission middleware, common errors and transaction helpers, and the admission audit writer. Academic depends on finance for registration fee-clearance and ledger operations. `src/models/index.ts` retains direct finance model imports as a Sequelize initialization exception; it must not load the route entry point.

## Finance migrations

Migrations remain in `src/db/migrations/`; none are moved or renumbered.

| Migration files |
|---|
| `200-student-finance-core.ts`, `201-finance-roles-permissions.ts` |

Admissions fee, scholarship, and refund migrations remain owned by admissions and are not listed here.

## Tests

Run the full backend suite from the repository root with `npm test`. Finance registration integration behavior is covered by the academic registration tests; no finance-specific test files are currently mapped.
