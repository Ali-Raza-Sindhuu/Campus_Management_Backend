# Campus Management System
## Complete QA Test and Operational Flow Report

Document purpose: give a QA engineer a practical, end-to-end test plan for the complete Campus Management System, including the public website, applicant portal, administrator portal, academic module, admission module, fees, scholarships, international admissions, and student-ID creation.

Document status: based on the checked-in code and documentation as of 10 November 2026. It is a test guide, not a claim that every scenario has passed. The current audit found that database-backed end-to-end execution is still outstanding.

---

## 1. System overview

The project has two applications:

| Component | Technology | Default URL | Responsibility |
|---|---|---|---|
| Backend API | Node.js, Express, TypeScript, Sequelize, MySQL | `http://localhost:8000` | Authentication, academic data, admissions, fees, scholarships, workflows, database access |
| Frontend | React, TypeScript, Vite, Tailwind, React Router | `http://localhost:5173` | Public site, applicant portal, student experience, administrator portal |
| Database | MySQL | `127.0.0.1:3306` or configured port | Persistent domain data |
| Private storage | Local filesystem by default | Backend `storage/private/admissions` | Uploaded admission documents |

The frontend can run in two modes:

1. `api`: calls the real backend and database. Use this for QA acceptance testing.
2. `demo`: uses fictional local browser state. Use this only for visual smoke testing; it is not evidence that the backend works.

The backend response envelope is normally:

```json
{
  "success": true,
  "message": "Human-readable result",
  "data": {},
  "errors": []
}
```

Important HTTP meanings:

| Status | Meaning for QA |
|---|---|
| 200 | Successful read/update/action |
| 201 | Successful creation |
| 400 | Invalid input, malformed ID, invalid enum, or business validation |
| 401 | Missing/expired authentication |
| 403 | Wrong role, authority failure, or maker-checker failure |
| 404 | Resource or route not found |
| 409 | Illegal state transition, duplicate, seat conflict, or unique constraint |
| 413 | Uploaded file too large |
| 500 | Unexpected backend failure; treat as defect |

---

## 2. QA environment setup

### 2.1 Safety rules

- Use only the backend's existing configured CMS database connection. CMS and HRMS share this connection; there is no separate QA/test database.
- Do not reset, truncate, drop, or recreate tables or records. Do not run dummy-data seed scripts unless explicitly authorized.
- Never paste passwords, cookies, session tokens, passport numbers, CNICs, or bank-account data into bug reports.
- Keep `.env` files uncommitted and do not replace the existing database target.
- Database-backed HR tests are opt-in and limited to the configured local non-production database. They must create uniquely identifiable fictional fixtures and clean up only rows they created.

### 2.2 Backend setup

From `Campus_Management_Backend`:

```powershell
npm.cmd ci
```

Use the existing backend `.env` unchanged. Do not copy over it, change `DB_NAME`, create another database, run migrations, or seed data as part of routine QA. Any schema change or database write requires an approved change plan and explicit authorization. A read-only `npm.cmd run migrate:status` check is suitable for verifying the configured database's migration ledger.

To explicitly run a database-backed HR test against the configured local non-production database, set the opt-in flag in the current PowerShell session and run a reviewed, self-contained suite:

```powershell
$env:CMS_ENABLE_DB_TESTS = 'true'
npm.cmd run test:hr-approval
Remove-Item Env:\CMS_ENABLE_DB_TESTS
```

Do not run lifecycle/offer suites unless their required fictional fixture seed is separately authorized and reviewed. Do not execute workflow tests against the main institutional requisition.

Run the backend:

```powershell
npm.cmd run dev
```

Verify:

```powershell
Invoke-RestMethod http://localhost:8000/api/v1/health | ConvertTo-Json
Invoke-RestMethod http://localhost:8000/api/v1/health/ready | ConvertTo-Json
```

Expected:

- `/health`: HTTP 200 and `data.status = healthy`.
- `/health/ready`: HTTP 200 and `data.status = ready` after MySQL is connected.
- If the database is unavailable, readiness should be HTTP 503, not a successful ready response.

