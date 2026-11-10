export type RequirementCategory = 'TOTAL_CREDIT_HOURS' | 'MANDATORY_COURSES' | 'ELECTIVE_COURSES' | 'ELECTIVE_CREDIT_HOURS' | 'GENERAL_EDUCATION' | 'CORE_COURSES' | 'MAJOR_REQUIREMENTS' | 'MINIMUM_CGPA' | 'MINIMUM_GPA' | 'COURSE_COMPLETION' | 'PREREQUISITE_COMPLETION' | 'OTHER';
export type RequirementLogic = 'ALL' | 'ANY' | 'MINIMUM_COUNT' | 'MINIMUM_CREDITS' | 'MINIMUM_VALUE' | 'BOOLEAN_COMPLETION';

export interface RequirementDefinition {
  code: string;
  category: RequirementCategory;
  requiredValue?: number | null;
  unit?: string | null;
  courseIds?: number[];
  electiveGroupIds?: number[];
  logic?: RequirementLogic;
  minimumCount?: number | null;
  minimumCredits?: number | null;
  dependsOnCodes?: string[];
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  curriculumStatus?: string;
  hasPublishedPolicy?: boolean;
  curriculumCredits?: number;
}

export interface RequirementValidationContext {
  courseIds: ReadonlySet<number>;
  curriculumCourseIds: ReadonlySet<number>;
  electiveGroupIds: ReadonlySet<number>;
  hasPublishedGradingVersion: boolean;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  hasPublishedPolicy?: boolean;
  curriculumStatus?: string;
  curriculumCredits?: number;
}

export interface RequirementIssue {
  code: string;
  message: string;
  field?: string;
}

