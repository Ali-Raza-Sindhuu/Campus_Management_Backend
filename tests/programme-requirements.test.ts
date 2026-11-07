import { describe, expect, it } from 'vitest';
import { summarizeGraduationCredits, validateRequirementConfiguration, type RequirementDefinition } from '../src/services/programmeRequirements.js';

const context = {
  courseIds: new Set([1, 2]),
  curriculumCourseIds: new Set([1]),
  electiveGroupIds: new Set([7]),
  hasPublishedGradingVersion: true,
};

describe('programme requirement validation', () => {
  it('accepts consistent requirements and rejects duplicate codes', () => {
    const rows: RequirementDefinition[] = [
      { code: 'CORE-1', category: 'CORE_COURSES', courseIds: [1] },
      { code: 'core-1', category: 'MANDATORY_COURSES', courseIds: [1] },
    ];
    expect(validateRequirementConfiguration(rows, context).errors.map((error) => error.code)).toContain('DUPLICATE_CODE');
  });

  it('checks courses, elective groups, logic and grading dependencies', () => {
    const result = validateRequirementConfiguration([
      { code: 'REQ-1', category: 'MAJOR_REQUIREMENTS', courseIds: [2, 99], electiveGroupIds: [8], logic: 'MINIMUM_COUNT', minimumCount: 0 },
      { code: 'CGPA', category: 'MINIMUM_CGPA', requiredValue: 2 },
    ], { ...context, hasPublishedGradingVersion: false });
    expect(result.errors.map((error) => error.code)).toEqual(expect.arrayContaining(['COURSE_NOT_IN_CURRICULUM', 'COURSE_NOT_FOUND', 'ELECTIVE_GROUP_NOT_FOUND', 'INVALID_MINIMUM_COUNT', 'GRADING_CONFIGURATION_REQUIRED']));
  });

  it('summarizes curriculum credits by requirement classification', () => {
    expect(summarizeGraduationCredits([
      { credits: 3, classification: 'CORE', isMandatory: true },
      { credits: 2, classification: 'ELECTIVE', isMandatory: false },
      { credits: 4, classification: 'MAJOR', isMandatory: true },
      { credits: 1, classification: 'GENERAL_EDUCATION', isMandatory: false },
    ])).toEqual({ totalCredits: 10, mandatoryCredits: 7, electiveCredits: 3, coreCredits: 3, majorCredits: 4, generalEducationCredits: 1 });
  });
});