### 2.3 Frontend setup

From `Campus_Management_Frontend`:

```powershell
npm.cmd ci
Copy-Item .env.example .env
```

For real QA, set:

```text
VITE_DATA_MODE=api
VITE_API_BASE_URL=http://localhost:8000/api
```

Run:

```powershell
npm.cmd run dev
```

Open `http://localhost:5173`.

Do not use `VITE_DATA_MODE=demo` for acceptance evidence. Demo mode is fictional local state and does not verify database behavior.

### 2.4 Quality gates before functional testing

Backend:

```powershell
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
npm.cmd test
```

Frontend:

```powershell
npm.cmd run type-check
npm.cmd run lint
npm.cmd run build
```

Current known status from the audit:

- Backend type-check and build pass.
- Backend lint currently reports five errors.
- Frontend type-check, lint, and build pass.
- Backend Vitest command runs 44 tests but exits non-zero because the standalone engine script is discovered as a test file with no Vitest suite.
- The standalone engine script prints 18 passing engine groups when executable.
- A database-backed admission E2E file is not present.

---

## 3. Test users and roles

Create at least these users in the QA database:

| User | Role | Purpose |
|---|---|---|
| `qa-super-admin` | `SUPER_ADMIN` | Settings, high-value scholarship/refund authority, final approval |
| `qa-admin-a` | `ADMIN` | Normal review, recommendation, fee/payment operations |
| `qa-admin-b` | `ADMIN` | Maker-checker second actor |
| `qa-applicant-domestic` | Admission/applicant account | Domestic online flow |
| `qa-applicant-international` | Admission/applicant account | International conditions and passport flow |
| `qa-applicant-offline` | Manual applicant or activation account | Walk-in/offline flow |
| `qa-student` | Student | Student portal after enrollment |

Keep the two admin sessions separate when testing maker-checker. The same browser session must not approve its own recommendation when self-approval is disabled.

Record for every test:

- actor username and role;
- application number and database ID;
- programme/session/offering IDs;
- request URL and HTTP method;
- request body with sensitive values masked;
- response status/message;
- database IDs and status transitions;
- screenshots for UI defects;
- timestamp and timezone.

---

## 4. Application and status model

### 4.1 Applicant-side status journey

Typical online journey:

```text
Register/login
  → Draft
  → Upload documents
  → Submit
  → Submitted / Under Review
  → Needs Correction, or Verified
  → Eligible / Ineligible
  → Offer issued or waitlisted
  → Offer accepted
  → Enrollment request
  → Enrollment approved
  → Student account activation
  → Student number and admission record
```

Possible alternate exits:

```text
Draft → abandoned
Submitted → Needs Correction → resubmitted
Offer → declined / expired / withdrawn
Application → withdrawal requested → approved/rejected
Application → deferral requested → approved → completed in target session
```

### 4.2 Strict versus legacy admission controls

Each programme offering has `strict_admission_controls`.

- `true`: conditions, duplicate blocking, seat holding, payment gates, and stage gates apply.
- `false`: legacy behavior must continue without the new strict controls.

Every strict-flow test must record the offering flag. Every legacy regression test must explicitly use an offering with strict controls disabled.

---

## 5. Full QA flow 1: public and applicant registration

### Objective

Verify that a new applicant can access public options, register/login, create only their own application, and cannot access another applicant’s records.

### Steps

1. Open the public home/admissions page.
2. Confirm public departments, degrees, programmes, and admission sessions load.
3. Register a new applicant with a unique email and password.
4. Log in through the applicant/admission login.
5. Open the application list.
6. Confirm the list is empty or contains only the current applicant’s records.
7. Start a new application draft.
8. Select an open session and programme offering.
9. Save the draft.
10. Refresh the browser and reopen the draft.

### Expected results

- Public endpoints require no authenticated applicant session.
- Applicant endpoints require the admission session cookie.
- The draft persists after refresh.
- The response includes the application ID.
- A second applicant receives 404 or an equivalent ownership-safe response when requesting the first applicant’s ID.
- Unknown fields are rejected by strict request validation where the endpoint uses a strict schema.

