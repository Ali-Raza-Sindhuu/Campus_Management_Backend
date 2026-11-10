TASK: FINISH THE ADMISSION BACKEND (online and offline, domestic and international, scholarships, fee adjustment, refunds, student ID creation)

Run this in the backend repo (Node, Express, TypeScript, Sequelize, MySQL). Do the work in the ordered steps below. After each step run `npx tsc --noEmit` and the tests, and fix before moving on. Report honestly at the end; never claim something works unless you ran it.

READ FIRST
1. docs/ADMISSION_STATUS_AND_DESIGN.md (what exists, design decisions, assumptions).
2. src/db/migrations/037 to 043, src/models/admissionManagement.ts, and every file in src/services/admission/. These are already written and type-check. Reuse them. Do not rewrite them unless you find a bug; if you do, fix it and add a test.
3. The existing flow: src/controllers/admissionController.ts, src/controllers/directAdmissionController.ts, src/services/admissionReadiness.ts, src/routes/admissionRoutes.ts. Learn the response envelope ({ success, message, data, errors }), transaction style, and how notifyApplication is used.
4. tests/admission-engines.test.ts (run with `npx tsx tests/admission-engines.test.ts`) and tests/academic-e2e.py (end-to-end style used for the academic module; needs a running server, fresh database, and `reset` scripts you may recreate).

KNOWN FACTS ABOUT THE CODEBASE
- Sequelize is configured with underscored: true. New models are loosely typed (Row). Business rules live in pure functions under services/admission; keep controllers thin.
- Route order matters. src/routes/admissionRoutes.ts contains a catch-all `POST /admin/admissions/applications/:id/:action`. Register all new routes in a new router (src/routes/admissionManagementRoutes.ts) and mount it in app.ts BEFORE admissionRoutes.
- Auth: admin routes use requireAuth + requireRoles('SUPER_ADMIN','ADMIN'); request.authenticatedRole holds the role name. By default only the SUPER_ADMIN role exists; the ADMIN role may not. Maker-checker rules need two different admin users, so create a second admin user in tests directly in the database (bcrypt hash) and log in as each.
- Error classes already defined: FeeError (feeService), GateError (gateService), ScholarshipError (scholarshipService), SeatUnavailableError (seatService). Map each to its status in controllers (FeeError/ScholarshipError carry .status; GateError carries .blockers; SeatUnavailableError means 409 with a waitlist hint). The global error handler already maps unique and foreign key violations to 409.
- Offerings have `strict_admission_controls`. When false, every new gate must be skipped so the legacy flow is unchanged. Existing offerings are false after migration; new ones default to true.
- No payment gateway, e-mail or SMS exists. Do not invent one. ONLINE_GATEWAY stays a placeholder method that applicants cannot use. Notifications go through notifyApplication.
- students_user.account_status values are not confirmed. Inspect the real column enum before you set any withdrawn-style status; if no suitable value exists, add one in a new migration rather than guessing.

