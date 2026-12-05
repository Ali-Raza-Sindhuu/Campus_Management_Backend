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
  grade?: string | null;
  isPassing: boolean;
  attemptNumber?: number;
  repeatedCourseRule?: 'REPLACE' | 'AVERAGE' | 'COUNT_ALL';
}

export interface PassedCourseRecord {
  courseId: number;
  credits: number;
  grade: string | null;
}

export interface ProgrammeCompletionInput {
  requiredCredits: number;
  minimumCgpa: number | null;
  curriculumCourses: CurriculumCourseSpec[];
  electiveGroups?: ElectiveGroupSpec[];
  academicRecord: AcademicRecordEntry[];
  currentCgpa: number;
  repeatedCourseRule?: 'REPLACE' | 'AVERAGE' | 'COUNT_ALL';
  additionalCompletedCredits?: number;
  transferredElectiveCredits?: Array<{ credits: number; electiveGroupId?: number | null }>;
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

export function resolvePassedCourses(
  academicRecord: AcademicRecordEntry[],
  defaultRule?: 'REPLACE' | 'AVERAGE' | 'COUNT_ALL',
): Map<number, PassedCourseRecord> {
  const grouped = new Map<number, Array<{ record: AcademicRecordEntry; index: number }>>();
  academicRecord.forEach((record, index) => {
    const attempts = grouped.get(record.courseId) ?? [];
    attempts.push({ record, index });
    grouped.set(record.courseId, attempts);
  });

  const passedCourses = new Map<number, PassedCourseRecord>();
  for (const [courseId, attempts] of grouped) {
    attempts.sort((left, right) => (
      (left.record.attemptNumber ?? left.index) - (right.record.attemptNumber ?? right.index)
      || left.index - right.index
    ));
    const latest = attempts[attempts.length - 1].record;
    const rule = latest.repeatedCourseRule ?? defaultRule;
    const qualifyingAttempts = rule === 'REPLACE'
      ? latest.isPassing ? [latest] : []
      : attempts.map(({ record }) => record).filter((record) => record.isPassing);
    if (!qualifyingAttempts.length) continue;

    const latestPassing = qualifyingAttempts[qualifyingAttempts.length - 1];
    passedCourses.set(courseId, {
      courseId,
      credits: qualifyingAttempts[0].credits,
      grade: latestPassing.grade ?? null,
    });
  }
  return passedCourses;
}

/**
 * Pure logic engine to determine programme completion status.
 * Compares a student's full academic record against programme requirements.
 */
export function evaluateProgrammeCompletion(input: ProgrammeCompletionInput): ProgrammeCompletionResult {
  const deficiencies: string[] = [];

  // Graduation requirements count a course once; its repeat rule decides which attempts establish a pass.
  const passedCoursesMap = resolvePassedCourses(input.academicRecord, input.repeatedCourseRule);

  const additionalCompletedCredits = Math.max(0, input.additionalCompletedCredits ?? 0);
  const totalCreditsEarned = Array.from(passedCoursesMap.values()).reduce((sum, course) => sum + course.credits, 0)
    + additionalCompletedCredits;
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
        groupCreditsEarned += passedCoursesMap.get(cId)!.credits;
        groupCoursesPassed += 1;
      }
    }
    groupCreditsEarned += (input.transferredElectiveCredits ?? [])
      .filter((credit) => credit.electiveGroupId === group.id)
      .reduce((sum, credit) => sum + Math.max(0, credit.credits), 0);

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
  const isEligibleForGraduation = input.curriculumCourses.length > 0
    && totalCreditsEarned >= input.requiredCredits
    && cgpaSatisfied
    && mandatoryCoursesSatisfied
    && electiveRequirementsSatisfied;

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
