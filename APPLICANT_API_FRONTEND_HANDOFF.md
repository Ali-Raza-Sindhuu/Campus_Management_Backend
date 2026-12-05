# Admission Website Applicant API Frontend Handoff

Base path: `/api/v1/applicant`

All responses use:

```json
{
  "success": true,
  "message": "Human-readable result",
  "data": {},
  "errors": []
}
```

Error shape:

```json
{
  "success": false,
  "code": "VALIDATION_FAILED",
  "message": "Human-readable result",
  "errors": [
    { "field": "email", "message": "Invalid email" }
  ]
}
```

Common codes: `AUTHENTICATION_REQUIRED` (401), `VALIDATION_FAILED` (422), `OTP_INVALID` (422), `INVALID_CREDENTIALS` (401), `ACCOUNT_CONFLICT` (409), `NOT_FOUND` (404), `VERSION_CONFLICT` (409), `APPLICATION_READ_ONLY` (409), `CYCLE_CLOSED` (409), `CORRECTION_SCOPE` (409), `OFFER_NOT_AWAITING_FEE` (409), `RATE_LIMITED` (429), `SEAT_CONFIRMATION_CHALLAN_REQUIRED` (409).

## Auth

| Area | Method | Path | Request example | Success response example | Errors |
|---|---|---|---|---|---|
| Register | POST | `/api/v1/applicant/register` | `{ "email":"a@example.com","phone":"+923001234567","password":"Password!1","consent":true }` | `{ "success":true,"data":{"verificationRequired":true} }` | 422 VALIDATION_FAILED; 429 RATE_LIMITED |
| OTP verify | POST | `/api/v1/applicant/otp/verify` | `{ "email":"a@example.com","channel":"EMAIL","purpose":"VERIFY","code":"123456" }` | `{ "success":true,"data":{"channel":"EMAIL","purpose":"VERIFY"} }` | 422 OTP_INVALID; 429 |
| OTP resend | POST | `/api/v1/applicant/otp/resend` | `{ "email":"a@example.com","channel":"EMAIL","purpose":"VERIFY" }` | `{ "success":true,"data":null }` | 422; 429 |
| Login | POST | `/api/v1/applicant/login` | `{ "email":"a@example.com","password":"Password!1" }` | `{ "success":true,"data":{"account":{"id":1,"name":"Applicant","email":"a@example.com"}} }` | 401 INVALID_CREDENTIALS; 429 |
| Refresh | POST | `/api/v1/applicant/refresh` | `{}` | `{ "success":true,"data":null }` | 401 AUTHENTICATION_REQUIRED |
| Logout | POST | `/api/v1/applicant/logout` | `{}` | `{ "success":true,"data":null }` | 429 |
| Forgot password | POST | `/api/v1/applicant/forgot-password` | `{ "email":"a@example.com" }` | `{ "success":true,"data":null }` | 422; 429 |
| Reset password | POST | `/api/v1/applicant/reset-password` | `{ "email":"a@example.com","code":"123456","newPassword":"NewPassword!1" }` | `{ "success":true,"data":null }` | 422 OTP_INVALID/VALIDATION_FAILED; 429 |
| Change password | POST | `/api/v1/applicant/change-password` | `{ "currentPassword":"Password!1","newPassword":"NewPassword!1" }` | `{ "success":true,"data":null }` | 401; 422; 429 |
| Profile get | GET | `/api/v1/applicant/profile` | - | `{ "success":true,"data":{"account":{"id":1,"name":"Applicant","email":"a@example.com","phone":"+923001234567"},"nationalIdNumber":null,"profile":{} } }` | 401 |
| Profile update | PATCH | `/api/v1/applicant/profile` | `{ "dateOfBirth":"2004-01-15","address":"House 1" }` | `{ "success":true,"data":{"profile":{} } }` | 401; 422 |
| Delete account | POST | `/api/v1/applicant/delete-account-request` | `{}` | `{ "success":true,"data":null }` | 401 |

## Profile and application form

