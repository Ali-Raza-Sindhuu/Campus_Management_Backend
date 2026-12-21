# 03 — API Contract & Access Control

> Status: **FINAL v1.0** — 2026-12-13. Owner of URL shapes, response envelope, error codes, roles and permissions.

## 1. URL namespaces

Base: `/api/v1`. **No other mount points** (the duplicate `/api/*` mounts are removed — see doc 04).

| Namespace | Auth | Used by | Example |
|---|---|---|---|
| `/api/v1/public/*` | none (rate-limited) | Public website | `GET /public/programs?faculty=ENG` |
| `/api/v1/auth/*` | none / session | All member portals | `POST /auth/login` (`{identifier, password, portal, remember}`), `POST /auth/logout`, `GET /auth/me`, `POST /auth/change-password`, `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/forgot-password` (P2), `POST /auth/reset-password` (P2) |
| `/api/v1/applicant/*` | applicant session | Applicant portal | `GET /applicant/applications/:publicId` |
| `/api/v1/admin/*` | member session + permission | Admin portal | `GET /admin/campus/rooms` |
| `/api/v1/student/*` | member session + student entitlement | Student portal | `GET /student/timetable` |
| `/api/v1/teacher/*` | member session + faculty entitlement | Teacher portal | `GET /teacher/sections/:id/roster` |
| `/api/v1/files/:publicId` | any session, ownership/permission checked | All | Signed, streamed download |
| `/api/v1/health`, `/health/ready` | none | Ops | |

Student and teacher endpoints **never take a student/employee id** from the client — identity comes from the session (`/student/me`, not `/students/:id`).

## 2. Resource conventions

| Operation | Method & path | Notes |
|---|---|---|
| List | `GET /admin/<module>/<resources>` | Query: `page`, `pageSize` (≤100), `search`, `sort` (`-created_at`), `filter[status]=active`, `filter[building_id]=3` |
| Read | `GET /admin/<module>/<resources>/:id` | |
| Create | `POST /admin/<module>/<resources>` | `201` + created object; `Idempotency-Key` on money/account creation |
| Update | `PATCH /admin/<module>/<resources>/:id` | Body must include `version` for **[v]** tables |
| Delete | `DELETE /admin/<module>/<resources>/:id` | Soft delete for master data; `409 IN_USE` when referenced |
| State change | `POST /admin/<module>/<resources>/:id/<verb>` | e.g. `/publish`, `/approve`, `/reject`, `/activate`, `/close` — never PATCH a `status` directly |
| Bulk | `POST /admin/<module>/<resources>/bulk` | `{ action, ids, payload }`, returns per-id results |
| Export | `GET /admin/<module>/<resources>/export?format=csv|xlsx|pdf` | Same filters as list |
| Lookup | `GET /admin/lookups/<name>?search=` | Small `{id,label,code}` lists for dropdowns |

Paths are **kebab-case plural** (`/class-sections`, `/room-bookings`). JSON fields are **camelCase** on the wire; DB is snake_case (Sequelize `underscored: true`).

## 3. Response envelope

```jsonc
// success (single)
{ "success": true, "message": "Room created", "data": { ... } }

// success (list)
{ "success": true, "data": [ ... ],
  "meta": { "page": 1, "pageSize": 25, "total": 312, "totalPages": 13 } }

// error
{ "success": false, "message": "Room code already exists",
  "code": "DUPLICATE", "errors": [ { "path": "code", "message": "Already used by ENG-1-104" } ],
  "requestId": "01JF…" }
```

## 4. Error codes (closed list)