### Database checks

Verify rows in:

- `users` / student or admission account tables;
- `admission_accounts`;
- `admission_applications` with `application_status = DRAFT`;
- application ownership columns;
- status history if created by the draft operation.

---

## 6. Full QA flow 2: online domestic application to student ID

### Objective

Exercise the main domestic path from draft through enrollment and confirm the final student number, record, letters, and audit rows.

### Steps

1. Use a strict domestic offering with available seats.
2. Create a draft with:
   - applicant type `DOMESTIC`;
   - admission category `OPEN_MERIT` or a configured quota;
   - entry type `FRESH`;
   - entry semester `1`;
   - complete applicant profile and guardian information;
   - declared academic result.
3. Upload each required document.
4. Submit the application.
5. Confirm the processing-fee voucher is created with the correct currency and amount.
6. Submit allowed payment evidence. Applicant payment must remain pending verification.
7. As admin, verify the payment.
8. Review and verify documents.
9. Run duplicate detection.
10. Resolve any false-positive duplicate flag as `CLEARED` with notes.
11. Confirm the application is `VERIFIED` or `ELIGIBLE`.
12. Evaluate the `OFFER` gate.
13. Issue the offer without specifying expiry and verify the configured default validity is used.
14. Confirm a seat allocation is `HELD`.
15. Open the offer in the applicant portal and accept it.
16. Verify the assessment is created/issued when a published fee structure applies.
17. Pay the required enrollment challan through an allowed method.
18. Verify the payment as admin.
19. Applicant submits an enrollment request.
20. Admin evaluates the enrollment gate and approves the enrollment.
21. Activate the student account.
22. Open the student portal and admission record.

### Expected results

- Every transition is legal for the current status.
- Payment amount is taken from the backend assessment/challan, never from a client-entered amount.
- Seat changes `HELD → CONFIRMED` at enrollment approval.
- A unique student number is generated from the published format and sequence.
- The number cannot be edited from the UI.
- A `student_id_registry` row is created.
- A `student_admission_records` row links application, programme, session, curriculum version, entry term, quota, assessment, and awards.
- Admission confirmation letter is issued.
- Audit log and notification rows are created where the event is supported.

### Database checks

Check:

- `admission_applications.application_status = ENROLLED`;
- `admission_offers.status = ACCEPTED`;
- `admission_enrollments.status = PROVISIONED` or the documented final state;
- `admission_seat_allocations.status = CONFIRMED`;
- `admission_fee_assessments.status = ISSUED`;
- challan and payment status;
- `student_id_registry.status = ASSIGNED`;
- `student_admission_records.status` and all foreign keys;
- `admission_letters` for confirmation;
- `audit_logs` and notifications.

---

## 7. Full QA flow 3: offline/walk-in admission

### Objective

Verify staff-assisted admission for an applicant without an online account or email.

### Steps

1. Log in as an admin.
2. Open manual/offline intake.
3. Create a manual application with:
   - applicant type and category;
   - intake channel `WALK_IN`, `POST_MAIL`, `EDUCATION_FAIR`, `PARTNER_AGENT`, `EMBASSY`, or `OTHER`;
   - unique paper form number;
   - received date/time;
   - receiving staff member;
   - profile and guardian details;
   - academic records, including `resultStatus = AWAITED` if applicable.
4. Try the same paper form number again. Confirm a conflict response.
5. Upload or record the document checklist.
6. Mark originals as sighted with location and received timestamp.
7. Record counter cash payment or bank deposit evidence.
8. Confirm the payment is pending verification until staff review.
9. Submit the manual application.
10. Use the manual activation invitation flow if the applicant needs a portal account.

### Expected results

- No email is silently invented as the applicant identity.
- Paper form uniqueness is enforced.
- `ORIGINAL_SIGHTED` is distinct from online upload.
- Cash/counter payment is traceable with receipt/reference data.
- Applicant activation is explicit and time-limited.
- No card payment or fake gateway is offered.

### Current QA limitation