export function validateRequirementConfiguration(
  requirements: RequirementDefinition[],
  context: RequirementValidationContext,
): { valid: boolean; errors: RequirementIssue[]; warnings: RequirementIssue[]; summary: { totalRequirements: number; courseMappings: number; electiveGroupMappings: number; requiredCredits: number }; missingConfiguration: string[] } {
  const errors: RequirementIssue[] = [];
  const warnings: RequirementIssue[] = [];
  const codes = new Set<string>();
  const dependencyGraph = new Map<string, string[]>();
  const summary = { totalRequirements: requirements.length, courseMappings: 0, electiveGroupMappings: 0, requiredCredits: 0 };
  for (const [index, requirement] of requirements.entries()) {
    const field = `requirements.${index}`;
    if (codes.has(requirement.code.trim().toUpperCase())) errors.push({ code: 'DUPLICATE_CODE', message: 'Requirement codes must be unique within a programme configuration.', field: `${field}.code` });
    codes.add(requirement.code.trim().toUpperCase());
    dependencyGraph.set(requirement.code.trim().toUpperCase(), (requirement.dependsOnCodes ?? []).map((code) => code.trim().toUpperCase()));
    summary.courseMappings += requirement.courseIds?.length ?? 0;
    summary.electiveGroupMappings += requirement.electiveGroupIds?.length ?? 0;
    if (requirement.category === 'TOTAL_CREDIT_HOURS' || requirement.category === 'ELECTIVE_CREDIT_HOURS' || requirement.logic === 'MINIMUM_CREDITS') summary.requiredCredits += requirement.minimumCredits ?? requirement.requiredValue ?? 0;
    if (requirement.requiredValue != null && (!Number.isFinite(requirement.requiredValue) || requirement.requiredValue < 0)) errors.push({ code: 'INVALID_REQUIRED_VALUE', message: 'Required values must be non-negative numbers.', field: `${field}.requiredValue` });
    if (requirement.effectiveUntil && requirement.effectiveFrom && requirement.effectiveUntil < requirement.effectiveFrom) errors.push({ code: 'INVALID_EFFECTIVE_DATES', message: 'Effective end date must be on or after the start date.', field: `${field}.effectiveUntil` });
    if (context.effectiveUntil && requirement.effectiveFrom && requirement.effectiveFrom > context.effectiveUntil) errors.push({ code: 'OUTSIDE_CONFIGURATION_DATES', message: 'Requirement dates fall outside the configuration period.', field: `${field}.effectiveFrom` });
    for (const courseId of requirement.courseIds ?? []) {
      if (!context.courseIds.has(courseId)) errors.push({ code: 'COURSE_NOT_FOUND', message: `Course ${courseId} does not exist.`, field: `${field}.courseIds` });
      else if (!context.curriculumCourseIds.has(courseId)) errors.push({ code: 'COURSE_NOT_IN_CURRICULUM', message: `Course ${courseId} is not allocated in the selected curriculum version.`, field: `${field}.courseIds` });
    }
    for (const groupId of requirement.electiveGroupIds ?? []) if (!context.electiveGroupIds.has(groupId)) errors.push({ code: 'ELECTIVE_GROUP_NOT_FOUND', message: `Elective group ${groupId} is not part of the selected curriculum.`, field: `${field}.electiveGroupIds` });
    if (requirement.logic === 'MINIMUM_COUNT' && (!Number.isInteger(requirement.minimumCount) || (requirement.minimumCount ?? 0) < 1)) errors.push({ code: 'INVALID_MINIMUM_COUNT', message: 'MINIMUM_COUNT requires a positive integer minimumCount.', field: `${field}.minimumCount` });
    if (requirement.logic === 'MINIMUM_CREDITS' && (!Number.isFinite(requirement.minimumCredits) || (requirement.minimumCredits ?? -1) < 0)) errors.push({ code: 'INVALID_MINIMUM_CREDITS', message: 'MINIMUM_CREDITS requires a non-negative minimumCredits value.', field: `${field}.minimumCredits` });
    if (requirement.logic === 'MINIMUM_VALUE' && (requirement.requiredValue == null || !Number.isFinite(requirement.requiredValue) || requirement.requiredValue < 0)) errors.push({ code: 'INVALID_MINIMUM_VALUE', message: 'MINIMUM_VALUE requires a non-negative requiredValue.', field: `${field}.requiredValue` });
    if (requirement.logic === 'BOOLEAN_COMPLETION' && requirement.requiredValue != null) errors.push({ code: 'INVALID_BOOLEAN_VALUE', message: 'BOOLEAN_COMPLETION does not accept a numerical value.', field: `${field}.requiredValue` });
    if (['MANDATORY_COURSES', 'CORE_COURSES', 'MAJOR_REQUIREMENTS', 'GENERAL_EDUCATION', 'COURSE_COMPLETION'].includes(requirement.category) && !(requirement.courseIds?.length)) errors.push({ code: 'COURSE_MAPPING_REQUIRED', message: 'This requirement category needs at least one course mapping.', field: `${field}.courseIds` });
    if (requirement.category === 'ELECTIVE_COURSES' && !(requirement.electiveGroupIds?.length || requirement.courseIds?.length)) errors.push({ code: 'ELECTIVE_MAPPING_REQUIRED', message: 'Elective requirements need an elective group or approved course mapping.', field: `${field}.electiveGroupIds` });
    if (['MINIMUM_CGPA', 'MINIMUM_GPA'].includes(requirement.category) && !context.hasPublishedGradingVersion) errors.push({ code: 'GRADING_CONFIGURATION_REQUIRED', message: 'A published grading version is required for GPA-based requirements.', field: `${field}.category` });
    if (requirement.category === 'MINIMUM_CGPA' && context.hasPublishedPolicy === false) warnings.push({ code: 'PUBLISHED_POLICY_UNAVAILABLE', message: 'No published policy configuration is available for cross-checking.', field: `${field}.category` });
    if (requirement.category === 'OTHER' && !requirement.unit) warnings.push({ code: 'OTHER_UNIT_UNSPECIFIED', message: 'Consider specifying the unit for this requirement.', field: `${field}.unit` });
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (code: string): void => {
    if (visiting.has(code)) { errors.push({ code: 'CIRCULAR_DEPENDENCY', message: `Requirement dependency cycle includes ${code}.` }); return; }
    if (visited.has(code)) return;
    visiting.add(code);
    for (const dependency of dependencyGraph.get(code) ?? []) {
      if (!dependencyGraph.has(dependency)) errors.push({ code: 'DEPENDENCY_NOT_FOUND', message: `Requirement dependency ${dependency} does not exist.` });
      else visit(dependency);
    }
    visiting.delete(code);
    visited.add(code);
  };
  for (const code of dependencyGraph.keys()) visit(code);
  if (context.curriculumStatus && context.curriculumStatus !== 'PUBLISHED') warnings.push({ code: 'CURRICULUM_NOT_PUBLISHED', message: 'Requirements are associated with a curriculum version that is not published.' });
  if (context.curriculumCredits != null && summary.requiredCredits > context.curriculumCredits) errors.push({ code: 'REQUIRED_CREDITS_EXCEED_CURRICULUM', message: 'Configured required credits exceed the selected curriculum credit total.' });
  const missingConfiguration = [...new Set(errors.filter((error) => error.code.endsWith('_REQUIRED')).map((error) => error.code))];
  return { valid: errors.length === 0, errors, warnings, summary, missingConfiguration };
}

export function summarizeGraduationCredits(items: Array<{ credits: number; classification: string; isMandatory: boolean }>) {
  return items.reduce((summary, item) => {
    summary.totalCredits += item.credits;
    if (item.isMandatory) summary.mandatoryCredits += item.credits;
    else summary.electiveCredits += item.credits;
    if (item.classification === 'CORE') summary.coreCredits += item.credits;
    if (item.classification === 'MAJOR') summary.majorCredits += item.credits;
    if (item.classification === 'GENERAL_EDUCATION') summary.generalEducationCredits += item.credits;
    return summary;
  }, { totalCredits: 0, mandatoryCredits: 0, electiveCredits: 0, coreCredits: 0, majorCredits: 0, generalEducationCredits: 0 });
}
