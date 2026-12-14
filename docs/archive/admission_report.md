# Admissions Module Audit Report

Audit date: 2026-12-05

Scope: read-only static audit. No database, migration, test fixture, or application code was changed. This report is based on source files present in `Campus_Management_Backend`.

## 1. Overview

### Purpose

The admissions module owns the applicant lifecycle from public intake through application review, tests, interviews, merit runs, offers, fee confirmation, waitlist movement, and enrollment into the student/SIS domain. It also contains lead, grievance, reporting, dashboard, letter, and document-scrutiny workflows.

### Folder map

| Folder | Responsibility |
|---|---|
| `src/modules/admissions/applications/` | Cycles, offerings, applicants, applications, rules, eligibility, merit, tests, interviews, offers, waitlist, letters, payments, enrollment, reports, dashboard, applicant API and grievance services/routes/models |
| `src/modules/admissions/catalog/` | Public/admin admission advertisements and walk-in centers |
| `src/modules/admissions/fees/` | Admission fine policies, fines and applicant statements |
| `src/modules/admissions/refunds/` | Refund policy calculation and refund request flow |
| `src/modules/admissions/scholarships/` | Scholarship evaluation and award application service |
| `src/modules/admissions/student-identity/` | Student-number template validation/rendering and sequence generation |
| `src/modules/admissions/student-records/` | Admission-related SIS models/routes, academic hand-over and activation summary |
| `src/modules/admissions/notifications/` | Admission email outbox and application notification enqueue |
| `src/modules/admissions/admin/` | Legacy admissions dashboard/admin controller routes |
| `src/modules/admissions/tests/` | Applicant/auth/policy and route-boundary tests |

### Public API mount

Evidence: `src/modules/admissions/index.ts:1-62`.

The module exports an Express router and mounts student-SIS, setup, rules, application/document/lead/test/interviews/merit/offers/waitlist/payment/enrollment/grievance/report/dashboard, workflow/config/fine/legacy and catalog route groups. Applicant auth/application/experience routes are separately mounted from `src/app.ts:90-92` at `/api/v1`. The module also exports workflow models, admission-management models, activation summary, email delivery, queue and offer service functions.

### Dependencies

| Dependency | Evidence and use |
|---|---|
| Academic | `src/modules/admissions/student-records/services/academicHandoverService.ts:5-69`; batch/section assignment and `src/modules/admissions/applications/services/admissionEnrollmentService.ts:150-304`; academic cohort/section, curriculum and registration hand-over |
| Finance | `src/modules/admissions/applications/services/admissionEnrollmentFeeService.ts:1-118`; `src/modules/admissions/applications/services/admissionPaymentService.ts:1-430`; fee assessments, challans, payments and finance ledger |
| SIS/SIS models | `src/modules/admissions/applications/services/admissionEnrollmentService.ts:150-304`; `src/models/studentSIS.ts`; student user/profile/guardian/records |
| Scholarships | `src/modules/admissions/scholarships/services/scholarshipService.ts`; awards and Finance credits |
| Refunds | `src/modules/admissions/refunds/services/refundService.ts` and `refundEngine.ts`; refund policy and maker-checker processing |
| Notifications | `src/modules/admissions/notifications/services/admissionEmailService.ts` and `admissionNotifications.ts`; outbox and in-app notifications |
| Audit | `src/services/admission/auditLog.ts`; admission mutations write audit events |
| Permissions | `src/middlewares/hrPermissions.ts`, `src/services/hr/permissionService.ts`; granular admission permission checks |
| Documents | `src/models/index.ts:258-259`; `ApplicationDocument` storage and scrutiny metadata |

### Admission migrations

Admission-related migrations registered in `src/db/migrate.ts`:

| Numbers | Name(s) |
|---|---|
| 004 | `admission-schema` |
| 007 | `admission-requirements-and-payment-review` |
| 008 | `manual-admissions` |
| 011 | `admission-accounts` |
| 012 | `admission-application-ownership` |
| 025 | `program-admission-pathway` |
| 026 | `admission-selection-and-enrollment` |
| 027 | `direct-admission-only` |
| 028 | `direct-admission-lifecycle` |
| 029 | `admission-notifications` |
| 030 | `enrollment-rejection` |
| 032 | `manual-applicant-activation` |
| 035 | `offerings-cohorts-pathways` |
| 037 | `admission-applicant-intake` |
| 038 | `admission-seats-waitlist` |
| 039 | `admission-fees-core` |
| 040 | `admission-scholarships` |
| 041 | `admission-refunds-deferrals-transfers-letters` |
| 042 | `student-id-and-admission-records` |
| 043 | `admission-reference-data` |
| 044 | `student-course-registration-and-progression` |
| 045 | `admission-policy-alignment` |
| 046 | `admission-fine-ledger` |
| 047 | `admission-email-outbox` |
| 049 | `admission-academic-handover` |
| 118 | `admission-scholarship-types` |
| 200 | `student-finance-core` |
| 324 | `admission-program-advertisements` |
| 350 | `admission-setup-cycles-seats-quotas` |
| 351 | `admission-eligibility-and-merit-formulas` |
| 352 | `admission-applicants-and-applications` |
| 353 | `admission-document-scrutiny` |
| 354 | `admission-leads` |
| 355 | `admission-test-sessions-allocation` |
| 356 | `admission-test-marks-verification` |
| 357 | `admission-interviews` |
| 358 | `admission-merit-runs` |
| 359 | `admission-offers` |
| 360 | `admission-seat-ledger-waitlist-letters` |
| 361 | `admission-payment-purpose-reconciliation` |
| 362 | `admission-enrollment-fee-entitlements` |
| 363 | `admission-enrollment-provisioning` |
| 364 | `admission-grievances` |
| 365 | `admission-reports-dashboard` |
| 366 | `applicant-auth` |
| 367 | `applicant-application-workflow` |

Also admission-touched shared migrations: 141 `student-sis-relational-foundation`, 142 `student-id-roll-number-formats`, 200 `student-finance-core`, 220 `course-registration-and-attendance`, 320-323 examination/transcript/graduation, and 334/337/339-345 academic batch/curriculum/section/registration migrations. Static audit could not determine applied/pending state; no database was queried.

Admission-related files outside `src/modules/admissions/`:

- `src/models/index.ts`: core `AdmissionAccount`, `AdmissionSession`, `ProgramAdmissionSession`, `AdmissionApplication`, voucher, status and associations.
- `src/models/studentSIS.ts`: student profiles, records, activation and registration models used by enrollment.
- `src/services/admission/auditLog.ts`: admission audit writer.
- `src/middlewares/auth.ts` and `src/middlewares/hrPermissions.ts`: authentication and permissions.
- `src/modules/finance/` and `src/modules/examination/` links are used through finance/academic/examination services.
- `src/db/migrations/004` through `367` and other shared migrations listed above.

## 2. Feature audit

### a. Admission configuration

**Status: IMPLEMENTED**

Cycles/intakes, program offerings, quota seats, eligibility rule sets/versions, fee structures/installment plans and advertisements are backed by dedicated models, services and routes. Cycle status transitions, cloning, quota types, seat summaries and readiness checks are implemented.

Evidence: `admissionSetupRoutes.ts:184-429` and `admissionSetupService.ts:createCycle/updateCycle/transitionCycle/cloneCycle/listCycles/cycleReadiness`; `admissionRulesRoutes.ts:116-251` and `admissionEligibilityService.ts`, `admissionMeritFormulaService.ts`; `admissionConfigRoutes.ts:44-85`; `admissionAdvertisementRoutes.ts:6-15` and `admissionAdvertisementService.ts`.

### b. Public application flow

**Status: PARTIAL**

Applicant registration, OTP, login, profile, draft application, form sections, education records, preferences, document upload, submission and correction scope are implemented. Public open cycles and public lead/inquiry endpoints exist. Status tracking and duplicate detection are implemented. Gaps include absent scanner/provider integration and migrations 366/367 application state unknown in static audit.

Evidence: `applicantAuthRoutes.ts:90-229`, `applicantAuthService.ts:create/register/OTP/login/lockout/profile functions`; `applicantApplicationRoutes.ts:85-247`, `applicantApplicationService.ts`; `applicantExperienceRoutes.ts:107-378`; `admissionLeadService.ts:createOrDedupeLead`; `duplicateService.ts` and `admissionApplicationRoutes.ts:duplicate-candidates/merge`.

