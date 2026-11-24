# Backend module research and decisions

This list is for the remaining admission, academic, and staff/faculty-management flow work. Items marked **decision** need the university's policy before implementation; items marked **verification** need database or end-to-end evidence.

## Admission

- **Decision:** Define the authoritative application state machine, including allowed transitions for draft, submitted, verified, eligible, offer, accepted, enrolled, deferred, withdrawn, rejected, and waitlisted states.
- **Decision:** Confirm whether one applicant may accept more than one offer across sessions, and what happens to other offers and held seats.
- **Decision:** Confirm seat-allocation rules: quota priority, open-merit fallback, concurrency behavior, waitlist ranking ties, offer validity, and automatic promotion frequency.
- **Decision:** Define fee policy: assessment snapshot timing, fee changes after an offer, late fees, overpayment credit expiry, refunds, sponsor payments, currency conversion, and payment-verification maker/checker rules.
- **Decision:** Define scholarship authority limits, escalation rules, award revocation after payment, and whether a scholarship can change an already-issued assessment.
- **Decision:** Confirm required international-admission evidence: passport/visa/equivalence, deadlines, refusal/deferral behavior, and privacy/masking requirements.
- **Decision:** Confirm student-ID numbering policy: format changes, retries, voided IDs, legacy IDs, and whether IDs are allocated at offer, acceptance, or enrollment.
- **Verification:** Run fresh and legacy migration tests, foreign-key/orphan checks, retry/idempotency tests, seat-concurrency tests, payment rollback tests, and applicant cross-access tests.
- **Scope gap:** Confirm whether inquiry capture/conversion, interview/test scheduling, merit-list publishing, receipt printing, and admission notifications are required in this release.

## Academic

- **Decision:** Define the academic calendar model: year/semester dates, overlapping terms, summer terms, withdrawals, freezes, and late registration.
- **Decision:** Define curriculum governance: who may draft/review/approve/publish, effective-date overlap behavior, supersession, and whether enrolled cohorts are pinned permanently to a curriculum version.
- **Decision:** Confirm HEC/programme-structure rules and enforcement mode for each degree type, including credit, semester, contact-hour, and elective constraints.
- **Decision:** Define course-offering lifecycle: generated vs manually created offerings, sections, capacity, instructor assignment, cancellation, and student registration windows.  
- **Decision:** Define progression rules: prerequisites/corequisites, repeated courses, probation, transfer credits, maximum duration, CGPA thresholds, and graduation eligibility.
- **Decision:** Confirm academic records still required beyond the current structure APIs: student enrollment, timetable, attendance, assessments, grades, transcript, promotion, and graduation/clearance.
- **Verification:** Test every workflow transition and confirm history rows preserve the exact previous and next status; test effective-date overlap and concurrent publish requests.

## Staff and faculty management

- **Decision:** Define employee lifecycle and ownership: recruitment, appointment, probation, activation, transfer, suspension, separation, rehire, and employee-number reuse rules.
- **Decision:** Define organization scope: faculty/school/department/unit hierarchy, cross-unit appointments, delegated HR permissions, and data visibility by unit.
- **Decision:** Confirm qualification and eligibility rules for each position, strict vs advisory enforcement, equivalence/foreign qualification treatment, and override authority.
- **Decision:** Define teaching workload rules: credit-hour formula, contact hours, co-teaching, supervision, research/service credit, overload approval, and semester boundaries.
- **Decision:** Define attendance/leave rules: workweek and holidays, half-day calculation, leave accrual/carry-forward/expiry, probation eligibility, approval steps, substitute requirements, and teaching-conflict handling.
- **Decision:** Define payroll rules: pay periods, proration, allowances/deductions, tax/pension rules, arrears, approvals, lock/reopen policy, and salary privacy.
- **Decision:** Define appraisal/tenure rules: cycle, scoring, evidence, reviewer chain, appeals, confirmation, and separation consequences.
- **Verification:** Use the existing configured CMS database only. Do not seed or migrate as part of routine verification; database-backed tests require explicit opt-in and unique fictional fixtures with cleanup limited to their own rows. Test transaction rollback, duplicate employee numbers, permission boundaries, sensitive-field masking, payroll immutability, leave approval concurrency, and audit completeness without changing existing records.

## Information to send before the next implementation pass

1. University admission policy or a state-transition table.
2. Academic regulations/curriculum and grading rules, including HEC constraints applicable to your institution.
3. HR policy documents for recruitment, appointments, leave, attendance, workload, appraisal, payroll, and separation.
4. Required user roles and approval authority matrix.
5. A sanitized sample of fee structures, quotas, scholarship rules, academic programmes, and staff categories.
6. Which scope gaps are required now versus explicitly deferred.

