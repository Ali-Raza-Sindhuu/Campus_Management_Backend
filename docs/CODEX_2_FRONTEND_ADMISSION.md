TASK: WIRE AND ADJUST THE FRONTEND TO THE COMPLETED ADMISSION BACKEND

Run this in the frontend repo (React, TypeScript, Redux Toolkit, Tailwind) AFTER the backend task in CODEX_1_BACKEND_ADMISSION.md is finished. The backend is the source of truth: read docs/ADMISSION_API.md and src/routes/admissionManagementRoutes.ts (plus the existing admission routes) in the backend repo and use exactly those URLs, request bodies and enumerations. Do not invent endpoints. If an endpoint you need is missing or behaves differently from the document, list it in the final report and keep that screen behind a feature flag instead of faking data.

RULES (unchanged from earlier work)
- Use the existing stack, components and styling. No new UI or styling library.
- Preserve the public website, the Dashboard, the Academic module and every working Admission screen. Adjust existing Admission screens to the new backend fields rather than duplicating them.
- All HTTP goes through the centralized API layer with typed modules. Mocks stay isolated and are never used for these screens.
- No fake data, no fake payments, no simulated card gateway. The backend has no online payment gateway: applicants pay by bank deposit, bank or wire transfer and submit the reference; staff verify it. Do not show a pay-by-card option.
- Every list, form and action needs loading, empty, validation-error, conflict and permission-error states. Show backend messages next to the field or action that caused them.

BACKEND CONTRACT FACTS
- Base path /api, cookie auth (send credentials). Envelope { success, message, data, errors }. 400 = invalid input or business rule, 403 = authority or maker-checker, 404 = missing, 409 = illegal state or conflict (show the message; for gate failures the response carries a blockers array: list each blocker).
- Dates are YYYY-MM-DD. Money is a number in the record's currency (PKR or USD); always display the currency code with an amount and format with two decimals. Never compute fees, installments, refunds, scholarship amounts or credit totals in the browser: display what the backend returns. Use the preview endpoints (refund preview, student ID preview, gate) instead of re-implementing rules.
- Offerings have a strict_admission_controls flag. When it is false the new gates (seats, conditions, fee gate, duplicates) do not apply; show a clear badge on the offering and application so staff know which mode applies.
- Maker-checker: approvals fail with 403 when the approver is the same person or lacks authority. Show the reason and which role is needed.