### c. Application processing

**Status: IMPLEMENTED**

The module has stage transitions, gates, deterministic merit formula/run services, offers, conditions, letter issuance, accept/decline, seat counters, waitlist rank and promotion, and final application stage updates. Published merit and offer guards are transaction-oriented.

Evidence: `admissionApplicationRoutes.ts:transitionRoute` and `admissionApplicationService.ts:transitionApplication/bulkTransition`; `gateService.ts:evaluateApplicationGate`; `admissionMeritListService.ts`; `admissionOfferService.ts:generate/preview/accept/decline/confirm/extend/withdraw/resend`; `admissionWaitlistService.ts:promoteFromWaitlist/runWaitlistPromotion/reconcile`; `admissionDocumentScrutinyService.ts`.

### d. Direct admission and special cases

**Status: IMPLEMENTED**

Direct/manual admission, domestic/overseas/international applicant types, transfer/lateral entry fields, quota claims and international detail/condition workflows are present. Foreign applicant routes save international/visa/equivalence data.

Evidence: `admissionRoutes.ts:12-60`, `directAdmissionController.ts:decideDirectAdmission/issueDirectAdmissionOffer/createManualApplicantActivation`; `admissionManagementRoutes.ts:international routes and conditions`; `src/models/index.ts:254-255` (`applicantType`, `entryType`, `admissionCategory`); `admissionConfigRoutes.ts` offering quota replacement.

### e. Fees

**Status: IMPLEMENTED**

Application and seat-confirmation challans, enrollment fee assessments, late fee, fine policies, payment verification, reconciliation, refund and Finance ledger posting services exist.

Evidence: `admissionPaymentService.ts:generateAdmissionChallan/listAdmissionPayments/markAdmissionChallanPaid/reconcileAdmissionBankRows/handleAdmissionGatewayWebhook`; `admissionEnrollmentFeeService.ts`; `admissionFineRoutes.ts` and `feeEngine.ts/lateFeeService.ts`; Finance `feeService.ts` and ledger/payment services; `admissionManagement.ts` `FeeChallan/FeePayment/ApplicantFeeCredit`.

There is no online applicant gateway session implementation found. Static evidence: `admissionPaymentService.ts` handles signed webhooks and challans, but no applicant online-session creator was found; “not found - please verify”.

### f. Scholarships and refunds

**Status: IMPLEMENTED**

Scholarship schemes, merit bands, applications, awards, entitlements and refund policy calculation/request/processing are implemented. Existing Finance refund flows are reused.

Evidence: `admissionConfigRoutes.ts:scheme/refund/sponsor routes`; `scholarshipService.ts:eligibleSchemes/applyForScholarship/reviewScholarship/respondToAward/changeAwardStatus/reassessApplication`; `admissionEnrollmentFeeService.ts:syncAdmissionScholarshipEntitlements`; `refundEngine.ts` and `refundService.ts:createRefundRequest/previewRefund/decide/process`.

### g. Student activation

**Status: PARTIAL**

Enrollment creates or reuses student identity, assigns batch/section and copies profile/guardian/document references. Student ID format and sequence services exist. Academic hand-over finds batch/section and creates cohort history. Activation is issued through university email/outbox. The final verification of transaction success and live database migration state was not possible statically.

Evidence: `admissionEnrollmentService.ts:enrollApplicant/undoEnrollment/enrollmentBlockers`; `academicHandoverService.ts:assignAcademicGrouping`; `studentIdService.ts`, `studentIdTemplate.ts`, `admissionEnrollmentService.ts` university email/activation token; `src/models/studentSIS.ts`.

No silent batch/section creation was found: missing batch/section blockers are returned. Academic registration itself is not created during enrollment; only batch/section is assigned. “not found - please verify” whether course registrations are expected here.

### h. Notifications and email

**Status: IMPLEMENTED**

Notifications and admission email queue/outbox with status and retry fields are implemented. A delivery function exists for pending records; SMTP provider delivery is not found.

Evidence: `admissionNotifications.ts:notifyApplication`; `admissionEmailService.ts:queueAdmissionEmail/deliverPendingAdmissionEmails`; `src/db/migrations/047-admission-email-outbox.ts`; `admissionWorkflow.ts:AdmissionEmailOutbox/Notification`.

“not found - please verify” a recurring scheduler or outbox worker invocation for `deliverPendingAdmissionEmails`.

### i. Admin tooling

**Status: IMPLEMENTED**

Dashboards, sidebar badges, report definitions/export, bulk verification/rejection, lists, scrutiny, waitlist and audit trail are implemented. Permission-aware report/dashboard/badge routes exist.

Evidence: `admissionDashboardRoutes.ts`, `admissionDashboardService.ts`, `admissionReportRoutes.ts`, `admissionReportService.ts`, `admissionApplicationRoutes.ts:bulk*`, `admissionDocumentRoutes.ts`, `admissionAuditLog.ts`/`auditLog.ts`.

## 3. Cross-cutting checks

### Validation

**Verdict: PARTIAL**

Most modern admissions routes use Zod or route-specific validators. Legacy controllers and some config routes use manual or broad schemas. `admissionConfigRoutes.ts` has Zod schemas, but `admissionRoutes.ts` legacy controller routes have little route-level Zod in the route file.

Evidence: Zod appears in `admissionApplicationRoutes.ts`, `admissionSetupRoutes.ts`, `admissionRulesRoutes.ts`, `admissionTestRoutes.ts`, `admissionOfferRoutes.ts`, `applicantAuthRoutes.ts`, `applicantApplicationRoutes.ts`, `applicantExperienceRoutes.ts`; legacy controller handlers validate in `src/modules/admissions/applications/controllers/admissionController.ts` and `directAdmissionController.ts`. Error formats are mostly `{ success, message, data?, errors }`, but applicant route mappers and legacy routes add `code` inconsistently; 400/422 and 404/409 semantics differ by route family.

### Authorization

**Verdict: PARTIAL**

Modern admin admissions routes use `requireAuth` plus `requirePermission`; applicant routes use `requireApplicantAuth`; public routes are intentionally public. `admissionDashboardRoutes.ts` has `requireAuth` but sidebar-badges relies on permission-derived query data and no explicit `requirePermission`, as designed by the route task. Legacy routes contain unguarded paths.

Evidence: `admissionSetupRoutes.ts`, `admissionApplicationRoutes.ts`, `admissionOfferRoutes.ts`, `admissionWaitlistRoutes.ts`; `admissionConfigRoutes.ts:router.use` and `admissionRoutes.ts`.

Potentially unguarded routes:

| Route(s) | Evidence |
|---|---|
| `/admission/options` | `admissionRoutes.ts:12`; no auth middleware |
| `/admission/activate-manual-applicant` | `admissionRoutes.ts:13`; no auth middleware. Controller activation uses token details; static audit recommends owner verification. |
| `/admission/bank-instructions` | `admissionRoutes.ts:14`; no auth middleware. Public-looking bank instructions may be intentionally public. |
| `/public/admission-advertisements*`, `/public/walk-in-centers`, `/admission/inquiries`, `/public/scholarships`, `/applicant/inquiries`, `/applicant/public/results` | Public routes intentionally have no applicant auth. |
| `/student/portal-notifications*` | `admissionRoutes.ts:38-40`; requireAuth + STUDENT role |
| `admissionConfigRoutes.ts` | Guard middleware only applies listed `/admin/admissions/settings`, `/admin/admissions/offerings`, `/admin/...` prefix paths. Routes under `/admin/admission-advertisements` are guarded in their own router with `...admin`. |
| `/payments/admissions/webhook` | `admissionPaymentRoutes.ts:179`; intentionally public with signature verification in service. |

Static route review cannot prove every controller internals' ownership check. Evidence for applicant ownership: `applicantApplicationService.ts:requireOwned*` and `applicantExperienceService.ts:requireOwnedApplication/requireOwnedOffer/getApplicantGrievance`.

### Transactions and concurrency

**Verdict: PARTIAL**

Transactions and row locks are used extensively for enrollment, merit, offer, waitlist, challan, payment and document mutations. Offer and payment acceptance use row locks. Sequence counters use `nextValue`.

Evidence: `admissionOfferService.ts:acceptAdmissionOffer/declineAdmissionOffer` locks the offer; `admissionWaitlistService.ts` locks waitlist/counters; `admissionPaymentService.ts:generateAdmissionChallan` uses `nextValue` and locked existing challan; `admissionEnrollmentService.ts:enrollApplicant` uses one Sequelize transaction; `admissionApplicationService.ts:bulkTransition/mutate`.

