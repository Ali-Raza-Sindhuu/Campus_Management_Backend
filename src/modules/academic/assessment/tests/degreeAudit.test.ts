import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { sequelize } from '../../../../db/connection.js';
import { degreeAudit } from '../services/academicAssessmentResultService.js';
import { evaluateProgrammeCompletion } from '../../registration/services/completionEngine.js';
import { gradeMeetsMinimum } from '../../registration/services/prerequisiteEngine.js';

const admission = {
  program_id: 5,
  admission_session_id: 12,
  program_code: 'BS-CS',
  program_name: 'Computer Science',
  required_credits: 9,
  program_min_graduation_cgpa: 2,
  degree_level_code: 'BACHELOR',
  degree_level_name: 'Bachelor',
  degree_level_min_graduation_cgpa: 2,
  curriculum_version_id: 50,
  curriculum_version_name: 'Scheme 2026',
  curriculum_version_status: 'PUBLISHED',
  cohort_id: 60,
  cohort_code: 'CS-2026',
};

const curriculumCourses = [
  { course_id: 100, code: 'CS100', name: 'Introductory Course', credits: 3, is_mandatory: 0, classification: 'SUPPORTING', elective_group_id: null },
  { course_id: 101, code: 'CS101', name: 'Core Course', credits: 3, is_mandatory: 0, classification: 'CORE', elective_group_id: null },
  { course_id: 102, code: 'CS102', name: 'Repeated Core Course', credits: 3, is_mandatory: 1, classification: 'CORE', elective_group_id: null },
  { course_id: 103, code: 'CS103', name: 'Capstone', credits: 3, is_mandatory: 0, classification: 'CAPSTONE', elective_group_id: null },
  { course_id: 104, code: 'CS104', name: 'Elective', credits: 3, is_mandatory: 0, classification: 'ELECTIVE', elective_group_id: 1 },
];

const transcriptTerms = [{ semester_id: 2, code: '2026F', name: 'Fall 2026', cgpa: 2.8, term_gpa: 3.1 }];

function publishedRecords(repeatRule: 'REPLACE' | 'AVERAGE' | 'COUNT_ALL' = 'REPLACE') {
  return [
    { course_id: 100, credits: 3, attempt_number: 1, grade_points: 2, letter_grade: 'C', is_passing: 1, repeated_course_rule: repeatRule },
    { course_id: 102, credits: 3, attempt_number: 1, grade_points: 3, letter_grade: 'B', is_passing: 1, repeated_course_rule: repeatRule },
    { course_id: 102, credits: 3, attempt_number: 2, grade_points: 0, letter_grade: 'F', is_passing: 0, repeated_course_rule: repeatRule },
    { course_id: 103, credits: 3, attempt_number: 1, grade_points: 4, letter_grade: 'A', is_passing: 1, repeated_course_rule: repeatRule },
  ];
}

function mockAuditDatabase(
  context: TestContext,
  options: {
    records?: ReturnType<typeof publishedRecords>;
    courses?: typeof curriculumCourses;
    transcript?: typeof transcriptTerms;
    prerequisites?: Array<Record<string, unknown>>;
    transferCredits?: Array<Record<string, unknown>>;
  } = {},
): void {
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('SELECT sem.id semester_id')) return options.transcript ?? transcriptTerms;
    if (sql.includes('FROM student_admission_records ar') && sql.includes('programme_cohorts pc')) return [admission];
    if (sql.includes('FROM curriculum_courses cc')) return options.courses ?? curriculumCourses;
    if (sql.includes('FROM curriculum_elective_groups eg')) return [{ id: 1, code: 'EL-GRP', name: 'Elective Group', required_credits: 3, minimum_courses: 1 }];
    if (sql.includes('FROM academic_result_records r') && sql.includes('gsv.repeated_course_rule')) return options.records ?? publishedRecords();
    if (sql.includes('FROM academic_transfer_credits')) return options.transferCredits ?? [];
    if (sql.includes('FROM course_prerequisites cp')) return options.prerequisites ?? [{
      course_id: 101,
      prerequisite_course_id: 100,
      minimum_grade: 'B',
      is_mandatory: 1,
      prerequisite_code: 'CS100',
      prerequisite_name: 'Introductory Course',
    }];
    if (sql.includes('FROM course_equivalencies')) return [];
    return [];
  });
}

test('degree audit returns missing core courses, minimum-grade prerequisites, and elective shortfalls', async (context) => {
  mockAuditDatabase(context);

  const result = await degreeAudit(1001);

  assert.deepEqual(result.missingCoreCourses.map(({ courseId, code }: { courseId: number; code: string }) => ({ courseId, code })), [
    { courseId: 101, code: 'CS101' },
    { courseId: 102, code: 'CS102' },
  ]);
  assert.deepEqual(result.unmetPrerequisites.map((item: { courseId: number; prerequisiteCourseId: number; minimumGrade: string; reason: string }) => ({
    courseId: item.courseId,
    prerequisiteCourseId: item.prerequisiteCourseId,
    minimumGrade: item.minimumGrade,
    reason: item.reason,
  })), [{
    courseId: 101,
    prerequisiteCourseId: 100,
    minimumGrade: 'B',
    reason: 'Minimum grade B was not met',
  }]);
  assert.equal(result.unmetElectiveGroups[0].code, 'EL-GRP');
  assert.equal(result.isEligibleForGraduation, false);
  assert.equal(result.eligible, result.isEligibleForGraduation);
});