| Area | Method | Path | Request/response example | Errors |
|---|---|---|---|---|
| Open cycles | GET | `/api/v1/applicant/cycles` | `data: [cycle]` | 500 |
| Cycle form definition | GET | `/api/v1/applicant/cycles/:cycleId/form-definition` | `data: { sections, maximumPreferences, programs, checklist, fees }` | 401; 404; 409 |
| List applications | GET | `/api/v1/applicant/applications` | `data: [application]` | 401 |
| Create draft | POST | `/api/v1/applicant/applications` | `{ "cycleId":1,"programOfferingId":2 }` → `data: { application, created }` | 401; 404; 409 CYCLE_CLOSED |
| Get application | GET | `/api/v1/applicant/applications/:applicationId` | `data: application` | 401; 404 |
| Save section | PATCH | `/api/v1/applicant/applications/:applicationId/sections/:section` | `{ "version":3,"data":{"fullName":"Applicant","dateOfBirth":"2004-01-15"} }` | 401; 404; 409 VERSION_CONFLICT/APPLICATION_READ_ONLY/CORRECTION_SCOPE; 422 |
| Education create/update/delete | POST/PATCH/DELETE | `/api/v1/applicant/applications/:applicationId/education-records[/recordId]` | POST `{ "version":3,"data":{"qualificationLevel":"HSSC","institutionName":"College"} }` | 401; 404; 409; 422 |
| Preferences | PUT | `/api/v1/applicant/applications/:applicationId/preferences` | `{ "version":3,"programOfferingIds":[2,5,7] }` | 401; 404; 409; 422 |
| Document upload | POST multipart | `/api/v1/applicant/applications/:applicationId/documents` | fields `version`, `checklistItemId`, file; PDF/JPEG/PNG, configured size limit | 401; 404; 409; 422 |
| Submit | POST | `/api/v1/applicant/applications/:applicationId/submit` | `{ "version":4 }` | 401; 404; 422 submission issue list; 409 |
| Withdraw | POST | `/api/v1/applicant/applications/:applicationId/withdraw` | `{}` | 401; 404; 409 |

## Documents, payments and finance status

| Area | Method | Path | Request/response example | Errors |
|---|---|---|---|---|
| Create payment | POST | `/api/v1/applicant/applications/:applicationId/payments` | `{ "purpose":"APPLICATION_FEE" }` or `{ "purpose":"SEAT_CONFIRMATION" }`; enrollment may include optional heads/installment plan | `data: challan or enrollment invoice` | 401; 404; 409; 422 |
| Payment list | GET | `/api/v1/applicant/applications/:applicationId/payments` | `data: { challans, payments }` | 401; 404 |
| Payment status | GET | `/api/v1/applicant/payments/:paymentId` | `data: FeePayment plus challanNumber/purpose` | 401; 404 |
| Challan PDF | GET | `/api/v1/applicant/challans/:challanId/pdf` | PDF attachment | 401; 404 |
| Receipt PDF | GET | `/api/v1/applicant/payments/:paymentId/receipt.pdf` | PDF attachment; verified receipts only | 401; 404 |
| Enrollment invoice preview | POST | `/api/v1/applicant/applications/:applicationId/enrollment-invoice/preview` | `{ "installmentPlanId":3 }` → `data: { assessment, challans, feeStatus }` | 401; 404; 409; 422 |

## Tracking, slips, results and offers

| Area | Method | Path | Request/response example | Errors |
|---|---|---|---|---|
| Tracking | GET | `/api/v1/applicant/applications/:applicationId/tracking` | `data: { applicationNumber,currentStage,nextSteps,timeline }`; no reviewer names or internal notes | 401; 404 |
| Roll slips | GET | `/api/v1/applicant/applications/:applicationId/roll-slips` | published candidates only | 401; 404 |
| Roll slip PDF | GET | `/api/v1/applicant/applications/:applicationId/roll-slips/:candidateId.pdf` | PDF attachment | 401; 404 |
| Test results | GET | `/api/v1/applicant/applications/:applicationId/results` | published results only | 401; 404 |
| Public results lookup | POST | `/api/v1/applicant/public/results` | `{ "applicationNumber":"ADM-2026-000001","dateOfBirth":"2004-01-15" }` | 404 NOT_FOUND; 429; 422 |
| Merit | GET | `/api/v1/applicant/applications/:applicationId/merit` | published merit runs only | 401; 404 |
| Offers list | GET | `/api/v1/applicant/applications/:applicationId/offers` | `data: [offer]` | 401; 404 |
| Offer get | GET | `/api/v1/applicant/offers/:offerId` | `data: offer` | 401; 404 |
| Offer letter | GET | `/api/v1/applicant/offers/:offerId/letter.pdf` | PDF attachment | 401; 404 |
| Accept offer | POST | `/api/v1/applicant/offers/:offerId/accept` | `{}` → accepted pending fee | 401; 404; 409; 429 |
| Confirm seat fee | POST | `/api/v1/applicant/offers/:offerId/confirm-seat-fee` | `{}` after linked challan is paid | 401; 404; 409 |
| Decline offer | POST | `/api/v1/applicant/offers/:offerId/decline` | `{ "reason":"Cannot accept" }` | 401; 404; 409; 422 |