The data model and routes support substantial manual intake behavior, but inquiry CRUD/conversion and a complete frontend walk-in wizard require verification/implementation before this scenario can be marked passed.

---

## 8. Full QA flow 4: international applicant

### Objective

Verify international profile data, passport validity, conditions, USD fees/exchange rates, and visa-support output.

### Steps

1. Select an `INTERNATIONAL` offering.
2. Enter passport country, number, issue date, expiry date, visa status, NOC statuses, equivalence body/status, English test/exemption, funding source, sponsor, medical status, and arrival/residence details where accepted.
3. Use a passport expiry date that is too close to the class start date.
4. Save and evaluate the offer gate.
5. Confirm a blocker identifies passport validity.
6. Correct the expiry date to meet the configured minimum validity.
7. Submit/verify required equivalence, English, visa, NOC, medical, undertaking, and original-document conditions.
8. Configure/verify an international application or fee amount and currency.
9. Add a USD exchange rate for the applicable date.
10. Issue/verify the assessment and confirm currency conversion is backend-controlled.
11. Complete enrollment.

### Expected results

- Passport expiry is validated against classes start plus configured validity months.
- All international conditions are visible with deadline, required stage, and status.
- The UI shows condition blockers returned by the backend rather than calculating them independently.
- USD amounts show currency codes and two decimals.
- Visa-support letter is issued only for the relevant international flow.
- Passport and sensitive identity values are masked in lists and protected in detail views.

### Database checks

- `international_applicant_details`;
- `admission_conditions` for each required condition;
- `exchange_rates`;
- assessment/challan currency and conversion basis;
- `admission_letters.letter_type = VISA_SUPPORT`;
- audit history.

---

## 9. Full QA flow 5: awaited result and failed conditions

### Steps

1. Create an application with academic record `resultStatus = AWAITED` and expected result date.
2. Submit and sync conditions.
3. Confirm `RESULT_PENDING` is created.
4. Verify the offer gate behaves according to the condition’s `requiredBefore` stage.
5. Update the academic record to the final result below the programme minimum.
6. Run maintenance/condition processing.
7. Review the generated failed-condition or withdrawal request.
8. Attempt to proceed to enrollment.

### Expected results

- Awaited result is not treated as a declared passing result.
- Deadline and overdue status are visible.
- Failed minimum percentage blocks the relevant stage.
- The application cannot bypass a failed required condition.
- Staff must explicitly decide withdrawal where the design requires staff approval.

---

## 10. Full QA flow 6: seats, quota, waitlist, expiry, concurrency

### Preparation

Create an offering with one or more total seats and explicit quotas. Record quota release dates and waitlist settings.

### Test cases

1. Create an offer while a seat is available. Expect `HELD`.
2. Issue another offer after the last seat is held. Expect 409 or waitlist behavior according to configuration.
3. Add multiple applicants to the waitlist with different merit scores.
4. Confirm rank ordering: best merit first, deterministic tie behavior.
5. Decline the current offer. Expect seat release and promotion of the next waitlisted applicant.
6. Repeat with an expired offer through maintenance.
7. Test a reserved quota becoming available only after its release date.
8. Send two simultaneous offer/seat-hold requests for the last seat.
9. Confirm exactly one succeeds and the other receives a safe conflict.
10. Run 20 simultaneous enrollment approvals and verify 20 distinct student numbers.

### Database checks

- `program_seat_quotas` reserved seats and policy;
- `admission_seat_allocations` one active allocation per application;
- `admission_waitlist_entries` rank/status;
- offer history;
- no negative available seat count;
- unique student number registry rows;
- no duplicate confirmed seat for one application.

---

## 11. Full QA flow 7: duplicate detection

### Test data

Prepare applicants sharing:

- CNIC/B-form;
- passport number;
- phone plus date of birth;
- identity with an already enrolled student.

### Steps

1. Submit the first application.
2. Create the second application with one duplicate identity pattern.
3. Run duplicate detection.
4. Confirm an open duplicate flag is created.
5. Attempt to issue an offer. Expect a gate blocker/409 in strict mode.
6. Resolve the flag as `CLEARED` with notes and retry.
7. Repeat with `CONFIRMED_DUPLICATE` and confirm progression remains blocked.

