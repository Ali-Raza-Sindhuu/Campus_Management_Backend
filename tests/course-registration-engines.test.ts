import { describe, expect, it } from 'vitest';
import { checkPrerequisitesAndCorequisites } from '../src/services/courseRegistration/prerequisiteEngine.js';
import { checkCreditHourLoad } from '../src/services/courseRegistration/overloadEngine.js';
import { evaluateProgrammeCompletion } from '../src/services/courseRegistration/completionEngine.js';
import { evaluateSemesterProgression } from '../src/services/courseRegistration/progressionEngine.js';

describe('prerequisiteEngine', () => {
  const prerequisites = [
    { courseId: 3, prerequisiteCourseId: 1, isMandatory: true, prereqCode: 'CS-101', prereqName: 'Intro to CS' },
    { courseId: 5, prerequisiteCourseId: 3, isMandatory: true, prereqCode: 'CS-201', prereqName: 'Data Structures' },
    { courseId: 7, prerequisiteCourseId: 2, isMandatory: false, prereqCode: 'CS-102', prereqName: 'Advisory Prereq' },
  ];

  const corequisites = [
    { courseId: 4, corequisiteCourseId: 3, isMandatory: true, coreqCode: 'CS-201', coreqName: 'Data Structures' },
  ];

  const equivalencies = [
    { courseId: 1, equivalentCourseId: 99, equivalencyType: 'EXACT' },
  ];

  it('allows registration when there are no prerequisites or corequisites', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 10,
      passedCourseIds: new Set(),
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(true);
    expect(result.blockers).toHaveLength(0);
  });

  it('blocks registration when a mandatory prerequisite is not passed', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 3,
      passedCourseIds: new Set([2, 5]),
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(false);
    expect(result.blockers).toContain('Prerequisite not satisfied: CS-101 (Intro to CS) must be passed before registering.');
  });

  it('allows registration when an equivalent course fulfills the prerequisite', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 3,
      passedCourseIds: new Set([99]), // 99 is equivalent to 1
      prerequisites,
      corequisites,
      equivalencies,
    });
    expect(result.satisfied).toBe(true);
    expect(result.blockers).toHaveLength(0);
  });

  it('ignores non-mandatory / advisory prerequisites', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 7,
      passedCourseIds: new Set(),
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(true);
  });

  it('blocks registration when a mandatory corequisite is neither passed nor concurrent', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 4,
      passedCourseIds: new Set(),
      concurrentCourseIds: new Set([10]),
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(false);
    expect(result.blockers[0]).toContain('Corequisite not satisfied: CS-201 (Data Structures) must be taken concurrently');
  });

  it('allows registration when a mandatory corequisite is being taken concurrently', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 4,
      passedCourseIds: new Set(),
      concurrentCourseIds: new Set([3]), // 3 is corequisite
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(true);
    expect(result.blockers).toHaveLength(0);
  });

  it('allows registration when a mandatory corequisite was already completed prior', () => {
    const result = checkPrerequisitesAndCorequisites({
      courseId: 4,
      passedCourseIds: new Set([3]),
      prerequisites,
      corequisites,
    });
    expect(result.satisfied).toBe(true);
    expect(result.blockers).toHaveLength(0);
  });
});

