# Resume state

Date: 2026-11-11. This inventory is based on repository inspection in this session. Database claims remain unverified where explicitly noted.

## Repository and change state

- Backend and frontend are separate Git repositories. Both `git status --short` outputs were empty at inspection; the pre-existing feature files are committed, not an uncommitted partial diff. No root Git repository exists.
- Backend includes migration 044, registration/progression models, service, controller, routes, four pure engines, and unit/API auth tests. Migration 044 is listed by the migration runner. The database migration status command could not run: Node failed at startup with `uv_os_get_passwd returned ENOMEM`; no database schema or migration state is claimed verified.
- `StudentCourseRegistration` model fields/indexes broadly match migration 044 by source inspection. Migration up/down has not been exercised against a disposable database; live schema parity is unverified.

## Verified implementation state

- Registration routes are mounted at `/api/v1` and `/api`. The HTTP controller validates request bodies with strict Zod schemas; auth-only API tests exist for student/admin route restrictions.
- Registration, prerequisite/corequisite, overload, waitlist, grade, progression, and programme-completion code exists, with pure-engine tests. The presence of the code is not evidence that each API path works against MySQL.
- The implementation has material gaps found by inspection: admin callers can self-assert `overrideApproved` without a role/approval check; manual waitlist promotion does not check section capacity; student offering browse requires authentication but does not enforce the STUDENT role; grade writes are not restricted to an active registration; progression consecutive-probation calculation only carries one prior probation; completion query loads curriculum allocations/groups globally before filtering and uses a hard-coded minimum CGPA fallback. These require fixes/verification before this feature can be called complete.
- Previous workflow report documents one domestic admission flow as API-tested. International, offline, scholarship, withdrawal/refund/deferral are explicitly not run and remain unverified in this session.
- Browser QA report says not run, but frontend package metadata and lockfile include Playwright. Browser executable availability and successful browser execution have not yet been confirmed.
- Curriculum report documents prior 14-version API validations but says the final rerun was rate-limited. Those results are historical claims and not revalidated here.

## Build/test baseline

- Backend/frontend quality commands were started together but stalled during TypeScript startup and were interrupted. No result is claimed. A standalone migration status attempt failed with the Node ENOMEM startup error.
- The previous docs claim backend lint/typecheck/build and Vitest passed on 2026-11-10; these are not a substitute for a successful baseline run in this session.

## Work still outstanding

- Get a reliable quality-check execution environment; run backend and frontend typecheck, lint, build, and backend tests sequentially, recording actual outcomes.
- Verify migration 044 application/schema parity on the configured QA database or a disposable database, and verify rollback/re-apply safely.
- Fix and test the registration security/state gaps listed above, then exercise end-to-end registration/progression/completion against real data if the configured QA database and suitable test users are available.
- Confirm Playwright/browser availability, then run feasible browser scenarios.
- Drive international admission, offline admission, scholarship, withdrawal/refund/deferral via the real API if environment/data prerequisites permit; record blockers rather than simulating PASS.
- Re-run curriculum validation with controlled spacing/backoff and capture a complete result.
- Update QA and curriculum status reports with verified evidence and final outstanding items.

## Interruption-caused damage

- No directly attributable half-written source file or uncommitted patch was found. However, the registration feature's source-level authorization and state checks are incomplete, and migration/database state cannot be established due to the environment startup failure. These are treated as unresolved risks, not assumed interruption damage.
