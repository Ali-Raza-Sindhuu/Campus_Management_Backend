export interface CurriculumCourseSpec {
  courseId: number;
  code: string;
  name: string;
  credits: number;
  isMandatory: boolean;
  classification: string;
  electiveGroupId?: number | null;
}

export interface ElectiveGroupSpec {
  id: number;
  code: string;
  name: string;
  requiredCredits: number;
  minimumCourses: number;
  courseIds: number[];
}

export interface AcademicRecordEntry {
  courseId: number;
  credits: number;
  gradePoints?: number | null;
  isPassing: boolean;
}

export interface ProgrammeCompletionInput {
  requiredCredits: number;
  minimumCgpa: number | null;
  curriculumCourses: CurriculumCourseSpec[];
  electiveGroups?: ElectiveGroupSpec[];
  academicRecord: AcademicRecordEntry[];
  currentCgpa: number;
}

export interface ProgrammeCompletionResult {
  isEligibleForGraduation: boolean;
  totalCreditsRequired: number;
  totalCreditsEarned: number;
  creditsRemaining: number;
  minimumCgpaRequired: number | null;
  actualCgpa: number;
  cgpaSatisfied: boolean;
  mandatoryCoursesSatisfied: boolean;
  missingMandatoryCourses: Array<{ courseId: number; code: string; name: string }>;
  electiveRequirementsSatisfied: boolean;
  unfulfilledElectiveGroups: Array<{
    groupId: number;
    code: string;
    name: string;
    requiredCredits: number;
    earnedCredits: number;
    missingCredits: number;
  }>;
  deficiencies: string[];
}

/**
 * Pure logic engine to determine programme completion status.
 * Compares a student's full academic record against programme requirements.
 */
export function evaluateProgrammeCompletion(input: ProgrammeCompletionInput): ProgrammeCompletionResult {
  const deficiencies: string[] = [];

  // 1. Identify passed courses (deduplicating repeats: count credits only once per course)
  const passedCoursesMap = new Map<number, number>(); // courseId -> credits
  for (const record of input.academicRecord) {
    if (record.isPassing && !passedCoursesMap.has(record.courseId)) {
      passedCoursesMap.set(record.courseId, record.credits);
    }
  }

  const totalCreditsEarned = Array.from(passedCoursesMap.values()).reduce((sum, c) => sum + c, 0);
  const creditsRemaining = Math.max(0, input.requiredCredits - totalCreditsEarned);
  if (totalCreditsEarned < input.requiredCredits) {
    deficiencies.push(`Total credits shortfall: ${totalCreditsEarned}/${input.requiredCredits} earned (${creditsRemaining} credits remaining).`);
  }

  // 2. CGPA Check
  const cgpaSatisfied = input.minimumCgpa === null || input.currentCgpa >= input.minimumCgpa;
  if (input.minimumCgpa !== null && !cgpaSatisfied) {
    deficiencies.push(`CGPA requirement not met: Current CGPA ${input.currentCgpa.toFixed(2)} is below minimum graduation threshold of ${input.minimumCgpa.toFixed(2)}.`);
  }

  // 3. Mandatory / Core Courses Check
  const missingMandatoryCourses: Array<{ courseId: number; code: string; name: string }> = [];
  for (const course of input.curriculumCourses) {
    if (course.isMandatory) {
      if (!passedCoursesMap.has(course.courseId)) {
        missingMandatoryCourses.push({
          courseId: course.courseId,
          code: course.code,
          name: course.name,
        });
      }
    }
  }

  if (missingMandatoryCourses.length > 0) {
    deficiencies.push(`Missing ${missingMandatoryCourses.length} mandatory curriculum course(s): ${missingMandatoryCourses.map((c) => c.code).join(', ')}.`);
  }

  // 4. Elective Groups Check
  const unfulfilledElectiveGroups: ProgrammeCompletionResult['unfulfilledElectiveGroups'] = [];
  for (const group of input.electiveGroups ?? []) {
    let groupCreditsEarned = 0;
    let groupCoursesPassed = 0;
    for (const cId of group.courseIds) {
      if (passedCoursesMap.has(cId)) {
        groupCreditsEarned += passedCoursesMap.get(cId)!;
        groupCoursesPassed += 1;
      }
    }

    const creditsMissing = Math.max(0, group.requiredCredits - groupCreditsEarned);
    const countMissing = Math.max(0, group.minimumCourses - groupCoursesPassed);

    if (creditsMissing > 0 || countMissing > 0) {
      unfulfilledElectiveGroups.push({
        groupId: group.id,
        code: group.code,
        name: group.name,
        requiredCredits: group.requiredCredits,
        earnedCredits: groupCreditsEarned,
        missingCredits: creditsMissing,
      });
      deficiencies.push(`Elective group '${group.name}' (${group.code}) requires ${group.requiredCredits} credits (${groupCreditsEarned} completed).`);
    }
  }

  const mandatoryCoursesSatisfied = missingMandatoryCourses.length === 0;
  const electiveRequirementsSatisfied = unfulfilledElectiveGroups.length === 0;
  const isEligibleForGraduation = totalCreditsEarned >= input.requiredCredits && cgpaSatisfied && mandatoryCoursesSatisfied && electiveRequirementsSatisfied;

  return {
    isEligibleForGraduation,
    totalCreditsRequired: input.requiredCredits,
    totalCreditsEarned,
    creditsRemaining,
    minimumCgpaRequired: input.minimumCgpa,
    actualCgpa: input.currentCgpa,
    cgpaSatisfied,
    mandatoryCoursesSatisfied,
    missingMandatoryCourses,
    electiveRequirementsSatisfied,
    unfulfilledElectiveGroups,
    deficiencies,
  };
}