STEP 1: services still to write
1. src/services/admission/refundService.ts
   - paid lines per head: take VERIFIED payments on challans that are not CANCELLED/REFUNDED (convert to the assessment currency using convertAmount), allocate each payment across its challan's lines proportionally (allocate() from money.ts), group by fee head and payer (SPONSOR_PAYMENT is sponsor funded, everything else student). CREDIT_ADJUSTMENT payments count as paid money.
   - resolve the published refund policy effective on the date (and award level), classes start date from the intake semester (context.classesStartDate), run calculateRefund, and create RefundRequest + RefundRequestLine (status PENDING_APPROVAL, or CALCULATED when only previewing). Preview must not write.
   - withdrawal: request, then decision. Approving: refuse while any payment is PENDING_VERIFICATION; cancel unpaid challans; withdraw ACTIVE offers; release the seat and promote the waitlist; revoke awards (revoke the fee adjustments too); set the application WITHDRAWN with status history; if an enrollment or student account exists, mark student_admission_records WITHDRAWN and deactivate the pending student account (see the enum fact above); create the refund request; issue a WITHDRAWAL_ACKNOWLEDGEMENT letter; audit everything. Reason types: VOLUNTARY, FAILED_CONDITIONS, VISA_REFUSED, UNIVERSITY_ERROR, DISCIPLINARY, NON_PAYMENT, DEATH_OR_ILLNESS, DUPLICATE, OTHER.
   - refund review: APPROVE (maker-checker; amounts above admission_settings.refund_approval_threshold need SUPER_ADMIN; 0 means every refund), REJECT (reason), PAY (payout method BANK_TRANSFER, CHEQUE, CASH with reference, or CREDIT_TO_DEFERRAL which creates an ApplicantFeeCredit). Respect the policy claim window. Mark challans REFUNDED when fully refunded.
   - deferral: request to another session; approval computes a DEFERRAL calculation: retained categories become an ApplicantFeeCredit (reason DEFERRAL) on the old application, the rest becomes a normal refund request; release the seat; old application WITHDRAWN with a remark. `complete` links the new application (same applicant identity, in the target session) and moves the credit to it.
   - credit transfer: create request with lines, decide with approved credits per line. Enforce the pathway's maximum_transfer_credit_hours and minimum_cgpa. Deciding clears the CREDIT_TRANSFER_PENDING gate.
2. src/services/admission/flowService.ts: orchestration called from the existing controllers inside their transactions.
   - beforeOfferIssue: when strict, evaluate the OFFER gate (GateError on blockers), hold the seat for application.admissionCategory (SeatUnavailableError), run syncConditions, issue an OFFER or CONDITIONAL_OFFER letter. Default expiry = now + offering.offer_validity_days when the request does not give one.
   - onOfferAccepted: if settings.one_acceptance_per_applicant, withdraw the applicant's other ISSUED offers in the same session (same admission account or same CNIC), release their seats, promote waitlists. Then, when strict and a published fee structure applies, build and issue the fee assessment (non-fatal: if there is no structure, record it in the audit log and let staff issue it later).
   - onOfferClosed (declined, expired, withdrawn): release the seat, cancel unpaid challans, promote the waitlist.
   - promoteWaitlist: next waitlisted applicant becomes APPROVED decision + offer + held seat; status back to ELIGIBLE; letter; notification. Transactional and safe against two simultaneous promotions.
   - finalizeEnrollment for approveEnrollment: evaluate the ENROLLMENT gate (GateError), confirm the seat, generate the student number (generateStudentNumber; fall back to the legacy NB-YYYY-n format only when no published format exists), after the StudentsUser row is created create the student_admission_records row, set registry.user_id, assign the cohort (programme_cohorts matching program, curriculum version of the offering, entry semester; leave null with an audit entry if none exists), set enrollment.cohort_id and student_number, activate scholarship awards for the student (set student_user_id), issue ADMISSION_CONFIRMATION (and VISA_SUPPORT for international applicants).
   - maintenance: expire ISSUED offers past expires_at (then onOfferClosed); expireOverdueConditions and, for RESULT_PENDING and EQUIVALENCE_CERTIFICATE conditions, open a FAILED_CONDITIONS withdrawal request for staff to approve; refreshChallans (overdue and late fees); expire credits past expires_at; promote waitlists wherever seats are free. Return a summary with counts. Add an optional scheduler guarded by an env flag (ADMISSION_MAINTENANCE_INTERVAL_MINUTES, off by default).
3. Notification events for: offer issued/expired, waitlisted/promoted, condition added/overdue, assessment issued, payment verified/rejected, scholarship approved, refund approved/paid, withdrawal decision, student number issued.