No optimistic `version` field was found on all admission resources. `admissionApplicationDraftVersion` is applicant autosave's explicit conflict token. Direct test grid uses `gridVersion`. No race tests for merit/offer/payment/challan are present in admissions tests.

### Data integrity

**Verdict: PARTIAL**

Core unique constraints exist for application numbers, account/session/program application, admission account email/phone, challan numbers, test candidates/roll numbers and offer/letter identifiers. Foreign keys are declared in migrations and many models.

Evidence: `src/models/index.ts:254-255` and indexes; `350-admission-setup-cycles-seats-quotas.ts`; `355-admission-test-sessions-allocation.ts`; `358-admission-merit-runs.ts`; `359-admission-offers.ts`; `360-admission-seat-ledger-waitlist-letters.ts`.

Potential status mismatch:

- `AdmissionApplication.applicationStatus` is a Sequelize `STRING(40)` in `src/models/index.ts:254-255`, while code uses both string values and transition target enums. Static values include `DRAFT`, `SUBMITTED`, `UNDER_SCRUTINY`, `NEEDS_CORRECTION`, `RESUBMITTED`, `VERIFIED`, `REJECTED`, `WITHDRAWN`, `ENROLLED`; no central enum was found. 
- `AdmissionOffer.status` is a `STRING(32)` in `admissionWorkflow.ts` but offer service, route schema and migration use `ISSUED/ACCEPTED_PENDING_FEE/CONFIRMED/ACCEPTED/DECLINED/EXPIRED/WITHDRAWN`; no mismatch found, but lack of one enum is drift risk.
- Curriculum states are outside this module. Admission hand-over gates search published/active curriculum values; static evidence in `admissionEnrollmentService.ts:previewEnrollmentAllocation/finalizeEnrollment` and `academicHandoverService.ts`.

### Money handling

**Verdict: PARTIAL**

Money fields use decimal/CHAR(3) and many services round to 2 decimals. Refund, fine, installment and exchange calculations exist. Negative fee validation is mostly schema-guarded. Potential gap: no centralized money class or currency conversion at every path; static audit could not prove all arithmetic is decimal-safe.

Evidence: `admissionPaymentService.ts:round2/applicationFeePricing/purposeAmount`; `admissionConfigRoutes.ts:structure/plan/refund schemas`; `admissionManagement.ts:FeeChallan/FeePayment`, DECIMAL fields in migrations; `refundEngine.ts`, `feeEngine.ts`.

No negative overpayment rule was found in the applicant route itself. Finance `recordPayment` must be checked for centralized overpayment safeguards; not found - please verify.

### Sensitive data

**Verdict: PARTIAL**

Sensitive applicant view uses an explicit permission and masking helper. Applicant route projections remove internal grievance comments and offer/timeline internals. Upload routes restrict MIME and size. Storage path download guards against traversal and signed URLs expire.

Evidence: `admissionApplicationRoutes.ts:sensitive view`, `admissionApplicationService.ts:maskApplicant`; `applicantExperienceService.ts:applicantSafeGrievance/applicantSafeTimeline`; `applicantApplicationRoutes.ts:multer`, `admissionDocumentRoutes.ts:signed download`; `admissionDocumentScrutinyService.ts:validateAdmissionDocumentUpload`.

National ID/CNIC is copied into applicant profile/SIS profile; response exposure in broad legacy `getApplicant/getApplicationDetail` requires static verification. No secrets or real personal data are copied in this report.

### Duplicate or dead code

**Verdict: AT FAULT**

There are V1/V2 patterns outside route names and legacy duplicate admission routes coexist with modern applicant/admission routes. Several legacy `admissionController.ts` and `admissionRoutes.ts` workflows overlap with applicant-specific ADM-7 services.

Evidence: `/student/applications` legacy routes in `admissionRoutes.ts:16-61` coexist with `/api/v1/applicant/applications` in `applicantApplicationRoutes.ts`; legacy direct enrollment/offer routes in `admissionRoutes.ts` coexist with modern offer/enrollment services. `admissionSetupRoutes.ts:190` maps `/offerings/:offeringId/quotas` GET/PUT to `retiredQuotaResponse`, so those endpoints are intentionally disabled and duplicated by the PUT in `admissionConfigRoutes.ts:85`.

No evidence was found for unused exports beyond static search; “not found - please verify”.

### Tests

**Verdict: PARTIAL**

Admission tests cover only applicant auth boundary/policy, application policy, experience policy/routes and one admission-config auth boundary.

Existing test files:

- `src/modules/admissions/tests/admissionConfigAuthBoundary.test.ts`
- `src/modules/admissions/tests/applicantApplicationPolicy.test.ts`
- `src/modules/admissions/tests/applicantAuthBoundary.test.ts`
- `src/modules/admissions/tests/applicantAuthPolicy.test.ts`
- `src/modules/admissions/tests/applicantExperiencePolicy.test.ts`
- `src/modules/admissions/tests/applicantExperienceRoutes.test.ts`

No focused admissions tests were found for:

- seat overflow and offer parallel generation
- merit determinism/tie-break/quota/round behavior
- accept versus expiry race
- waitlist promotion concurrency
- ledger/counter reconciliation
- challan duplicate webhook/late payment/reconciliation
- refund policy arithmetic
- bulk enrollment rollback/parallel/double-click
- enrollment undo
- grievance follow-up actions
- report SQL totals/export
- dashboard badge no-cycle/data/permission behavior
- migration/database integration

Existing test names are listed in the raw appendix.

### Migrations

**Verdict: PARTIAL**

Admission migrations 350-367 are registered in `src/db/migrate.ts` and listed in `migrationStatus.ts`, but static audit did not verify database application state. Several 350-367 migrations have `down` functions; others are forward-only or explicitly retain applied data.

Evidence: `350-admission-setup-cycles-seats-quotas.ts:down` forward-only; `351-367` mostly have down functions or comments; `359-admission-offers.ts:down` forward-only; `360/362/363/365` forward-only comments; `366-applicant-auth.ts:367` down functions.

Migrations 366/367 were identified in prior handoff context as pending, but this report marks application state as not found/please verify because no database status command was run.

## 4. Endpoint inventory

Below is the complete route inventory for admission route files. “Inline” means the route handler is an inline async function or controller helper rather than a named service in the route file. Request schema is `Yes` if Zod/manual body/query validation is evident at the route or service boundary.

### Applicant auth

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| POST | `/api/v1/applicant/register` | `registerApplicant` | applicant realm/rate limit | Yes | Email/phone/password/consent; enumeration-safe response |
| POST | `/api/v1/applicant/otp/verify` | `verifyApplicantOtp` | applicant auth/rate limit | Yes | 6-digit OTP |
| POST | `/api/v1/applicant/otp/resend` | `requestApplicantOtp` | applicant auth/rate limit | Yes | |
| POST | `/api/v1/applicant/login` | `authenticateApplicant/createApplicantSession` | applicant auth/rate limit | Yes | Sets applicant cookie |
| POST | `/api/v1/applicant/refresh` | `refreshApplicantSession` | applicant auth/rate limit | No body | Rotates session |
| POST | `/api/v1/applicant/logout` | `removeApplicantSession` | applicant auth/rate limit | No body | Clears cookie |
| POST | `/api/v1/applicant/forgot-password` | `requestApplicantOtp` | applicant auth/rate limit | Yes | Enumeration-safe |
| POST | `/api/v1/applicant/reset-password` | `resetApplicantPassword` | applicant auth/rate limit | Yes | OTP and new password |
| POST | `/api/v1/applicant/change-password` | `changeApplicantPassword` | `requireApplicantAuth` | Yes | Revokes other sessions |
| GET | `/api/v1/applicant/profile` | `applicantAuthProfile` | `requireApplicantAuth` | No | |
| PATCH | `/api/v1/applicant/profile` | `updateApplicantProfile` | `requireApplicantAuth` | Yes | |
| POST | `/api/v1/applicant/delete-account-request` | `requestApplicantDeletion` | `requireApplicantAuth` | No body | |

Evidence: `applicantAuthRoutes.ts:90-229`.

