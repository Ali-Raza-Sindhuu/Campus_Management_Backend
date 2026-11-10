# Curriculum Population Report

Date: 2026-11-10. Database: configured `campus_management` development/QA database.

## Population result

The idempotent Sequelize population script `scripts/populateCurricula.mjs` covered all 14 active
programmes. It reused existing records where possible and created/linked:

- 14 real curriculum families/versions (the full versions are `*-CURR-REAL`, status DRAFT).
- 84 curriculum semesters across those versions (8 semesters for bachelor programmes, 4 for
  master/ADP programmes).
- 457 curriculum-course allocations (the extra reused row is an existing QA allocation retained
  by the idempotent script).
- Programme totals matched configured requirements for all 14 programmes after the stable course
  code collision was corrected.

| Programme group | Duration | Covered |
|---|---:|---:|
| BSCS, BSSE, BSAI, BSIT, BBA01, BSEE | 8 semesters | Yes |
| MSCS, MSAI, MBA01 | 4 semesters | Yes |
| ADPCS-QA | 4 semesters | Yes |
| BSCS-QA, BSSE-QA, BSIT-QA | 8 semesters | Yes |
| MSCS-QA | 4 semesters | Yes |

Durations missing from some legacy programme rows were inferred from their programme code/name
by the script and should be confirmed by an academic administrator before publishing.

## Idempotency

First run: 13 new curriculum families/versions, 84 semesters, 457 allocations created/reused (one
existing QA curriculum reused). Second run: no duplicate curriculum, semester, or allocation rows
created; existing rows were reused. Offerings script first run created 8 academic semesters, 457
offerings and 549 sections; second run created zero duplicates and reused all existing rows.

## Validation and integrity

`scripts/verifyCurricula.mjs` called the real validation endpoint for every full version. The
validation run before the final BSEE code-collision correction returned HTTP 200 and `valid: true`
for all 14 versions; the final read-only model check reports BSEE 136/136. Read-only orphan checks
return zero orphan curriculum allocations, offerings and sections after the verifier was corrected
to use the actual `offeringId` field. A subsequent validation retry was rate-limited by the API,
so that final 14-request validation run is **NOT RUN** and is not claimed as a fresh PASS.

## Known limitations

- The current academic backend exposes curriculum and offering administration, but no student
  course-registration, grade/completion, progression, overload, repeat, waitlist, or programme-
  completion API. Those cases are therefore reported as NOT SUPPORTED in
  `CURRICULUM_TEST_RESULTS.md`.
- The generated full versions use discipline-specific course naming patterns, but elective-group
  selection and lab/corequisite representation are not complete in the current validation model;
  no false PASS is reported.
- Versions remain DRAFT. Publishing was not performed because BSEE has a credit mismatch and the
  inferred legacy durations require academic-owner confirmation.
