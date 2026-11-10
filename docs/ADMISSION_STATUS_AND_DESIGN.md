# Admission backend: status and design

State reviewed 10 November 2026. The data model, rules engines and most business services are in place. A partial HTTP layer, refund preview/request service, admission flow orchestration, and hooks into the existing offer/enrollment controllers have since been added. The full endpoint contract in `CODEX_1_BACKEND_ADMISSION.md` is **not yet implemented**. See `ADMISSION_API.md` for implemented routes and explicit gaps.

## What the system did before

Direct admission only: application → review → verified → decision → offer → accept → enrollment request → approve (creates the student account) → student activates. Student number was `NB-YYYY-<userId>`. Only the application processing fee existed (one voucher per application). No tuition fees, scholarships, international applicants, seats, waitlist, refunds, or conditional admission.

## What exists now

Migrations `037`–`043` (111 tables on a fresh database), models in `models/admissionManagement.ts`, 16 files in `services/admission/`, unit tests in `tests/admission-engines.test.ts`.

| Area | Tables | Built |
|---|---|---|
| Applicant classification and offline intake | columns on `admission_applications`, `application_documents`, `admission_fee_vouchers`, `program_admission_sessions`, `academic_records`; `admission_inquiries` | schema, model |
| International | `international_applicant_details` | schema, model, passport rule, condition generation |
| Conditions (pending results, equivalence within N days, visa, NOC, English, undertaking, guardian, originals) | `admission_conditions` | schema, generation, auto-verify, expiry, stage gates |
| Duplicates | `admission_duplicate_flags` | detection by CNIC, passport, phone+DOB, against applicants and enrolled students |
| Seats and waitlist | `program_seat_quotas`, `admission_seat_allocations`, `admission_waitlist_entries` | hold / confirm / release, quota release date, ranked waitlist, next-in-line |
| Fees | `fee_heads`, `exchange_rates`, `fee_structures`, `fee_structure_items`, `installment_plans`, `fee_sponsors`, `admission_fee_assessments` (+lines), `fee_challans` (+lines), `fee_payments`, `applicant_fee_credits` | assessment engine, installments, late fees, multi-currency, payments (counter, bank, cheque, pay order, wire, sponsor, credit), verification, overpayment credit, enrollment payment gate |
| Scholarships and adjustments | `scholarship_schemes`, `scholarship_merit_bands`, `scholarship_applications`, `scholarship_awards`, `fee_adjustments` | eligibility, merit bands, stacking/exclusivity/caps, approval tiers, maker-checker, award lifecycle, reassessment, waivers |
| Refunds, deferrals, transfers, letters | `refund_policies`, `admission_withdrawals`, `refund_requests` (+lines), `admission_deferrals`, `admission_credit_transfer_requests` (+lines), `admission_letters` | refund engine and letters; tables only for the rest |
| Student ID and admission record | `student_id_formats`, `student_id_sequences`, `student_id_registry`, `student_admission_records` | template engine, locked per-scope sequence, never-reused registry |
| Settings | `admission_settings` (one row) | schema, loader |

Seeded reference data: 12 fee heads, a default refund policy, a default student number format `{SESSION}-{PROGRAM}-{SEQ:4}` (for example `F26-BSCS-0001`).

## Key design decisions

