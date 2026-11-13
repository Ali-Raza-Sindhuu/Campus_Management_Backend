# Curriculum and Course Management — Phase 2 Audit Report

Date: 2026-11-13

## Scope

This phase audits and completes the existing Curriculum and Course Management backend. It does not introduce attendance, examinations, GPA calculation, transcripts, staff/faculty management, or an external LMS integration.

## Completed functionality

- Course master CRUD remains in place with validation for code/name uniqueness, active status, credit-hour split, course type, department ownership, and safe deactivation.
- Course master administration now supports bounded pagination, offset, text search, department filtering, and status filtering.
- Prerequisite, corequisite, and equivalency management remains available. New prerequisite edges are checked for self-reference, duplicates, and circular dependency chains.
- Curriculum versions support effective dates and an optional effective admission session. The selected admission session is validated before persistence.
- Curriculum versions retain the existing draft, review, approval, publication, supersession, and archival workflow.
- Curriculum semester, course allocation, elective-group, credit-limit, HEC-rule, and prerequisite validation remain enforced.
- Course offerings now support programme, curriculum-version, admission-session, offering-code, and registration-window scope.
- Offerings have explicit lifecycle transitions, including completed status; an offering cannot be opened without a section.
- Offering list responses support bounded pagination, search, semester/course/programme/session/status/purpose filters, and term-type filtering.
- Course offering sections support names, capacity checks, duplicate-code protection, and protection against reducing capacity below current registrations.
- Existing cohort-demand suggestions and regular-term offering generation remain available; summer offerings remain explicitly demand-driven.
- Programme cohort sections support CRUD, enrollment-aware capacity checks, and protection against deleting referenced sections.
- Programme approved intake capacity and default section capacity are persisted and used by admission academic grouping.
- Admission handover continues to create/reuse cohorts, allocate sections transaction-safely, and create a new section when available sections are full.
- Academic RBAC role aliases are wired for Academic Manager, Faculty Dean, Department Head, and Academic Officer; existing admission roles remain supported.

## Migration

- `051-curriculum-course-management-completion.ts`
  - Adds curriculum-version effective admission session.
  - Adds programme/curriculum/session scope, offering code, and registration windows to course offerings.
  - Adds course offering section names.
  - Adds `COMPLETED` offering status.
  - Replaces the old course/semester/purpose-only offering index with an academic-scope index.
- Existing migrations `049` and `050` remain required for admission handover sections and programme capacity settings.

Run the migration in the configured environment with:

```text
npm.cmd run migrate
```

## Verification

- TypeScript type-check: PASS
- ESLint: PASS
- Automated tests: PASS — 13 files, 85 tests
- Live MySQL migration execution: NOT VERIFIED in this workspace because no configured live database was available during the audit.
- Live concurrent offering/section creation: NOT VERIFIED against MySQL locking and index behavior.

## Remaining defects or limitations

1. The academic admin permission model still uses route-level role aliases in addition to existing `ADMIN` checks. If the deployment requires fine-grained per-action permissions, replace these aliases with explicit permission records and policy checks.
2. MySQL unique indexes allow multiple `NULL` values. The API performs scope-aware duplicate checks, but a production database should use normalized scope keys or additional generated/non-null scope columns if strict duplicate enforcement is required for unscoped offerings.
3. Migration 051 must be run against a copy of the production schema before release. Existing duplicate offerings or incompatible legacy enum/index definitions may require data cleanup.
4. Course offering and curriculum concurrency behavior is designed around Sequelize transactions and row locks, but requires an integration test against the target MySQL version and isolation level.
5. Email, payment, admission, and student-enrollment workflows are outside this Phase 2 report; this phase only consumes their existing academic structures and handover contracts.

## Explicitly out of scope

- Attendance
- Examination scheduling or marks
- GPA/CGPA calculation
- Transcript generation
- Staff/faculty management
- Moodle, Canvas, or any external LMS API
