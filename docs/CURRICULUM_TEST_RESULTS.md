# Curriculum Test Results

Date: 2026-11-10. Tests used the real backend/database where an endpoint exists. No rows were
inserted directly to simulate student progression.

| Case | Expected | Actual | Result |
|---|---|---|---|
| Full curriculum validation | Each version validates through API | Prior run: 14 HTTP 200 validations; final read-only check reports BSEE 136/136, but final API retry was rate-limited | PARTIAL |
| Re-run population | No duplicates | Second run created zero duplicate curriculum/semester/allocation/offer rows | PASS |
| Offering list/filter | Real generated offerings returned | Generated offerings and sections were created idempotently | PASS |
| Invalid offering payload | 400 validation response | Covered by existing API negative checks | PASS |
| Duplicate offering | 409 conflict | Controller enforces course/semester/purpose uniqueness; live duplicate retest not completed in this pass | NOT RUN |
| Unauthenticated offering access | 401 | Not re-run in this pass | NOT RUN |
| Normal student progression | Semester 1 completion permits semester 2 | No student course-registration/progression route exists | NOT SUPPORTED |
| Prerequisite enforcement | Missing prerequisite rejected | No registration/enrollment endpoint exists | NOT SUPPORTED |
| Corequisite enforcement | Lab cannot be taken alone | No registration endpoint; generated full versions have no new lab-pair flow | NOT SUPPORTED |
| Credit-hour overload | Overload blocked/overridden | No student registration endpoint | NOT SUPPORTED |
| Failed-course repeat | Second attempt preserved | No academic-attempt/grade enrollment API | NOT SUPPORTED |
| Section capacity | Full section rejects/waitlists next student | No student section-enrollment API | NOT SUPPORTED |
| Elective pool selection | Only configured pool selectable | No student elective-selection API; elective groups are not exposed by the current flow | NOT SUPPORTED |
| Full-programme completion | Credits and gaps reported | No completion/progression service endpoint | NOT SUPPORTED |
| Cross-programme isolation | Course options isolated | No student registration endpoint | NOT SUPPORTED |
| Publish incomplete curriculum | Publication rejected | Not attempted; versions deliberately left DRAFT pending BSEE review | NOT RUN |
| Invalid curriculum/course IDs | Consistent 400/404 | Existing curriculum endpoint validation was not re-run in this pass | NOT RUN |

## Blocking backend gap

The backend has administration routes for curriculum versions and course offerings but no route
group/controller/service for student course enrollment, academic attempts, grades, progression,
elective selection, waitlisting, or programme completion. Implementing those would require product
and schema decisions, so the frontend/test layer must not pretend these workflows exist.
