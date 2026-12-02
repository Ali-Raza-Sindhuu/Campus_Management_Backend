import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateProgrammeCompletion } from '../src/services/courseRegistration/completionEngine.js';
import {
  effectiveProgramMinimumCgpa,
  programMinimumCgpa,
  resolveProgramMinimumCgpa,
} from '../src/services/programMinimumCgpa.js';
import type { DegreeLevel } from '../src/models/index.js';

test('program minimum defaults to the degree-level minimum and rejects a lower override', () => {
  const degreeLevel = { minGraduationCgpa: 2 } as DegreeLevel;
  assert.equal(resolveProgramMinimumCgpa(degreeLevel), 2);
  assert.equal(resolveProgramMinimumCgpa(degreeLevel, 2), 2);
  assert.equal(resolveProgramMinimumCgpa(degreeLevel, 2.5), 2.5);
  assert.throws(() => resolveProgramMinimumCgpa(degreeLevel, 1.99), /cannot be below/);
});

test('existing program snapshots remain stable when the degree-level rule changes', () => {
  assert.equal(effectiveProgramMinimumCgpa(2, 2.5), 2);
  assert.equal(effectiveProgramMinimumCgpa(null, 2.5), 2.5);
  assert.equal(programMinimumCgpa({
    minGraduationCgpa: 2.25,
    degreeLevel: { minGraduationCgpa: 2.5 },
  }), 2.25);
});

test('programme completion applies the resolved program minimum CGPA', () => {
  const minimumCgpa = programMinimumCgpa({
    minGraduationCgpa: 2.5,
    degreeLevel: { minGraduationCgpa: 2 },
  });
  const result = evaluateProgrammeCompletion({
    requiredCredits: 0,
    minimumCgpa,
    curriculumCourses: [],
    academicRecord: [],
    currentCgpa: 2.25,
  });

  assert.equal(result.minimumCgpaRequired, 2.5);
  assert.equal(result.cgpaSatisfied, false);
  assert.equal(result.isEligibleForGraduation, false);
});