### Security checks

- Applicants must never see another applicant’s duplicate flags or internal notes.
- CNIC/passport values must be masked in lists.
- Admin detail access must be role-protected.

---

## 12. Full QA flow 8: fees, assessments, challans and payments

### Configuration sequence

1. Create fee heads with category and refund class.
2. Create an installment plan whose percentages total 100 and schedule length matches installments.
3. Create fee sponsors.
4. Create exchange rates for non-PKR currencies.
5. Create a draft fee structure for programme, session, fee group, currency, and effective dates.
6. Add tuition, admission, security, optional, tax, and other items.
7. Publish the structure. Confirm at least one tuition item and no overlapping published structure.

### Assessment sequence

1. Build an assessment for the application.
2. Select optional heads and installment plan.
3. Verify per-credit, fixed, percentage-of-tuition, scholarships, and adjustments are calculated by backend.
4. Issue the assessment.
5. Confirm challans and lines reconcile exactly to the assessment.
6. Reassess after a partial payment. Confirm the old assessment is superseded and paid value becomes a credit where designed.

### Payment methods

Test each allowed method independently:

- `CASH_COUNTER`;
- `BANK_DEPOSIT`;
- `BANK_TRANSFER`;
- `WIRE_TRANSFER`;
- `CHEQUE`;
- `PAY_ORDER`;
- `DEMAND_DRAFT`;
- `SPONSOR_PAYMENT`;
- `CREDIT_ADJUSTMENT` only when generated by the system, not selected by applicants.

For each:

1. Submit a payment with the required reference/instrument/sponsor fields.
2. Confirm status is `PENDING_VERIFICATION`.
3. Review as admin with `VERIFY`, `REJECT`, `BOUNCE`, and `REVERSE` where legal.
4. Confirm challan status, application payment status, and enrollment gate update.
5. Retry the same request to test duplicate protection.

### Date and late-fee testing

1. Set a due date in the future: expect `UNPAID`.
2. Move time beyond due date: run maintenance; expect `OVERDUE`.
3. Confirm late fee, grace period, cap, and late-fee waiver behavior.
4. Extend due date and confirm the extension is audited.

### Money assertions

- Never compare formatted strings.
- Compare integer minor units/paisa in database assertions.
- Verify assessment total = sum of lines.
- Verify challan total = sum of challan lines.
- Verify payments + remaining balance + credit = assessed amount, subject to documented adjustments.
- Verify each rendered amount includes currency.

---

## 13. Full QA flow 9: scholarships and adjustments

### Scholarship setup

Create schemes covering:

- merit;
- need-based;
- orphan;
- Hafiz-e-Quran;
- kinship/sibling;
- employee ward;
- armed-forces ward;
- sports;
- disability;
- gender-targeted;
- external/international/other.

Configure funding source, sponsor, benefit type, duration, continuation rules, eligibility, merit bands, stacking, exclusivity group, combined cap, seat scope, and approval tiers.

### Scholarship test flow

1. Open eligible schemes for an application.
2. Confirm ineligible schemes show specific reasons.
3. Apply online and on behalf of an applicant.
4. Move through `REQUEST_DOCUMENTS`, `UNDER_REVIEW`, `RECOMMEND`, `APPROVE`, `REJECT`, and `WITHDRAW`.
5. Attempt same-user recommend/approve. Expect 403 when self-approval is disabled.
6. Attempt an award above ADMIN authority. Expect 403 and required role explanation.
7. Approve as SUPER_ADMIN.
8. Accept and decline awards.
9. Suspend, revoke, reactivate, complete, and expire awards where legal.
10. Reassess an already issued, partly paid assessment and confirm a credit is created.

### Adjustment test flow

Test:

- discount;
- waiver;
- surcharge;
- correction;
- processing-fee waiver;
- late-fee waiver;
- credit-transfer rebate.