### Applicant application and experience

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/api/v1/applicant/cycles` | `listOpenApplicantCycles` | Public | No params | No applicant auth |
| GET | `/api/v1/applicant/cycles/:cycleId/form-definition` | `applicantFormDefinition` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications` | `listApplicantApplications` | `requireApplicantAuth` | No | |
| POST | `/api/v1/applicant/applications` | `createApplicantDraft` | `requireApplicantAuth` | Yes | |
| GET | `/api/v1/applicant/applications/:applicationId` | `getApplicantApplication` | `requireApplicantAuth` | Yes ID | |
| PATCH | `/api/v1/applicant/applications/:applicationId/sections/:section` | `saveApplicantDraftSection` | `requireApplicantAuth` | Yes | Version conflict |
| PUT | `/api/v1/applicant/applications/:applicationId/preferences` | `saveApplicantPreferences` | `requireApplicantAuth` | Yes | |
| POST | `/api/v1/applicant/applications/:applicationId/education-records` | `mutateApplicantEducation` | `requireApplicantAuth` | Yes | |
| PATCH | `/api/v1/applicant/applications/:applicationId/education-records/:recordId` | `mutateApplicantEducation` | `requireApplicantAuth` | Yes | |
| DELETE | `/api/v1/applicant/applications/:applicationId/education-records/:recordId` | `mutateApplicantEducation` | `requireApplicantAuth` | Yes | |
| POST | `/api/v1/applicant/applications/:applicationId/documents` | `uploadApplicantDocument` | `requireApplicantAuth` + multer | Yes | MIME/size |
| POST | `/api/v1/applicant/applications/:applicationId/submit` | `submitApplicantApplication` | `requireApplicantAuth` | Yes | |
| POST | `/api/v1/applicant/applications/:applicationId/withdraw` | `withdrawApplicantApplication` | `requireApplicantAuth` | Yes ID | |
| POST | `/api/v1/applicant/inquiries` | `submitPublicApplicantInquiry` | Public/rate limit/honeypot | Yes | |
| POST | `/api/v1/applicant/public/results` | `publicPublishedResults` | Public/rate limit | Yes | Application number + DOB |
| GET | `/api/v1/applicant/applications/:applicationId/payments` | `listApplicantPayments` | `requireApplicantAuth` | Yes ID | |
| POST | `/api/v1/applicant/applications/:applicationId/payments` | `createApplicantPayment` | `requireApplicantAuth` | Yes | |
| POST | `/api/v1/applicant/applications/:applicationId/enrollment-invoice/preview` | `previewApplicantEnrollmentInvoice` | `requireApplicantAuth` | Yes | |
| GET | `/api/v1/applicant/payments/:paymentId` | `getApplicantPayment` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/challans/:challanId/pdf` | `downloadApplicantChallan` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/payments/:paymentId/receipt.pdf` | `downloadApplicantReceipt` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/tracking` | `applicantTracking` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/roll-slips` | `applicantRollSlips` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/roll-slips/:candidateId.pdf` | `applicantRollSlipPdf` | `requireApplicantAuth` | Yes IDs | |
| GET | `/api/v1/applicant/applications/:applicationId/results` | `applicantTestResults` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/merit` | `applicantMeritPosition` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/offers` | `listApplicantOffers` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/offers/:offerId` | `getApplicantOffer` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/offers/:offerId/letter.pdf` | `applicantOfferLetter` | `requireApplicantAuth` | Yes ID | |
| POST | `/api/v1/applicant/offers/:offerId/accept` | `applicantAcceptOffer` | `requireApplicantAuth` | Yes ID | |
| POST | `/api/v1/applicant/offers/:offerId/confirm-seat-fee` | `applicantConfirmSeatFee` | `requireApplicantAuth` | Yes ID | |
| POST | `/api/v1/applicant/offers/:offerId/decline` | `applicantDeclineOffer` | `requireApplicantAuth` | Yes | |
| GET | `/api/v1/applicant/applications/:applicationId/enrollment` | `applicantEnrollmentStatus` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/applications/:applicationId/grievances` | `listApplicantGrievances` | `requireApplicantAuth` | Yes | Pagination |
| POST | `/api/v1/applicant/applications/:applicationId/grievances` | `createApplicantGrievance` | `requireApplicantAuth` | Yes | |
| GET | `/api/v1/applicant/grievances/:grievanceId` | `getApplicantGrievance` | `requireApplicantAuth` | Yes ID | |
| GET | `/api/v1/applicant/notification-preferences` | `applicantNotificationPreferences` | `requireApplicantAuth` | No | |
| PATCH | `/api/v1/applicant/notification-preferences` | `updateApplicantNotificationPreferences` | `requireApplicantAuth` | Yes | |

Evidence: `applicantApplicationRoutes.ts:85-247`, `applicantExperienceRoutes.ts:107-378`.

