# Academic module

The academic module owns the university's academic structure and the lifecycle from curriculum and term planning through teaching, registration, assessment, catalog publication, and academic dashboards.

The public entry point is `index.ts`. It exports the module router and the domain models and services consumed by other modules. The application mounts that router at both `/api/v1` and `/api`; endpoint paths below are relative to either prefix.

## Features and key endpoints

| Feature | Folder | Representative endpoints |
|---|---|---|
| Structure | `structure/` | `GET /public/programs`; `GET /admin/academic/programs`; `POST /admin/departments`; `GET /admin/programme-structure-rules`; `GET /admin/academic/programs/:programId/plos` |
| Curriculum | `curriculum/` | `GET /admin/academic/curricula`; `POST /admin/academic/curricula`; `POST /admin/curriculum-versions/:id/submit`; `POST /admin/curriculum-versions/:id/publish`; `GET /admin/programs/:programId/course-outline` |
| Calendar | `calendar/` | `GET /public/academic-calendar-events`; `GET /admin/calendar-events`; `GET /admin/academic/academic-years`; `GET /admin/academic/terms/:id/calendar` |
| Teaching | `teaching/` | `GET /admin/academic/offerings`; `POST /admin/academic/offerings`; `GET /admin/academic/sections`; `GET /teacher/timetable` |
| Registration | `registration/` | `POST /student/registrations`; `POST /student/academic/add-drop`; `GET /admin/academic/registration-windows` |
| Assessment | `assessment/` | `GET /admin/academic/result-approval-queue`; `GET /admin/academic/students/search`; `GET /admin/academic/sections/:sectionId/results`; `POST /admin/academic/sections/:sectionId/results/compute`; `POST /admin/academic/results/:resultId/transition`; `GET /academic/students/:studentId/transcript`; `GET /academic/students/:studentId/degree-audit`; `POST /teacher/academic/assessment-components/:componentId/marks` |
| Catalog | `catalog/` | `GET /public/programs`; `GET /public/short-courses`; `GET /admin/academic/program-offerings`; `POST /admin/academic/program-offerings/:id/transition`; `GET /admin/academic/catalog-pages` |
| Dashboard | `dashboard/` | `GET /admin/academic/dashboard` |

Feature code is organized into `controllers/`, `services/`, `routes/`, `models/`, `constants/`, and `tests/` where applicable. Existing validators remain with their current files.

## Public API and dependencies

Other modules should import academic functionality from this module's `index.ts`, rather than from feature internals. The public API currently includes the academic structure and registration models, curriculum lifecycle status, degree-level lookup and curriculum compliance helpers, attendance and transcript services, grading helpers, and the transcript controller used by existing consumers.

Academic features depend on:

- Admissions for admission records, inquiries, and the audit writer currently located at `src/services/admission/auditLog.ts`.
- HR for teaching assignments and employee/permission checks.
- Finance for fee-clearance and ledger operations in registration.
- Shared infrastructure currently under `src/`: authentication and permission middleware, environment configuration, the database connection, model registry, and common library utilities.

The central model registry (`src/models/index.ts`) and the student model bootstrap (`src/models/studentAcademic.ts`) retain direct model-definition imports as initialization exceptions; importing the route-heavy module entry point from those bootstraps could introduce a cycle. Examination/records and student SIS code consume academic exports.

## Academic migrations

Migrations remain in `src/db/migrations/`; they are not moved or renumbered. This list assigns migrations by feature ownership. Admission-only, student-SIS-only, and examination/convocation migrations are not listed even where they reference academic data.

| Feature | Migration files |
|---|---|
| Structure | `013-academic-units.ts`, `014-department-academic-unit.ts`, `015-degree-types.ts`, `016-degree-degree-type.ts`, `024-programme-requirements.ts`, `033-academic-structure-foundation.ts`, `036-hec-reference-data.ts`, `050-academic-structure-completion.ts`, `124-academic-org-display-fields.ts`, `125-programme-master-fields.ts`, `139-academic-backbone-integrity.ts`, `330-program-degree-level-rules.ts`, `331-degree-levels.ts`, `346-program-minimum-graduation-cgpa.ts`, `347-clo-plo-mapping.ts` |
| Curriculum | `022-curriculum-management.ts`, `031-academic-foundation-completion.ts`, `034-course-structure-and-terms.ts`, `051-curriculum-course-management-completion.ts`, `333-course-prerequisites.ts`, `334-curricula.ts`, `345-curriculum-canonical-lifecycle.ts` |
| Calendar | `017-academic-years.ts`, `018-semesters.ts`, `019-academic-calendar-events.ts`, `335-academic-years.ts`, `336-terms.ts` |
| Teaching | `035-offerings-cohorts-pathways.ts`, `053-student-academic-schedule.ts`, `120-academic-scheduling.ts`, `327-calendar-teaching-operations.ts`, `340-course-offering-workflows.ts`, `341-academic-section-workflows.ts`, `342-academic-timetable-workflows.ts` |
| Registration | `044-student-course-registration-and-progression.ts`, `220-course-registration-and-attendance.ts`, `337-batches.ts`, `338-registration-windows.ts`, `339-add-drop-advisors.ts` |
| Assessment | `023-grading-and-academic-policies.ts`, `052-student-academic-management.ts`, `140-profile-course-grading-contracts.ts`, `300-attendance-marking.ts`, `301-assessment-schemes.ts`, `328-assessment-results-degree-audit.ts`, `343-grading-scheme-management.ts`, `348-assessment-result-accountability.ts` |
| Catalog | `020-course-catalogue.ts`, `021-course-catalogue-indexes.ts`, `222-program-publication-visibility.ts`, `325-academic-sidebar-and-catalog.ts`, `332-course-catalog.ts`, `344-academic-catalog-pages.ts` |
| Dashboard | `329-academic-dashboard-aggregates.ts` |

## Tests

Run the full backend suite with `npm test`. To run only academic feature tests from the repository root:

```powershell
node --import tsx --test src/modules/academic/**/*.test.ts
```