Verify authority limits, maker-checker, status transitions, audit entries, and reassessment effects.

---

## 14. Full QA flow 10: withdrawal, refund and deferral

### Withdrawal

1. Submit a withdrawal request as applicant.
2. Attempt duplicate pending request. Expect 409.
3. Attempt approval while a payment is pending verification. Expect 409.
4. Resolve payment status.
5. Approve withdrawal.
6. Confirm unpaid challans cancel, offers withdraw, seats release, waitlist promotion occurs, awards revoke, application becomes withdrawn, and acknowledgement letter is issued.

### Refund preview and payout

Test effective dates:

- before classes;
- day 10;
- after the refund window;
- university-error reason;
- visa refusal;
- failed conditions;
- sponsor-funded payment.

For every preview verify per fee head:

- paid amount;
- refund percentage;
- refund amount;
- retained amount;
- credit amount;
- calculation basis;
- payer/student versus sponsor.

Then test separate approval and payout actions:

- maker-checker;
- ADMIN authority threshold;
- SUPER_ADMIN override;
- bank transfer;
- cheque;
- cash;
- credit to deferral.

### Deferral

1. Request target session and reason.
2. Approve deferral.
3. Confirm retained categories become applicant credit and refundable categories become refund request lines.
4. Confirm old application/seat state changes.
5. Create or identify a new application in target session for same applicant.
6. Complete deferral.
7. Confirm credit moves to the new application and cannot move to another applicant.

---

## 15. Full QA flow 11: lateral entry and credit transfer

1. Configure a programme pathway with entry semester, minimum CGPA, and maximum transfer credit hours.
2. Create an application with `entryType = LATERAL` or `TRANSFER` and the target semester.
3. Confirm no valid pathway blocks the offer/enrollment gate.
4. Submit previous institution, programme, CGPA, and external course lines.
5. Approve lines within the maximum. Confirm approved credits.
6. Attempt credits above the maximum. Expect 409.
7. Attempt CGPA below minimum. Expect 409.
8. Confirm credit-transfer adjustment/rebate behavior if configured.
9. Complete enrollment and verify entry semester and credit data in the admission record.

---

## 16. Full QA flow 12: academic module

### Academic foundation

1. Create academic year.
2. Create Fall, Spring, and Summer semesters.
3. Confirm date ordering, one season per academic year rules, and teaching-week warnings.
4. Create degree type with award level.
5. Create HEC structure rule with effective dates and advisory/strict mode.
6. Publish the rule and confirm published versions are locked.
7. Create department, degree, and programme.
8. Configure structured duration, semester count, intake terms, status, and accreditation fields.
9. Save invalid HEC configuration and confirm warnings/errors.

### Courses

1. Create course category.
2. Create theory-only course.
3. Create practical course such as 3 credit hours split into theory 2 and practical 1.
4. Create non-credit course.
5. Configure summer eligibility and course type.
6. Add prerequisite, corequisite, and equivalency.
7. Add the course to a reviewed/published curriculum.
8. Attempt to change frozen credits. Expect a conflict.

### Curriculum

1. Create curriculum and version.
2. Add semesters 1 through N in order.
3. Configure typical season and classifications.
4. Add mandatory courses and elective groups.
5. Validate curriculum.
6. Run HEC compliance.
7. Submit, approve, and publish using appropriate roles.
8. Attempt invalid semester gaps, excess credits, or invalid elective ranges.

### Cohorts and offerings

1. Create cohort linked to programme, curriculum version, session, and entry semester/date range.
2. Create an ADP-to-BS, exit-award, or lateral-entry pathway.
3. Create course offering and sections.
4. For Summer repeat/remedial offering, provide the required reason.
5. Request offering suggestions from cohort.
6. Generate offerings for Fall.
7. View public course outline. Confirm only published content is public.
8. View admin academic structure overview.
9. Add programme requirements and validate them.

### Academic database checks

Verify academic year, semester, course, curriculum, curriculum version, curriculum semester/course, elective group, pathway, cohort, offering, section, programme requirement, publication status, and history rows.

---

## 17. Student-ID and completion checks