STEP 2: patch the existing controllers (keep behaviour identical when strict_admission_controls is false)
- admissionController.ts
  - draftSchema and manualSchema: add applicantType, admissionCategory, entryType, entrySemesterNumber, preferenceRank; manual only: intakeChannel, paperFormNumber (unique, 409 on duplicate), receivedAt; academics: resultStatus (DECLARED, AWAITED) and expectedResultDate. Persist them on create and on update while the application is a draft.
  - validate: the admission category exists for the offering (a quota code or OPEN_MERIT) and the quota allows the applicant type; LATERAL or semester > 1 entries have an active pathway into the programme at that semester (programme_pathways); applicant type INTERNATIONAL requires the international details before submit.
  - processing fee voucher: amount = offering.international_application_fee for INTERNATIONAL applicants when set, otherwise offering.application_fee; currency = offering.application_fee_currency; store it on the voucher.
  - on submit (online and manual): detectDuplicates and syncConditions (strict offerings only).
  - international details endpoints (admin and applicant versions) with validation: ISO country codes, passport expiry after issue, visa dates, statuses; saving must call autoResolveFromInternational.
  - original-document verification: endpoint that sets verification_mode ORIGINAL_SIGHTED and hard_copy_received_at/location; when every document is sighted, mark the DOCUMENT_ORIGINALS condition verified.
- directAdmissionController.ts
  - decideDirectAdmission: block approval when open duplicate flags exist (strict). Waitlisting is a separate action endpoint (see contract) that sets the application status WAITLISTED, adds the waitlist entry (rank by merit: the best percentage from loadContext), issues a WAITLIST letter.
  - issueDirectAdmissionOffer: expiresAt optional; call beforeOfferIssue inside the transaction; return the conditions that were created.
  - respondToOffer: call onOfferAccepted or onOfferClosed.
  - withdrawOffer: call onOfferClosed.
  - approveEnrollment: replace the NB- student number with finalizeEnrollment; return studentNumber and the admission record.
  - rejectEnrollment and adminApplicationAction REJECT/INELIGIBLE: release the seat and promote the waitlist.
  - createEnrollmentRequest: also evaluate the ENROLLMENT gate so the applicant sees blockers early, but keep the final check at approval.

STEP 3: controllers and routes. Implement exactly this contract (paths relative to /api; JSON; the usual envelope; admin routes need SUPER_ADMIN/ADMIN, applicant routes use the existing applicant auth). Use zod with .strict() on every body. Validate every id param. Lists accept filters and limit/offset.

Configuration (admin)
- GET, PATCH /admin/admissions/settings
- GET, POST /admin/fee-heads; PATCH /admin/fee-heads/:id
- GET, POST /admin/exchange-rates (unique per currency and date; PKR is implicit)
- GET, POST /admin/fee-structures; GET, PATCH /admin/fee-structures/:id (draft only); POST /admin/fee-structures/:id/items; PATCH, DELETE /admin/fee-structure-items/:id; POST /admin/fee-structures/:id/publish (no overlapping published structure for the same programme, fee group, session; requires at least one tuition item); POST /:id/archive; POST /:id/clone
- GET, POST /admin/installment-plans; PATCH /admin/installment-plans/:id (percentages must total 100, schedule length equals installments)
- GET, POST /admin/fee-sponsors; PATCH /admin/fee-sponsors/:id
- GET, POST /admin/scholarship-schemes; GET, PATCH /admin/scholarship-schemes/:id; PUT /admin/scholarship-schemes/:id/merit-bands; POST /:id/activate, /:id/suspend, /:id/close
- GET, POST /admin/refund-policies; PATCH /:id; POST /:id/publish (no overlapping published policy for the same award levels; schedule sorted and ending in a catch-all)
- GET, POST /admin/student-id-formats; PATCH /:id; POST /:id/publish; POST /admin/student-id-formats/preview (template, program, session, applicant type, sequence returns a sample number; reject invalid templates with validateTemplate messages)
- GET, PUT /admin/admissions/offerings/:offeringId/quotas (sum of reserved seats must not exceed available seats); GET /admin/admissions/offerings/:offeringId/seats (seatAvailability)

