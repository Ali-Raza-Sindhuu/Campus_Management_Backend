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