describe('overloadEngine', () => {
  it('allows registration within regular credit limits', () => {
    const result = checkCreditHourLoad({
      currentRegisteredCredits: 12,
      newCourseCredits: 3,
      maxRegularCredits: 18,
      maxOverloadCredits: 21,
    });
    expect(result.allowed).toBe(true);
    expect(result.totalCredits).toBe(15);
    expect(result.isOverload).toBe(false);
  });

  it('blocks registration exceeding regular limit without override', () => {
    const result = checkCreditHourLoad({
      currentRegisteredCredits: 16,
      newCourseCredits: 3,
      maxRegularCredits: 18,
      maxOverloadCredits: 21,
      isOverrideApproved: false,
    });
    expect(result.allowed).toBe(false);
    expect(result.totalCredits).toBe(19);
    expect(result.isOverload).toBe(true);
    expect(result.requiresOverride).toBe(true);
    expect(result.reason).toContain('Overload registration up to 21 credits requires an authorized override');
  });

  it('allows overload registration when authorized override is present', () => {
    const result = checkCreditHourLoad({
      currentRegisteredCredits: 16,
      newCourseCredits: 4,
      maxRegularCredits: 18,
      maxOverloadCredits: 21,
      isOverrideApproved: true,
      overrideReason: 'Graduating senior final semester overload',
    });
    expect(result.allowed).toBe(true);
    expect(result.totalCredits).toBe(20);
    expect(result.isOverload).toBe(true);
  });

  it('blocks registration exceeding maximum overload ceiling even with override', () => {
    const result = checkCreditHourLoad({
      currentRegisteredCredits: 19,
      newCourseCredits: 4,
      maxRegularCredits: 18,
      maxOverloadCredits: 21,
      isOverrideApproved: true,
    });
    expect(result.allowed).toBe(false);
    expect(result.totalCredits).toBe(23);
    expect(result.reason).toContain('exceeds the absolute maximum overload limit of 21 credits');
  });

  it('enforces summer semester limits correctly', () => {
    const result = checkCreditHourLoad({
      currentRegisteredCredits: 6,
      newCourseCredits: 4,
      termType: 'SUMMER',
      maxSummerCredits: 9,
    });
    expect(result.allowed).toBe(false);
    expect(result.totalCredits).toBe(10);
    expect(result.regularLimit).toBe(9);
  });
});

describe('completionEngine', () => {
  const curriculumCourses = [
    { courseId: 1, code: 'CS-101', name: 'Intro to CS', credits: 3, isMandatory: true, classification: 'CORE' },
    { courseId: 2, code: 'CS-102', name: 'Programming', credits: 4, isMandatory: true, classification: 'CORE' },
    { courseId: 3, code: 'CS-201', name: 'Data Structures', credits: 3, isMandatory: true, classification: 'CORE' },
    { courseId: 4, code: 'CS-301', name: 'Algorithms', credits: 3, isMandatory: true, classification: 'CORE' },
    { courseId: 5, code: 'EL-01', name: 'Machine Learning', credits: 3, isMandatory: false, classification: 'ELECTIVE' },
    { courseId: 6, code: 'EL-02', name: 'Cloud Computing', credits: 3, isMandatory: false, classification: 'ELECTIVE' },
  ];

  const electiveGroups = [
    {
      id: 1,
      code: 'CS-ELECTIVE',
      name: 'Computer Science Electives',
      requiredCredits: 6,
      minimumCourses: 2,
      courseIds: [5, 6],
    },
  ];

  it('reports missing credits, missing courses, and CGPA deficiency', () => {
    const result = evaluateProgrammeCompletion({
      requiredCredits: 19,
      minimumCgpa: 2.0,
      curriculumCourses,
      electiveGroups,
      academicRecord: [
        { courseId: 1, credits: 3, isPassing: true, gradePoints: 2.0 },
        { courseId: 2, credits: 4, isPassing: true, gradePoints: 1.5 },
      ],
      currentCgpa: 1.71,
    });

    expect(result.isEligibleForGraduation).toBe(false);
    expect(result.totalCreditsEarned).toBe(7);
    expect(result.creditsRemaining).toBe(12);
    expect(result.cgpaSatisfied).toBe(false);
    expect(result.missingMandatoryCourses).toHaveLength(2);
    expect(result.missingMandatoryCourses.map((c) => c.code)).toEqual(['CS-201', 'CS-301']);
    expect(result.unfulfilledElectiveGroups).toHaveLength(1);
    expect(result.unfulfilledElectiveGroups[0].missingCredits).toBe(6);
    expect(result.deficiencies.length).toBeGreaterThan(2);
  });

  it('confirms graduation eligibility when all credits, mandatory courses, electives, and CGPA are satisfied', () => {
    const result = evaluateProgrammeCompletion({
      requiredCredits: 19,
      minimumCgpa: 2.0,
      curriculumCourses,
      electiveGroups,
      academicRecord: [
        { courseId: 1, credits: 3, isPassing: true, gradePoints: 3.5 },
        { courseId: 2, credits: 4, isPassing: true, gradePoints: 3.0 },
        { courseId: 3, credits: 3, isPassing: true, gradePoints: 3.7 },
        { courseId: 4, credits: 3, isPassing: true, gradePoints: 3.0 },
        { courseId: 5, credits: 3, isPassing: true, gradePoints: 4.0 },
        { courseId: 6, credits: 3, isPassing: true, gradePoints: 3.3 },
      ],
      currentCgpa: 3.38,
    });

    expect(result.isEligibleForGraduation).toBe(true);
    expect(result.totalCreditsEarned).toBe(19);
    expect(result.creditsRemaining).toBe(0);
    expect(result.cgpaSatisfied).toBe(true);
    expect(result.missingMandatoryCourses).toHaveLength(0);
    expect(result.unfulfilledElectiveGroups).toHaveLength(0);
    expect(result.deficiencies).toHaveLength(0);
  });
});

