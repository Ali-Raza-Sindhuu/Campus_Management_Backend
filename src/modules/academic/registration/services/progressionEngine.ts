export interface CourseAttemptRecord {
  courseId: number;
  credits: number;
  grade?: string | null;
  gradePoints?: number | null;
  isPassing: boolean;
  attemptNumber: number;
  semesterId: number;
}

export interface SemesterEvaluationInput {
  currentSemesterRegistrations: CourseAttemptRecord[];
  allHistoricalRegistrations?: CourseAttemptRecord[];
  minimumPassingCgpa?: number;
  probationThresholdCgpa?: number;
  suspensionProbationCount?: number;
  previousConsecutiveProbations?: number;
  repeatedCourseRule?: 'REPLACE' | 'AVERAGE' | 'COUNT_ALL';
}

export interface SemesterProgressionResult {
  semesterCreditsAttempted: number;
  semesterCreditsEarned: number;
  semesterGpa: number;
  cumulativeCreditsAttempted: number;
  cumulativeCreditsEarned: number;
  cumulativeCgpa: number;
  status: 'ELIGIBLE' | 'PROBATION' | 'SUSPENDED' | 'PROGRESSED';
  consecutiveProbations: number;
  remarks: string;
}

/**
 * Pure logic engine to calculate GPA, CGPA with repeated course replacement,
 * and semester progression eligibility.
 */
export function evaluateSemesterProgression(input: SemesterEvaluationInput): SemesterProgressionResult {
  if (input.minimumPassingCgpa == null) throw new Error('A published promotion policy is required before progression can be evaluated.');
  const minCgpa = input.minimumPassingCgpa;
  const probationCgpa = input.probationThresholdCgpa ?? minCgpa;
  const suspensionCount = input.suspensionProbationCount ?? Number.MAX_SAFE_INTEGER;
  const prevProbations = input.previousConsecutiveProbations ?? 0;
  const repeatRule = input.repeatedCourseRule ?? 'REPLACE';

  // 1. Current semester metrics
  let semAttempted = 0;
  let semEarned = 0;
  let semQualityPoints = 0;

  for (const reg of input.currentSemesterRegistrations) {
    semAttempted += reg.credits;
    if (reg.isPassing) semEarned += reg.credits;
    if (reg.gradePoints != null) {
      semQualityPoints += reg.credits * reg.gradePoints;
    }
  }

  const semesterGpa = semAttempted > 0 ? Number((semQualityPoints / semAttempted).toFixed(2)) : 0;

  // 2. Cumulative calculation across all attempts
  const allRegistrations = [...(input.allHistoricalRegistrations ?? []), ...input.currentSemesterRegistrations];

  // Organize by courseId to handle repeats
  const courseAttemptsMap = new Map<number, CourseAttemptRecord[]>();
  for (const reg of allRegistrations) {
    if (!courseAttemptsMap.has(reg.courseId)) {
      courseAttemptsMap.set(reg.courseId, []);
    }
    courseAttemptsMap.get(reg.courseId)!.push(reg);
  }

  let cumAttempted = 0;
  let cumEarned = 0;
  let cumQualityPoints = 0;

  for (const attempts of courseAttemptsMap.values()) {
    // Sort attempts by attemptNumber ascending
    attempts.sort((a, b) => a.attemptNumber - b.attemptNumber);

    if (repeatRule === 'REPLACE') {
      // Use the latest attempt for CGPA and credit calculations
      const latest = attempts[attempts.length - 1];
      cumAttempted += latest.credits;
      if (latest.isPassing) cumEarned += latest.credits;
      if (latest.gradePoints != null) {
        cumQualityPoints += latest.credits * latest.gradePoints;
      }
    } else {
      // COUNT_ALL or AVERAGE
      for (const attempt of attempts) {
        cumAttempted += attempt.credits;
        if (attempt.isPassing) cumEarned += attempt.credits;
        if (attempt.gradePoints != null) {
          cumQualityPoints += attempt.credits * attempt.gradePoints;
        }
      }
    }
  }

  const cumulativeCgpa = cumAttempted > 0 ? Number((cumQualityPoints / cumAttempted).toFixed(2)) : semesterGpa;

  // 3. Determine progression status
  let status: SemesterProgressionResult['status'] = 'ELIGIBLE';
  let consecutiveProbations = 0;
  let remarks = 'In good academic standing.';

  if (cumulativeCgpa >= minCgpa) {
    status = 'PROGRESSED';
    consecutiveProbations = 0;
    remarks = `Eligible to progress. Current CGPA: ${cumulativeCgpa.toFixed(2)}.`;
  } else if (cumulativeCgpa >= probationCgpa) {
    consecutiveProbations = prevProbations + 1;
    if (consecutiveProbations >= suspensionCount) {
      status = 'SUSPENDED';
      remarks = `Academic suspension: CGPA ${cumulativeCgpa.toFixed(2)} resulted in ${consecutiveProbations} consecutive probations.`;
    } else {
      status = 'PROBATION';
      remarks = `Academic probation: CGPA ${cumulativeCgpa.toFixed(2)} is below minimum requirement of ${minCgpa.toFixed(2)}.`;
    }
  } else {
    // Below critical probation threshold
    consecutiveProbations = prevProbations + 1;
    if (consecutiveProbations >= suspensionCount) {
      status = 'SUSPENDED';
      remarks = `Academic suspension: Critical CGPA ${cumulativeCgpa.toFixed(2)} with consecutive probations.`;
    } else {
      status = 'PROBATION';
      remarks = `Academic probation (critical): CGPA ${cumulativeCgpa.toFixed(2)} is below ${probationCgpa.toFixed(2)}.`;
    }
  }

  return {
    semesterCreditsAttempted: semAttempted,
    semesterCreditsEarned: semEarned,
    semesterGpa,
    cumulativeCreditsAttempted: cumAttempted,
    cumulativeCreditsEarned: cumEarned,
    cumulativeCgpa,
    status,
    consecutiveProbations,
    remarks,
  };
}