### Admission setup, quotas and cycles

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/admin/admissions/lookups` | `cycleLookupData` | `admission.cycle.view` | Yes query IDs | |
| GET/PUT | `/admin/admissions/offerings/:offeringId/quotas` | `retiredQuotaResponse` | No explicit in setup route | No | AT FAULT: retired endpoints return disabled response; use config routes |
| GET | `/admin/admissions/cycles/lookups` | `cycleLookupData` | `admission.cycle.view` | No | |
| GET | `/admin/admissions/cycles` | `listCycles` | `admission.cycle.view` | Yes query | |
| POST | `/admin/admissions/cycles` | `createCycle` | `admission.cycle.create` | Yes Zod | |
| GET | `/admin/admissions/cycles/:id/seat-summary` | `cycleSeatSummary` | `admission.cycle.view` | Yes ID | |
| GET | `/admin/admissions/cycles/:id/readiness` | `cycleReadiness` | `admission.cycle.view` | Yes ID | |
| GET | `/admin/admissions/cycles/:id` | `getCycle` | `admission.cycle.view` | Yes ID | |
| PATCH | `/admin/admissions/cycles/:id` | `updateCycle` | `admission.cycle.update` | Yes Zod | |
| DELETE | `/admin/admissions/cycles/:id` | `deleteCycle` | `admission.cycle.delete` | Yes ID | |
| POST | `/admin/admissions/cycles/:id/open` | `transitionCycle OPEN` | `admission.cycle.open` | Yes empty | |
| POST | `/admin/admissions/cycles/:id/close` | `transitionCycle CLOSED` | `admission.cycle.close` | Yes empty | |
| POST | `/admin/admissions/cycles/:id/transition` | `transitionCycle` | `admission.cycle.transition` | Yes Zod | |
| POST | `/admin/admissions/cycles/:id/clone` | `cloneCycle` | `admission.cycle.clone` | Yes Zod | |
| GET/POST/PATCH/DELETE | `/admin/admissions/quota-types[/ :id]` | `list/get/create/update/deleteQuotaType` | corresponding `admission.quota.*` | Yes | |
| GET | `/admin/admissions/program-seats` | `listProgramSeats` | `admission.program_seat.view` | Yes query | |
| GET | `/admin/admissions/cycles/:cycleId/program-seats` | `listProgramSeats` | `admission.program_seat.view` | Yes | |
| GET | `/admin/admissions/program-seats/:id` | `getProgramSeat` | `admission.program_seat.view` | Yes ID | |
| POST/PUT | `/admin/admissions/cycles/:cycleId/program-seats/:programId` | `saveSeatsRequest` | create/update seat permission | Yes Zod | |
| DELETE | `/admin/admissions/program-seats/:id` | `deleteProgramSeats` | `admission.program_seat.delete` | Yes ID | |

Evidence: `admissionSetupRoutes.ts:184-429`.

### Eligibility and merit formulas

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET/POST | `/admin/admissions/cycles/:cycleId/programs/:programId/eligibility/rule-sets` | list/create | view/create | Yes | |
| GET/PATCH/DELETE | `/admin/admissions/eligibility/rule-sets/:id` | get/update/delete | view/update/delete | Yes | |
| PUT | `/admin/admissions/eligibility/rule-sets/:id/rules` | `replaceEligibilityRules` | update | Yes | |
| POST | `/admin/admissions/eligibility/rule-sets/:id/versions` | `createEligibilityRuleSetVersion` | version | Yes empty | |
| POST | `/admin/admissions/eligibility/rule-sets/:id/dry-run` | `dryRunEligibility` | evaluate | Yes | |
| POST | `/admin/admissions/applications/:id/eligibility/evaluate` | `evaluateApplicationEligibility` | evaluate | Yes | |
| GET | `/admin/admissions/applications/:id/eligibility` | `latestApplicationEligibility` | view | Yes ID | |
| POST | `/admin/admissions/merit-formulas/validate` | `validateMeritFormula` | validate | Yes | |
| GET/POST | `/admin/admissions/merit-formulas` | list/create | view/create | Yes | |
| GET | `/admin/admissions/merit-formulas/:id/lock-state` | `getMeritFormula` | view | Yes ID | |
| GET/PATCH/DELETE | `/admin/admissions/merit-formulas/:id` | get/update/delete | view/update/delete | Yes | |
| POST | `/admin/admissions/merit-formulas/:id/preview` | `previewMeritFormula` | preview | Yes | |

Evidence: `admissionRulesRoutes.ts:116-251`.

### Applicants, applications, documents and leads

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/admin/admissions/applicants` | `listApplicants` | view | Yes query | masked |
| GET | `/admin/admissions/applicants/:id` | `getApplicant` | view | Yes ID | masked |
| GET | `/admin/admissions/applicants/:id/sensitive` | `getApplicant/maskApplicant` | view_sensitive | Yes ID | audited |
| PATCH | `/admin/admissions/applicants/:id` | `updateApplicant` | update | Yes | |
| GET | `/admin/admissions/applicants/:id/duplicate-candidates` | `duplicateCandidates` | view | Yes ID | |
| POST | `/admin/admissions/applicants/:id/merge` | `mergeApplicants` | update | Yes | |
| GET | `/admin/admissions/applications` | `listApplications` | application.view | Yes query | |
| GET | `/admin/admissions/applications/export` | `exportApplications` | application.export | Yes query | CSV |
| GET/PATCH | `/admin/admissions/applications/:id` | get/update | view/update | Yes | |
| PUT | `/admin/admissions/applications/:id/preferences` | `replacePreferences` | update | Yes | |
| GET | `/admin/admissions/applications/:id/timeline` | `applicationTimeline` | view | Yes ID | |
| POST | `/admin/admissions/applications/:id/{submit,under-scrutiny,correction-required,resubmit,verified,rejected,withdrawn,reopen}` | `transitionApplication/createCorrectionRequest` | corresponding application permissions | Yes | Exact action paths in route file |
| POST | `/admin/admissions/applications/bulk/verify` | `bulkTransition` | verify | Yes | |
| POST | `/admin/admissions/applications/bulk/reject` | `bulkTransition` | reject | Yes | |
| GET | `/admin/admissions/documents/scrutiny` | `scrutinyQueue` | document.view | Yes query | |
| POST | `/admin/admissions/applications/:id/documents/reupload` | `reuploadDocument` | document.review | Yes multipart | |
| GET | `/admin/admissions/documents/:documentId/versions` | `documentVersions` | document.view | Yes ID | |
| POST | `/admin/admissions/documents/assign` | `assignDocuments` | scrutiny.assign | Yes | |
| POST | `/admin/admissions/documents/:documentId/{accept,reject,request-resubmission}` | `reviewDocumentAction` | document.review | Yes | |
| POST | `/admin/admissions/documents/bulk-accept` | `bulkAccept` | document.review | Yes | |
| POST | `/admin/admissions/documents/:documentId/signed-download` | `createSignedDownload` | document.view | Yes ID | |
| GET | `/admin/admissions/documents/:documentId/download` | `verifySignedDownload/sendFile` | document.view | Yes query signature | signed/expiry/traversal guard |
| GET | `/admin/admissions/leads` | `listLeads` | lead.view | Yes query | |
| GET | `/admin/admissions/leads/summary` | `leadSummary` | lead.view | Yes query | |
| GET | `/admin/admissions/leads/export` | `exportLeads` | lead.export | Yes query | CSV |
| GET/POST/PATCH | `/admin/admissions/leads[/ :id]` | get/create/update | view/create/update | Yes | |
| POST | `/admin/admissions/leads/:id/activities` | `addLeadActivity` | lead.activity | Yes | |
| POST | `/admin/admissions/leads/:id/status` | `changeLeadStatus` | lead.update | Yes | |
| POST | `/admin/admissions/leads/assign` | `assignLeads` | lead.assign | Yes | |
| POST | `/admin/admissions/leads/:id/assign` | `assignLeads` | lead.assign | Yes | |
| POST | `/admin/admissions/leads/:id/convert` | `convertLead` | lead.convert | Yes | |

Evidence: `admissionApplicationRoutes.ts:68-223`, `admissionDocumentRoutes.ts:55-170`, `admissionLeadRoutes.ts:75-187`.

### Tests, marks and interviews

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET/POST | `/admin/admissions/tests` | inline SQL/`commitAllocation` | test.view/create | Yes | |
| GET/PATCH/DELETE | `/admin/admissions/tests/:id` | inline SQL | test.view/update/delete | Yes | |
| GET/POST | `/admin/admissions/test-sessions` | inline SQL | test.view/create | Yes | |
| PATCH/DELETE | `/admin/admissions/test-sessions/:sessionId` | inline SQL | test.update/delete | Yes | |
| POST/DELETE | `/admin/admissions/test-sessions/:sessionId/venue-rooms[/ :venueRoomId]` | inline SQL | test.update | Yes | capacity validation |
| GET | `/admin/admissions/test-sessions/:sessionId/venue-rooms/summary` | inline SQL | test.view | Yes ID | |
| GET/POST | `/admin/admissions/test-sessions/:sessionId/allocation/{preview,commit}` | `previewAllocation/commitAllocation` | test_allocation.* | Yes ID | |
| POST | `/admin/admissions/test-candidates/:candidateId/move` | `moveCandidate` | test_allocation.move | Yes | |
| GET | `/admin/admissions/test-sessions/:sessionId/candidates` | inline SQL | test_allocation.view | Yes ID/query | |
| GET | `/admin/admissions/test-candidates/:candidateId/slip` | inline SQL | roll_slip.view | Yes ID | |
| GET | `/admin/admissions/test-candidates/:candidateId/slip/pdf` | PDFDocument inline | roll_slip.view | Yes ID | |
| POST | `/admin/admissions/test-candidates/:candidateId/slip/generate` | inline SQL | roll_slip.generate | Yes ID | |
| POST | `/admin/admissions/test-candidates/:candidateId/slip/reissue` | inline SQL | roll_slip.reissue | Yes ID | |
| POST | `/admin/admissions/test-sessions/:sessionId/publish-slips` | inline SQL | roll_slip.publish | Yes ID | |
| GET | `/admin/admissions/test-sessions/:sessionId/marks-grid` | `marksGrid` | test_marks.view | Yes ID | |
| POST | `/admin/admissions/test-sessions/:sessionId/marks/{entry1,entry2}` | `saveMarkEntry` | test_marks.entry | Yes | grid version |
| GET | `/admin/admissions/test-sessions/:sessionId/marks/mismatches` | `mismatches` | test_marks.verify | Yes ID | |
| POST | `/admin/admissions/test-sessions/:sessionId/marks/mismatches/:rollNumber/resolve` | `resolveMismatch` | test_marks.verify | Yes | |
| POST | `/admin/admissions/test-sessions/:sessionId/marks/{verify,lock,import}` | `verifySession/lockSession/importMarks` | corresponding marks permissions | Yes | |
| POST | `/admin/admissions/test-sessions/:sessionId/marks/amendments` | `requestAmendment` | test_marks.amend | Yes | |
| POST | `/admin/admissions/test-mark-amendments/:amendmentId/approve` | `approveAmendment` | test_marks.amend_approve | Yes ID | |
| POST | `/admin/admissions/tests/:testId/results/publish` | `publishTest` | test_marks.publish | Yes | |
| GET | `/admin/admissions/test-sessions/:sessionId/marks/statistics` | `testStatistics` | test_marks.view | Yes ID | |
| POST | `/admin/admissions/interviews/shortlist/{preview,commit}` | interview service | interview.view/create | Yes | |
| GET/POST | `/admin/admissions/interviews/rounds[/ :roundId/{slots/generate,schedule,lock,amendments}]` | interview service | view/create/update/lock | Yes | |
| POST | `/admin/admissions/interviews/slots/:slotId/{reschedule,cancel,absence,scores}` | interview service | update/score | Yes | |
| POST | `/admin/admissions/interviews/amendments/:amendmentId/approve` | interview service | update | Yes | |

