# Admission backend audit and implementation status

## Scope audited

The authoritative admission flow is currently shared by online and manual applications through `AdmissionApplication`, `AdmissionApplication`-related services, `AdmissionOffer`, `FeeAssessment`/`FeeChallan`/`FeePayment`, seat allocation, and enrollment finalization. The main route groups are `admissionRoutes.ts`, `admissionManagementRoutes.ts`, `admissionWorkflowRoutes.ts`, and `admissionConfigRoutes.ts`.

## Defects corrected in this pass

- Added explicit `SELECTED` and `OFFERED` application states while preserving historical states.
- Selection approval now updates the application state and writes a real status-history transition.
- Offer issuance now changes `SELECTED` to `OFFERED` and writes history.
- Waitlist is disabled by default for rolling/direct admission; any explicitly enabled operational queue is first-come order, not merit-ranked.
- Document review no longer exposes a normal reject/correction action. Authorized staff can verify pending documents; old database values remain for historical compatibility.
- Application-fee lines are excluded from refund calculations, and an application-fee-only refund request is rejected as non-refundable.
- Demo payment is an authenticated, environment-restricted simulation with three backend-defined outcomes. It accepts no card details or frontend success flag and records DEMO/SIMULATED PAID or FAILED transactions.

## Existing reusable functionality

- Manual and online application creation and ownership checks.
- Required-document configuration and verification history.
- Programme requirement and admission gate services.
- Transactional seat holding/release and fee assessment/challan/payment services.
- Direct single-decision selection and offer/letter generation.
- Student-number allocation, admission records, and secure manual-applicant activation flow.
- Internal notifications and audit records.

## Not complete or not externally verifiable yet

- No payment gateway provider or credentials are configured. Online gateway initiation, signed callback verification, reconciliation, and sandbox evidence are not production-complete.
- SMTP delivery now uses environment variables, a retryable outbox, delivery attempts, failure state, and scheduled delivery. It still requires real SMTP credentials and end-to-end verification.
- No LMS provider or credentials are configured. Enrollment currently supports local student-account activation; external LMS provisioning requires an adapter and credentials.
- Automatic cohort/section assignment and capacity-safe section creation are not yet connected to final admission enrollment.
- Configurable late-fine policies and a ledger/job are implemented; quarterly/full-payment acceptance still requires database-backed verification against the single configured CMS connection using approved, non-destructive fixtures.
- Cashier payment access now supports the `CASHIER` role; broader admission-specific authorization review remains required.
- Fresh/legacy migration, concurrency, security, online, and offline end-to-end tests remain unverified. Do not create or switch to an isolated database; any database-backed verification requires an approved plan for the configured CMS database and must preserve existing records.

## Migration added

- `045-admission-policy-alignment.ts`: preserves historical application statuses, adds the direct-admission states, and disables waitlist defaults and existing waitlist configuration for the approved rolling-admission policy.
- `046-admission-fine-ledger.ts`: adds configurable late-fine policies and idempotent fine ledger rows.
- `047-admission-email-outbox.ts`: adds retryable SMTP outbox tracking.
- `048-student-university-email.ts`: stores generated university email IDs.

