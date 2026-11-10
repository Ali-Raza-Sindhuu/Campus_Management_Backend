# End-to-end audit reproduction

Audit date: 2026-11-10. Scope: `D:\Campus-Management-System`. Mode: read-only; product code was not changed by the audit. Artifacts are limited to this directory.

Commands run:

```powershell
npx.cmd tsc --noEmit; npm.cmd run lint; npm.cmd run build; npm.cmd test
npx.cmd tsx tests/admission-engines.test.ts
node dist/db/migrationStatus.js
python tests/academic-e2e.py
npm.cmd run type-check; npm.cmd run lint; npm.cmd run build
```

The direct `tsx` commands failed in Node 24 with `uv_os_get_passwd returned ENOMEM`. Vitest ran 44 tests successfully but failed the standalone engine file with `No test suite found`. The academic Python runner could not start because `python.exe` was inaccessible.

The configured environment exposes DB keys and TCP port 3306 was reachable, but no MySQL/MariaDB CLI was installed. Migration status reported only 001–032 applied. No fresh or legacy throwaway database was created, no migration was applied by this audit, and no live scenario was run.
