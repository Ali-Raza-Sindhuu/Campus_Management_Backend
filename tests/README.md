# Tests

* `admission-engines.test.ts` – pure engines (fees, installments, late fees, refunds, scholarships, student IDs, conditions, gates). No database needed: `npx tsx tests/admission-engines.test.ts`.
* `academic-e2e.py` – 257 end-to-end checks for the academic module. Needs a fresh MySQL database with migrations applied and the server running on port 8123 with an admin `admin@test.local` / `Sup3rSecret!Pass123` (set ADMIN_EMAIL and ADMIN_PASSWORD in the environment). Uses the `requests` package.

Dev dependencies used while building: typescript, tsx, @types/node, @types/express, @types/cors, @types/cookie-parser, @types/multer, @types/bcryptjs.