Applications (admin)
- PATCH /admin/admissions/applications/:id/classification (applicantType, admissionCategory, entryType, entrySemesterNumber; allowed before an offer exists)
- GET, PUT /admin/admissions/applications/:id/international
- GET /admin/admissions/applications/:id/conditions; POST (manual condition); POST /…/conditions/sync; PATCH /admin/admissions/conditions/:id (actions SUBMIT, VERIFY, WAIVE with reason, FAIL with reason, EXTEND with a later deadline and reason)
- GET /admin/admissions/duplicate-flags?status=; POST /admin/admissions/duplicate-flags/:id/resolve (CLEARED or CONFIRMED_DUPLICATE with notes); POST /admin/admissions/applications/:id/detect-duplicates
- GET /admin/admissions/applications/:id/gate?stage=OFFER|ENROLLMENT (blockers, payment status, strict flag)
- POST /admin/admissions/documents/:documentId/originals-sighted
- GET, POST /admin/admissions/inquiries; PATCH /…/:id; POST /…/:id/convert (creates a manual application prefilled from the inquiry and links it)
- POST /admin/admissions/applications/:id/waitlist; GET /admin/admissions/offerings/:offeringId/waitlist; POST /admin/admissions/waitlist/:entryId/promote; DELETE /admin/admissions/waitlist/:entryId; GET /admin/admissions/applications/:id/seat

Fees and payments (admin)
- POST /admin/admissions/applications/:id/assessments (optional heads, installment plan); POST /admin/admissions/assessments/:id/issue; POST /admin/admissions/applications/:id/reassess
- GET /admin/admissions/applications/:id/fees (assessments with lines, challans with lines and payments, credits, enrollment payment status)
- POST /admin/admissions/challans/:id/payments (counter cash, bank deposit, transfer, cheque, pay order, demand draft, wire, sponsor); POST /admin/admissions/fee-payments/:id/review (VERIFY, REJECT, BOUNCE, REVERSE); POST /admin/admissions/challans/:id/extend; POST /admin/admissions/credits/:creditId/apply
- GET /admin/admissions/payments?status=&method=&from=&to= (verification queue); GET /admin/admissions/challans?status=&dueBefore=
- GET, POST /admin/admissions/applications/:id/adjustments; POST /admin/admissions/adjustments/:id/decision (APPROVE, REJECT, CANCEL)
- Receipt: GET /admin/admissions/fee-payments/:id/receipt (printable HTML snapshot)

Scholarships (admin)
- GET /admin/admissions/applications/:id/scholarships (eligible schemes with reasons, applications, awards); POST (apply on behalf)
- GET /admin/admissions/scholarship-applications?status=&schemeId= (review queue); POST /admin/admissions/scholarship-applications/:id/review (REQUEST_DOCUMENTS, UNDER_REVIEW, RECOMMEND, APPROVE, REJECT, WITHDRAW)
- POST /admin/admissions/scholarship-applications/auto-evaluate/:applicationId (merit band schemes)
- POST /admin/admissions/scholarship-awards/:id/respond (accept or decline on behalf, offline); POST /admin/admissions/scholarship-awards/:id/status (SUSPENDED, REVOKED, ACTIVE, COMPLETED, EXPIRED)

Transfer, withdrawal, refund, deferral
- GET, POST /admin/admissions/applications/:id/credit-transfer; POST /admin/admissions/credit-transfer/:id/decision
- POST /admin/admissions/applications/:id/withdrawals; GET /admin/admissions/withdrawals?status=; POST /admin/admissions/withdrawals/:id/decision
- GET /admin/admissions/applications/:id/refund-preview?reason=&effectiveDate= (no writes)
- GET /admin/admissions/refunds?status=; POST /admin/admissions/refunds/:id/review (APPROVE, REJECT, PAY)
- POST /admin/admissions/applications/:id/deferrals; GET /admin/admissions/deferrals?status=; POST /…/:id/decision; POST /…/:id/complete

