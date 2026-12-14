# Agent rules — Campus Management Backend

**Single source of truth: `docs/`.** Read before writing any code:

1. `docs/01-SYSTEM_ARCHITECTURE.md` — portals, identity, modules, campus model, flows
2. `docs/02-DATA_MODEL.md` — every table and column convention
3. `docs/03-API_AND_ACCESS_CONTROL.md` — URLs, envelope, error codes, RBAC
4. `docs/04-BACKEND_STRUCTURE_AND_CLEANUP.md` — folder layout, coding rules, cleanup steps
5. Frontend counterpart: `../Campus_Management_Frontend/docs/` (10–14)

Hard rules:
- If the code or your task disagrees with `docs/`, stop and update the doc first (in the same change, explained in the commit). Never invent tables, routes, statuses or permission codes that are not in the docs.
- Do not create new report/handoff/plan markdown files in the repo root. Progress notes go in the PR description. `docs/archive/` is history only — do not follow it.
- One DB connection, one migration runner, one session table, one RBAC system.
- Plain JavaScript only (ES modules). No TypeScript files.
- Before finishing: `npm test` and `npm run check` (syntax check of every file).