Evidence: `admissionTestRoutes.ts:31-376`, `admissionTestMarksRoutes.ts:34-130`, `admissionInterviewRoutes.ts:31-191`.

### Merit, offers, waitlist and letters

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| POST/GET | `/admin/admissions/merit-runs` | create/list | generate/view | Yes | |
| GET | `/admin/admissions/merit-runs/:runId` | get run | view | Yes ID | |
| GET | `/admin/admissions/merit-runs/:runId/entries` | entries/filter | view | Yes query | |
| POST | `/admin/admissions/merit-runs/:runId/regenerate` | regenerate | generate | Yes | |
| GET | `/admin/admissions/merit-runs/:runId/compare/:otherRunId` | compare | view | Yes IDs | |
| POST | `/admin/admissions/merit-runs/:runId/{approve,publish,supersede}` | approve/publish/supersede | approve/publish | Yes | |
| GET | `/admin/admissions/merit-runs/:runId/cutoffs` | cutoff summary | view | Yes ID | |
| GET | `/admin/admissions/merit-runs/:runId/export` | CSV export | view | Yes | |
| GET | `/admin/admissions/applications/:applicationId/merit-position` | position | view | Yes ID | |
| GET/POST | `/admin/admissions/offers[/summary,/expiring-soon,/preview,/generate,/expire]` | offer service | view/generate | Yes | |
| GET | `/admin/admissions/offers/:offerId[/letter]` | get/render letter | view | Yes | |
| POST | `/admin/admissions/offers/:offerId/{extend,withdraw,resend}` | offer service | extend/withdraw/generate | Yes | |
| GET | `/admin/admissions/applications/:applicationId/letters` | `AdmissionLetter.findAll` | letter.view | Yes ID | |
| POST | `/admin/admissions/applications/:applicationId/letters` | `issueLetter` | letter.generate | Yes | |
| GET | `/admin/admissions/waitlist` | `listAdmissionWaitlist` | waitlist.view | Yes query | |
| GET | `/admin/admissions/offerings/:offeringId/waitlist` | `listAdmissionWaitlist` | waitlist.view | Yes | |
| POST | `/admin/admissions/waitlist/:entryId/promote` | `promoteWaitlistEntry` | waitlist.promote | Yes reason | |
| POST | `/admin/admissions/waitlist/:entryId/skip` | `skipWaitlistEntry` | waitlist.skip | Yes reason | |
| POST | `/admin/admissions/waitlist/promotion-run` | `runWaitlistPromotion` | waitlist.promote | Yes | |
| GET | `/admin/admissions/seat-ledger[/reconcile]` | list/reconcile | seat_ledger.view | Yes query | |
| GET/POST | `/admin/admissions/letters[/rejections/generate/:letterId/pdf/:letterId/revoke]` | list/generate/render/get/revoke | letter.* | Yes | exact variants |

Evidence: `admissionMeritListRoutes.ts:101-195`, `admissionOfferRoutes.ts:62-163`, `admissionWaitlistRoutes.ts:48-213`.

### Payments, enrollment fees and enrollment

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/admin/admissions/payments` | `listAdmissionPayments` | payment.view | Yes query | |
| GET | `/admin/admissions/payments/:paymentId` | `getAdmissionPayment` | payment.view | Yes ID | |
| POST | `/admin/admissions/applications/:applicationId/challans` | `generateAdmissionChallan` | challan.generate | Yes | idempotent |
| POST | `/admin/admissions/challans/:challanId/cancel` | `cancelAdmissionChallan` | challan.cancel | Yes reason | |
| GET | `/admin/admissions/challans/:challanId/pdf` | `renderAdmissionChallanPdf` | challan.download | Yes ID | |
| POST | `/admin/admissions/challans/:challanId/mark-paid` | `markAdmissionChallanPaid` | payment.mark_paid | Yes note | |
| POST | `/admin/admissions/payments/reconcile` | `reconcileAdmissionBankRows` | payment.reconcile | Yes | |
| POST | `/admin/admissions/refunds` | `requestAdmissionRefund` | refund.request | Yes | |
| POST | `/admin/admissions/refunds/:refundId/decision` | refund decide service | refund.approve | Yes | |
| POST | `/admin/admissions/refunds/:refundId/process` | refund process service | refund.process | Yes | |
| POST | `/payments/admissions/webhook` | `handleAdmissionGatewayWebhook` | Public/signature | Yes | replay-safe intended |
| POST | `/admin/admissions/applications/:applicationId/enrollment-fee/preview` | `previewEnrollmentInvoice` | enrollment_fee.preview | Yes | |
| POST | `/admin/admissions/applications/:applicationId/enrollment-fee` | `createEnrollmentInvoice` | enrollment_fee.create | Yes | |
| GET | `/admin/admissions/applications/:applicationId/enrollment-fee/status` | `getAdmissionFeeStatus` | enrollment_fee.view | Yes ID | |
| POST | `/admin/admissions/applications/:applicationId/deferments` | `requestEnrollmentDeferment` | deferment.request | Yes | |
| POST | `/admin/admissions/deferments/:deferralId/decision` | `decideEnrollmentDeferment` | deferment.approve | Yes | |
| GET | `/admin/admissions/applications/:applicationId/scholarship-entitlements` | `getAdmissionFeeStatus` | enrollment_fee.view | Yes ID | |
| GET | `/admin/admissions/enrollment/list` | `listEnrollmentQueue` | enrollment.view | Yes query | |
| GET | `/admin/admissions/applications/:applicationId/enrollment-blockers` | `enrollmentBlockers` | enrollment.view | Yes ID | |
| POST | `/admin/admissions/applications/:applicationId/enrollment/preview` | `previewEnrollmentAllocation` | enrollment.view | Yes ID | |
| POST | `/admin/admissions/applications/:applicationId/enroll` | `enrollApplicant` | enrollment.enroll | Yes ID | |
| POST | `/admin/admissions/enrollments/bulk` | bulk enrollment | enrollment.enroll | Yes | per-item transaction |
| POST | `/admin/admissions/applications/:applicationId/enrollment/undo` | `undoEnrollment` | enrollment.undo | Yes reason | |

Evidence: `admissionPaymentRoutes.ts:56-199`, `admissionEnrollmentFeeRoutes.ts:43-115`, `admissionEnrollmentRoutes.ts:46-115`.

### Grievances, reports and dashboard

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/admin/admissions/grievances/summary` | `grievanceSummary` | grievance.view | No | |
| GET | `/admin/admissions/grievances` | `listGrievances` | grievance.view | Yes query | |
| POST | `/admin/admissions/grievances` | `createGrievance` | grievance.create | Yes | |
| GET | `/admin/admissions/grievances/:grievanceId` | `getGrievance` | grievance.view | Yes ID | |
| POST | `/admin/admissions/grievances/:grievanceId/assign` | `assignGrievance` | grievance.assign | Yes | |
| POST | `/admin/admissions/grievances/:grievanceId/comments` | `addGrievanceComment` | grievance.update | Yes | append-only |
| POST | `/admin/admissions/grievances/:grievanceId/status` | `changeGrievanceStatus` | grievance.decide | Yes | |
| POST | `/admin/admissions/grievances/:grievanceId/follow-up` | `triggerGrievanceFollowUp` | grievance.update | Yes | |
| GET | `/admin/admissions/reports/:name` | `runAdmissionReport` | report.view | Yes route/query | 13 report names |
| GET | `/admin/admissions/reports/:name/export` | `admissionReportCsv` | report.export | Yes route/query | CSV |
| GET | `/admin/admissions/dashboard` | `getAdmissionDashboard` | dashboard.view | Yes cycleId | |
| GET | `/admin/admissions/sidebar-badges` | inline SQL | permission-aware | No | no explicit route-level permission |

Evidence: `admissionGrievanceRoutes.ts:48-108`, `admissionReportRoutes.ts:48-83`, `admissionDashboardRoutes.ts:14-58`.

