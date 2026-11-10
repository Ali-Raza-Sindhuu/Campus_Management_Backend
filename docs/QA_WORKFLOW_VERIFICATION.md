# QA Workflow Verification

Date: 2026-11-10. Target: configured `campus_management` development/QA database. No production
database was used. Results below are based only on requests actually sent to the running API.

## Domestic admission — PASS for one record

Record: application 3, BSCS-QA, applicant account `qa.applicant.02@example.test`.

| Step | Expected | Actual | Result |
|---|---|---|---|
| Save profile, guardian and academic record | Draft data persisted | HTTP 201 responses | PASS |
| Upload photograph, signature and identity | Multipart records stored | HTTP 201 for all three | PASS |
| Submit application | Draft moves to submitted | HTTP 200 | PASS |
| Simulated/card fee payment | Payment accepted | HTTP 201 | PASS |
| Admin document verification | Documents become verified | HTTP 200 for each | PASS |
| Review transitions | UNDER_REVIEW → VERIFIED → ELIGIBLE | HTTP 200 for each | PASS |
| Direct admission decision | Approval recorded | HTTP 200 after model fix | PASS |
| Issue offer | Offer issued | HTTP 201 | PASS |
| Accept offer | Offer accepted | HTTP 200 | PASS |
| Assessment and challan | Assessment issued | HTTP 201 then HTTP 200; gross/net PKR 105,000 | PASS |
| Enrollment request | Request created only after fee gate | Initial attempt HTTP 409 (`FEE_ASSESSMENT_MISSING`); after payment HTTP 201 | PASS |
| Admin enrollment approval | Student/admission record generated | HTTP 200; `ENR-2026-0000001`, `S27-BSCSQA-0001` | PASS |
| Activate student account | Student account activated | HTTP 200 | PASS |

## Document upload and verification

- Valid PNG multipart upload: HTTP 201, document metadata created with `ADDITIONAL`, `PENDING`,
  and a file was present under `storage/private/admissions/2/`.
- Invalid text upload: HTTP 400, `Upload a valid PDF, JPEG, or PNG document`.
- Required `IDENTITY` upload was initially blocked because the controller allow-list omitted the
  supported required type. Fixed in `src/controllers/admissionController.ts`; rerun accepted
  the identity document with HTTP 201.
- Admin verification of the uploaded application documents returned HTTP 200.

## Fee workflow — PASS for assessment/reconciliation; mismatch protection partially tested

- Created and published a current QA fee structure through the API (structure 4) with four fee
  lines. Assessment 1 used that structure and returned PKR 105,000.
- Challan issuance returned HTTP 200.
- Partial payment PKR 50,000 and remaining payment PKR 55,000 were each created and then verified
  by admin. The two verified payments reconcile to the challan total.
- A payment after the challan was paid returned HTTP 409: `This challan is paid and cannot take a
  payment`.
- A deliberately mismatched amount/payment-specific rejection case was not completed; mark this
  portion PARTIAL rather than PASS.

## Illegal/security checks actually executed

| Check | Actual response | Result |
|---|---|---|
| Submit already-progressed application | HTTP 404, draft not found/already submitted | PASS |
| Pay an already-paid challan | HTTP 409 | PASS |
| Read application without auth | HTTP 401 | PASS |
| Read another applicant's application | HTTP 404 | PASS |
| Enrollment before fee assessment | HTTP 409 with `FEE_ASSESSMENT_MISSING` | PASS |

## Direct-admission defect fixed

`DirectAdmissionDecision` selected `updated_at` although its table has no such column. The model
now uses `timestamps: false` in `src/models/admissionWorkflow.ts`. Before: HTTP 500 with MySQL
unknown-column error. After rebuild/restart: decision HTTP 200 and offer issuance HTTP 201.

## Not run / remaining workflow gaps

- International admission passport/visa gate: NOT RUN end to end.
- Offline/walk-in submission: NOT RUN end to end.
- Scholarship application → approval → award balance effect: NOT RUN.
- Withdrawal, refund and deferral completion: NOT RUN.
- Browser click-through: NOT RUN; see `QA_BROWSER_VERIFICATION.md`.
- Payment gateway/bank integration: NOT SUPPORTED in this QA environment; only configured
  simulated/bank-transfer evidence was used.