ENUMERATIONS (use exactly these values)
applicantType: DOMESTIC, OVERSEAS_PAKISTANI, INTERNATIONAL. entryType: FRESH, LATERAL, TRANSFER. intakeChannel: ONLINE, WALK_IN, POST_MAIL, EDUCATION_FAIR, PARTNER_AGENT, EMBASSY, OTHER. Document verificationMode: ONLINE_UPLOAD, ORIGINAL_SIGHTED, ATTESTED_COPY. Academic result: DECLARED, AWAITED.
Condition type: RESULT_PENDING, EQUIVALENCE_CERTIFICATE, ENGLISH_PROFICIENCY, VISA, HEC_NOC, EMBASSY_NOC, MEDICAL_CLEARANCE, GUARDIAN_UNDERTAKING, SIGNED_UNDERTAKING, DOCUMENT_ORIGINALS, OTHER; requiredBefore: OFFER, ENROLLMENT, CLASSES_START; status: PENDING, SUBMITTED, VERIFIED, WAIVED, FAILED, EXPIRED.
International: visaStatus NOT_REQUIRED, NOT_STARTED, APPLIED, ISSUED, REFUSED, EXPIRED; hec/embassy NOC NOT_REQUIRED, PENDING, SUBMITTED, ISSUED, REJECTED; equivalenceStatus NOT_REQUIRED, PENDING, SUBMITTED, VERIFIED, REJECTED; equivalenceBody NONE, IBCC, HEC; englishTestType NONE, IELTS, TOEFL, DET, PTE, SAT_EBRW, MOI_LETTER, EXEMPT; fundingSource SELF, FAMILY, GOVERNMENT_SCHOLARSHIP, EMBASSY, EMPLOYER, OTHER; medicalClearanceStatus NOT_REQUIRED, PENDING, SUBMITTED, VERIFIED.
Seat allocation: HELD, CONFIRMED, RELEASED. Waitlist: ACTIVE, PROMOTED, EXPIRED, REMOVED.
Fee: head category ADMISSION, REGISTRATION, TUITION, SECURITY, LIBRARY, LAB, EXAM, TRANSPORT, HOSTEL, UTILITIES, INSURANCE, TAX, OTHER; refundClass NON_REFUNDABLE, REFUNDABLE_ON_CLEARANCE, SCHEDULE, PRO_RATA, FULL_BEFORE_CLASSES; feeGroup DOMESTIC, OVERSEAS_PAKISTANI, INTERNATIONAL; item basis FIXED, PER_CREDIT_HOUR, PERCENT_OF_TUITION; appliesTo ADMISSION_STAGE, FIRST_SEMESTER, EVERY_SEMESTER, SUMMER_SEMESTER, ONE_TIME; structure status DRAFT, PUBLISHED, ARCHIVED; enrollmentPaymentRule NONE, FIRST_CHALLAN, PERCENT_OF_NET; assessment status DRAFT, ISSUED, SUPERSEDED, CANCELLED; challan type ENROLLMENT, INSTALLMENT, ADJUSTMENT, LATE_FEE, OTHER; challan status UNPAID, PENDING_VERIFICATION, PARTIALLY_PAID, PAID, OVERDUE, CANCELLED, WAIVED, REFUNDED; payment method BANK_DEPOSIT, BANK_TRANSFER, WIRE_TRANSFER, CASH_COUNTER, CHEQUE, PAY_ORDER, DEMAND_DRAFT, SPONSOR_PAYMENT (ONLINE_GATEWAY and CREDIT_ADJUSTMENT are not user selectable); payment status PENDING_VERIFICATION, VERIFIED, REJECTED, BOUNCED, REVERSED; credit status AVAILABLE, APPLIED, EXPIRED, CANCELLED.
Adjustment type DISCOUNT, WAIVER, SURCHARGE, LATE_FEE_WAIVER, PROCESSING_FEE_WAIVER, CORRECTION, CREDIT_TRANSFER_REBATE (SCHOLARSHIP is created by awards); status REQUESTED, APPROVED, REJECTED, APPLIED, REVERSED, CANCELLED.
Scholarship: category MERIT, NEED_BASED, ORPHAN, HAFIZ_QURAN, KINSHIP, EMPLOYEE_WARD, ARMED_FORCES_WARD, SPORTS, DISABLED, GENDER_TARGETED, EXTERNAL, INTERNATIONAL, OTHER; fundingSource UNIVERSITY, HEC, GOVERNMENT, DONOR, SPONSOR; benefitType PERCENT, FIXED_AMOUNT, FULL; durationType ONE_TIME, FIRST_SEMESTER, STANDARD_DURATION, ACADEMIC_YEAR_RENEWABLE; seatScope NONE, PER_PROGRAMME, PER_SESSION, PER_PROGRAMME_SESSION; scheme status DRAFT, ACTIVE, SUSPENDED, CLOSED; application status APPLIED, UNDER_REVIEW, DOCUMENTS_REQUIRED, RECOMMENDED, APPROVED, REJECTED, WITHDRAWN, CANCELLED, WAITLISTED; review actions REQUEST_DOCUMENTS, UNDER_REVIEW, RECOMMEND, APPROVE, REJECT, WITHDRAW; award status PENDING_ACCEPTANCE, ACTIVE, SUSPENDED, REVOKED, EXPIRED, COMPLETED, DECLINED.
Withdrawal reason VOLUNTARY, FAILED_CONDITIONS, VISA_REFUSED, UNIVERSITY_ERROR, DISCIPLINARY, NON_PAYMENT, DEATH_OR_ILLNESS, DUPLICATE, OTHER; withdrawal status REQUESTED, APPROVED, REJECTED, COMPLETED; refund status CALCULATED, PENDING_APPROVAL, APPROVED, REJECTED, PAID, CANCELLED; payout BANK_TRANSFER, CHEQUE, CASH, CREDIT_TO_DEFERRAL; deferral status REQUESTED, APPROVED, REJECTED, CANCELLED, COMPLETED.
Letter type OFFER, CONDITIONAL_OFFER, ADMISSION_CONFIRMATION, VISA_SUPPORT, SCHOLARSHIP_AWARD, FEE_ASSESSMENT, WAITLIST, REJECTION, WITHDRAWAL_ACKNOWLEDGEMENT. Student ID sequence scope GLOBAL, YEAR, SESSION, PROGRAM_SESSION, PROGRAM_YEAR.

SIDEBAR (Administrator Panel)
Keep Dashboard and Academic as they are. Expand the Admission group into these sub-items (collapsible, remembers state, active child highlighted, mobile drawer friendly, each guarded by the existing admin guard). Route prefix /admin/admission:
1. Overview (reports summary and attention counts: open duplicate flags, overdue conditions, payments awaiting verification, pending scholarship reviews, pending withdrawals and refunds)
2. Sessions & offerings (existing; add seats/quotas, fee structure link, curriculum version, offer validity, waitlist options, international fee, strict controls)
3. Inquiries (walk-in and phone leads)
4. Applications (existing list and detail, extended; see below)
5. Walk-in / offline intake (counter workflow)
6. Review queues: Duplicates, Conditions, Documents
7. Offers & waitlist
8. Enrollments & student IDs (existing enrollments, student number registry, student admission records)
9. Fees: Fee heads, Fee structures, Installment plans, Exchange rates, Sponsors
10. Payments & challans (verification queue, counter receipts, overdue)
11. Scholarships: Schemes, Applications queue, Awards
12. Adjustments & waivers
13. Withdrawals, refunds & deferrals
14. Letters
15. Reports
16. Settings: admission settings, refund policies, student ID formats