Letters and records
- GET, POST /admin/admissions/applications/:id/letters; GET /admin/admissions/letters/:id; POST /…/:id/revoke
- GET /admin/admissions/student-records?programId=&sessionId=&cohortId=&status=; GET /…/:id
- GET /admin/admissions/student-ids?status=; POST /admin/admissions/student-ids/:id/void (reason)
- POST /admin/admissions/maintenance/run
- Reports: GET /admin/admissions/reports/funnel, /seats, /collections, /scholarships, /international, /conditions, /refunds (each accepts sessionId, programId, from, to; return rows plus totals)

Applicant (student portal, existing applicant auth, only the applicant's own data)
- GET, PUT /student/applications/:id/international
- GET /student/applications/:id/conditions
- GET /student/applications/:id/fees; POST /student/challans/:id/payments (BANK_DEPOSIT, BANK_TRANSFER, WIRE_TRANSFER with reference; always PENDING_VERIFICATION)
- GET /student/applications/:id/scholarships/eligible; POST /student/applications/:id/scholarships; GET /student/applications/:id/scholarships; POST /student/scholarship-awards/:id/respond
- POST /student/applications/:id/withdrawal-request; GET /student/applications/:id/refunds
- GET /student/applications/:id/letters; GET /student/letters/:id
- The existing applicant application detail response must also include: applicant type, category, conditions summary, waitlist position, seat status, fee summary.

Cross-cutting rules for every endpoint
- Check state before acting; return 409 with a clear message for illegal transitions. Wrap multi-table changes in one transaction and write an audit entry (audit() from services/admission/auditLog.ts).
- Maker-checker and authority as in the design document; return 403 with the reason.
- Never trust amounts from the client for challans: amounts come from the assessment.
- Never expose another applicant's data; never return internal notes to applicants.
- Mask CNIC and passport numbers in list responses; show full values only in detail responses for admins.

STEP 4: tests (required)
- Keep tests/admission-engines.test.ts green. Add unit tests for any pure function you add.
- Add tests/admission-e2e.py (same style as tests/academic-e2e.py) that runs against a fresh database and a running server and covers at least: (1) online domestic flow to student ID; (2) offline walk-in flow with counter cash payment and originals sighted; (3) international flow with conditions (equivalence, visa, undertaking) and the passport rule; (4) awaited result, then final result failing the minimum percentage; (5) quota seats, seat exhaustion, waitlist ranking and automatic promotion after a decline and after expiry; (6) one acceptance per applicant; (7) scholarship: eligibility reasons, merit band, stacking and exclusivity, authority limit, maker-checker, reassessment with a partly paid challan creating a credit; (8) manual adjustment, processing-fee waiver; (9) installments, extension, overdue, late fee, late-fee waiver; (10) overpayment credit and credit application; (11) multi-currency payment; (12) withdrawal and refund at several days, university-error refund, deferral and completion; (13) credit transfer and lateral entry through a pathway; (14) duplicate flags blocking an offer until cleared; (15) 20 concurrent enrollment approvals producing 20 distinct student numbers; (16) legacy offerings with strict_admission_controls false behaving exactly as before.
- Re-run tests/academic-e2e.py to prove the academic module still passes (257 checks).

STEP 5: documentation and report
- Update docs/ADMISSION_STATUS_AND_DESIGN.md (status section) and write docs/ADMISSION_API.md with every endpoint, request body, response, error codes and an example.
- Final report: files created and changed, endpoints implemented against the contract (and any you could not), bugs found in the pre-written services and how you fixed them, test results with counts, assumptions you made, and what is still open. Do not hide failures.

DEFINITION OF DONE
tsc clean; migrations apply on a fresh database and on one with legacy data; all unit tests and both e2e suites pass; every endpoint in the contract exists or is listed as not done with a reason; the legacy admission flow is unchanged for offerings with strict_admission_controls = false.