1. Create a draft student-ID format.
2. Validate a valid template such as `{SESSION}-{PROGRAM}-{SEQ:4}`.
3. Try unknown placeholders and invalid sequence syntax. Expect validation errors.
4. Preview with programme, session, applicant type, and sequence.
5. Publish the format.
6. Approve enrollments concurrently.
7. Confirm each number is unique and sequence-scoped.
8. Void a number with a reason.
9. Confirm the void number is never reused.
10. Change format effective date and verify old/new cohorts use the correct format.
11. Verify student admission record links programme, curriculum version, cohort, term, quota, assessment, awards, and student user.

---

## 18. Letters, notifications and audit trail

Verify letter generation for:

- offer;
- conditional offer;
- admission confirmation;
- visa support;
- scholarship award;
- fee assessment;
- waitlist;
- rejection;
- withdrawal acknowledgement.

For each letter:

1. Confirm it is visible to the correct applicant only.
2. Confirm admin can retrieve it.
3. Confirm revoke requires a reason.
4. Confirm stored HTML is rendered safely and sanitized in the frontend.
5. Print and inspect layout.

Verify notification events for offer issued/expired, waitlist/promotion, condition changes, assessment issued, payment verification/rejection, scholarship approval, refund approval/paid, withdrawal, and student number issuance. The current backend does not provide email/SMS delivery; a notification row is not proof that an email or SMS was sent.

For every write workflow, verify an audit row includes actor, action, entity, entity ID, timestamp, and relevant metadata without secrets.

---

## 19. Frontend QA checklist

### Navigation and guards

- Public pages open without authentication.
- Applicant routes redirect unauthenticated users to applicant login.
- Admin routes redirect unauthenticated users to admin login.
- ADMIN cannot access SUPER_ADMIN-only actions.
- Sidebar Admission and Academic groups expand/collapse and retain state.
- Active child is highlighted.
- Mobile navigation opens/closes without trapping the page.

### Every list screen

Check:

- initial loading state;
- empty state;
- successful populated state;
- API error state;
- 401 redirect;
- 403 permission message;
- 409 conflict message;
- pagination/filter behavior;
- no sensitive identity values in list rows.

### Every form/action

Check:

- labels and required indicators;
- keyboard navigation and visible focus;
- invalid dates/enums/IDs;
- unknown fields are not submitted;
- backend error appears beside or immediately above the action;
- submit button disables during request;
- retry does not duplicate a record;
- success refreshes the affected data.

### Money and dates

- Always show currency code.
- Show two decimals.
- Do not calculate refunds, fees, installments, scholarships, or student numbers in the browser.
- Use backend assessment/refund-preview/gate results.
- Display dates as dates, not local-time-shifted timestamps.

### Printing and privacy

- Print challans, receipts, assessments, and letters.
- Sanitize stored letter HTML.
- Do not expose payment account numbers to applicants.
- Mask CNIC/passport in list views.
- Do not show internal notes to applicants.
- Do not offer card payment; the backend has no payment gateway.

Current known frontend limitation: several admission administration paths are generic operational shells rather than complete field-level workflows, and the legacy student service still contains simulated-card/old application-payment calls that must not be used for real acceptance testing.

---

## 20. API smoke-test sequence

Use the browser for the primary test, then use these API checks for diagnosis. Keep cookies in a secure test-only session.

1. `GET /api/v1/health`
2. `GET /api/v1/health/ready`
3. `POST /api/v1/admin/login`
4. `GET /api/v1/admin/me`
5. `GET /api/v1/public/admission-sessions`
6. `GET /api/v1/student/admission/options` as applicant
7. `POST /api/v1/student/applications/draft`
8. `POST /api/v1/student/applications/{id}/documents`
9. `POST /api/v1/student/applications/{id}/submit`
10. `GET /api/v1/admin/admissions/applications`
11. `GET /api/v1/admin/admissions/applications/{id}`
12. `POST /api/v1/admin/admissions/applications/{id}/detect-duplicates`
13. `GET /api/v1/admin/admissions/applications/{id}/gate?stage=OFFER`
14. `POST /api/v1/admin/admissions/applications/{id}/offers`
15. Applicant accepts offer.
16. `POST /api/v1/admin/admissions/applications/{id}/assessments`
17. `POST /api/v1/admin/admissions/assessments/{id}/issue`
18. Applicant submits challan payment.
19. Admin reviews payment.
20. Applicant requests enrollment.
21. Admin approves enrollment.
22. Applicant activates account.
23. `GET /api/v1/admin/admissions/student-ids`
24. `GET /api/v1/admin/admissions/student-records`