1. **Opt-in strictness.** Offerings have `strict_admission_controls`. When false (the default for every offering that existed before the migration) the old flow behaves exactly as before: no seat limits, conditions, duplicate blocking or fee gate. New offerings default to true.
2. **Seats.** A seat is HELD when an offer is issued, CONFIRMED at enrollment approval, RELEASED on decline, expiry, withdrawal or rejection. OPEN_MERIT is the remainder after reserved quotas; unused reserved seats join the open pool after the quota's release date. Releasing a seat promotes the next waitlisted applicant.
3. **Gates.** `evaluateApplicationGate(applicationId, 'OFFER' | 'ENROLLMENT')` returns blockers. Enrollment (student ID creation) needs: accepted offer, held seat, no open duplicate flag, conditions required before enrollment verified or waived, no overdue condition, issued fee assessment with the enrollment payment satisfied, and international passport validity.
4. **Conditions.** Auto-generated per applicant (international, foreign qualification, under 18, awaited result, originals not sighted). Each has `required_before` (OFFER, ENROLLMENT, CLASSES_START) and a deadline. Awaited results are modelled as provisional marks flagged `result_status = AWAITED` plus a RESULT_PENDING condition.
5. **Money.** All arithmetic in integer minor units. Challans reconcile to the paisa. Percent adjustments are computed on gross and never compound; combined discounts cannot push a line below zero. Re-assessment supersedes the old version and turns money already paid into a credit applied to the new challans.
6. **Approvals.** Maker-checker: the approver must differ from the recommender/requester unless `allow_self_approval`. Authority comes from `request.authenticatedRole`: awards above the scheme's tier, and adjustments above `admin_adjustment_authority_percent`, need `SUPER_ADMIN`.
7. **Student ID.** Published, effective-dated format; sequence row locked inside the enrollment transaction; registry remembers voided numbers so a number is never issued twice.
8. **Audit.** Uses the existing `audit_logs` table.

## Verified

* Earlier hand-off verification reported a clean type-check, migration checks, 18 engine test groups, and 257 academic E2E checks. In the current workspace, after these edits, `npx.cmd tsc --noEmit` completes cleanly.
* Current engine test execution is blocked before tests run: Node 24 exits from `os.userInfo()` with `uv_os_get_passwd returned ENOMEM`. No current passing test count is claimed.

## Not verified / not built

* The DB-backed services, including the newly added `refundService` and `flowService`, have not been exercised through database-backed HTTP tests.
* `admissionManagementRoutes.ts` currently includes gate checks, duplicate detection, condition retrieval/sync, seat lookup, refund preview, applicant condition/refund retrieval, international detail retrieval, and applicant withdrawal request creation. Configuration CRUD, fee/payment operations, scholarship review, withdrawal/refund decisions and payout, deferral, credit transfer, letters/records, reports, and many other contract routes remain unimplemented.
* Flow hooks cover offer preparation, assessment creation after acceptance when a fee structure is found, one-acceptance-per-applicant offer closure, releasing seats and waitlist promotion, student number/admission record creation, and a basic maintenance routine. Enrollment cohort assignment, the complete maintenance workflow/scheduler, and the full notification event set remain incomplete.
* The legacy-flow compatibility requirement has not been verified by an HTTP E2E run. New gates are guarded by `strict_admission_controls` in the added service paths.
* No card/online payment gateway exists; `ONLINE_GATEWAY` is a placeholder method.
* `students_user.account_status` is a `VARCHAR(30)` in the checked-in model/migration rather than a constrained enum; allowed lifecycle values still need university confirmation before implementing withdrawal deactivation.

## Assumptions to confirm with the university

* **Refund schedule.** Seeded as 100% to day 7, 50% to day 15, then 0%, admission fee and tax non-refundable, security refundable on clearance. Pakistani universities differ and the HEC national refund policy has been revised; replace it with the policy your academic council approved.
* International requirements follow the common pattern at Pakistani private universities (passport valid six months past classes, student visa, HEC NOC, IBCC/HEC equivalence within 60 days of the offer, English proficiency or exemption, medical clearance, signed undertaking). The 60 days and six months are settings.
* Scholarship categories follow what private universities publish (merit bands, need-based, orphan, hafiz-e-Quran, kinship/sibling, employee and armed-forces ward, sports, disability, gender-targeted, externally funded such as HEC or PEEF). No scheme is seeded because amounts and eligibility are university policy.
* The default admin approval limit is 25% (`admission_settings`).

## References used for the design

International admission: DUET foreign student admissions, Habib University, Iqra University, Jinnah University, SUIT. Scholarships: HITEC, ITU scholarship policy, University of Sargodha financial aid, UMW. Refunds: DUET, CUST, ITU, LUMS and HITEC refund policies and the HEC refund policy copy. Student numbers: IUB uniform registration numbers.
