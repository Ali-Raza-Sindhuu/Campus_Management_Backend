# Academic structure: HEC-aligned course outline

This document describes what was added to the academic module (migrations 033–036) and how the pieces connect. Staff, faculty and student modules are untouched.

## How everything connects

```mermaid
erDiagram
  ACADEMIC_UNIT ||--o{ DEPARTMENT : "faculty / school contains"
  DEPARTMENT ||--o{ PROGRAM : offers
  DEPARTMENT ||--o{ COURSE : owns
  DEGREE_TYPE ||--o{ DEGREE : classifies
  DEGREE_TYPE ||--o{ PROGRAMME_STRUCTURE_RULE : "HEC rules (effective-dated)"
  DEGREE ||--o{ PROGRAM : "is awarded by"
  PROGRAM ||--o{ CURRICULUM : has
  CURRICULUM ||--o{ CURRICULUM_VERSION : "versions (draft..published)"
  CURRICULUM_VERSION ||--o{ CURRICULUM_SEMESTER : "semester 1..N"
  CURRICULUM_SEMESTER ||--o{ CURRICULUM_COURSE : allocates
  CURRICULUM_SEMESTER ||--o{ ELECTIVE_GROUP : groups
  COURSE ||--o{ CURRICULUM_COURSE : "appears in"
  COURSE ||--o{ COURSE_PREREQUISITE : requires
  PROGRAM ||--o{ PROGRAMME_REQUIREMENT : "graduation requirements"
  PROGRAM ||--o{ PROGRAMME_PATHWAY : "ADP-BS, exit award, lateral entry"
  ACADEMIC_YEAR ||--o{ SEMESTER : "Fall / Spring / Summer"
  ACADEMIC_YEAR ||--o{ ADMISSION_SESSION : "intake year"
  SEMESTER ||--o{ ADMISSION_SESSION : "intake term"
  ADMISSION_SESSION ||--o{ PROGRAM_ADMISSION_SESSION : offers
  PROGRAM ||--o{ PROGRAM_ADMISSION_SESSION : "offered in"
  CURRICULUM_VERSION ||--o{ PROGRAM_ADMISSION_SESSION : "curriculum for intake"
  PROGRAM ||--o{ PROGRAMME_COHORT : "batches"
  CURRICULUM_VERSION ||--o{ PROGRAMME_COHORT : "curriculum followed"
  SEMESTER ||--o{ PROGRAMME_COHORT : "entry term"
  COURSE ||--o{ COURSE_OFFERING : "runs in a term"
  SEMESTER ||--o{ COURSE_OFFERING : "regular or summer"
  COURSE_OFFERING ||--o{ OFFERING_SECTION : sections
  OFFERING_SECTION ||--o{ SECTION_INSTRUCTOR : "HR teaching assignment"
  SECTION_INSTRUCTOR ||--o{ ACADEMIC_TIMETABLE_SLOT : teaches
  ACADEMIC_ROOM ||--o{ ACADEMIC_TIMETABLE_SLOT : hosts
```

Reading it top to bottom: a **faculty/school** contains **departments**; a department offers **programmes** and owns **courses**. A programme is an instance of a **degree** (BS, MS, ADP, Diploma …) whose **degree type** carries the **HEC structure rule**. A programme has **curricula**, each with **versions**; a version is a list of **programme semesters 1..N** that allocate courses with a **classification** (general education, domain core, capstone …). The **academic calendar** (year → Fall/Spring/Summer **semesters**) is linked to admission through **admission sessions** (intake year and term). A **cohort** binds *programme + curriculum version + entry term*, and the cohort's progress through the curriculum determines which **course offerings** each term needs. Summer terms hold only repeat/remedial/deficiency offerings unless an exception reason is recorded.

## What was missing and what was added

| Gap in the original backend | Added |
|---|---|
| Degree types had only free-text `level`; no rules per award | `degree_types.award_level` (short course, certificate, diploma, ADP, bachelor, PGD, master, MPhil, doctorate) and `programme_structure_rules` (effective-dated, published/draft, advisory or strict) |
| Programmes had a text duration and one credit number | `total_semesters`, min/max semesters, duration value + unit, contact hours, credit-bearing flag, entry requirement, accreditation body, programme status, delivery mode, intake terms |
| Courses had a single credit number | Theory/practical split (HEC `3 (2+1)`), course type, contact hours, numbering level, grading mode, credit-bearing and summer-eligible flags |
| Curriculum classifications were generic | Added interdisciplinary, domain core/elective, capstone, internship, thesis, remedial, non-credit |
| Programme semester ↔ calendar term was undefined | `curriculum_semesters.typical_season`, `semesters.season` (one term per season per year) |
| No batches/intakes | `programme_cohorts` (entry term, entry semester number, or explicit dates for short courses) |
| No ADP→BS, exit awards or lateral entry | `programme_pathways` |
| Nothing for "which course runs in which term / summer" | `course_offerings` + `course_offering_sections`, and term demand derived from cohorts |
| Admission sessions used free-text year and had no link to a curriculum | `academic_year_id`, `intake_semester_id`, and `curriculum_version_id` on the programme offering |
| `programme_requirements` table (migration 024) had no model, controller or routes, and the validation service did not compile | Model, CRUD, validate/publish/archive endpoints; the six type errors fixed |

## HEC defaults seeded (all editable)

Seeded as **published, advisory** rules effective 2023‑08‑01. Source notes are stored on each rule. Values that differ between universities are left empty (not enforced).

