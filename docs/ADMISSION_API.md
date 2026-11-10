# Admission API

All routes are available under `/api/v1`. JSON responses use `{ success, message, data, errors }`. Student routes require the HTTP-only authenticated session cookie and the `STUDENT` role. Administrator routes require the session cookie and `ADMIN` or `SUPER_ADMIN` role.

## Public and configuration

| Method | Route | Purpose |
|---|---|---|
| GET | `/public/departments` | Active departments |
| GET | `/public/degrees` | Active degrees |
| GET | `/public/programs` | Active programmes with department and degree |
| GET | `/public/admission-sessions` | Upcoming/open public sessions |
| GET | `/student/admission/options` | Authenticated student's active open sessions and available programmes |
| POST/PATCH | `/admin/departments`, `/admin/departments/:id` | Administrator department configuration |
| POST/PATCH | `/admin/degrees`, `/admin/degrees/:id` | Administrator degree configuration |
| POST/PATCH | `/admin/programs`, `/admin/programs/:id` | Administrator programme configuration |
| POST/PATCH | `/admin/admission-sessions`, `/admin/admission-sessions/:id` | Session dates/status configuration |
| POST/PATCH | `/admin/admission-sessions/:sessionId/programs/:programId` | Programme availability, seats, fee, and eligibility configuration |

## Student applications

| Method | Route | Purpose |
|---|---|---|
| GET | `/student/applications` | List only the authenticated student's applications |
| GET | `/student/applications/:id` | Retrieve one owned application |
| GET | `/student/applications/:id/progress` | Progress steps and current status/payment state |
| POST | `/student/applications/draft` | Create or update an editable draft |
| POST | `/student/applications/:id/documents` | Upload a validated PDF/JPEG/PNG to private storage |
| GET | `/student/applications/:id/documents` | List owned document metadata without file paths |
| GET | `/student/applications/:id/documents/:documentId` | Securely retrieve an owned private document |
| POST | `/student/applications/:id/submit` | Transactional validation, status change, history, and voucher creation |
| GET | `/student/applications/:id/vouchers` | List owned admission vouchers |
| POST | `/student/applications/:id/payments` | Record a manual payment attempt as pending verification |
| GET | `/student/applications/:id/payments` | List owned payment attempts without verifier identity |

Student ownership is enforced from the authenticated session; no frontend-supplied student ID is trusted.

## Administrator review

| Method | Route | Purpose |
|---|---|---|
| GET | `/admin/admissions/applications` | Paginated search/filter by applicant, application, status, payment, programme, session, and dates |
| GET | `/admin/admissions/applications/:id` | Complete application details, academic records, documents, voucher, payments, and history |
| POST | `/admin/admissions/applications/:id/:action` | Controlled status transitions with remarks and history; valid actions are constrained by current status |
| GET | `/admin/admissions/documents/:documentId` | Secure pending document review retrieval |
| POST | `/admin/admissions/documents/:documentId/verify` | Verify a document and record reviewer/timestamp |
| POST | `/admin/admissions/documents/:documentId/reject` | Reject a document with optional reason and reviewer/timestamp |
| POST | `/admin/admissions/payments/:paymentId/verify` | Transactionally verify a matching pending payment |
| GET | `/admin/dashboard` | Database-backed application metrics, groupings, recent applications, and pending review counts |

## Security and payment behavior

- Uploaded files are signature-checked, renamed server-side, path-validated, and stored outside public static routes.
- Student uploads never confirm a payment.
- Only an authorized administrator can verify a manual payment.
- Submitted applications cannot be edited through the draft endpoint.
- Application and payment statuses are stored separately.

## Admission management API status (10 November 2026)

The implementation task in `CODEX_1_BACKEND_ADMISSION.md` defines a larger management API. The following routes have been added in `src/routes/admissionManagementRoutes.ts`; all paths below are relative to `/api` (also mounted at `/api/v1`). Responses use `{ success, message, data, errors? }`.