For every API call verify method, URL prefix, cookie, request fields, response envelope, status code, and database side effect.

---

## 21. Security and abuse testing

1. Call applicant endpoint without cookie. Expect 401.
2. Call admin endpoint with applicant cookie. Expect 401/403.
3. Read another applicant’s application, fees, conditions, letters, and documents. Expect ownership-safe 404/403.
4. Submit unknown JSON fields. Expect 400 on strict schemas.
5. Use IDs `0`, `-1`, decimal, string, very large integer, and malformed text. Expect 400.
6. Upload an oversized file. Expect 413.
7. Upload a file with invalid content signature/extension. Expect rejection.
8. Attempt path traversal through file metadata. Expect rejection and no file outside private storage.
9. Try ADMIN approval above authority. Expect 403.
10. Try same-user maker-checker approval. Expect 403 unless settings explicitly permit it.
11. Double-click payment, offer, withdrawal, and enrollment actions. Confirm idempotent/conflict-safe behavior.
12. Force an error after a multi-table write in a test-only environment. Confirm transaction rollback leaves no partial rows.
13. Search logs and responses for passwords, tokens, full CNIC, full passport, and bank-account secrets.

---

## 22. QA evidence template

Use one record per test case:

```text
Test ID:
Date/time/timezone:
Environment/database:
Build/commit:
Actor/role:
Preconditions:
Input data identifiers:
Steps performed:
Expected result:
Actual result:
HTTP requests/responses:
Database rows checked:
Screenshots/log references:
Pass/fail/blocked:
Defect ID:
```

For a failure, include:

- exact route and method;
- sanitized request body;
- status code and response message;
- expected versus actual status transition;
- SQL read-only query or database-console evidence;
- whether the failure is product, environment, test-data, or documentation related.

---

## 23. Release recommendation

Do not approve a pilot cycle until:

1. all migrations are applied and schema-verified on fresh and legacy databases;
2. backend lint and automated test command are clean;
3. S1–S16 complete with database evidence;
4. security and concurrency tests pass;
5. the frontend no longer exposes incomplete admission shells as finished operations;
6. inquiry/conversion, receipt, scheduler, and any other documented gaps are resolved or formally removed from scope;
7. a business owner confirms refund, scholarship, international, quota, and student-ID policy values.
# QA close-out addendum — 2026-11-10

## Automated checks

Before this pass, backend lint failed on four explicit `any` usages in
`src/routes/admissionConfigRoutes.ts`, and the Vitest command failed because
`tests/admission-engines.test.ts` did not register a suite. The route helpers are now typed with
the Sequelize row model/request types, and the engine cases are registered as Vitest tests.

After the fixes: backend lint PASS, type-check PASS, build PASS, and Vitest PASS (11 files, 62
tests). Frontend type-check, lint, build and button audit also PASS. The production build warning
about a large bundle remains a non-blocking warning.

## Honest current status

One domestic admission was traced through the real API from draft to student-account activation,
including document upload/verification, fee assessment/challan/payment, offer acceptance and
enrollment approval. Upload rejection, authentication, cross-account access and duplicate-submit/
duplicate-payment checks were also exercised. Browser testing, international/offline/scholarship/
withdrawal/refund/deferral completion and academic student-registration progression remain NOT RUN
or NOT SUPPORTED; see `QA_BROWSER_VERIFICATION.md`, `QA_WORKFLOW_VERIFICATION.md` and
`CURRICULUM_TEST_RESULTS.md`.

