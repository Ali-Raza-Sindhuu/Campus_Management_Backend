import { describe, expect, it } from 'vitest';
import { calculateCgpa, calculateGpa, roundValue } from '../src/services/gradingCalculations.js';

describe('grading calculations', () => {
  it('calculates credit-weighted GPA', () => expect(calculateGpa([{ courseId: 1, credits: 3, gradePoints: 4, passed: true }, { courseId: 2, credits: 1, gradePoints: 2, passed: true }])).toBe(3.5));
  it('supports repeat replacement and exclusion rules', () => expect(calculateGpa([{ courseId: 1, credits: 3, gradePoints: 1, passed: false, repeated: true }, { courseId: 1, credits: 3, gradePoints: 4, passed: true }], { repeatedCourseRule: 'REPLACE' })).toBe(4));
  it('calculates cumulative weighted GPA', () => expect(calculateCgpa([{ gpa: 3, credits: 15 }, { gpa: 4, credits: 5 }])).toBe(3.25));
  it('rounds according to configured precision', () => { expect(roundValue(3.145, 2, 'HALF_UP')).toBe(3.15); expect(roundValue(3.149, 2, 'DOWN')).toBe(3.14); });
});