## Enrollment, grievances and notifications

| Area | Method | Path | Request/response example | Errors |
|---|---|---|---|---|
| Enrollment status | GET | `/api/v1/applicant/applications/:applicationId/enrollment` | `data: { status, registrationNumber, blockers, provisionedAt }` | 401; 404 |
| Grievance list | GET | `/api/v1/applicant/applications/:applicationId/grievances?page=1&pageSize=20` | public-safe grievance list | 401; 404 |
| Submit grievance | POST | `/api/v1/applicant/applications/:applicationId/grievances` | `{ "type":"FEE_OR_REFUND","description":"Payment issue","documentIds":[] }` | 401; 404; 422 |
| Grievance get | GET | `/api/v1/applicant/grievances/:grievanceId` | public fields/comments/followups only | 401; 404 |
| Preferences get | GET | `/api/v1/applicant/notification-preferences` | `{ "emailEnabled":true,"inAppEnabled":true }` | 401 |
| Preferences update | PATCH | `/api/v1/applicant/notification-preferences` | `{ "emailEnabled":false }` | 401; 422 |
| Public inquiry | POST | `/api/v1/applicant/inquiries` | `{ "name":"Applicant","email":"a@example.com","consent":true,"website":"" }`; `website` is a honeypot and must remain empty | 202 success; 422; 429 |

## ADM-7B: Scholarships, international, transfer and applicant services

Applicant-facing routes below use `requireApplicantAuth`. Application-scoped routes verify that the application belongs to the authenticated applicant and return 404 for another applicant's resource. Uploads accept PDF, JPEG or PNG and are checked against the active document type's configured size and signature rules. Supplementary uploads return metadata only, never a storage path.

The supplied frontend audit does not contain a numbered section 5.2. The page map below therefore uses the concrete Admission Website pages/components named in its sections 1–2 and marks new surfaces for frontend adoption rather than implying that they already exist.

### Page handoff

| Admission Website page/component | Applicant API contract |
|---|---|
| `/student/applications/:id` — `StudentApplicationDetailsPage` | Tracking, scholarship application/award status, conditional requirements, deferrals, referee invitation status, transfer-credit result and appointment bookings |
| `ApplicantScholarshipsPanel` | Public scheme eligibility, application submission/status, appeal and award acceptance/decline |
| `/student/international-application` — `InternationalApplicationPage` | International profile, English tests, foreign certificate evaluations, quota claims and accommodations |
| `Step5DocumentUploadPage` | Keep its existing draft-checklist upload; add the supplemental multipart upload for transfer transcripts, condition evidence and quota/accommodation proofs |
| New transfer / conditions / deferral / privacy panels | Not identified as existing pages in the audit; build them against the contracts below, including loading, empty, validation, 401/404/409/422/429, upload-progress and deferred/conditional states |

### Scholarship schemes, applications and awards

| Area | Method | Path | Request example | Success response example | Errors |
|---|---|---|---|---|---|
| Available public schemes | GET | `/api/v1/applicant/applications/:applicationId/scholarship-schemes` | - | `{ "success":true,"data":[{"scheme":{"id":4,"code":"MERIT-1","name":"Merit","typeCode":"MERIT","benefitType":"PERCENT"},"eligible":true,"reasons":[],"suggestedPercent":25}] }` | 401; 404; 409 |
| Apply | POST | `/api/v1/applicant/applications/:applicationId/scholarship-applications` | `{ "schemeId":4,"requestedPercent":25,"needAssessment":{"householdIncome":80000,"dependents":3},"rationale":"Need-based support" }` | `data: { id, schemeId, status, requestedPercent, ... }` | 401; 404; 409; 422 |
| Status | GET | `/api/v1/applicant/applications/:applicationId/scholarship-applications?page=1&pageSize=25` | - | `data: { items:[{id,schemeId,schemeName,status,requestedPercent,recommendedPercent,approvedPercent,approvedAmount,appealStatus}],total,page,pageSize }` | 401; 404; 422 |
| Appeal | POST | `/api/v1/applicant/applications/:applicationId/scholarship-applications/:scholarshipApplicationId/appeal` | `{ "reason":"Updated income evidence","documentIds":[12] }` | `data: { id, status, appealStatus, appealedAt, ... }` | 401; 404; 409; 422 |
| Awards | GET | `/api/v1/applicant/applications/:applicationId/scholarship-awards?page=1&pageSize=25` | - | `data: { items:[{id,schemeName,status,benefitType,benefitPercent,benefitAmount,currency,durationSemesters,letterNumber,letterVersion}],total,page,pageSize }` | 401; 404; 422 |
| Accept or decline award | POST | `/api/v1/applicant/scholarship-awards/:awardId/response` | `{ "accept":true }` or `{ "accept":false }` | `data: updated award` | 401; 404; 409 |