describe('progressionEngine', () => {
  it('calculates semester GPA and marks eligible for progression on good standing', () => {
    const result = evaluateSemesterProgression({
      currentSemesterRegistrations: [
        { courseId: 1, credits: 3, gradePoints: 4.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
        { courseId: 2, credits: 4, gradePoints: 3.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
        { courseId: 3, credits: 3, gradePoints: 3.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
      ],
      minimumPassingCgpa: 2.0,
    });

    // Quality points: (3*4 + 4*3 + 3*3) = 12 + 12 + 9 = 33 / 10 = 3.30
    expect(result.semesterCreditsAttempted).toBe(10);
    expect(result.semesterCreditsEarned).toBe(10);
    expect(result.semesterGpa).toBe(3.3);
    expect(result.cumulativeCgpa).toBe(3.3);
    expect(result.status).toBe('PROGRESSED');
    expect(result.consecutiveProbations).toBe(0);
  });

  it('places student on probation when CGPA is below threshold', () => {
    const result = evaluateSemesterProgression({
      currentSemesterRegistrations: [
        { courseId: 1, credits: 3, gradePoints: 1.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
        { courseId: 2, credits: 3, gradePoints: 2.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
        { courseId: 3, credits: 3, gradePoints: 0.0, isPassing: false, attemptNumber: 1, semesterId: 1 },
      ],
      minimumPassingCgpa: 2.0,
      probationThresholdCgpa: 1.7,
      previousConsecutiveProbations: 0,
    });

    // Quality points: (3*1 + 3*2 + 0) = 9 / 9 = 1.00
    expect(result.semesterGpa).toBe(1.0);
    expect(result.status).toBe('PROBATION');
    expect(result.consecutiveProbations).toBe(1);
  });

  it('suspends student after consecutive probations exceed limit', () => {
    const result = evaluateSemesterProgression({
      currentSemesterRegistrations: [
        { courseId: 1, credits: 3, gradePoints: 1.5, isPassing: true, attemptNumber: 1, semesterId: 2 },
      ],
      minimumPassingCgpa: 2.0,
      probationThresholdCgpa: 1.7,
      suspensionProbationCount: 2,
      previousConsecutiveProbations: 1,
    });

    expect(result.status).toBe('SUSPENDED');
    expect(result.consecutiveProbations).toBe(2);
  });

  it('replaces repeated course grade for CGPA without overwriting original attempt', () => {
    const historicalAttempts = [
      { courseId: 1, credits: 3, gradePoints: 0.0, isPassing: false, attemptNumber: 1, semesterId: 1 },
      { courseId: 2, credits: 3, gradePoints: 3.0, isPassing: true, attemptNumber: 1, semesterId: 1 },
    ];

    const currentSemesterRepeat = [
      { courseId: 1, credits: 3, gradePoints: 3.0, isPassing: true, attemptNumber: 2, semesterId: 2 },
    ];

    const result = evaluateSemesterProgression({
      allHistoricalRegistrations: historicalAttempts,
      currentSemesterRegistrations: currentSemesterRepeat,
      minimumPassingCgpa: 2.0,
      repeatedCourseRule: 'REPLACE',
    });

    // In REPLACE mode: course 1 uses latest attempt (3.0 * 3 = 9 QP), course 2 has (3.0 * 3 = 9 QP)
    // Total credits: 6, Total QP: 18 -> CGPA = 3.00
    expect(result.cumulativeCreditsEarned).toBe(6);
    expect(result.cumulativeCgpa).toBe(3.0);
    expect(result.status).toBe('PROGRESSED');
  });
});
