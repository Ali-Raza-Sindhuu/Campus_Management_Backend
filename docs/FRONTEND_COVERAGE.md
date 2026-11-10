# Frontend Coverage Map

## Initial backend-to-frontend audit

Audit started 2026-11-10 against the source routers in `src/routes`, the controller/service imports used by those routers, and the React route/service implementation in `Campus_Management_Frontend/src`. The API prefix is `/api/v1`. A route is not marked WORKING merely because a React page exists: it must call the corresponding real endpoint and be traced against the running backend. This is the initial map written before frontend implementation changes for this task.

Status meanings:

- **WORKING**: a real screen and API call exist; runtime verification is still recorded separately until traced in this audit.
- **PARTIAL**: some real API coverage exists, but one or more actions, states, or route groups are missing.
- **STUBBED**: a screen/route exists but is placeholder, coming-soon, demo-only, or uses hardcoded/mock data.
- **MISSING**: no usable frontend screen was found.

## Route-to-screen map

| Module | Backend routes (method + path) | Current frontend status | What's missing to make it WORKING |
|---|---|---|---|
| Authentication | `POST /admin/login`, `/admin/auth/login`, `/student/register`, `/student/login`, `/admission/register`, `/admission/login`, `/logout`, `/admin/auth/logout`; `GET /me`, `/admin/me`, `/admin/auth/me`, `/student/me`, `/admission/me`; `PATCH /student/me` | PARTIAL | Existing login flows cover the main roles, but every role/session refresh and permission-denied state must be traced; teacher endpoints have no matching router implementation. |
| Public academic catalogue | `GET /public/departments`, `/public/degrees`, `/public/programs`, `/public/admission-sessions`, `/public/admission-sessions/:id/programs`, `/public/academic-calendar-events`, `/public/programs/:programId/course-outline` | PARTIAL | Public services exist for some catalogue calls; verify all screens use API data and add missing course-outline/session-program views. |
| Academic foundation | `GET/POST/PATCH/DELETE /admin/academic-years[/:id]`; `GET /admin/semesters`, `/admin/semesters/:id`, `/admin/academic-years/:id/semesters`; `POST /admin/academic-years/:id/semesters`; `PATCH /admin/semesters/:id`; calendar events `GET/POST/PATCH /admin/calendar-events[/:id]` | PARTIAL | Years/semesters/calendar pages exist, but CRUD coverage, delete/error/conflict states, refresh, and permission handling require real tracing. |
| Academic units and programme catalogue | `GET/POST/PATCH /admin/academic-units[/:id]`; `GET/POST/PATCH /admin/departments[/:id]`; `GET/POST/PATCH /admin/degrees[/:id]`; `GET/POST/PATCH /admin/programs[/:id]`; `GET/POST/PATCH /admin/admission-sessions[/:id]`; `POST/PATCH /admin/admission-sessions/:sessionId/programs/:programId`; related list routes | PARTIAL | Existing entity pages cover only selected entities and actions; complete list/detail/create/edit flows and real response/error states are required. |
| Degree types and HEC structure | `GET/POST/PATCH /admin/degree-types[/:id]`; `GET/POST/PATCH /admin/programme-structure-rules[/:id]`; `GET /admin/curriculum-versions/:id/hec-compliance`; `GET /admin/academic-structure/overview` | PARTIAL | Degree-type save was repaired previously, but HEC rule editing/compliance and full validation/409/refresh tracing remain. |
| Courses and relationships | `GET/POST/PATCH /admin/course-categories[/:id]` (where supported); `GET/POST/PATCH /admin/courses[/:id]`; `POST/DELETE /admin/courses/:id/prerequisites`; `POST/DELETE /admin/courses/:id/corequisites`; `POST/DELETE /admin/courses/:id/equivalencies` | PARTIAL | Course catalogue exists, but relationship management and unsupported-action states need end-to-end UI coverage. |
| Curricula and requirements | Curriculum/versions/semesters/elective groups/courses CRUD under `/admin/programs/:programId/curricula`, `/admin/curricula/:id`, `/admin/curricula/:id/versions`, `/admin/curriculum-versions/:id`, `/admin/curriculum-versions/:id/semesters`, `/admin/curriculum-semesters/:id/elective-groups`, `/admin/curriculum-semesters/:id/courses`, and corresponding PATCH/DELETE routes; workflow `POST /admin/curriculum-versions/:id/{clone,validate,submit,approve,reject,publish}`; requirements `GET/POST /admin/programs/:programId/requirements`, `POST .../requirements/validate`, `PATCH/DELETE /admin/programme-requirements/:id`, `POST .../{publish,archive}` | PARTIAL | Builder/detail pages exist, but all nested CRUD, workflow permissions/conflicts, requirements and HEC validation need complete real UI tracing. |
| Grading and academic policies | Grading systems/versions/scales under `/admin/grading-systems[/:id]`, `/admin/grading-systems/:id/versions`, `/admin/grading-versions/:id/grade-scales`, `/admin/grade-scales/:id`; grading workflow `POST /admin/grading-versions/:id/{submit,approve,reject,publish}`; policies/versions under `/admin/academic-policies[/:id]`, `/admin/academic-policies/:id/versions`, `/admin/academic-policy-versions/:id`; policy workflow `POST /admin/academic-policy-versions/:id/{submit,approve,reject,publish}` | PARTIAL | Policy pages exist, but grading-scale/version actions and complete workflow error/permission states are not fully wired/traced. |
| Cohorts, pathways, offerings and sections | `GET/POST/PATCH /admin/programme-pathways[/:id]`, `DELETE /admin/programme-pathways/:id`; `GET/POST/PATCH /admin/programme-cohorts[/:id]`; `GET/POST/PATCH/DELETE /admin/course-offerings[/:id]`; `POST /admin/course-offerings/:id/sections`; `PATCH/DELETE /admin/course-offering-sections/:id`; `GET /admin/semesters/:id/offering-suggestions`; `POST /admin/semesters/:id/generate-offerings` | PARTIAL | Some offering/cohort pages exist, but pathways, sections, suggestions, generation, delete conflicts, and refresh states need screens. |
| Admin dashboard/database testing | `GET /admin/dashboard`, `/admin/master-summary`, `/admin/database-testing/overview`, `/admin/database-testing/tables`, `/admin/database-testing/tables/:table/{schema,records}`, `/admin/database-testing/report`; `POST /admin/database-testing/{runs,records}`; `PATCH/DELETE /admin/database-testing/tables/:table/records/:primaryValue` | PARTIAL | Dashboard exists; database testing endpoints require a verified real-data screen or explicit restricted status and all destructive-action safeguards. |
| Applicant registration and application | Public `GET /admission/options`, `/admission/bank-instructions`; `POST /admission/activate-manual-applicant`; authenticated `GET /student/admission/options`, `/student/applications`, `/student/applications/:id`, `/student/applications/:id/progress`, `/student/applications/:id/documents[/:documentId]`, `/student/applications/documents/:documentId`, `/student/applications/:id/vouchers`, `/student/applications/:id/payments`; `POST /student/applications/draft`, `/student/applications/:id/documents`, `/student/applications/:id/submit`, `/student/applications/:id/simulated-card-payment`, `/student/applications/:id/bank-payment-evidence` | PARTIAL | Wizard/service exists, but document list/download, complete progress/payment states, upload validation, and real persistence/refresh need tracing. |
| Applicant offers/enrollment/notifications | `GET /student/offers`, `/student/enrollment`, `/student/notifications`; `POST /student/offers/:offerId/respond`, `/student/offers/:offerId/enrollment`, `/student/enrollment/activate-account`, `/student/notifications/:id/read`, `/student/notifications/read-all`; student portal notification equivalents | PARTIAL | Offer and enrollment controls exist in parts; full state transitions, notification actions, duplicate-submit protection and permission isolation need verification. |
| Admin admission operations | `GET /admin/admissions/applications`, `/admin/admissions/bank-instructions`, `/admin/admissions/offers`, `/admin/admissions/enrollments`; `PUT /admin/admissions/bank-instructions`; `POST /admin/admissions/applications/:id/{decision,offers,activation-invitation}`, `/admin/admissions/offers/:offerId/withdraw`, `/admin/admissions/enrollments/:enrollmentId/{approve,reject}`; manual application create/submit/upload routes; application detail/actions/document review/payment verification routes | PARTIAL | Application list/detail and some operations pages exist; every review action, document/payment response, conflict, and authorization state must be wired and traced. |
| Admission configuration and finance | Settings; fee heads; exchange rates; fee structures/items and `POST /admin/fee-structures/:id/{publish,archive,clone}`; installment plans; fee sponsors; scholarship schemes/bands/status; refund policies/publish; student-ID formats/publish/preview; all corresponding GET/POST/PATCH/PUT/DELETE routes in `admissionConfigRoutes.ts` | PARTIAL | Configuration pages exist in aggregate, but many endpoint groups have no dedicated functional UI and must expose backend validation/409 responses without client-side calculations. |
| Admission workflow and controls | Admin offers/waitlists/seat allocation/conditions/refunds/withdrawals/deferrals/credit transfer/letters/reports/student records/student IDs/maintenance routes in `admissionWorkflowRoutes.ts` | MISSING/PARTIAL | Operations page is a partial aggregate; detail workflows, quotas, waitlists, refunds, deferrals, credit transfer, letters, reports, student IDs and maintenance controls need real screens. |