| Method and path | Body/query | Result |
| --- | --- | --- |
| `GET /admin/admissions/applications/:id/gate?stage=OFFER\|ENROLLMENT` | Query requires `stage`. | `{ blockers, payment, strict }`; 400 invalid ID/stage, 404 missing application. |
| `POST /admin/admissions/applications/:id/detect-duplicates` | Empty strict JSON body. | `{ createdFlags }`; writes audit entry. |
| `GET /admin/admissions/applications/:id/conditions` | None. | Application conditions. |
| `POST /admin/admissions/applications/:id/conditions/sync` | Empty strict JSON body. | Newly created conditions; writes audit entry. |
| `GET /admin/admissions/duplicate-flags?status=OPEN\|CLEARED\|CONFIRMED_DUPLICATE` | Optional status filter. | Matching flags. |
| `GET /admin/admissions/offerings/:offeringId/seats` | None. | Seat availability; 404 if the offering is missing. |
| `GET /admin/admissions/applications/:id/seat` | None. | `{ seat, waitlistPosition }`. |
| `GET /admin/admissions/applications/:id/refund-preview?reason=...&effectiveDate=YYYY-MM-DD` | Required refund reason; date optional. | Calculates from verified payments and effective published policy, without writing. 409 if no policy applies. |
| `GET /student/applications/:id/conditions` | None. | Applicant-safe condition fields; ownership enforced. |
| `GET /student/applications/:id/refunds` | None. | Own refund requests with payout account and calculation internals excluded. |
| `POST /student/applications/:id/withdrawal-request` | Strict JSON `{ "reasonType": "VOLUNTARY", "reason": "...", "effectiveDate": "YYYY-MM-DD" }`; date optional. | Creates a `REQUESTED` withdrawal and audit event; 409 for invalid state or duplicate pending request. |
| `GET /student/applications/:id/international` | None. | Own international details; internal notes excluded. |

Admin routes require the existing `campus_session` cookie and `ADMIN` or `SUPER_ADMIN`. Applicant routes use the existing applicant session and enforce ownership. Invalid IDs/inputs return 400, missing records 404, and state conflicts 409. Gate blockers are returned in `errors`.

### Refund preview example

```http
GET /api/admin/admissions/applications/42/refund-preview?reason=VOLUNTARY&effectiveDate=2026-11-10
Cookie: campus_session=...
```

```json
{
  "success": true,
  "message": "Refund preview calculated; no records were written",
  "data": {
    "currency": "PKR",
    "paidLines": [],
    "result": { "lines": [], "grossPaid": 0, "refundable": 0, "retained": 0, "credit": 0, "dayOffset": -1 }
  }
}
```

The actual numbers and policy depend on the application's verified payment history. This example only illustrates the shape.

## Flow hooks added; runtime not verified

Existing `POST /admin/admissions/applications/:id/offers` now accepts optional `expiresAt` and returns `{ offer, conditions }`. Offer response/withdrawal, enrollment request/approval, and enrollment rejection invoke strict-mode gate/seat/waitlist hooks. Accepted offers enforce the configured one-acceptance-per-applicant behavior; approval creates an admission record and student number. `strict_admission_controls=false` skips the new gate/seat behavior. These changes have not been tested against a fresh MySQL database, so their runtime behavior and legacy-flow compatibility remain unverified.

## Contract endpoints still outstanding

Configuration CRUD for settings, fee heads, rates, fee structures/items, installment plans, sponsors, scholarship schemes, refund policies, student-ID formats, and quotas is not implemented. Also outstanding are international detail updates and validation; condition create/action; duplicate resolution; document originals-sighted; inquiries; waitlist administration; fee assessments/payments/credits/adjustments/receipts; scholarship applications/review/awards; withdrawal decisions; refunds/review/payout; deferral; credit-transfer decisions; letters and records; maintenance execution/scheduler; reports; and remaining applicant fee, scholarship, withdrawal-status, and letter APIs. Refer to `CODEX_1_BACKEND_ADMISSION.md` for the full request contract.

`npx.cmd tsc --noEmit` completed cleanly after the current edits. `npx.cmd tsx tests/admission-engines.test.ts` could not start test execution because Node 24 failed in `os.userInfo()` with `uv_os_get_passwd returned ENOMEM`. Database-backed `tests/admission-e2e.py` and `tests/academic-e2e.py` have not been run; no migration files were changed.
