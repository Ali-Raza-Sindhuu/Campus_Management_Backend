# Academic Structure Management audit and handover status

## Audit findings

The repository already had reusable academic structures: `AcademicUnit` (including `FACULTY`), `Department`, `Program`, `DegreeType`/`Degree`, `AcademicYear`, `Semester`, `AdmissionSession`, `ProgrammeCohort`, `CourseOffering`, and course-specific `CourseOfferingSection`. Existing controllers already implemented substantial validation for academic years, semesters, curriculum versions, offerings, and cohorts.

The main missing admission boundary was that finalized admissions created `StudentAdmissionRecord` rows with `cohortId: null`; there was no programme-cohort section entity or transaction-safe allocation path. Existing course offering sections were not reused because they represent sections of individual courses, not a student intake section.

## Completed functionality

- Existing academic units remain the faculty model; departments remain linked through `academicUnitId`.
- Programme creation/update now exposes approved intake capacity and default section capacity fields.
- Admission finalization now reuses or creates a deterministic `ProgrammeCohort` and assigns a `ProgrammeCohortSection` in the same transaction.
- Cohort capacity is limited by approved programme intake and programme admission offering capacity.
- Section allocation locks the admission offering, cohort, and candidate sections; it counts non-withdrawn admission records and creates the next section only when existing sections are full.
- Repeated finalization returns the existing student/enrollment path instead of generating another grouping.
- Cohort-section REST APIs support list, detail, create, update, and delete.
- Section updates cannot reduce capacity below current enrollment; sections with enrolled or historical students cannot be deleted.
- Academic aliases were added to backend role checks for Academic Manager, Faculty Dean, Department Head, and Academic Officer.
- Existing academic-year and semester date validation, status transitions, historical preservation, curriculum-version checks, and course-offering checks were retained.

## New migrations

- `049-admission-academic-handover.ts`: creates programme cohort sections, adds section references to admission records/enrollments, and seeds academic/admission operational roles.
- `050-academic-structure-completion.ts`: adds programme approved intake/default section capacity and section display names.

## New endpoints

- `GET /api/v1/admin/programme-cohorts/:cohortId/sections`
- `POST /api/v1/admin/programme-cohorts/:cohortId/sections`
- `GET /api/v1/admin/programme-cohort-sections/:id`
- `PATCH /api/v1/admin/programme-cohort-sections/:id`
- `DELETE /api/v1/admin/programme-cohort-sections/:id`

## Exact admission handover data

After finalization, `StudentAdmissionRecord` contains the student user record ID, student number, programme ID, department ID, degree ID, curriculum version ID when available, admission session ID, entry semester ID, cohort ID, section ID, admission date, fee assessment ID, quota, and admission status. `AdmissionEnrollment` also stores student user ID, student number, cohort ID, section ID, enrollment number, and provisioning status.

## Verification status

- COMPLETE AND TESTED: TypeScript type-check, ESLint, existing automated suite (13 files, 85 tests), cohort-section route compilation, and capacity validation paths.
- IMPLEMENTED BUT NOT FULLY VERIFIED: live MySQL migration, concurrent allocation under real database locks, full application-to-email workflow, and role login tests. These remain unverified; any database-backed test must use the single configured CMS database and approved, non-destructive fictional fixtures.
- NOT IMPLEMENTED IN THIS PHASE: curriculum, attendance, examinations, GPA, transcripts, staff/faculty management, and course-registration redesign.

## Limitations for the next Academic phase

- `AcademicUnit` is the existing faculty abstraction; no duplicate faculty table was created.
- Course offering sections remain separate from admission cohort sections and must not be treated as the same entity.
- Existing academic list endpoints are largely unpaginated and should receive a shared pagination/filter contract before large production datasets are loaded.
- Dedicated audit-event writes for every legacy academic CRUD endpoint remain a follow-up; timestamps and actor fields exist in relevant models, while the new handover allocation is transactionally performed through admission services.