## Backend gaps blocking frontend

These are recorded without changing backend code:

1. The route inventory includes no teacher login/me implementation even though frontend auth service has teacher endpoint references. This is a backend/frontend contract gap; no teacher UI is marked WORKING.
2. Several admission configuration and workflow routers define compact inline handlers rather than exported controller functions. The endpoints are callable, but response shapes and validation need to be consumed exactly as returned; the frontend must not infer missing fields.
3. Multipart upload endpoints require an actual file-storage path. Browser upload verification is pending until a real browser/file request is executed; no fake file result will be used.

## Module progress after initial implementation slice

### Academic navigation, cohorts, and course offerings

- Replaced the placeholder `AdminAcademicRouteShell` for programmes, courses, curricula, calendar, cohorts, and offerings with real screens. Existing API-backed screens are now used for programmes, courses, curricula, and calendar; new screens were added for programme cohorts and course offerings/sections.
- New screens call `academicApi.cohorts`, `academicApi.createCohort`, `academicApi.offerings`, `academicApi.createOffering`, and `academicApi.createOfferingSection`. They use backend enum values and numeric constraints visible in the backend schemas, invalidate the affected query after successful writes, disable duplicate submissions while pending, and surface the API error envelope through the shared error formatter.
- Post-change frontend checks: `npm.cmd run type-check` PASS; `npm.cmd run lint` PASS; `npm.cmd run build` PASS; `npm.cmd run audit:buttons` PASS.
- Live API trace with an authenticated administrator: `GET /admin/academic-structure/overview`, `/admin/programs`, `/admin/programme-cohorts`, `/admin/course-offerings`, `/admin/courses`, and `/admin/semesters` all returned HTTP 200 from the running backend.
- Negative API trace: invalid course-offering and cohort payloads returned HTTP 400; no database rows were created by those requests. The admin session was carried in the server-issued cookie, matching the frontend API client behavior.
- Browser click-through: NOT RUN in this environment. Database-backed create/update/delete click traces for the new screens: NOT RUN; only read endpoint traces were executed.
- Current status remains **PARTIAL**, because pathway CRUD, offering update/delete/status transitions, section update/delete, suggestions, generation, filters, and a browser trace are still outstanding.

## Verification rule

After each module implementation, this document will be updated with the actual typecheck, lint, build, and API/browser trace result. Final counts and the human click-through checklist will be added only after the available checks have actually run.
# Current QA close-out note (2026-11-10)

The route map below was created before the current QA close-out. Academic structure pages now have
real API-backed screens for programmes, courses, curricula, calendar, cohorts and offerings. The
frontend type-check, lint, production build and button audit pass. Browser verification is **NOT
RUN** because no browser runner/executable is available; see `QA_BROWSER_VERIFICATION.md`.

Backend workflow gaps remain for student course registration, progression, grade attempts,
waitlisting and programme completion. These cannot be made WORKING in the frontend without backend
routes and business rules; they are recorded in `CURRICULUM_TEST_RESULTS.md` rather than mocked.

