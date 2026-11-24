TASK: END-TO-END IMPLEMENTATION AUDIT (database, backend, frontend) FOR ACADEMIC, ADMISSION, SCHOLARSHIP, FEES, INTERNATIONAL ADMISSION AND STUDENT ID CREATION

You are an independent auditor. Decide, with evidence, whether each capability listed below is fully implemented from the database through the backend to the frontend, and whether it works when exercised from the user interface down to the database. Work in AUDIT MODE: do not change product code. You may create files only under an `audit/` folder (scripts, fixtures, screenshots, reports). If you find a bug, record it; do not fix it.

WORKSPACE
Both repositories must be available: the backend repo (Node, Express, TypeScript, Sequelize, MySQL) and the frontend repo (React, TypeScript, Redux Toolkit, Tailwind). If you cannot see both, say so first and stop. Use only the existing configured CMS database; do not create or switch to a throwaway/test database, and preserve existing data. Do not print secrets.

REFERENCE MATERIAL (read first, in the backend repo's docs folder)
ACADEMIC_STRUCTURE.md, ADMISSION_STATUS_AND_DESIGN.md, CODEX_1_BACKEND_ADMISSION.md (contains the full API contract the backend was asked to implement), CODEX_2_FRONTEND_ADMISSION.md (what the frontend was asked to implement), docs/ADMISSION_API.md if it exists. Treat these as claims to verify, not as proof. A claim in a document or a commit message is not evidence; code that runs is.

DEFINITION OF "FULLY IMPLEMENTED"
A capability is DONE only if all of these hold, each with evidence:
1. Database: a migration creates it with sensible types, constraints, foreign keys and indexes, and it applies on both a fresh database and a database with legacy data.
2. Backend: model, service logic, controller, route, input validation, authorization, transaction use, audit logging, and correct error codes.
3. Frontend: API module, route, sidebar entry, screen with every field the backend accepts, loading/empty/error/conflict states, backend messages shown, no client-side recalculation of money, no mock data.
4. Tests: automated test coverage, and you have run it.
5. Live proof: you executed the scenario through the real UI (use Playwright or equivalent if available; otherwise drive the API exactly as the UI does and say that no browser was used) and confirmed the resulting database rows.
Mark each layer DONE, PARTIAL, MISSING or BROKEN. Mark every finding VERIFIED (you ran it) or INFERRED (you only read code). Never write DONE for something you did not run.

CAPABILITIES TO AUDIT
A. Academic
1. Degree types with award level; HEC structure rules (effective-dated, published rules locked, advisory vs strict enforcement); seeded defaults.
2. Programmes with structured duration, semesters, intake terms, status, accreditation; HEC warnings on save.
3. Courses: theory plus practical credit split (3 (2+1)), course type rules, non-credit courses, summer eligibility, credit change blocked once in a reviewed or published curriculum.
4. Curricula and versions: semesters 1..N, typical season, classifications, elective groups, validation, HEC compliance, submit/approve/publish workflow.
5. Academic calendar: Fall/Spring/Summer seasons, one season per year, summer rules, teaching-week warnings.
6. Cohorts (entry term or date range), pathways (ADP to BS, exit award, lateral entry), course offerings with sections (summer: repeat/remedial needs reason), offering suggestions and generation from cohorts, programme requirements.
7. Course outline (admin and public, published only), academic structure overview.
8. Admission session links to academic year, intake semester and curriculum version.
B. Admission, online and offline
9. Online application: draft, documents, submit, review, verify, decision, offer, accept, enrollment request, approval, account activation (existing flow must still work).
10. Offline/walk-in: manual application with paper form number, received by/at, intake channel, originals sighted, counter cash payment and receipt, applicants without e-mail, inquiries (leads) and conversion.
11. Applicant classification: domestic, overseas Pakistani, international; admission category/quota; entry type fresh, lateral, transfer; semester entry with pathway.
12. Seats: quotas, hold at offer, confirm at enrollment, release on decline/expiry/withdrawal/rejection, open-merit remainder, unused quota release date, waitlist ranking, automatic promotion, concurrency safety.
13. Duplicate detection (CNIC, B-form, passport, phone plus date of birth) against applicants and enrolled students, and blocking until cleared.
14. Conditions: awaited result with deadline, equivalence within N days of offer, English proficiency or exemption, visa, HEC NOC, medical clearance, signed undertaking, guardian undertaking for minors, originals; stage gates (offer, enrollment, classes start); overdue handling and automatic withdrawal request.
15. One acceptance per applicant, offer expiry job, offer validity default.
C. International
16. Passport rules (validity beyond classes start), visa lifecycle, NOCs, IBCC/HEC equivalence, English test, funding source, sponsor, medical, arrival, residence permit; USD fees and exchange rates; visa support letter.
D. Fees and payments
17. Fee heads, fee structures per programme and fee group and currency, items (fixed, per credit hour, percent of tuition), optional heads, installment plans, assessments (versioned), challans, late fees and waiver, due-date extension.
18. Payments: counter cash, bank deposit, transfer, cheque, pay order, draft, wire, sponsor, credit; verification queue; reject/bounce/reverse; overpayment credit; multi-currency; enrollment payment gate rules.
E. Scholarships and adjustments
19. Schemes of every category, funding source and sponsor, eligibility rules, merit bands, benefit types, duration, continuation criteria, stacking, exclusivity, caps, seat scope, approval tiers.
20. Applications: apply (online and on behalf), review, recommend, approve, reject; maker-checker; super-admin authority; awards (accept, decline, suspend, revoke); reassessment of an issued assessment (paid money becomes credit).
21. Manual adjustments: discount, waiver, surcharge, correction, processing-fee waiver, late-fee waiver, credit-transfer rebate with authority limits.
F. Exit paths
22. Credit transfer for transfer and lateral entry; withdrawal; refund calculation by day, reason and fee head; refund approval and payout; deferral with credit and completion.
G. Completion
23. Student ID: published effective-dated format, template validation and preview, locked per-scope sequence, never-reused registry, void; student admission record linking programme, curriculum version, cohort, entry term, quota, assessment and awards; cohort assignment; letters (offer, conditional offer, confirmation, visa support, scholarship award, fee assessment, waitlist, rejection, withdrawal); notifications; audit trail; reports (funnel, seats, collections, scholarships, international, conditions, refunds); settings.

METHOD
Step 1. Inventory. List migrations, models, services, controllers, routes, frontend routes, sidebar entries, API modules and tests. Count them.
Step 2. Static checks. Backend and frontend: typecheck, lint, build. Record every error.
Step 3. Database audit. Create two databases: fresh (all migrations) and legacy (the first 36 migrations, with sample legacy applications inserted, then upgrade). Write a script that compares information_schema with every Sequelize model attribute (table, column, type, nullability, enum values) and with every zod enum in controllers and every enum or union type in the frontend; report mismatches. Review foreign keys, unique indexes and ON DELETE choices for orphan risk. Run orphan queries.
Step 4. Contract audit. Extract the route table from the backend and compare it with docs/ADMISSION_API.md and CODEX_1 contract; extract every API call from the frontend. Produce three lists: contract endpoints missing in the backend; backend endpoints never called by the frontend; frontend calls whose URL, method, payload field names or enum values do not match the backend.
Step 5. Run every existing test (engine unit tests, academic end-to-end, admission end-to-end if present). Record counts and failures. Do not trust previously reported counts.
Step 6. Live scenarios through the UI (or the API calls the UI makes). For each, record the steps, the observed result, and the database rows that prove it:
  S1 Online domestic applicant to student ID. S2 Offline walk-in with cash at the counter and originals sighted. S3 International applicant with all conditions, passport too close to expiry (must be blocked), then corrected. S4 Awaited result, then final result below the minimum percentage. S5 Quota seats exhausted, waitlist, decline then promotion; offer expiry then promotion. S6 Same person admitted to two programmes (one acceptance). S7 Scholarship: ineligible with reasons, merit band, stacking and exclusivity, award above admin authority, same-user approval blocked, reassessment after part payment. S8 Installments, overdue, late fee, late-fee waiver, due-date extension. S9 Overpayment credit applied to the next challan; USD payment with exchange rate. S10 Withdrawal before classes, on day 10, and after the window; university-error refund; refund approval and payout. S11 Deferral and completion with credit moved. S12 Lateral entry through a pathway with credit transfer. S13 Duplicate flag blocks the offer until cleared. S14 20 concurrent enrollment approvals produce 20 distinct student numbers; two concurrent seat holds on the last seat. S15 Legacy offering with strict controls off behaves like the old flow. S16 Academic: create a 4-year programme with a compliant curriculum, run compliance, publish, create a cohort, generate offerings for Fall, add a summer repeat offering, view the public course outline.
Step 7. Negative and security tests. Applicant reading or writing another applicant's data; applicant calling admin endpoints; ADMIN doing a SUPER_ADMIN-only approval; same user recommending and approving; mass assignment (unknown fields rejected); invalid ids; oversize input; duplicate submissions (double click, retry) for payments, offers and enrollment approval; money rounding (paisa-exact totals); date edge cases (deadline day, time zones); transaction rollback (force a failure mid-way and confirm nothing is half written); CNIC and passport masking in lists; no secrets or tokens in responses or logs.
Step 8. Frontend review beyond screens existing: every enum value the backend returns has a label; every backend error message is surfaced; no hard-coded fee, refund, scholarship or student-number logic; currency shown with every amount; loading, empty, error and conflict states; print views for challans, receipts and letters; sanitised HTML for letters; route guards; sidebar groups for Admission and Academic with their sub-items; keyboard and mobile basics; no leftover mock imports on these screens.
Step 9. Edge-case checklist. For each item answer IMPLEMENTED, PARTIAL or MISSING with evidence: applicant without e-mail; minor applicant; same CNIC in two sessions; applicant already enrolled; changing programme after offer; offer extended; quota seat released to open merit; seat count lowered below allocations; scholarship with fixed amount and sponsor funding; scholarship revoked after payment; fee structure changed after assessment; exchange rate change after assessment; partial payment then withdrawal; payment bounced after enrollment; refund to sponsor; deferral across fee-structure changes; student ID format changed mid-cycle; voided student number; international applicant whose visa is refused; equivalence not delivered in time; transfer credit above the pathway limit; summer-intake programme; diploma and short-course admission without semester dates.
Step 10. Compare against what a private university would reasonably expect from an admission system and list capabilities that are absent from the plan altogether (for example entry test, interview scheduling, hostel allotment, bulk import, merit list generation, online payment gateway, e-mail or SMS sending, document OCR). Keep this list separate from defects.

DELIVERABLES (under audit/)
1. AUDIT_REPORT.md containing: a one-page verdict; a table per area with one row per capability and columns Database, Backend, Frontend, Tests, Live proof (DONE, PARTIAL, MISSING, BROKEN) plus evidence links as file path and line; the defect list with ID, severity (BLOCKER, HIGH, MEDIUM, LOW), layer, VERIFIED or INFERRED, reproduction steps, expected versus actual, and the suggested fix; results of every run command with counts; the contract mismatch lists; the edge-case checklist; the out-of-plan list; a risk register; and an ordered fix plan with relative effort (S, M, L) that respects dependencies.
2. matrix.csv with the same rows as the tables so it can be filtered.
3. All scripts, fixtures and screenshots used, with a README that reproduces every run from a clean checkout.

RULES FOR THE REPORT
- Be specific and blunt. Do not soften a missing feature as "partial" to be polite; use MISSING.
- Quote the failing output for every BROKEN item.
- Distinguish defects (it exists but is wrong) from gaps (it was planned and is not there) from out-of-plan ideas.
- State the exact commands, data and versions you used.
- If you could not run something, say why and mark it NOT RUN; do not guess.
- End with a plain statement: is the system ready for a pilot admission cycle, yes or no, and the minimum list of items that must be fixed first.

KNOWN RISK AREAS TO PROBE FIRST (do not assume they are broken; verify)
- The database-backed admission services were written before the controllers and had been type-checked and unit-tested only for the pure engines. Hooks into the existing offer, enrollment and application controllers may be missing or incomplete.
- A catch-all route POST /admin/admissions/applications/:id/:action in the existing admission routes can swallow new routes if the new router is mounted after it.
- Offerings created before the migration have strict_admission_controls false; confirm the legacy flow is unchanged and that new offerings default to strict.
- Maker-checker and authority rules need two distinct admin users and an ADMIN role that may not exist by default.
- students_user.account_status allowed values for withdrawn students.
- The seeded refund schedule and the HEC default values are starting points; confirm they are labelled as such in the UI and documents, and that they are editable.
- No online payment gateway, e-mail or SMS exists; confirm the UI does not offer card payment and does not claim to send messages.
- DECIMAL and JSON columns returning strings from MySQL; confirm numbers and objects arrive typed correctly in API responses and in the UI.
- The academic course credit freeze, curriculum compliance and public outline must still pass the academic end-to-end suite (257 checks) after the admission changes.