test('repeat policy controls whether an earlier passing attempt satisfies a required course', async (context) => {
  mockAuditDatabase(context, { records: publishedRecords('COUNT_ALL') });

  const result = await degreeAudit(1001);

  assert.deepEqual(result.missingCoreCourses.map(({ courseId }: { courseId: number }) => courseId), [101]);
  assert.equal(result.totalCreditsEarned, 9);

  const replaced = evaluateProgrammeCompletion({
    requiredCredits: 3,
    minimumCgpa: null,
    curriculumCourses: [{ courseId: 1, code: 'C1', name: 'Course 1', credits: 3, isMandatory: true, classification: 'CORE' }],
    academicRecord: [
      { courseId: 1, credits: 3, attemptNumber: 1, isPassing: true },
      { courseId: 1, credits: 3, attemptNumber: 2, isPassing: false },
    ],
    currentCgpa: 3,
    repeatedCourseRule: 'REPLACE',
  });
  const counted = evaluateProgrammeCompletion({
    requiredCredits: 3,
    minimumCgpa: null,
    curriculumCourses: [{ courseId: 1, code: 'C1', name: 'Course 1', credits: 3, isMandatory: true, classification: 'CORE' }],
    academicRecord: [
      { courseId: 1, credits: 3, attemptNumber: 1, isPassing: true },
      { courseId: 1, credits: 3, attemptNumber: 2, isPassing: false },
    ],
    currentCgpa: 3,
    repeatedCourseRule: 'COUNT_ALL',
  });
  assert.equal(replaced.isEligibleForGraduation, false);
  assert.equal(counted.isEligibleForGraduation, true);
});

test('degree audit counts transferred mapped and elective credits without changing CGPA', async (context) => {
  mockAuditDatabase(context, {
    courses: [
      ...curriculumCourses,
      { course_id: 105, code: 'CS105', name: 'Second Elective', credits: 3, is_mandatory: 0, classification: 'ELECTIVE', elective_group_id: 1 },
    ],
    transferCredits: [
      {
        course_id: 101,
        credits: 3,
        requirement_type: 'CORE',
        elective_group_id: null,
        external_course_code: 'EXT101',
        external_course_name: 'Transferred Core',
        external_grade: 'B',
        source_line_id: 500,
      },
      {
        course_id: null,
        credits: 3,
        requirement_type: 'ELECTIVE',
        elective_group_id: 1,
        external_course_code: 'EXT-E',
        external_course_name: 'Transferred Elective',
        external_grade: 'A',
        source_line_id: 501,
      },
    ],
  });

  const result = await degreeAudit(1001);

  assert.deepEqual(result.missingCoreCourses.map(({ courseId }: { courseId: number }) => courseId), [102]);
  assert.equal(result.totalCreditsEarned, 12);
  assert.deepEqual(result.unmetElectiveGroups.map((group: { earnedCredits: number; missingCredits: number }) => ({
    earnedCredits: group.earnedCredits,
    missingCredits: group.missingCredits,
  })), [{ earnedCredits: 3, missingCredits: 0 }]);
  assert.equal(result.currentCgpa, 2.8);
});

test('fully completed student has no audit deficiencies and remains graduation-eligible', async (context) => {
  mockAuditDatabase(context, {
    records: [
      { course_id: 100, credits: 3, attempt_number: 1, grade_points: 3, letter_grade: 'B', is_passing: 1, repeated_course_rule: 'REPLACE' },
      { course_id: 101, credits: 3, attempt_number: 1, grade_points: 3, letter_grade: 'B', is_passing: 1, repeated_course_rule: 'REPLACE' },
      { course_id: 102, credits: 3, attempt_number: 1, grade_points: 3, letter_grade: 'B', is_passing: 1, repeated_course_rule: 'REPLACE' },
      { course_id: 103, credits: 3, attempt_number: 1, grade_points: 4, letter_grade: 'A', is_passing: 1, repeated_course_rule: 'REPLACE' },
      { course_id: 104, credits: 3, attempt_number: 1, grade_points: 3, letter_grade: 'B', is_passing: 1, repeated_course_rule: 'REPLACE' },
    ],
    transcript: [{ semester_id: 2, code: '2026F', name: 'Fall 2026', cgpa: 3.2, term_gpa: 3.2 }],
    prerequisites: [],
  });

  const completed = await degreeAudit(1001);
  assert.deepEqual(completed.missingCoreCourses, []);
  assert.deepEqual(completed.unmetPrerequisites, []);
  assert.deepEqual(completed.unmetElectiveGroups, []);
  assert.equal(completed.isEligibleForGraduation, true);
});

test('minimum grade comparison is enforced and a curriculum-less student is not eligible', async (context) => {
  assert.equal(gradeMeetsMinimum('C', 'B'), false);
  assert.equal(gradeMeetsMinimum('B+', 'B'), true);
  mockAuditDatabase(context, { courses: [], prerequisites: [] });
  const withoutCurriculum = await degreeAudit(1002);
  assert.equal(withoutCurriculum.isEligibleForGraduation, false);
});