### Advertisements and configuration

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/public/admission-advertisements` | `publicAdvertisements` | Public | Yes query | |
| GET | `/public/admission-advertisements/:id` | `publicAdvertisementDetail` | Public | Yes ID | |
| GET | `/public/walk-in-centers` | `publicWalkIns` | Public | Yes query | |
| GET/POST/PATCH | `/admin/admission-advertisements[/ :id]` | admin/save/detail | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/walk-in-centers[/ :id]` | admin/save/detail | SUPER_ADMIN/ADMIN | Yes | |
| GET/PATCH | `/admin/admissions/settings` | inline settings | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/fee-heads[/ :id]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST | `/admin/exchange-rates[/ :id]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH/DELETE | `/admin/fee-structures[/ :id/items]` | inline | SUPER_ADMIN/ADMIN | Yes | publish/archive/clone |
| GET/POST/PATCH | `/admin/fee-structure-items/:id` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/installment-plans[/ :id]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/fee-sponsors[/ :id]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/scholarship-schemes[/ :id]` | inline | SUPER_ADMIN/ADMIN | Yes | merit bands/activate/suspend/close |
| GET/POST/PATCH | `/admin/refund-policies[/ :id/publish]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/student-id-formats[/ :id/publish/preview]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/PUT | `/admin/admissions/offerings/:offeringId/quotas` | inline | SUPER_ADMIN/ADMIN | Yes PUT | duplicate quota config route |

Evidence: `admissionAdvertisementRoutes.ts:6-15`, `admissionConfigRoutes.ts:44-85`.

### Legacy and student admission routes

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/admission/options` | `applicationOptions` | Public-ish; no middleware | Manual | |
| POST | `/admission/activate-manual-applicant` | `activateManualApplicant` | No middleware | Manual | Verify security requirement |
| GET | `/admission/bank-instructions` | `getBankInstructions` | No middleware | No | Public bank instructions may be intentional |
| GET | `/student/admission/options` | `applicationOptions` | `requireAdmissionAuth` | Manual | |
| GET/POST | `/student/applications[/ :id]` | legacy admission controller | `requireAdmissionAuth` | Mixed/manual/Zod in controller | list/get/progress/documents/vouchers/payments |
| POST | `/student/applications/draft` | `saveDraft` | `requireAdmissionAuth` | Controller | |
| POST | `/student/applications/:id/documents` | `uploadDocument` | `requireAdmissionAuth` + multer | Mixed | |
| POST | `/student/applications/:id/submit` | `submitApplication` | `requireAdmissionAuth` | Manual | |
| POST | `/student/applications/:id/bank-payment-evidence` | `submitBankPaymentEvidence` | `requireAdmissionAuth` + multer | Manual | |
| POST | `/student/applications/:id/simulated-card-payment` | `simulateCardPayment` | `requireAdmissionAuth` | Manual | |
| GET/POST | `/student/offers[/ :offerId/respond]` | `listStudentOffers/respondToOffer` | `requireAdmissionAuth` | Manual | |
| POST | `/student/offers/:offerId/enrollment` | `createEnrollmentRequest` | `requireAdmissionAuth` | Manual | |
| GET | `/student/enrollment` | `getStudentEnrollment` | `requireAdmissionAuth` | No | |
| POST | `/student/enrollment/activate-account` | `activateStudentAccount` | `requireAdmissionAuth` | Manual | |
| GET/POST | `/student/notifications[/ :id/read,/read-all]` | notification controller | `requireAdmissionAuth` | Manual | |
| GET/POST | `/student/portal-notifications[/ :id/read,/read-all]` | notification controller | STUDENT role | Manual | |
| GET/PUT | `/admin/admissions/bank-instructions` | get/update | SUPER_ADMIN/ADMIN | Yes update body | |
| GET | `/admin/admissions/applications` | `adminApplications` | SUPER_ADMIN/ADMIN | Manual query | |
| GET | `/admin/admissions/offers` | `listAdminOffers` | SUPER_ADMIN/ADMIN | Manual | |
| POST | `/admin/admissions/applications/:id/decision` | `decideDirectAdmission` | SUPER_ADMIN/ADMIN | Controller | |
| POST | `/admin/admissions/applications/:id/offers` | `issueDirectAdmissionOffer` | SUPER_ADMIN/ADMIN | Controller | |
| POST | `/admin/admissions/applications/:id/activation-invitation` | `createManualApplicantActivation` | SUPER_ADMIN/ADMIN | Controller | |
| POST | `/admin/admissions/offers/:offerId/withdraw` | `withdrawOffer` | SUPER_ADMIN/ADMIN | Controller | |
| GET | `/admin/admissions/enrollments` | `listAdminEnrollments` | SUPER_ADMIN/ADMIN | Manual | |
| POST | `/admin/admissions/enrollments/:enrollmentId/{approve,reject}` | approve/reject | SUPER_ADMIN/ADMIN | Controller | |
| POST | `/admin/admissions/manual-applications[/ :id/submit]` | save/submit manual | SUPER_ADMIN/ADMIN | Controller | |
| POST | `/admin/admissions/manual-applications/:id/documents` | `uploadDocument` | SUPER_ADMIN/ADMIN + multer | Multipart | |
| POST | `/admin/admissions/manual-applications/:id/bank-payment-evidence` | `submitBankPaymentEvidence` | SUPER_ADMIN/ADMIN + multer | Manual | |
| GET | `/admin/admissions/applications/:id` | `getAdminApplication` | SUPER_ADMIN/ADMIN | Yes ID | |
| POST | `/admin/admissions/applications/:id/:action` | `adminApplicationAction` | SUPER_ADMIN/ADMIN | Controller | action is dynamic |
| GET | `/admin/admissions/documents/:documentId` | `getAdminDocument` | SUPER_ADMIN/ADMIN | Yes ID | |
| POST | `/admin/admissions/documents/:documentId/:action` | `reviewDocument` | SUPER_ADMIN/ADMIN | Controller | action is dynamic |
| POST | `/admin/admissions/payments/:paymentId/{verify,reject}` | verify/reject | SUPER_ADMIN/ADMIN | Controller | |

Evidence: `admissionRoutes.ts:12-60`.

### Legacy workflow, conditions, scholarships, refunds and fine routes

| Method | Path | Controller function | Permission | Request schema | Notes |
|---|---|---|---|---|---|
| GET | `/public/scholarships` | public route inline | Public | Yes query | published only |
| GET/POST/PATCH | `/admin/admissions/applications/:id/conditions[/sync]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| POST | `/admin/admissions/conditions/:id` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/admissions/applications/:id/international[/details]` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET/POST/PATCH | `/admin/admissions/applications/:id/duplicates` | inline | SUPER_ADMIN/ADMIN | Yes | |
| GET | `/admin/admissions/applications/:id/gate` | gate service | legacy admin roles | Yes ID | |
| POST | `/admin/admissions/applications/:id/detect-duplicates` | duplicate service | legacy admin roles | Yes ID | |
| GET/POST | `/admin/admissions/applications/:id/conditions[/sync]` | condition service | legacy admin roles | Yes | |
| GET | `/admin/admissions/offerings/:offeringId/seats` | seat service | legacy admin roles | Yes ID | |
| GET | `/admin/admissions/applications/:id/seat` | seat service | legacy admin roles | Yes ID | |
| GET | `/admin/admissions/applications/:id/refund-preview` | refund preview | legacy admin roles | Yes ID | |
| GET | `/student/applications/:id/conditions` | condition service | `requireAdmissionAuth` | Yes ID | |
| POST | `/student/applications/:id/withdrawal-request` | refund/withdrawal service | `requireAdmissionAuth` | Yes | |
| GET/PATCH | `/student/applications/:id/international` | save/get international | `requireAdmissionAuth` | Yes | |
| GET | `/admin/admissions/scholarship-dashboard` | inline | SUPER_ADMIN/ADMIN | No | |
| POST | `/admin/admissions/scholarship-applications/auto-evaluate/:applicationId` | scholarship service | SUPER_ADMIN/ADMIN | Yes | |
| GET | `/student/scholarships/available` | scholarship service | requireAuth | No | |
| POST | `/admin/admissions/refunds/:id/review` | refund decision | SUPER_ADMIN/ADMIN | Yes | |
| POST | `/admin/admissions/deferrals/:id/complete` | deferral service | SUPER_ADMIN/ADMIN | Yes | |
| GET | `/student/letters/:id` | letter record | `requireAdmissionAuth` | Yes ID | |
| POST | `/admin/admissions/maintenance/run` | waitlist/maintenance | SUPER_ADMIN/ADMIN | Yes empty | |
| GET/POST/PATCH | `/admin/admissions/fine-policies[/ :id]` | fine service inline | SUPER_ADMIN/ADMIN | Yes | |
| POST | `/admin/admissions/fines/run` | fine engine | SUPER_ADMIN/ADMIN | Yes | |
| GET | `/admin/admissions/fines/{overdue,ledger}` | fine service | SUPER_ADMIN/ADMIN | Yes query | |
| GET | `/admin/admissions/applications/:id/statement` | fine statement | SUPER_ADMIN/ADMIN | Yes ID | |
| GET | `/student/applications/:id/fines` | fine statement | `requireAdmissionAuth` | Yes ID | |