APPLICATION DETAIL (extend the existing page with tabs, do not replace it)
Overview (status, applicant type, category, entry type, channel, paper form number, strict-mode badge, gate panel from GET .../gate for OFFER and ENROLLMENT listing blockers), Documents (existing, plus verification mode, expiry, hard copy location, "originals sighted" action), International (form and status panel with passport validity warning), Conditions (list with deadline, required-before, status; actions submit, verify, waive with reason, fail with reason, extend deadline), Duplicates (flags with resolve action), Fees (assessment version history, lines with gross, adjustment, net, challans and payments, credits, enrollment payment status; actions: build assessment, issue, reassess, record payment, extend due date, apply credit), Scholarships (eligible schemes with reasons, applications, awards, apply on behalf), Adjustments (request, approve/reject), Seat & waitlist, Credit transfer, Letters (issue, view, print), Withdrawal/deferral, History (existing status history plus audit).

WALK-IN / OFFLINE INTAKE
A staff wizard that creates a manual application in one flow: applicant type and category, profile, guardian, academic records (with AWAITED result option), international fields when applicable, intake channel, paper form number, received date, document checklist with "original sighted / attested copy / scan uploaded", processing fee at the counter (cash receipt printed or bank slip entered), then optional scholarship request. It must survive an applicant who has no e-mail: the existing manual activation flow is reused for the account; show its limits clearly.

APPLICANT PORTAL (public applicant side)
Application form gains: applicant type, admission category (only categories the offering allows), entry type and semester when lateral, awaited-result flag with expected result date, international section (passport, visa status, equivalence, English test or exemption, funding, medical, sponsor). Application status page shows: conditions with deadlines, waitlist position, offer with expiry countdown, assessment and challans with due dates and payment status, bank instructions (existing) and a form to submit a deposit or transfer reference per challan, credit balance, scholarship browsing and application, award acceptance, letters (view and print), withdrawal request, refund status. International applicants also see their visa/NOC/equivalence checklist.

SHARED COMPONENTS
StatusBadge, MoneyAmount (currency aware), GateBlockers, ConditionList, FeeLinesTable, ChallanCard, PaymentForm (fields change by method: cheque, pay order and draft need the instrument number; bank and wire need a reference; sponsor payment needs a sponsor), ScholarshipEligibilityList, SeatMeter, RefundPreviewPanel, LetterViewer (render the stored HTML safely, with print CSS; sanitise it), ConfirmDialog, EmptyState.

BEHAVIOUR DETAILS
- Fee structure editor: items grouped by when they apply; publish validates server side; show the first-semester credit hours source (override or curriculum). Fee head list shows the refund class. Exchange rates form warns that USD payments need a rate.
- Scholarship scheme editor: eligibility rules (minimum percentage, maximum monthly family income, required documents, age limit, genders, position holder), merit bands table, stacking (stackable flag, exclusivity group, combined cap), approval tiers, duration, continuation criteria, seat scope and number. Review screen shows recommended vs requested percent, the authority required, and the maker-checker rule.
- Refunds: always call the refund preview before a withdrawal decision and show per-head paid, percent, refund, retained, credit and basis. Approval and payout are separate actions.
- Student ID: preview a format with a sample, show the issued number on the enrollment result, and never allow editing a number; voiding needs a reason.
- Reports: tables with filters and CSV export of what the backend returns (no client-side re-calculation).
- Printing: receipts, challans, letters and the fee assessment use print stylesheets.
- Accessibility and responsiveness for every new screen: labels, keyboard use, focus, mobile layout.

ORDER OF WORK (commit or report after each; typecheck, lint and build must pass at each step)
1. API layer and TypeScript types for every endpoint in the backend document, the Admission sidebar structure, empty route shells.
2. Settings and configuration screens: settings, fee heads, exchange rates, sponsors, installment plans, fee structures, scholarship schemes, refund policies, student ID formats, quotas.
3. Extend the existing application form (online) and the manual application (offline wizard) with the new fields; applicant type, category, results awaited, international section.
4. Application detail tabs: conditions, duplicates, international, seat and waitlist, gate panel.
5. Fees and payments: assessment, challans, counter and bank payments, verification queue, credits, extensions, adjustments, receipts.
6. Scholarships: eligibility, apply, review queue, awards, acceptance.
7. Offers and waitlist, enrollments and student IDs, student records, letters.
8. Withdrawals, refunds, deferrals, credit transfer.
9. Applicant portal screens.
10. Reports and overview, accessibility and responsive pass, cleanup, final report.

TESTING
Run the backend locally on a fresh database with migrations applied, and create a second admin user so maker-checker flows can be tried. Exercise every screen against the real API: online domestic, walk-in, international with conditions, awaited result, quota full with waitlist, scholarship approval needing a super administrator, installments, overpayment credit, withdrawal with refund, deferral. Add component tests where the repo already has a test setup (MoneyAmount, PaymentForm field rules, gate blockers, condition actions, status badges). Run typecheck, lint and build.

FINAL REPORT
Routes added, sidebar structure, endpoints used per screen, files created and changed, backend gaps or mismatches (exact route and field names), limitations, and a manual test checklist. Do not claim a screen works unless you ran it against the backend.