| HTTP | code | Meaning / frontend behaviour |
|---|---|---|
| 400 | `BAD_REQUEST` | Malformed request |
| 401 | `AUTHENTICATION_REQUIRED` | Redirect to that portal's login |
| 401 | `INVALID_CREDENTIALS` | Show inline on login form |
| 401 | `SESSION_EXPIRED` | Toast + redirect to login, keep return URL |
| 403 | `FORBIDDEN` | Show 403 page / hide action |
| 403 | `PORTAL_NOT_ALLOWED` | "Your account does not have access to this portal" |
| 403 | `PASSWORD_CHANGE_REQUIRED` | Redirect to change-password |
| 403 | `HOLD_ACTIVE` | Show hold banner with reason (student) |
| 404 | `NOT_FOUND` | Not-found state (also used to hide other people's records) |
| 409 | `DUPLICATE` | Field error on unique field |
| 409 | `VERSION_CONFLICT` | "Someone else changed this record" dialog with reload |
| 409 | `IN_USE` | "Cannot delete: used by N records" |
| 409 | `INVALID_STATE` | Action not allowed in current status |
| 409 | `SCHEDULE_CONFLICT` | Room/instructor/batch clash — `errors[]` lists clashes |
| 409 | `CAPACITY_EXCEEDED` | Section/room/bed full |
| 413 | `FILE_TOO_LARGE` | |
| 422 | `VALIDATION_FAILED` | Map `errors[].path` to form fields |
| 423 | `ACCOUNT_LOCKED` | 5 failed sign-ins → locked 15 min; show message on login form |
| 423 | `WINDOW_CLOSED` | Registration/application window closed |
| 429 | `RATE_LIMITED` | Retry-After header |
| 500 | `INTERNAL_ERROR` | Generic toast with requestId |

> v2.0 adds error code `ORIGIN_NOT_ALLOWED` (403), `DUPLICATE_APPLICATION` and `EMAIL_IN_USE` (409).
>
> v3.0 (HR, 2026-12-21) adds 409 `DUPLICATE_CNIC` (an employee with this CNIC exists), 409 `TEACHING_LOAD_EXCEEDED` (Academic section assignment beyond the designation's `teaching_load_rules.max_credit_hours`, path `instructorEmployeeId`) and 409 `SEGREGATION_OF_DUTIES` (the user who calculated a payroll run tries to approve it).

## 5. Endpoint map by module (admin)

> **Live now (P1a admin):** `GET /admin/dashboard` (`dashboard.overview.view`) — returns `{widgets, attention[]}`; each widget is included only when the caller holds that module's view permission. `GET /admin/academic/overview` (`academic.programs.view`) — A-200 totals, faculties, programmes by level, courses by type, programmes without an active curriculum, current/next terms, upcoming calendar dates. Faculties & departments (A-201/A-202): `GET|POST /admin/academic/faculties`, `GET|PATCH|DELETE /admin/academic/faculties/:id`, `POST /admin/academic/faculties/:id/activate|deactivate`, the same set for `/admin/academic/departments` (list `filter[facultyId]`, detail by id or code), plus `GET /admin/academic/departments/:id/activity`; lookups `GET /admin/lookups/faculties` and `GET /admin/lookups/rooms?search=`. Course catalogue (A-206): `GET|POST /admin/academic/courses`, `GET|PATCH|DELETE /admin/academic/courses/:id`, `POST /admin/academic/courses/:id/activate|deactivate`, lookups `GET /admin/lookups/courses?search=` and `GET /admin/lookups/program-plos?search=`. Course data includes CLOs and their PLO mappings, prerequisites (minimum grade and OR group), and equivalent course IDs. Course list filters are `filter[status]`, `filter[department]`, and `filter[type]`. Curricula (A-207/A-208): `GET|POST /admin/academic/curricula`, `GET|PATCH|DELETE /admin/academic/curricula/:id`, `PUT /admin/academic/curricula/:id/courses`, `POST /admin/academic/curricula/:id/clone|submit|approve|activate|retire`, and `GET /admin/lookups/programs`. Approval requires `academic.curricula.approve`; the builder checks credit totals, duplicate course placements, and prerequisite ordering. Grading & policies (A-209): `GET|POST /admin/academic/grading-schemes`, `PATCH /admin/academic/grading-schemes/:id`, `GET|PUT /admin/academic/policies`; grading bands are saved with their scheme and policies carry an effective date. Terms (A-221): `GET /admin/academic/years`, `POST /admin/academic/years`, `GET|POST /admin/academic/terms`, `PATCH /admin/academic/terms/:id`, and `POST /admin/academic/terms/:id/open-registration|start-classes|begin-exams|publish-results|close`. Calendar events (A-222): `GET|POST /admin/academic/calendar-events`, `PATCH|DELETE /admin/academic/calendar-events/:id`, `POST /admin/academic/calendar-events/:id/publish`. Batches (A-223): `GET|POST /admin/academic/batches`, `GET|PATCH|DELETE /admin/academic/batches/:id`, `POST /admin/academic/batches/:id/sections`; batch creation binds a programme, an approved curriculum for that programme, and an intake term. Course offerings (A-224): term-filtered `GET /admin/academic/course-offerings`, `POST /admin/academic/course-offerings`, `/course-offerings/generate/preview`, `/course-offerings/generate`, and `POST /course-offerings/:id/open|close|cancel`. Class sections (A-225): `GET|POST /admin/academic/class-sections`, `PATCH /admin/academic/class-sections/:id`. Timetable (A-226): `GET /admin/academic/timetable?termId=&view=`, `GET /admin/academic/timetable/validate?termId=`, `POST /admin/academic/timetable-slots`, `DELETE /admin/academic/timetable-slots/:id`, and `POST /admin/academic/timetable/publish`; bell schedule endpoints are `GET|POST /admin/academic/teaching-periods`. Faculty workload (A-227): `GET /admin/academic/workload?termId=`. Lists take `page`, `pageSize`, `search`, `sort`, and documented filters.
> **Live now (P1a admin):** `GET /admin/dashboard` (`dashboard.overview.view`) — returns `{widgets, attention[]}`; each widget is included only when the caller holds that module's view permission. `GET /admin/academic/overview` (`academic.programs.view`) — A-200 totals, faculties, programmes by level, courses by type, programmes without an active curriculum, current/next terms, upcoming calendar dates. Faculties & departments (A-201/A-202): `GET|POST /admin/academic/faculties`, `GET|PATCH|DELETE /admin/academic/faculties/:id`, `POST /admin/academic/faculties/:id/activate|deactivate`, the same set for `/admin/academic/departments` (list `filter[facultyId]`, detail by id or code), plus `GET /admin/academic/departments/:id/activity`; lookups `GET /admin/lookups/faculties` and `GET /admin/lookups/rooms?search=`. Course catalogue (A-206): `GET|POST /admin/academic/courses`, `GET|PATCH|DELETE /admin/academic/courses/:id`, `POST /admin/academic/courses/:id/activate|deactivate`, lookups `GET /admin/lookups/courses?search=` and `GET /admin/lookups/program-plos?search=`. Course data includes CLOs and their PLO mappings, prerequisites (minimum grade and OR group), and equivalent course IDs. Course list filters are `filter[status]`, `filter[department]`, and `filter[type]`. Curricula (A-207/A-208): `GET|POST /admin/academic/curricula`, `GET|PATCH|DELETE /admin/academic/curricula/:id`, `PUT /admin/academic/curricula/:id/courses`, `POST /admin/academic/curricula/:id/clone|submit|approve|activate|retire`, and `GET /admin/lookups/programs`. Approval requires `academic.curricula.approve`; the builder checks credit totals, duplicate course placements, and prerequisite ordering. Grading & policies (A-209): `GET|POST /admin/academic/grading-schemes`, `PATCH /admin/academic/grading-schemes/:id`, `GET|PUT /admin/academic/policies`; grading bands are saved with their scheme and policies carry an effective date. Terms (A-221): `GET /admin/academic/years`, `POST /admin/academic/years`, `GET|POST /admin/academic/terms`, `PATCH /admin/academic/terms/:id`, and `POST /admin/academic/terms/:id/open-registration|start-classes|begin-exams|publish-results|close`. Calendar events (A-222): `GET|POST /admin/academic/calendar-events`, `PATCH|DELETE /admin/academic/calendar-events/:id`, `POST /admin/academic/calendar-events/:id/publish`. Batches (A-223): `GET|POST /admin/academic/batches`, `GET|PATCH|DELETE /admin/academic/batches/:id`, `POST /admin/academic/batches/:id/sections`; batch creation binds a programme, an approved curriculum for that programme, and an intake term. Course offerings (A-224): term-filtered `GET /admin/academic/course-offerings`, `POST /admin/academic/course-offerings`, `/course-offerings/generate/preview`, `/course-offerings/generate`, and `POST /course-offerings/:id/open|close|cancel`. Class sections (A-225): `GET|POST /admin/academic/class-sections`, `PATCH /admin/academic/class-sections/:id`. Timetable (A-226): `GET /admin/academic/timetable?termId=&view=`, `GET /admin/academic/timetable/validate?termId=`, `POST /admin/academic/timetable-slots`, `DELETE /admin/academic/timetable-slots/:id`, and `POST /admin/academic/timetable/publish`; bell schedule endpoints are `GET|POST /admin/academic/teaching-periods`. Faculty workload (A-227): `GET /admin/academic/workload?termId=`. Lists take `page`, `pageSize`, `search`, `sort`, and documented filters.

> **Scheduling data limit:** Instructor IDs are nullable columns because the employee directory is not implemented in this phase. Workload reports show employee IDs for assigned sections and return no allowed-load value until HR data provides it.

Each row = full CRUD per §2 unless noted. Permission prefix in brackets.

| Module | Resources under `/admin/...` | Extra actions |
|---|---|---|
| Access [`access`] | `access/users`, `access/roles`, `access/permissions` (read-only), `access/audit-logs` (read-only), `access/sessions` | users: `/lock`, `/unlock`, `/reset-password`, `/roles`; sessions: `/revoke` |
| Settings [`settings`] | `settings/institution`, `settings/values`, `settings/number-sequences`, `settings/email-templates`, `settings/document-templates` | templates: `/preview` |
| Campus [`campus`] | `campus/buildings`, `campus/buildings/:id/floors`, `campus/rooms`, `campus/features`, `campus/room-bookings`, `campus/maintenance-requests`, `campus/assets`, `campus/asset-categories` | buildings: `/activate`, `/close`; rooms: `/bulk`, `/availability?from&to`; bookings: `/approve`, `/cancel`, `campus/conflicts` |
| Catalogue [`academic`] | `academic/faculties`, `academic/departments`, `academic/degree-levels`, `academic/programs`, `academic/programs/:id/plos`, `academic/courses`, `academic/courses/:id/clos`, `academic/courses/:id/prerequisites`, `academic/curricula`, `academic/curricula/:id/courses`, `academic/grading-schemes`, `academic/policies` | curricula: `/submit`, `/approve`, `/activate`, `/retire`, `/clone` |
| Operations [`academic`] | `academic/years`, `academic/terms`, `academic/calendar-events`, `academic/batches`, `academic/batches/:id/sections`, `academic/course-offerings`, `academic/class-sections`, `academic/timetable-slots`, `academic/teaching-periods` | terms: `/open-registration`, `/close`; offerings: `/generate` (from curricula); timetable: `/validate`, `academic/timetable/grid?view=room|instructor|batch` |
| Registration [`registration`] | `registration/windows`, `registration/enrollments`, `registration/add-drop-requests`, `registration/attendance-sessions` | enrollments: `POST` (register student), `/bulk-register`, `/:id/drop`; add-drop: `/approve`, `/reject`; attendance sessions: `/marks`, `/submit`, `/lock` |
| Exams [`exams`] | `exams/sessions`, `exams/sessions/:id/rooms`, `exams/sessions/:id/seats`, `exams/sections/:sectionId/assessment-scheme`, `exams/assessment-components/:id/marks`, `exams/section-results`, `exams/grade-changes`, `exams/transcripts`, `exams/degree-audits`, `exams/convocations` | seats: `/generate`; section-results: `/submit`, `/return`, `/approve` (HOD), `/controller-approve` (Controller), `/publish`; grade changes: `/review` (HOD), `/controller-approve` (Controller); transcripts: `/issue`; degree-audits: `/run`; convocation: `/conferrals` |
| Admissions [`admissions`] | `admissions/lookups`, `admissions/dashboard`, `admissions/cycles`, `admissions/cycles/:id/programs`, setup resources `quota-types`, `eligibility-rule-sets`, `merit-formulas`, `document-types`, `admissions/leads`, `admissions/applications`, `admissions/scrutiny`, `admissions/test-sessions`, `admissions/interviews`, `admissions/merit-runs`, `admissions/offers`, `admissions/cycle-programs/:id/seat-ledger`, `admissions/grievances` | cycles: `/open`, `/close`, `/archive`; applications: `/start-scrutiny`, `/request-correction`, `/mark-eligible`, `/mark-ineligible`, `/documents/:docId/verify`; test-sessions: `/allocate`, `/publish-roll-slips`, `/marks`, `/verify-marks`, `/publish-results`; interviews: `/scores`; merit-runs: `/run`, `/publish`; offers: `/issue`, `/extend`, `/revoke`, `/confirm-enrollment`; grievances: versioned response/resolve |
| Students [`students`] | `students`, `students/:id/guardians`, `/documents`, `/status-history`, `/holds`, `/enrollments`, `/results`, `/ledger`, `students/status-requests`, `students/transfers`, `students/discipline-cases`, `students/id-cards`, `students/clearances`, `students/requests`, `students/imports` | status-requests: `/approve`; holds: `/release`; id-cards: `/print`; imports: `/validate`, `/commit` |
| Exams [`exams`] | `exams/sessions`, `exams/sessions/:id/rooms`, `exams/seating`, `exams/invigilation`, `exams/section-results`, `exams/grade-changes`, `exams/transcripts`, `exams/degree-audits`, `exams/convocations` | seating: `/generate`; section-results: `/approve`, `/return`, `/publish`; transcripts: `/issue`; degree-audits: `/run` |
| Finance [`finance`] | `finance/overview`, `finance/fee-heads`, `finance/fee-structures`, `finance/invoices`, `finance/challans`, `finance/payments`, `finance/scholarship-schemes`, `finance/scholarship-applications`, `finance/scholarship-awards`, `finance/fines`, `finance/refunds`, `finance/bank-accounts`, `finance/bank-statements`, `finance/accounts` (COA), `finance/fiscal-years`, `finance/journals`, `finance/cost-centers`, `finance/budgets`, `finance/vendors`, `finance/vendor-bills` | connected operations: fee-head CRUD, fee-structure draft/create + `/approve`, invoice issue (including challan), payment record (Idempotency-Key), verify/reject with maker-checker and allocation updates, overview totals, invoice/payment/journal lists, scholarship schemes/applications/awards, refund request/approve/reject/pay, fine create/waive, statement import/suggested exact matches/confirm, account/fiscal-period setup, balanced journal draft/post/reverse. Verified applicant fees update Admissions; student invoice, receipt and scholarship views use the Student portal; HR approved payroll can be sent to Finance as a journal draft and posted by a separate Finance user. Term-wide invoice generation, fine invoicing, full CSV quoting support, and additional finance workflows remain specified for later slices. |
| HR [`hr`] | `hr/employees` (+ sub-resources), `hr/designations`, `hr/requisitions`, `hr/vacancies`, `hr/candidates`, `hr/applications`, `hr/interviews`, `hr/offers`, `hr/onboarding`, `hr/contracts`, `hr/leave-types`, `hr/leave-requests`, `hr/attendance`, `hr/pay-scales`, `hr/salary-components`, `hr/loans`, `hr/payroll-runs`, `hr/appraisal-cycles`, `hr/appraisals`, `hr/trainings`, `hr/separations` | employees: `/activate`, `/change-status`; requisitions/leave/separations: `/approve`, `/reject`; vacancies: `/publish`; payroll-runs: `/calculate`, `/approve`, `/post` (creates a Finance draft journal for approved payroll); payslips: `/pdf` |
| Library [`library`] | `library/items`, `library/copies`, `library/members`, `library/loans`, `library/reservations`, `library/fines` | loans: `/issue`, `/return`, `/renew` |
| Hostel [`hostel`] | `hostel/buildings` (filtered campus view), `hostel/beds`, `hostel/applications`, `hostel/allocations`, `hostel/fee-plans`, `hostel/incidents` | allocations: `/allocate`, `/vacate`, `/transfer` |
| Transport [`transport`] | `transport/routes`, `transport/stops`, `transport/vehicles`, `transport/subscriptions` | subscriptions: `/approve` |
| Content [`content`] | `content/pages`, `content/posts`, `content/banners`, `content/faqs`, `content/leadership`, `content/contact-messages`, `content/media` | `/publish`, `/unpublish` |
| Comms [`comms`] | `comms/announcements`, `comms/notifications` (send), `comms/email-outbox`, `comms/tickets` | announcements: `/send` |
| Reports [`reports`] | `reports` (catalogue), `reports/:code/run`, `reports/exports` | |
| Dashboard | `admin/dashboard` | Returns only widgets the user's permissions allow |

### 5.1 Student portal endpoints (`/student/*`)

`GET me` · `GET dashboard` · `GET profile` · `PATCH profile/contact` · `GET timetable?term=` · `GET registration/offerings` · `POST registration/enrollments` · `DELETE registration/enrollments/:id` · `GET registration/enrollments` · `POST add-drop-requests` · `GET attendance` · `GET attendance/:sectionId` · `POST attendance/leave-requests` · `GET assessments/:sectionId` · `GET results` · `GET results/:termId` · `GET transcript` (unofficial transcript record) · `GET finance/invoices` · `GET finance/payments` · `GET finance/scholarships` · `POST finance/scholarships/applications` · `GET finance/invoices/:publicId/challan.pdf` · `GET holds` · `GET requests` · `POST requests` · `GET library/loans` · `GET hostel` · `POST hostel/applications` · `GET transport` · `POST transport/subscriptions` · `GET clearance` · `POST clearance` · `GET notifications` · `POST notifications/:id/read` · `GET announcements` · `GET/POST tickets`

### 5.2 Teacher portal endpoints (`/teacher/*`)

`GET me` · `GET dashboard` · `GET timetable?term=` · `GET sections?term=` · `GET sections/:id` · `GET sections/:id/roster` · `GET sections/:id/attendance-sessions` · `POST sections/:id/attendance-sessions` · `PUT attendance-sessions/:id/marks` · `POST attendance-sessions/:id/submit` · `GET/PUT sections/:id/assessment-scheme` · `POST sections/:id/assessment-scheme/lock` · `GET/PUT assessment-components/:id/marks` · `GET sections/:id/result-preview` · `POST sections/:id/result/submit` · `GET advisees` · `GET advisees/:studentPublicId` · `GET add-drop-requests` (as advisor) · `POST add-drop-requests/:id/approve|reject` · `GET supervisions` · `GET room-availability` · `POST room-booking-requests` · **HR self-service:** `GET hr/profile` · `GET hr/leave-balances` · `GET/POST hr/leave-requests` · `GET hr/attendance` · `GET hr/payslips` · `GET hr/payslips/:id/pdf` · `GET hr/appraisals` · `GET notifications` · `GET announcements`

### 5.3 Public endpoints (`/public/*`)

**Built in P1a (live):** `GET institution` (profile + `stats` + `libraryHours`) · `GET home` (banners, stats, highlights, faculties, featured programmes, news/events/notices, testimonials, buildings, open cycle) · `GET faculties` · `GET faculties/:code` · `GET departments?faculty=` · `GET departments/:code` (with lab facilities from Campus) · `GET degree-levels` · `GET programs?faculty=&department=&level=&mode=&search=&admissionOpen=&featured=` · `GET programs/:code` (curriculum, outcomes, admission, fee structure) · `GET calendar?term=` · `GET campus/buildings?type=` · `GET posts?type=news|event|notice&scope=upcoming|past&page=&pageSize=` · `GET posts/:slug` (with related) · `GET pages/:slug` · `GET faqs` · `GET leadership` · `GET admissions/open-cycles` · `GET admissions/eligibility` · `GET admissions/fee-structures?program=` · `GET scholarships` · `GET careers/vacancies?category=` · `GET careers/vacancies/:slug` · `POST careers/vacancies/:slug/applications` (multipart, `cv` PDF ≤ 5 MB, 409 on duplicate) · `GET library/search?search=&type=&page=` · `POST contact` · `POST admissions/leads`.

Public forms are rate-limited (10 / 15 min per IP) and carry a hidden honeypot field `website`; when it is filled the API answers `201` and stores nothing.

**Built in v2.3 (2026-12-15) — lifecycle completion:** `POST admin/admissions/offers/:id/accept` and `.../decline` record an applicant's response taken at the admissions counter (walk-in channel); online applicants use `POST applicant/offers/:id/accept|decline`. Both require `admissions.offers.update` and move the application to `offer_accepted` / `offer_declined`; `confirm-enrollment` still requires an accepted offer and a paid admission fee. `PATCH admin/academic/class-sections/:id` already accepted `status` (`planned`,`active`,`cancelled`); the Class sections page now exposes Activate/Cancel, and a section must be `active` before registration will accept it. `GET admin/registration/windows` additionally returns `currentStatus` (`scheduled`,`open`,`closed`) derived from the clock, alongside the stored `status`.

**Built in v2.6 (2026-12-17) — scheduling rules (docs/13 §5.1: S1–S20):** Offerings: `POST …/course-offerings` takes `createSections`; offerings are added/generated only while the term is planned or in registration (409); one per course per batch per term, also for open offerings (422); a batch offering's course must be in the batch's scheme (422). `…/generate/preview|generate` no longer need `semesterNumber` (optional override): each batch's semester in the term is worked out from its intake; body adds `createSections`, `courseIds[]` (`"batchId:courseId"`); preview returns `batches[{ batchId, batchCode, semesterNumber }]`, `candidates[]` (with `elective`), `skipped[]`, `inactive[]`; generate returns `{ created, sections, skipped, inactive, ids }`. `POST …/:id/open|close|cancel` return the offering; open needs a section and turns its planned sections active; cancel is final, refused with registered students, cancels sections and frees slots; `DELETE …/course-offerings/:id` only for a planned offering with no sections. List adds `unstaffedCount`, `unscheduledCount`, `filter[batch]`. Class sections: `GET …/class-sections/:id`, `POST …/:id/cancel`, `DELETE …/:id`; `status` is no longer a PATCH field; codes unique per offering, one per batch section, default grading scheme filled, instructors must be active HR faculty, seats ≥ registered and ≤ smallest scheduled room, a changed instructor must be free at the section's times (409 `SCHEDULE_CONFLICT`); list adds `requiredContactHours`, `scheduledHours`, `instructorName`, `offeredForBatchCode`, `filter[status]`, `filter[unscheduledOnly]`. Timetable: slots Monday–Saturday on the bell schedule (start at a period start, end at a period end), in an active teaching room (classroom, lecture hall, seminar room, lab, computer lab; lab slots need a lab) that seats the section, with no self/room/instructor/batch-section overlap (422/409); `GET …/timetable/free-rooms?classSectionId=&dayOfWeek=&startTime=&endTime=&slotType=`; adding or removing a slot after publishing sets `timetable_published = 0`; no slot changes once the term is in exams or later; validate returns `sectionCount`, `slotCount`, `unscheduled[]`, `underScheduled[]` (scheduled minutes < 50 × theory credits + 150 × lab credits, HEC credit-hour definition), `unstaffed`. Teaching periods: unique code, no overlap. Workload: `allowedLoad` (default 12 cr until HR designations carry one), per instructor `instructorName`, `designationTitle`, `loadPercent`.

**Built in v2.5 (2026-12-17) — term planning rules (docs/13 §5.0: T1–T12, B1–B9):** Years: `PATCH|DELETE admin/academic/years/:id`, `POST …/years/:id/make-current|close` (`academic.terms.update|delete`); code `YYYY-YY` matching the dates, 300–400 days, no overlap (422); one current year; close only when every term is closed; delete only planned years without terms (409). Terms: `GET|DELETE admin/academic/terms/:id` (detail adds `teachingWeeks`, `minTeachingWeeks`, `editable[]`, `readiness[{ key, level, done, label }]`, `nextAction`, `blockers[]`, `events[]`, `intakeBatches[]`); **`PATCH …/terms/:id` now parses its body** (before 2026-12-17 every edit was a no-op) and accepts only the fields of `editable` for the term's status (422 otherwise); dates must sit in the year and follow classes → midterms → finals → results, one term per type per year, no overlap (422 on the field); `open-registration` needs all dates and ≥ 16 teaching weeks (6 for summer), `start-classes` also needs no other term teaching/examining (409 with the reasons). Saving a term writes its milestone calendar entries (`term_milestone`); `PATCH|DELETE` of such an entry is 409. Calendar: `filter[from]`, `filter[to]`; an event linked to a term must be near it (≤ 30 days before, ≤ 45 days after; 422 `termId`); `endsOn ≥ startsOn`, ≤ 120 days. Batches: active programme, fall/spring non-closed intake, approved/active scheme with `effectiveFromBatchYear ≤` intake year, one batch per programme and intake term (422); list/detail add `studentCount`, `currentSemester`, `expectedGraduationLabel`; `PATCH` is partial; scheme and intake are fixed once students joined or the intake term started (422); `PATCH|DELETE admin/academic/batches/:id/sections/:sectionId` (code unique per batch, capacity ≥ students, delete only when empty and unused by class sections); `GET admin/lookups/curricula?programId=&intakeYear=`.

**Built in v2.4 (2026-12-17) — curriculum rules (docs/13 §4.1: K1–K5, C1–C14, G1–G6, P1–P4):** `POST admin/academic/curricula/:id/return` (`academic.curricula.approve`, body `{ note }` required) sends a submitted scheme back to draft; `submit|approve|activate|retire` also accept an empty body. `approve` is **409 `INVALID_STATE`** when the caller submitted it; `activate` is 409 while another active scheme of the programme has the same `effectiveFromBatchYear`; `retire` works from `approved` or `active`. `GET admin/academic/curricula/:id` returns `plannedCreditHours` (courses outside groups + each group's `minCredits`), `checks[{ level: error|warning, code, message, semester }]`, `framework[]` (HEC UG buckets, advisory, HEC level 16 only), `canSubmit`, `nextActions[]`, `maxCreditsPerTerm`, `submittedByName/At`, `reviewNote`, `clonedFromCode`, `batchCount`. New: `GET …/curricula/:id/versions` (other schemes of the programme) and `GET …/curricula/:id/compare/:otherId` → `{ base, current, added[], removed[], moved[] }`. `POST …/curricula` takes `totalCreditHours` optionally (defaults to the programme), 422 below the degree-level minimum or for a discontinued programme. Courses: CLO items may carry `id` (saved in place; removing a CLO measured by an assessment is 409 `IN_USE`); prerequisites that would form a loop, repeat, or use a `minGrade` outside the default grading scheme are 422; changing credit hours of a course in a submitted/approved/active/retired scheme is 422 on `creditHoursTheory`; deactivating a course in a submitted/approved/active scheme is 409; delete is also blocked by offerings and dependants. Grading: bands must tile 0–100 with no overlap, gaps ≤ 1, falling grade points, passes above fails and a failing 0.00 bottom band (422 `bands.<i>`); the only default cannot be un-defaulted; band changes are 409 once a section graded with the scheme has results. Policies: values typed per code, `DISMISSAL_CGPA < PROBATION_CGPA`, `MIN_CREDITS_PER_TERM ≤ MAX_CREDITS_PER_TERM`, `REPEAT_RULES = { maxAttempts 1–5, repeatBelowGrade, gradeCounted: best|latest }` (422 with the code as path).

**Built in v2.3 (2026-12-17) — academic structure rules (docs/13 §4.0, rules R1–R10):** `GET admin/academic/structure` (`academic.faculties.view`) → `{ totals: { faculties, activeFaculties, departments, activeDepartments, programs, activePrograms, students }, levels[], faculties: [{ …, departments: [{ …, courseCount, roomCount, programs: [{ …, levelCode, studentCount, ploCount }] }] }], issues: [{ level, code, message }] }` — the A-211 Hierarchy. Behaviour changes: `POST|PATCH admin/academic/programs` return **422** on `durationYears` / `totalSemesters` / `totalCreditHours` that do not fit the degree level or exceed 21 credit hours per semester, and on a department that is inactive (or whose faculty is inactive); `status` is no longer accepted by these endpoints (stripped) — every programme is created as `draft`; PLO items may carry `id` and are saved in place (CLO→PLO mappings survive), removing a PLO that a CLO maps to is **409 `IN_USE`**. `POST …/programs/:id/activate|suspend|discontinue` follow `draft→active`, `active→suspended|discontinued`, `suspended→active|discontinued`; anything else, activation without a PLO / active parent, or discontinuing a programme offered in a draft or open admission cycle is **409 `INVALID_STATE`**. `GET …/programs/:id` adds `readiness[{key,label,done}]` and `nextStatuses[]`. `DELETE …/programs/:id` is allowed only for `draft` programmes with no curricula, batches, students, admission seats or fee structures. Faculties/departments: deactivating a faculty with active departments, a department with active programmes, or activating a department under an inactive faculty is **409 `INVALID_STATE`**; creating or moving a department under an inactive faculty is 422 on `facultyId`; deleting a department is also blocked by employees, vacancies and managed buildings.

**Built in v2.2 (2026-12-15) — academic structure:** `GET|POST admin/academic/degree-levels`, `PATCH|DELETE admin/academic/degree-levels/:id` (guarded by `academic.programs.view|create|update|delete`; list includes `programCount`, `activeProgramCount`, `studentCount`, `programs[]`; 422 when an existing programme would fall outside a changed duration / credit window; 409 `IN_USE` on delete while programmes use the level) · `GET admin/academic/courses/prerequisite-map?department=&search=` (`academic.courses.view`) → `{ nodes: [{ id, code, title, courseType, status, creditHours, departmentCode, external }], edges: [{ fromId, toId, minGrade, ruleGroup }] }` — edges run prerequisite → course; rows sharing a `ruleGroup` are alternatives; prerequisites owned by other departments are returned with `external: true`.

**Built in v2.9 (2026-12-21) — admission rules AD1–AD14 (docs/13 §7.0):** `POST admin/admissions/challans/:id/pay` (`admissions.applications.update`; body `paidOn`, `paidVia`, `reference`; 409 when already paid) · `POST admin/admissions/applications/:id/resubmit` (`admissions.applications.update`, `correction_requested → submitted`) · `POST admin/admissions/applications/:id/withdraw` (`admissions.applications.update`, any status before `enrolled`; revokes a live offer and releases its seat). `GET admin/admissions/applications/:id` adds `challans[]`, `stageEnteredAt`, and `preferences[].eligibility[{level,required,actual,met}]` + `preferences[].eligible`. `mark-eligible`/`mark-ineligible` need `admissions.applications.approve` (added to the catalogue in v2.9 — it was missing, so only super admins could decide). `mark-eligible` is 409 when the processing fee is unpaid or no preference meets its rule set. `POST admin/admissions/applications/walk-in` accepts `feeStatus=paid` + `feeReference` (receipt no.) and `documentsSeen: [documentTypeId]` (recorded as verified by the officer). `POST admin/admissions/cycles` accepts `admissionFee`; `GET admin/admissions/cycles/:id` returns `programs[].intakeBatch {id,code}|null`. Merit runs rank only free seats and only applicants with published test / scored interview where required. Issuing offers creates `AF-` challans; paying one on an accepted offer sets the offer `fee_paid`; `confirm-enrollment` requires `fee_paid` and the intake batch. Public `POST admissions/applications` returns `challan {challanNo, amount, dueOn}`; `GET admissions/applications/track` adds `challans[]` (number, kind, amount, due, status).

**Built in v2.1 (2026-12-14) — online applications:** `GET admissions/apply-options` (open cycle, open programmes with `cycleProgramId`, active quotas, required document types) · `POST admissions/applications` (rate-limited + honeypot; body = the application form + `password` + `consent: true`; creates the applicant account and a SUBMITTED application with `channel = online`; 409 `DUPLICATE_APPLICATION` for the same CNIC in a cycle, 409 `EMAIL_IN_USE`) · `GET admissions/applications/track?applicationNo=&cnic=` (rate-limited; status, fee status, preferences and **public** events only). Admin counterpart: `POST /admin/admissions/applications/walk-in` (`admissions.applications.create`) — same body without password, plus `feeStatus`, `feeReference`, `note`; sets `channel = walk_in`, `recorded_by`. Both channels share `createApplication()` in `applications.service.js`. `GET /admin/admissions/applications` accepts `filter[channel]=online|walk_in`.

**Security (v2.0):** `GET /admin/security/overview` (`access.audit-logs.view`) · `DELETE /admin/security/sessions/:id` (`access.sessions.delete`) · `POST /admin/security/users/:id/unlock` (`access.users.manage`). Every state-changing request (not GET/HEAD/OPTIONS) that carries an `Origin` header outside `FRONTEND_ORIGINS` is refused with 403 `ORIGIN_NOT_ALLOWED` (CSRF defence on top of SameSite cookies).

**Later phase (P2):** `GET careers/offers/:token` + `POST careers/offers/:token/decision` · `GET admissions/results?rollNo=&cnic=` · campus map coordinates endpoint.

### 5.4 Applicant endpoints (`/applicant/*`)

`POST auth/register` · `POST auth/verify-otp` · `POST auth/login` · `POST auth/logout` · `POST auth/forgot-password` · `GET me` · `GET applications` · `POST applications` · `GET/PATCH applications/:id` (draft sections: personal, qualifications, preferences) · `POST applications/:id/documents` · `POST applications/:id/submit` · `GET applications/:id/timeline` · `GET applications/:id/challan.pdf` · `POST applications/:id/payment-proof` · `GET applications/:id/roll-slip.pdf` · `GET applications/:id/results` · `GET offers/:id` · `GET offers/:id/letter.pdf` · `POST offers/:id/accept|decline` · `GET/POST grievances` · `GET notifications`

### 5.5 Student endpoints (`/student/*`)

Student session required; portal entitlement is resolved from the SIS student record. `GET dashboard` · `GET profile` · `GET programs` (Academic catalogue) · `POST status-requests` · `POST transfers` · `POST clearance`. Registration & attendance: `GET timetable?termId=` · `GET registration/offerings?termId=` · `GET registration/enrollments?termId=` · `POST registration/enrollments` · `POST add-drop-requests` · `GET add-drop-requests` · `GET attendance?termId=` · `GET attendance/:sectionId` · `POST attendance/leave-requests`. Exams & results: `GET assessments/:sectionId` · `GET results` · `GET results/:termId` · `GET transcript`. Admin SIS resources are under `/admin/students`, `/admin/students/status-requests`, `/admin/students/transfers`, `/admin/students/holds`, `/admin/students/discipline-cases`, `/admin/students/id-cards`, and `/admin/students/clearance`; status requests and transfers support versioned review, and approved transfers update the Academic programme and matching intake batch. Registration admin resources: `/admin/registration/windows`, `/admin/registration/enrollments`, `/admin/registration/add-drop-requests`, and `/admin/registration/attendance-sessions` with bulk registration and session mark/submit/lock actions.

Teacher session requires an active faculty employee linked to the member account. `/teacher/sections` lists only assigned sections; section scheme, roster marks and result submission validate instructor/co-instructor assignment. `/teacher/leave-balances` and `/teacher/leave-requests` are scoped to the signed-in employee. HR administration endpoints under `/admin/hr` cover dashboard, employees, account activation, onboarding checklists, leave approval, attendance, designations and the recruitment board.

Payroll administration uses `/admin/hr/payroll/setup`, `POST|PUT /admin/hr/payroll/pay-scales`, `/admin/hr/payroll/salary-components`, `/admin/hr/payroll/salary-structures`, `/admin/hr/payroll/tax-slabs`, `/admin/hr/payroll/loans`, `POST /admin/hr/employees/:id/pay-package` (scale + stage → BASIC/HRA/MEDICAL/CONVEYANCE/PF/EOBI structure) and `/admin/hr/payroll-runs` (`POST` one per month, `GET /:id` with variance flags, `POST /:id/calculate` — repeatable until approval, `/:id/approve` — a different user from the calculator, `/:id/post` — creates the payroll journal in Finance and sets run + payslips `posted`).

**HR v3 (2026-12-21, docs/13 §11.0)** — `GET /admin/hr/dashboard` · `GET /admin/hr/lookups` · `GET|POST /admin/hr/employees` (filters `q`, `departmentId`, `designationId`, `status`, `employmentType`, `isFaculty`) · `GET|PUT /admin/hr/employees/:id` (profile aggregate: teaching load, leave, attendance, salary, payslips, onboarding, activity) · `POST /:id/activate` (HR4 gate: joining report, appointment letter, medical) · `PATCH /:id/status` · `POST /:id/appoint` (`{kind:'hod',departmentId}` or `{kind:'dean',facultyId}`) · `POST|PUT /admin/hr/designations` (with `maxCreditHours`) · `GET|POST /admin/hr/leave-requests`, `GET /:id/review` (working dates, balance, department overlaps, affected sections), `POST /:id/approve|reject|cancel`, `GET /admin/hr/leave-balances?year=` · `GET /admin/hr/attendance?month=&departmentId=`, `POST /admin/hr/attendance`, `POST /admin/hr/attendance/mark-present` · `GET|POST /admin/hr/vacancies`, `PUT /:id`, `POST /:id/status`, `GET /:id/pipeline`, `POST /admin/hr/applications/:id/move` (one stage forward; reject with reason), `POST /admin/hr/applications/:id/hire` (creates the employee in `onboarding`). Leave days are always counted by the server (HR6).

Separation administration uses `/admin/hr/separations`, `/:id`, `/:id/review`, `/:id/clearances/:clearanceId`, and `/:id/complete`; completion verifies active section assignments and outstanding loans before suspending the employee account and revoking sessions.

---

## 6. Access control (RBAC) — the only permission system

### 6.1 Model

```
permission  = "<module>.<resource>.<action>"      e.g. campus.rooms.create
role        = named bundle of permissions          e.g. FACILITIES_MANAGER
user_roles  = user × role × scope                  e.g. Ali × HOD × department:CS
```

- **Actions:** `view`, `create`, `update`, `delete`, `approve`, `publish`, `export`, `manage` (= all).
- **Scope:** `global` (default), `faculty:<id>`, `department:<id>`, `program:<id>`, `building:<id>`. Services filter queries by scope (an HOD of CS only sees CS students/sections).
- The **frontend sidebar** and **every button** are driven by the same codes: `GET /auth/me` returns `permissions: string[]` and `scopes`.
- Permissions are **declared in code** (`src/modules/<m>/permissions.ts`) and synced to the `permissions` table at boot. The admin UI edits **roles**, never permission codes.
- Super Admin bypasses checks but is still audited. At least one active Super Admin must always exist.
- **Separation of duties:** the user who creates a payment/journal/grade-change cannot approve it (`SOD_VIOLATION` → 403).

> Replaces: `roles/role_permissions` (old), `access_groups/*`, `system_permissions`, HR `hrPermissions`, page-path permissions `admin.page:<path>:<action>`. One system only.

### 6.2 Default system roles

| Role | Scope | Main permissions |
|---|---|---|
| `SUPER_ADMIN` | global | everything |
| `IT_ADMIN` | global | `access.*`, `settings.*`, `comms.*` |
| `REGISTRAR` | global | `students.*`, `academic.*.view`, `registration.*`, `exams.transcripts.*` |
| `ACADEMIC_COORDINATOR` | global/faculty | `academic.*` (catalogue + operations), `registration.windows.*` |
| `DEAN` | faculty | view all in faculty, `academic.curricula.approve`, `exams.section-results.approve` |
| `HOD` | department | view dept, `academic.class-sections.update`, `exams.section-results.approve`, `registration.add-drop.approve`, `hr.leave-requests.approve` (dept) |
| `ADMISSIONS_OFFICER` | global | `admissions.*` except `merit-runs.publish`, `offers.issue` |
| `ADMISSIONS_MANAGER` | global | `admissions.*` |
| `EXAM_CONTROLLER` | global | `exams.*` |
| `FINANCE_OFFICER` | global | `finance.invoices.*`, `finance.payments.create|view`, `finance.challans.*` |
| `FINANCE_MANAGER` | global | `finance.*` (approve, post) |
| `ACCOUNTANT` | global | `finance.journals.*`, `finance.accounts.view`, `finance.reports.*` |
| `HR_OFFICER` | global | `hr.*` except `payroll-runs.approve` |
| `HR_MANAGER` | global | `hr.*` |
| `PAYROLL_OFFICER` | global | `hr.payroll-runs.create|calculate`, `hr.salary-*` |
| `FACILITIES_MANAGER` | global/building | `campus.*` |
| `LIBRARIAN` | global | `library.*` |
| `HOSTEL_WARDEN` | building | `hostel.*` (own hostel buildings) |
| `TRANSPORT_MANAGER` | global | `transport.*` |
| `CONTENT_EDITOR` | global | `content.*` |
| `STUDENT_AFFAIRS` | global | `students.discipline-cases.*`, `students.requests.*`, `comms.tickets.*` |
| `AUDITOR` | global | `*.view`, `*.export`, `access.audit-logs.view` (read-only everything) |

Faculty and students do **not** need roles for their own portals — entitlement is derived (doc 01 §3.2). A faculty member who is also HOD gets the `HOD` role scoped to their department, which unlocks the Admin Portal for that slice.

### 6.3 Middleware chain (every admin route)

```ts
router.post('/admin/campus/rooms',
  requireSession('member'),            // 401
  requirePortal('admin'),              // 403 PORTAL_NOT_ALLOWED
  requirePermission('campus.rooms.create'), // 403 FORBIDDEN
  validate(createRoomSchema),          // 422
  roomController.create);              // scope + SoD enforced in service
```
