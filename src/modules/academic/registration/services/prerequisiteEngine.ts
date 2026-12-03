export interface PrerequisiteItem {
  courseId: number;
  prerequisiteCourseId: number;
  minimumGrade?: string | null;
  isMandatory: boolean;
  prereqCode?: string;
  prereqName?: string;
}

export interface CorequisiteItem {
  courseId: number;
  corequisiteCourseId: number;
  isMandatory: boolean;
  coreqCode?: string;
  coreqName?: string;
}

export interface EquivalencyItem {
  courseId: number;
  equivalentCourseId: number;
  equivalencyType?: string;
}

export interface PrerequisiteCheckInput {
  courseId: number;
  passedCourseIds: ReadonlySet<number>;
  passedCourseGrades?: ReadonlyMap<number, string>;
  concurrentCourseIds?: ReadonlySet<number>;
  prerequisites: PrerequisiteItem[];
  corequisites?: CorequisiteItem[];
  equivalencies?: EquivalencyItem[];
}

export interface PrerequisiteCheckResult {
  satisfied: boolean;
  blockers: string[];
}

const GRADE_ORDER = ['F', 'D', 'D+', 'C-', 'C', 'C+', 'B-', 'B', 'B+', 'A-', 'A', 'A+'];

export function gradeMeetsMinimum(actualGrade: string | null | undefined, minimumGrade: string): boolean {
  const actualIndex = GRADE_ORDER.indexOf(String(actualGrade ?? '').trim().toUpperCase());
  const minimumIndex = GRADE_ORDER.indexOf(minimumGrade.trim().toUpperCase());
  return actualIndex >= 0 && minimumIndex >= 0 && actualIndex >= minimumIndex;
}

export function isPrerequisiteSatisfied(
  prerequisite: PrerequisiteItem,
  passedCourseIds: ReadonlySet<number>,
  passedCourseGrades: ReadonlyMap<number, string> = new Map(),
  equivalencies: EquivalencyItem[] = [],
): boolean {
  const equivalentIds = new Set<number>([prerequisite.prerequisiteCourseId]);
  for (const equivalency of equivalencies) {
    if (equivalency.courseId === prerequisite.prerequisiteCourseId) equivalentIds.add(equivalency.equivalentCourseId);
    if (equivalency.equivalentCourseId === prerequisite.prerequisiteCourseId) equivalentIds.add(equivalency.courseId);
  }
  const completedEquivalentIds = [...equivalentIds].filter((courseId) => passedCourseIds.has(courseId));
  if (!completedEquivalentIds.length) return false;
  if (!prerequisite.minimumGrade) return true;
  return completedEquivalentIds.some((courseId) => gradeMeetsMinimum(passedCourseGrades.get(courseId), prerequisite.minimumGrade!));
}

/**
 * Pure logic engine to evaluate prerequisite and corequisite rules.
 * Supports course equivalencies (if an equivalent course is passed, it fulfills the prerequisite).
 */
export function checkPrerequisitesAndCorequisites(input: PrerequisiteCheckInput): PrerequisiteCheckResult {
  const blockers: string[] = [];
  const concurrent = input.concurrentCourseIds ?? new Set<number>();
  const equivalencies = input.equivalencies ?? [];

  // Build equivalency map: courseId -> Set of equivalentCourseIds (and vice-versa)
  const equivMap = new Map<number, Set<number>>();
  for (const eq of equivalencies) {
    if (!equivMap.has(eq.courseId)) equivMap.set(eq.courseId, new Set());
    if (!equivMap.has(eq.equivalentCourseId)) equivMap.set(eq.equivalentCourseId, new Set());
    equivMap.get(eq.courseId)!.add(eq.equivalentCourseId);
    equivMap.get(eq.equivalentCourseId)!.add(eq.courseId);
  }

  const isCoursePassed = (targetCourseId: number): boolean => {
    if (input.passedCourseIds.has(targetCourseId)) return true;
    const equivalents = equivMap.get(targetCourseId);
    if (equivalents) {
      for (const eqId of equivalents) {
        if (input.passedCourseIds.has(eqId)) return true;
      }
    }
    return false;
  };

  // 1. Mandatory Prerequisites
  for (const prereq of input.prerequisites) {
    if (prereq.courseId !== input.courseId || !prereq.isMandatory) continue;
    if (!isPrerequisiteSatisfied(prereq, input.passedCourseIds, input.passedCourseGrades, equivalencies)) {
      const label = prereq.prereqCode ? `${prereq.prereqCode} (${prereq.prereqName ?? 'Prerequisite'})` : `Course #${prereq.prerequisiteCourseId}`;
      const completed = isCoursePassed(prereq.prerequisiteCourseId);
      blockers.push(completed && prereq.minimumGrade
        ? `Minimum grade ${prereq.minimumGrade} not met for prerequisite: ${label}.`
        : `Prerequisite not satisfied: ${label} must be passed before registering.`);
    }
  }

  // 2. Mandatory Corequisites
  for (const coreq of input.corequisites ?? []) {
    if (coreq.courseId !== input.courseId || !coreq.isMandatory) continue;
    const isPassed = isCoursePassed(coreq.corequisiteCourseId);
    const isConcurrent = concurrent.has(coreq.corequisiteCourseId);
    if (!isPassed && !isConcurrent) {
      const label = coreq.coreqCode ? `${coreq.coreqCode} (${coreq.coreqName ?? 'Corequisite'})` : `Course #${coreq.corequisiteCourseId}`;
      blockers.push(`Corequisite not satisfied: ${label} must be taken concurrently or completed prior.`);
    }
  }

  return {
    satisfied: blockers.length === 0,
    blockers,
  };
}
