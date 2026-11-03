# Admin API contract (frontend expectations)

Auth is a session cookie (`withCredentials: true`, HttpOnly, Secure, SameSite). Because cookies are used, the backend must
also protect state-changing requests against CSRF (SameSite=Lax/Strict at minimum, or a CSRF token header).
**The backend must enforce roles on every endpoint; the UI permission checks are convenience only.**

Errors: any non-2xx should return `{ "message": string, "code"?: string, "fieldErrors"?: { [field]: string } }`.
401 on a non-auth endpoint = session expired (UI clears state and sends the user to login). 403 = role not allowed.

## Auth
| Method | Path | Body | Success |
|---|---|---|---|
| POST | /api/admin/auth/login | `{ email, password }` | 200 `{ user: { id, name, email, role } }` + cookie |
| GET  | /api/admin/auth/me | | 200 `{ user }`, 401 if no session |
| POST | /api/admin/auth/logout | | 204/200 |

`role` is one of `super_admin | admission_officer | finance_officer | verifier | viewer`.

## Dashboard
GET /api/admin/dashboard -> 200
```
{ metrics: { totalApplications, onlineApplications, physicalApplications, paidApplications, pendingPayments,
             underReview, eligibleApplicants, selectedApplicants, rejectedApplicants, enrolledStudents },
  recentApplications: [{ applicationNumber, applicantName, programName, source, status, submittedAt }],
  pendingTasks: [{ id, label, count, href }],
  trends: [{ label, online, physical }],
  byProgram: [{ name, count }],
  bySource: [{ source, count }] }
```
Changes from the original code: `awaitingVerification` renamed `underReview`; `pendingTasks`, `trends`, `bySource` added.

## Admission resources
List: `GET /api/admin/admissions/:resource?page=1&pageSize=10&search=&<filter>=<value>` -> `{ items: Row[], total, page, pageSize }`
(changed from the original `{ applications: [] }`). Every row has a string `id`.
Row action: `POST /api/admin/admissions/:resource/:id/:action` body `{ reason? }` -> 2xx. Create: `POST /api/admin/admissions/:resource` -> created row.

| resource | row fields | filters | actions (role) | create |
|---|---|---|---|---|
| configuration | session, opens, closes, processingFee, status(draft/open/closed) | status | open, close (configuration.manage) | session, opens, closes, processingFee |
| prospects | name, email, phone, programInterest, source, status(new/contacted/applied/lost) | status | contact | |
| applications | applicationNumber, applicantName, email, programName, sessionName, source(online/physical), paymentStatus, applicationStatus | source, paymentStatus, applicationStatus | review | |
| physical-forms | formNumber, applicantName, programName, receivedOn, entryStatus(received/entered) | entryStatus | enter | formNumber, applicantName, programName |
| payments | voucherNumber, applicationNumber, applicantName, amount, method, paymentStatus | paymentStatus | confirm (payments.manage) | |
| documents | applicationNumber, applicantName, documentType, status(pending/verified/rejected) | status | verify, reject{reason} (documents.verify) | |
| eligibility | applicationNumber, applicantName, programName, aggregate, eligibilityStatus | eligibilityStatus | eligible, ineligible{reason} (eligibility.verify) | |
| merit-lists | name, programName, sessionName, seats, applicants, status(draft/published) | status | publish (merit.manage) | name, programName, seats (server ranks) |
| decisions | applicationNumber, applicantName, programName, meritRank, decision | decision | select, waitlist, reject (decisions.manage) | |
| offers | applicationNumber, applicantName, programName, offerStatus, enrollmentStatus | offerStatus, enrollmentStatus | issue, enroll (offers.manage) | |
| messages | subject, channel(email/sms), audience, sentAt, status | channel | | audience, channel, subject, body |

Reports: `GET /api/admin/admissions/reports/:id/export?format=csv&session=<id>` -> `text/csv`.
Report ids: applications-summary, fee-collection, document-verification, eligibility, merit, enrollment.