Evidence: `admissionWorkflowRoutes.ts:36-238`, `admissionManagementRoutes.ts:40-194`, `admissionFineRoutes.ts:23-86`.

### SIS and student-record route block

The route file `src/modules/admissions/student-records/routes/studentSISRoutes.ts` contains an additional 31 admission-related/student-SIS routes:

| Method | Exact paths |
|---|---|
| GET | `/admin/students`, `/admin/students/:studentId/summary`, `/admin/students/:studentId`, `/admin/students/:studentId/status-history`, `/admin/students/:studentId/guardians`, `/admin/students/:studentId/emergency-contacts`, `/admin/students/:studentId/documents`, `/admin/students/:studentId/cohort-history`, `/admin/students/:studentId/discipline-cases`, `/student/me`, `/student/me/documents`, `/student/me/documents/:documentId` |
| POST | `/admin/students/:studentId/profile`, `/admin/students/:studentId/guardians`, `/admin/students/:studentId/emergency-contacts`, `/admin/students/:studentId/documents`, `/admin/students/:studentId/cohort-assignment`, `/admin/students/:studentId/discipline-cases`, `/student/me/documents` |
| PATCH | `/admin/students/:studentId`, `/admin/students/:studentId/status`, `/admin/students/:studentId/emergency-contacts/:contactId`, `/admin/students/:studentId/documents/:documentId`, `/admin/students/:studentId/discipline-cases/:caseId`, `/student/me` |
| DELETE | `/admin/students/:studentId/profile`, `/admin/students/:studentId/guardians/:guardianId`, `/admin/students/:studentId/emergency-contacts/:contactId`, `/admin/students/:studentId/discipline-cases/:caseId` |

Permissions/auth: most admin routes use `...admin` = `requireAuth` + `SUPER_ADMIN/ADMIN`; student routes use the STUDENT role middleware. File uploads use multer and route-level Zod or manual validation.

Evidence: `studentSISRoutes.ts:143-777`.

The legacy/general admin route file `src/modules/admissions/admin/routes/adminRoutes.ts` is also mounted in admissions:

| Method | Path | Permission |
|---|---|---|
| GET | `/admin/dashboard`, `/admin/master-summary`, `/admin/database-testing/overview`, `/admin/database-testing/tables`, `/admin/database-testing/tables/:table/schema`, `/admin/database-testing/tables/:table/records`, `/admin/database-testing/report` |
| POST | `/admin/database-testing/runs`, `/admin/database-testing/records` |
| PATCH | `/admin/database-testing/tables/:table/records/:primaryValue` |
| DELETE | `/admin/database-testing/tables/:table/records/:primaryValue` |

These routes use the legacy `...admin` guard (`requireAuth` + SUPER_ADMIN/ADMIN).

## 5. Summary

### Status counts

| Status | Count |
|---|---:|
| IMPLEMENTED | 5 |
| PARTIAL | 7 |
| MISSING | 0 |
| IRRELEVANT | 0 |
| AT FAULT | 2 |

Feature and cross-cutting items were counted at section level.

### Top 10 priorities

| Priority | Gap/defect | Evidence | Suggested fix |
|---|---|---|---|
| 1 | Admissions test coverage is extremely sparse compared with the implementation surface. | `src/modules/admissions/tests/`; no concurrency/race/SQL report/payment/merit/enrollment tests found. | Add focused unit/integration tests for every named race, guard and published-state gate; use a test database only in approved test environments. |
| 2 | No live database migration/application verification was performed. | 366/367 registrations and 350-367 files exist; static audit cannot prove applied state. | Run migration status and server readiness in a controlled environment, then record applied/pending migrations. |
| 3 | Legacy and modern applicant/workflow routes overlap. | `admissionRoutes.ts:16-60` vs `applicantApplicationRoutes.ts` and modern offer/enrollment routes. | Deprecate legacy routes, define a migration window, and remove only after no callers are found. |
| 4 | One admission route block has intentionally retired quota endpoints and duplicate live quota config. | `admissionSetupRoutes.ts:190-191`, `retiredQuotaResponse`; live route `admissionConfigRoutes.ts:85`. | Remove retired GET/PUT route declarations or preserve only a clear 410/410-style compatibility endpoint. |
| 5 | Central status enums and status strings are not unified. | `AdmissionApplication.applicationStatus` is `STRING(40)` in `src/models/index.ts:254-255`; transition values are scattered in services/routes. | Add a shared application-status/offer-status constant and validate every transition against it. |
| 6 | Legacy routes may lack consistent route-level authorization or Zod validation. | `admissionRoutes.ts:12-14` and legacy controller routes. | Re-audit and add auth/perms/Zod to any legacy route that is still exposed. |
| 7 | Applicant online payment session is not found. | `admissionPaymentService.ts` has challan/webhook/receipt support but no applicant session creator in static search. | Confirm whether an external gateway session is in scope; add a typed idempotent session endpoint if required. |
| 8 | Outbox retry scheduler/worker invocation was not found. | `admissionEmailService.ts:deliverPendingAdmissionEmails` exists, but no caller was found in static search. | Add or document a scheduled/claimed delivery job and monitor failures/dead letters. |
| 9 | Applicant document scanner/provider integration was not found. | Upload flow sets/uses `PENDING` scan status in `admissionDocumentScrutinyService.ts`. | Integrate an approved malware/content scanner or mark uploads unavailable until provider configuration exists. |
| 10 | Broad legacy responses may expose sensitive applicant fields. | `admissionApplicationService.ts` masking exists, but legacy controllers and detail routes should be reviewed individually. | Route every sensitive response through `maskApplicant(..., false/true)` and require explicit sensitive-view permission/audit. |

## 6. Open questions for the owner

1. Which legacy `/student/*` and `/admin/admissions/*` routes are still used by the frontend or integrations, and can `/admission/*` public paths be safely restricted or removed?
2. Are migrations 366 and 367 applied, and if not, which environment owns the migration approval?
3. Is `admission_activate_manual_applicant` intended to be public, or should it require the legacy admission authentication and a signed activation token?
4. Should `/admission/bank-instructions` remain public, or should it require applicant authentication?
5. Is a document malware/content scanner available, or is `PENDING` scan status expected as a manual-only queue?
6. Does the project have an admission email scheduler/outbox worker, and which provider is approved for SMS/OTP delivery?
7. Is there a production online gateway session provider for applicant payment, or are challan/bank-transfer flows the supported payment methods?
8. What is the canonical status enum for application and offer states, and can legacy controllers emit values outside the modern route schemas?
9. Is course registration required immediately after enrollment, or only batch/section hand-over at this stage?
10. Which refund/overpayment rules are authoritative across admission challans and the shared Finance ledger?

## Appendix: raw validation output

### Type check

```text
npm notice run campus-management-backend@1.0.0 type-check
npm notice run tsc --noEmit
```

Exit status: 0.

### Admissions test suite

```text
◇ injected env (14) from .env
✔ does not apply admission-config auth to the administrator login route
✔ continues requiring authentication for admission-config routes
✔ application window accepts late submissions only through the configured late close
✔ stale application versions return a conflict with the current version
✔ correction edits are limited to explicitly flagged fields and checklist items
✔ submitted applications are read only while active correction requests remain editable
✔ submission validation returns missing fields, required documents, and fee blockers together
✔ document upload enforces checklist MIME, size, and content-signature rules
✔ applicant routes reject staff and legacy admission session cookies
✔ staff and legacy admission routes reject applicant session cookies
✔ expired, consumed, and exhausted OTPs are rejected
✔ applicant login locks for fifteen minutes after the fifth failed attempt
✔ national ID matching normalizes formatting consistently
✔ applicant timeline exposes only approved event labels and omits internal details
✔ applicant grievance projection hides internal comments, staff IDs, and file paths
✔ notification preferences default on and preserve explicit applicant choices
✔ tracking requires the applicant session realm
✔ public inquiry honeypot is nondisclosing and rate limited

tests 18
suites 0
pass 18
fail 0
cancelled 0
skipped 0
duration_ms 7008.7648
```