| Rule | Semesters | Credit hours | Notes |
|---|---|---|---|
| ADP | 4 | 60–72 | 30 general education + 30–42 major; load 15–18 (21 with approval); CGPA 2.0 |
| Bachelor 4-year | 8 | 124–144 | 30 general education within semesters 1–4; capstone 3; internship 3; load 15–18 (21); CGPA 2.0 |
| Bachelor 5-year | 10 | ≥160 | Professional council may prescribe more |
| MS / MPhil | 3–4 | ≥30 | 24 coursework + 6 thesis, or 30 coursework; load 9–12; CGPA 2.5; 8-semester completion limit |
| PhD | – | ≥48 | ≥18 coursework + ≥30 research; CGPA 3.0; 16-semester completion limit |
| Short course, certificate, diploma, PGD | – | – | Institution-defined; no rule seeded |

**Please confirm before relying on them:** published sources disagree on the BS credit range (124–144 vs 120–144/148), the maximum completion time (6–7 years), the summer load (6 vs 9 credit hours), and a revised HEC doctoral policy has been proposed. The MS/MPhil 2.5 CGPA and 4-year limit are commonly applied university values. Use `STRICT` enforcement only once your academic council has confirmed the numbers.

## Key behaviours

* **Compliance** (`GET /admin/curriculum-versions/:id/hec-compliance`, also embedded in `POST …/validate`): semester count, total credits, general education amount and timing, major range, capstone, internship, thesis/coursework (including the all-coursework route), per-semester load, summer semesters. Elective groups count their `requiredCredits` once, so an elective menu does not inflate a semester. `ADVISORY` reports warnings; `STRICT` blocks submit/publish.
* **Published rules are immutable** except enforcement mode, end date and notes; change numbers with a new effective-dated rule.
* **Course credits are frozen** once the course is in a reviewed or published curriculum version.
* **Summer terms**: a `SUMMER` term always has season SUMMER; a course must be summer-eligible; a `REGULAR` summer offering needs an exception reason. Calendar warnings: regular terms under 16 teaching weeks, summer terms outside 8–9 weeks.
* **Cohorts** need a published curriculum version of the same programme; entering at semester N > 1 needs an active articulation or lateral-entry pathway; the entry term must match the programme's intake terms and the admission session's intake semester.
* **Offering demand**: `GET /admin/semesters/:id/offering-suggestions` and `POST …/generate-offerings` compute, per cohort, which curriculum semester it is in during that term and plan those courses.
* **Timetable**: each weekly slot references an HR instructor assignment; its semester and course section are derived from that assignment. Optional cohort-section linkage is checked against the offering programme. Room capacity, instructor availability, and room/instructor/section overlaps are validated. Published slots can only be cancelled, preserving the schedule record.
* **Institution profile and rooms**: the singleton institution profile and room inventory have database-backed admin APIs. Rooms referenced by active timetable slots cannot be made unavailable, and capacity cannot be reduced below an assigned course section's capacity.
* **Short courses and diplomas** use the same tables: non-credit programmes, 0-credit courses, one "block" instead of semesters, cohorts with start/end dates.
* Duplicate codes and foreign-key violations now return `409` instead of `500`.

## Endpoints added

Public: `GET /public/programs/:programId/course-outline` (published curriculum only).

Admin (SUPER_ADMIN, ADMIN):

* `GET /admin/academic-structure/overview` (counts, faculty→department→programme tree, terms, data-completeness flags)
* `GET|POST /admin/programme-structure-rules`, `GET|PATCH …/:id`
* `GET /admin/programs/:programId/course-outline?versionId=`
* `GET /admin/curriculum-versions/:id/hec-compliance`
* `GET|POST /admin/programme-pathways`, `PATCH|DELETE …/:id`
* `GET|POST /admin/programme-cohorts`, `GET|PATCH …/:id`
* `GET|POST /admin/course-offerings`, `GET|PATCH|DELETE …/:id`, `POST …/:id/sections`, `PATCH|DELETE /admin/course-offering-sections/:id`
* `GET /admin/semesters/:id/offering-suggestions`, `POST /admin/semesters/:id/generate-offerings`
* `GET|POST /admin/programs/:programId/requirements`, `POST …/requirements/validate`, `PATCH|DELETE /admin/programme-requirements/:id`, `POST …/:id/publish|archive`
* `GET|PUT /admin/institution/profile`
* `GET|POST /admin/academic/rooms`, `PATCH /admin/academic/rooms/:id`
* `GET|POST /admin/academic/timetable`, `PATCH|DELETE /admin/academic/timetable/:id`

Existing endpoints accept the new fields: degree types, programmes (response now carries `warnings`), courses, curriculum semesters/classifications, academic semesters (response carries `warnings`), admission sessions and programme offerings.

## Applying

1. Copy the `src` folder over yours (new files plus nine modified files).
2. Run migrations (`RUN_MIGRATIONS_ON_STARTUP=true` or `runMigrations`). They are idempotent and safe on existing data: existing courses become `n (n+0)`, sessions link to an academic year with a matching code, and degrees named BS/BBA/BA/BSc/ADP/MS/MSc/MA/MBA/MPhil/PhD are linked to the matching degree type. Migration 120 adds the institution profile, academic rooms, and timetable slots without changing existing records. Anything else is left for you to classify (the overview endpoint lists them).
3. Classify your degrees (`degreeTypeId`) and set `totalSemesters` on programmes; the overview endpoint's `attention` list shows what is still missing.

Verified: type-check clean (the original had 6 errors), migrations upgraded a database holding legacy rows, and 257 end-to-end checks passed against MySQL.
