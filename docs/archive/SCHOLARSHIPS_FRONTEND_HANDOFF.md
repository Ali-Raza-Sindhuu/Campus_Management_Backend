# Scholarships and Aid Frontend Handoff

Base path: `/api/v1`

All responses use the standard `{ success, message, data, errors }` envelope. Use camelCase request and response fields in frontend code. For PDF endpoints, handle `application/pdf` attachments.

Common error codes: `VALIDATION_FAILED` 422, `NOT_FOUND` 404, `CONFLICT` 409, `FORBIDDEN` 403, `RATE_LIMITED` 429, `AUTHENTICATION_REQUIRED` 401.

## Scheme configuration

| Method | Path | Permission | Request JSON example | Response |
|---|---|---|---|---|
| GET | `/api/v1/admin/admissions/scholarship-scheme-types` | `admission.scholarship_scheme.view` | none | `{ types: [{ id, code, name, isActive }] }` |
| GET | `/api/v1/admin/admissions/scholarship-schemes/lookup` | view | none | `{ types: [...] }` |
| POST | `/api/v1/admin/admissions/scholarship-schemes/validate` | view | `{ code:"MERIT25",name:"Merit 25",typeCode:"MERIT",benefitType:"PERCENT",benefitValue:25,totalBudget:1000000,awardsCap:100,maxCombinedPercent:100 }` | `{ valid:true }` |
| GET | `/api/v1/admin/admissions/scholarship-schemes` | view | query `status`, `typeCode`, `page`, `pageSize` | paginated scheme rows |
| POST | `/api/v1/admin/admissions/scholarship-schemes` | create | scheme JSON above plus eligibility/stacking/renewal fields | created draft scheme |
| GET | `/api/v1/admin/admissions/scholarship-schemes/:schemeId` | view | none | scheme row |
| PATCH | `/api/v1/admin/admissions/scholarship-schemes/:schemeId` | update | partial scheme fields | updated draft scheme |
| POST | `/api/v1/admin/admissions/scholarship-schemes/:schemeId/version` | version | `{}` | new draft version |
| GET | `/api/v1/admin/admissions/scholarship-schemes/:schemeId/budget-summary` | view | none | `{ budget, used, remaining, awardsCap, awardsUsed }` |

Scheme rules:

- Benefits are immutable after any award exists; the version endpoint creates a new draft version.
- `totalBudget` and `awardsCap` are enforced at proposal and commit.
- `singleMeritPerStudent=true` rejects a second merit scheme award.
- `maxCombinedPercent` is enforced with existing awards.

## Applications and awards

| Method | Path | Permission | Request JSON example | Response |
|---|---|---|---|---|
| GET | `/api/v1/admin/admissions/scholarship-applications` | view | query `status`, `schemeId`, `applicationId`, `page`, `pageSize` | paginated applications |
| POST | `/api/v1/admin/admissions/scholarship-applications/on-behalf` | review | `{ applicationId:12,schemeId:4,requestedPercent:25,needAssessment:{monthlyFamilyIncome:50000},rationale:"Need review" }` | application |
| POST | `/api/v1/admin/admissions/scholarship-applications/:scholarshipApplicationId/appeal-decide` | appeal_decide | `{ decision:"APPROVED",note:"Appeal supported by new documents" }` | appeal decision |
| GET | `/api/v1/admin/admissions/scholarship-awards` | view | query `applicationId`, `schemeId`, `status`, `page`, `pageSize` | paginated awards |
| POST | `/api/v1/admin/admissions/scholarship-awards/propose-merit/:runId` | propose | `{}` | `{ dryRun:true,proposals:[...],rejected:[...] }` |
| POST | `/api/v1/admin/admissions/scholarship-awards/commit-merit/:runId` | commit | `{ chunkSize:50 }` | `{ runId,committed,repeated,rejected }` |
| POST | `/api/v1/admin/admissions/scholarship-awards/:awardId/revoke` | revoke | `{ reason:"Applicant withdrew" }` | revoked award |
| POST | `/api/v1/admin/admissions/scholarship-awards/:awardId/accept` | view | `{ accept:true }` | accepted/declined award |
| POST | `/api/v1/admin/admissions/scholarship-awards/:awardId/over-award-check` | view | `{}` | `{ allowed,termFees,concessions }` |
| POST | `/api/v1/admin/admissions/scholarship-awards/:awardId/letters` | view | `{}` | PDF |
| GET | `/api/v1/admin/admissions/scholarship-awards/:awardId/letters` | view | none | letter version history |
| GET | `/api/v1/admin/admissions/scholarship-award-letters/:letterId/pdf` | view | none | PDF |

