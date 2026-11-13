# Student Academic Management — Phase 3 Audit Report

Date: 2026-11-13

## Initial audit findings

- Admission, programme, curriculum, course, offering, section, student admission record, registration, and progression foundations already existed and were reused.
- Course registration already had prerequisite/corequisite, repeat-attempt, credit-load, waitlist, and progression logic, but did not enforce offering/semester registration windows or programme-scoped offerings.
- The existing HR attendance module was unrelated to students and was not reused.
- No student attendance, examination, marks, GPA snapshot, or transcript persistence models existed.
- Configurable grading systems, grading versions, grade scales, programme grading assignments, and academic policy versions already existed and were reused.
- Existing progression logic contains institution-specific fallback thresholds; those values require replacement with published university policy data before production use.

## Feature classification

### COMPLETE AND VERIFIED (automated verification)

- Existing student course registration remains available.
- Registration now checks offering and semester registration dates.
- Student programme scope is checked when an offering is programme-specific.
- Student ownership checks are enforced for student attendance, marks, GPA, transcript, registration, and progression reads.
- Attendance session creation is available for a course offering section.
- Attendance supports PRESENT, ABSENT, LATE, and EXCUSED statuses.
- Attendance supports individual and bulk record entry.
- Duplicate attendance for the same student/session is rejected or treated as an authorized correction.
- Attendance corrections record before/after data in the student academic audit table.
- Attendance percentage reports are available to students and authorized academic users.
- Attendance shortage reports now require an effective published ATTENDANCE policy and support student, programme, section, and semester filters.
- Examination creation, listing, update, maximum-mark validation, date, type, and weightage validation are available.
- Students have a published-only examination schedule endpoint scoped to their own registered offerings and sections.
- Assessment weightage cannot exceed 100 percent within an offering.
- Marks support individual and bulk entry with maximum-mark validation.
- Marks support draft, submitted, verified, and published states.
- Published marks cannot be silently overwritten; an authorized correction reason is required.
- Marks publication updates the student registration grade when a published grading scale can resolve it.
- GPA snapshots retain the grading-system version and calculation inputs.
- Transcript snapshots include only registrations with grades and explicitly record excluded unpublished registrations.
- Student academic routes are protected by student ownership and academic administrative roles.
- Migration is forward-only and registered as migration 052.
- Progression evaluation now blocks without effective published PROMOTION and ACADEMIC_PROBATION policies containing the required thresholds and suspension configuration.

### IMPLEMENTED BUT NOT VERIFIED AGAINST LIVE MYSQL

- Concurrent section registration and attendance writes use transactions and row locks in the critical service/controller paths, but require execution against the target MySQL isolation level.
- GPA/CGPA calculation is wired to published grading scales, but repeat/improvement handling must be validated against the university's published `repeatedCourseRule` and cumulative policy.
- Programme-specific grading assignment selection needs live data fixtures to verify all fallback and curriculum-version cases.
- Official transcript issuance is implemented as a JSON snapshot; PDF rendering should be connected to the project's final document/PDF convention when that convention is selected.
- Attendance shortage reporting is policy-driven, but requires live policy fixtures and MySQL integration verification.
- GPA/CGPA calculation is wired to published grading scales, but repeat/improvement handling must be validated against the university's published `repeatedCourseRule` and cumulative policy.
- The second migration `053-student-academic-schedule` adds examination start/end time and location fields.
- Live migration against both fresh and legacy MySQL schemas was not possible in this workspace.

### NOT IMPLEMENTED

- Faculty/instructor accounts or faculty assignment.
- External LMS integration.
- Examination room/invigilation scheduling.
- A separate configurable attendance-threshold dashboard endpoint.
- Full policy-driven progression decisions for promotion, deferment, suspension, and graduation eligibility.
- PDF transcript generation.
- Dedicated paginated academic report endpoints for every requested report category.

## New files

- `src/models/studentAcademic.ts`
- `src/db/migrations/052-student-academic-management.ts`
- `src/db/migrations/053-student-academic-schedule.ts`
- `src/controllers/studentAcademicController.ts`
- `src/routes/studentAcademicRoutes.ts`
- `STUDENT_ACADEMIC_MANAGEMENT_AUDIT_REPORT.md`

## Modified files

- `src/db/migrate.ts`
- `src/db/migrationStatus.ts`
- `src/app.ts`
- `src/services/courseRegistration/registrationService.ts`
- `src/services/courseRegistration/progressionEngine.ts`

## Migration

Migration `052-student-academic-management` creates:

- `student_attendance_sessions`
- `student_attendance_records`
- `student_examinations`
- `student_marks`
- `student_gpa_snapshots`
- `student_transcripts`
- `student_academic_audit`

Run it with:

```text
npm.cmd run migrate
```

## API endpoints

- `POST /api/v1/admin/academic/attendance/sessions`
- `POST /api/v1/admin/academic/attendance/sessions/:id/records`
- `GET /api/v1/student/academic/attendance`
- `GET /api/v1/admin/students/:studentId/academic/attendance`
- `GET /api/v1/admin/academic/reports/attendance-shortages`
- `GET /api/v1/admin/academic/examinations`
- `POST /api/v1/admin/academic/examinations`
- `PATCH /api/v1/admin/academic/examinations/:id`
- `GET /api/v1/student/academic/examinations/schedule`
- `POST /api/v1/admin/academic/examinations/:id/marks`
- `POST /api/v1/admin/academic/examinations/:id/publish-marks`
- `GET /api/v1/student/academic/marks`
- `GET /api/v1/admin/students/:studentId/academic/marks`
- `GET /api/v1/student/academic/gpa`
- `GET /api/v1/admin/students/:studentId/academic/gpa`
- `GET /api/v1/student/academic/transcript`
- `POST /api/v1/admin/students/:studentId/academic/transcript`

## RBAC

- Students can access only their own academic data through student routes.
- Academic Manager, Academic Officer, Department Head, Faculty Dean, Admin, and Super Administrator are accepted for academic administration routes through the existing role middleware.
- No staff/faculty account or assignment model was introduced.

## Verification

- TypeScript type-check: PASS
- ESLint: PASS
- Existing automated tests: PASS — 13 files, 85 tests
- `git diff --check`: PASS
- Isolated MySQL integration tests: NOT RUN; no configured isolated MySQL database was available.
- Fresh/legacy migration tests: NOT RUN against a live database.
- MySQL concurrency tests: NOT RUN; automated tests do not prove database locking behavior.

## Exact commands

```text
npm.cmd run migrate
npm.cmd run type-check
npm.cmd run lint
npm.cmd test
```
