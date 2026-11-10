# Curriculum Inventory

Inventory date: 2026-11-10. Source: live `campus_management` development database through Sequelize model reads. No writes were performed for this inventory.

## Active programmes

| Programme | Published/active duration observed | Required credits | Current curriculum state | Gaps |
|---|---:|---:|---|---|
| BSCS-QA | 8 semesters | 132 | Version 1 APPROVED; semesters 1–2 only; 5 linked courses | Semesters 3–8 missing; total credits do not yet reach 132; no programme-specific elective pool. |
| BSSE-QA | 8 semesters | 132 | Version 1 APPROVED; semesters 1–2 only; 5 linked courses | Semesters 3–8 missing; courses are shared generic QA CS courses; no software-engineering sequence/elective pool. |
| BSIT-QA | 8 semesters | 132 | Version 1 APPROVED; semesters 1–2 only; 5 linked courses | Semesters 3–8 missing; courses are shared generic QA CS courses; no IT sequence/elective pool. |
| MSCS-QA | 4 semesters | 30 | Version 1 APPROVED; semesters 1–2 only; 5 linked courses | Semesters 3–4 missing; current courses are undergraduate-level QA courses and do not represent a master’s plan. |
| BSCS | Duration not configured | 132 | No curriculum/version/semester links | Duration must be confirmed/configured before a production-like plan can be published. |
| BSSE | Duration not configured | 132 | No curriculum/version/semester links | Duration must be confirmed/configured before a production-like plan can be published. |
| BSAI | Duration not configured | 132 | No curriculum/version/semester links | Duration and AI-specific course catalogue are missing. |
| BSIT | Duration not configured | 132 | No curriculum/version/semester links | Duration must be confirmed/configured before a production-like plan can be published. |
| BBA01 | Duration not configured | 126 | No curriculum/version/semester links | Duration and business course catalogue are missing. |
| BSEE | Duration not configured | 136 | No curriculum/version/semester links | Duration and electrical-engineering course catalogue are missing. |
| MSCS | Duration not configured | 30 | No curriculum/version/semester links | Duration and graduate course catalogue are missing. |
| MSAI | Duration not configured | 30 | No curriculum/version/semester links | Duration and graduate AI course catalogue are missing. |
| MBA01 | Duration not configured | 30 | No curriculum/version/semester links | Duration and graduate business course catalogue are missing. |
| ADPCS-QA | 4 semesters | 66 | No curriculum/version/semester links | Full associate-degree plan is missing. |

## Data-quality observations

- The only prerequisite chain currently observed is Programming Fundamentals → Data Structures → Database Systems.
- One corequisite pair is observed for Data Structures Lab and Data Structures.
- The existing QA curriculum includes a zero-credit orientation course but no complete general-education sequence, elective group, capstone, thesis, or discipline-specific laboratory map.
- The existing QA structure rules contain credit ranges, but the incomplete curriculum versions cannot satisfy the programme credit requirements.
- For the non-QA programmes, the database does not currently provide enough configured duration/course metadata to safely invent a discipline-specific curriculum. They are therefore blocked from realistic population until their duration and course catalogue are confirmed through supported configuration.

## Planned population boundary

The first population pass will complete the five QA programmes and ADPCS-QA using existing configured programmes, courses, curriculum models, and workflow validations. It will not invent official HEC requirements or overwrite the existing APPROVED versions; new draft versions will be created where the backend permits. Non-QA programmes remain explicitly blocked until missing duration and discipline-specific course data are configured.