### International profile, English tests, claims and accommodations

| Area | Method | Path | Request example | Success response example | Errors |
|---|---|---|---|---|---|
| International profile | GET/PUT | `/api/v1/applicant/applications/:id/international` | PUT uses the international-profile fields from the existing applicant contract, including nationality, passport, fee category and visa/equivalence status | GET/PUT returns the masked profile; passport and visa numbers are masked | 401; 404; 409; 422 |
| English proficiency | GET/POST | `/api/v1/applicant/applications/:id/english-tests` | `{ "testType":"IELTS","score":7.5,"testDate":"2026-03-01","expiresAt":"2028-03-01","documentId":15 }` | `data: [{id,testType,score,testDate,expiresAt,documentId,status,reviewedAt,reviewNote}]` | 401; 404; 409; 422 |
| Foreign certificate evaluation | GET/POST | `/api/v1/applicant/applications/:id/certificate-evaluations` | `{ "issuingAuthority":"Board","certificateNumber":"CERT-1","certificateDocumentId":15,"equivalenceDocumentId":16 }` | `data: [{id,issuingAuthority,certificateNumber,equivalenceRequired,status,reviewNote,reviewedAt}]` | 401; 404; 409; 422 |
| Quota options | GET | `/api/v1/applicant/quota-types` | - | `data: [{id,code,name}]` | 401 |
| Quota claim | GET/POST | `/api/v1/applicant/applications/:id/claims` | `{ "quotaTypeId":2,"verificationMethod":"SUPPORTING_DOCUMENT","supportingDocumentId":17 }`; SIS/HR methods accept the corresponding reference roll or employee number | `data: [{id,quotaTypeId,verificationMethod,referenceRollNumber,employeeNumber,supportingDocumentId,status,verificationNote,verifiedAt}]`; identifiers are masked | 401; 404; 409; 422 |
| Accommodation need | GET/POST | `/api/v1/applicant/applications/:id/accommodations` | `{ "accommodationType":"EXTRA_TIME","details":"Additional time requested" }` | `data: [{id,accommodationType,details,status,reviewNote,reviewedAt}]` | 401; 404; 422 |
| Supplementary document upload | POST multipart | `/api/v1/applicant/applications/:id/documents/supplemental` | fields `documentType` (`ADDITIONAL`, `TRANSCRIPT`, `MATRIC_TRANSCRIPT`, `INTERMEDIATE_TRANSCRIPT`, `PREVIOUS_DEGREE`) and `file` | `data: {id,documentType,version,isActive,originalFilename,mimeType,fileSize,verificationStatus,uploadedAt}` | 401; 404; 422 |

Quota claims, international-profile changes, English-test records, certificate evaluations and accommodation requests are scoped to the applicant's own application. Claim identifiers and passport numbers are not returned in full.

### Transfer credits, conditions and deferrals

| Area | Method | Path | Request example | Success response example | Errors |
|---|---|---|---|---|---|
| Transfer submission | GET/POST | `/api/v1/applicant/applications/:id/transfer-credit` | `{ "previousInstitution":"Example University","previousProgram":"BS","previousCgpa":3.2,"transcriptDocumentIds":[21],"lines":[{"externalCourseCode":"CS101","externalCourseName":"Programming","externalCredits":3,"externalGrade":"A"}] }` | GET returns `null` or the transfer request with course lines, status and evaluation result | 401; 404; 409; 422 |
| Re-evaluation request | POST | `/api/v1/applicant/applications/:id/transfer-credit/lines/:lineId/reevaluation` | `{ "reason":"The transcript description was updated" }` | `data: updated transfer line/request` | 401; 404; 409; 422 |
| Reapplication history | GET | `/api/v1/applicant/applications/:id/reapplication-history` | - | `data: prior applications for the same applicant` | 401; 404 |
| Conditions/status | GET | `/api/v1/applicant/applications/:applicationId/conditions` | - | `data: [{id,conditionType,title,description,requiredBefore,deadline,status,supportingDocumentIds,resolvedAt,resolutionNotes}]` | 401; 404 |
| Submit condition documents | POST | `/api/v1/applicant/applications/:applicationId/conditions/:conditionId/submit` | `{ "documentIds":[25,26] }` after uploading the documents | `data: condition with SUBMITTED status and supporting document IDs` | 401; 404; 409; 422 |
| Deferral request/status | GET/POST | `/api/v1/applicant/applications/:applicationId/deferrals` | `{ "targetSessionId":8,"reason":"Medical circumstances" }` | GET returns `{data:{data:[{id,fromSessionId,toSessionId,status,reason,expiresAt}],meta:{total,page,pageSize}}}`; POST returns the created request | 401; 404; 409; 422 |
| Referee invitation status | GET | `/api/v1/applicant/applications/:applicationId/referee-invitations` | - | `data: [{id,refereeName,relationship,status,expiresAt,submittedAt}]`; no email, token or submitted letter is returned | 401; 404 |