Existing review/award/status endpoints remain:

- `POST /api/v1/admin/admissions/scholarship-applications/:id/review`
- `POST /api/v1/admin/admissions/scholarship-applications/auto-evaluate/:applicationId`
- `POST /api/v1/admin/admissions/scholarship-awards/:id/respond`
- `POST /api/v1/admin/admissions/scholarship-awards/:id/status`
- Applicant `POST /api/v1/student/scholarship-awards/:id/respond`
- Applicant `POST /api/v1/student/scholarship-applications/:id/appeal`
- Applicant `POST /api/v1/student/scholarship-awards/:awardId/reinstatement-request`

Applicant appeal request example:

```json
{
  "reason": "Household documents were updated",
  "supportingDocumentIds": [18, 19]
}
```

## Disbursement and renewal

| Method | Path | Permission | Request JSON example | Response |
|---|---|---|---|---|
| POST | `/api/v1/admin/admissions/applications/:applicationId/scholarship-disbursement/preview` | award.view | `{}` | `{ applicationId, items:[...] }` |
| POST | `/api/v1/admin/admissions/applications/:applicationId/scholarship-handover` | award.commit | `{ studentUserId:44 }` | entitlement/handover rows |
| POST | `/api/v1/admin/admissions/scholarship-renewal/dry-run` | renewal.view | `{ termSemesterId:5 }` | `{ dryRun:true,items:[...] }` |
| POST | `/api/v1/admin/admissions/scholarship-renewal/run` | renewal.run | `{ termSemesterId:5 }` | `{ repeated,runId,summary }` |
| GET | `/api/v1/admin/admissions/scholarship-renewal/results` | renewal.view | query `termSemesterId,page,pageSize` | paginated results |
| POST | `/api/v1/admin/admissions/scholarship-renewal/results/:resultId/override` | renewal.override | `{ outcome:"RENEWED",reason:"Verified approved exception" }` | override result |
| POST | `/api/v1/admin/admissions/scholarship-reinstatements/:requestId/decision` | renewal.run | `{ decision:"APPROVED",note:"Academic improvement verified" }` | reinstatement decision |
| POST | `/api/v1/admin/admissions/scholarship-awards/:awardId/suspend` | award.revoke | `{ reason:"Probation" }` | suspended award |
| GET | `/api/v1/admin/admissions/scholarship-reports` | report.view | none | renewal outcomes and budget utilization |

Renewal outcomes: `RENEWED`, `WARNING`, `SUSPENDED`, `REVOKED`.

Renewal is idempotent per term and run key. Repeating `run` for a completed term returns `repeated=true`.

## Offer and fee integration

- Offer letter HTML/PDF includes scholarship benefit text for active/pending/suspended awards.
- Enrollment invoice preview and create responses include `scholarships`.
- Accepting an award creates or reuses the existing Finance concession/fee adjustment; do not post a separate concession from the frontend.
- Revocation reverses Finance concession adjustments through the backend.
- Enrollment handover returns admission entitlement rows and Finance concession status; the frontend must not write SIS records directly.

## State diagrams

### Application

```text
APPLIED -> UNDER_REVIEW -> DOCUMENTS_REQUIRED -> RECOMMENDED -> APPROVED
                                                         -> REJECTED -> APPEAL_REQUESTED -> APPEAL_APPROVED
                                                                                     -> APPEAL_REJECTED
                                                         -> WITHDRAWN/CANCELLED
WAITLISTED can return to APPLIED/UNDER_REVIEW through an admin review.
```

### Award

```text
PENDING_ACCEPTANCE -> ACTIVE -> SUSPENDED -> ACTIVE
                            -> REVOKED
                    -> DECLINED
ACTIVE -> COMPLETED/EXPIRED
PENDING_ACCEPTANCE -> REVOKED
```

### Renewal

```text
ACTIVE
  -> RENEWED
  -> WARNING -> ACTIVE or REVOKED after configured probation terms
  -> SUSPENDED -> reinstatement APPROVED -> ACTIVE
  -> REVOKED -> reinstatement APPROVED -> ACTIVE
```