The referee's own submission remains on the existing public, rate-limited, expiring, single-use token endpoint `/api/v1/admissions/referees/:token`.

### Appointments, communication preferences and privacy

| Area | Method | Path | Request example | Success response example | Errors |
|---|---|---|---|---|---|
| Counselor/campus-visit slots | GET | `/api/v1/admissions/public/appointment-slots` | optional `cycleId`, `appointmentType`, `from`, `to` query | `data: available slots` | 422 |
| Book appointment | POST | `/api/v1/applicant/appointments` | `{ "slotId":3,"applicationId":7 }` | `data: {id,slotId,applicationId,status,createdAt}` | 401; 404; 409; 422 |
| List/cancel appointments | GET/POST | `/api/v1/applicant/appointments` and `/api/v1/applicant/appointments/:id/cancel` | cancellation has no body | GET returns only the account's bookings; cancel returns updated booking status | 401; 404; 409 |
| Communication preferences | GET/PATCH | `/api/v1/applicant/notification-preferences` | `{ "emailEnabled":false,"smsEnabled":true,"whatsappEnabled":false }` | `data: updated preference flags` | 401; 422 |
| Consent history/record | GET/POST | `/api/v1/applicant/consents` | `{ "applicationId":7,"purpose":"MARKETING_COMMUNICATIONS","textVersion":"v1","consented":false,"channel":"EMAIL" }` | `data: consent record`; GET returns account-owned history | 401; 404; 422 |
| Privacy request/status | GET/POST | `/api/v1/applicant/privacy-requests` | `{ "requestType":"EXPORT" }` or `{ "requestType":"DELETE" }` | `data: request record`; GET returns account-owned requests | 401; 404 |
| Approved export | GET | `/api/v1/applicant/privacy-requests/:id/export` | - | `data: applicant's exported records` | 401; 404 |

ADM-7B module-domain errors use `{ "success":false,"message":"...","errors":[] }`; validation errors use the same envelope with field/issue details. Some existing applicant auth/payment routes additionally include a stable `code`, as described in their sections above. Do not rely on every admissions-domain error having a `code`.

## Application and offer state as seen by the applicant

```text
DRAFT
  -> SUBMITTED
       -> UNDER_REVIEW
            -> NEEDS_CORRECTION -> CORRECTION_RESUBMITTED -> UNDER_REVIEW
            -> VERIFIED
                 -> OFFER_ISSUED
                      -> CONDITIONS_PENDING (offer conditionStatus=CONDITIONAL)
                           -> CONDITIONS_SUBMITTED
                                -> CONDITIONS_VERIFIED (conditionStatus=CONFIRMED)
                                -> CONDITION_FAILED_OR_EXPIRED (offer conditionStatus=REVOKED; seat release/waitlist is handled by the backend)
                      -> OFFER_ACCEPTED_PENDING_FEE
                           -> OFFER_CONFIRMED
                                -> ENROLLED
                      -> OFFER_DECLINED
                      -> OFFER_EXPIRED
                      -> OFFER_WITHDRAWN
                      -> DEFERRAL_REQUESTED
                           -> DEFERRAL_APPROVED (seat ledger moves source to target cycle)
                                -> TARGET_CYCLE_RECONFIRMATION
                                     -> OFFER_ACCEPTED_PENDING_FEE / OFFER_DECLINED / OFFER_EXPIRED
                           -> DEFERRAL_REJECTED
            -> REJECTED
  -> WITHDRAWN
```

`CONDITIONS_PENDING`, `DEFERRAL_REQUESTED` and `TARGET_CYCLE_RECONFIRMATION` are UI states derived from condition/deferral records and offer `conditionStatus`; they are not application-status enum values. The UI should treat backend `currentStage`, `offerStatus`, `conditionStatus`, condition/deferral records and blocker arrays as authoritative. Do not infer payment confirmation or enrollment completion from navigation state alone.
