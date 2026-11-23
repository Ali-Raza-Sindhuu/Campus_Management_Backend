import { describe, expect, it } from 'vitest';
import { evaluateEligibility, type EligibilityRule } from '../src/services/hr/eligibilityEngine.js';

const rule: EligibilityRule = {
  academicRank: 'ASSISTANT_PROFESSOR',
  disciplineGroup: 'GENERAL',
  minDegreeLevel: 'PHD',
  maxThirdDivisions: 0,
  requireFirstClass: true,
  minExperienceYears: 2,
  foreignEquivalenceRequired: false,
  enforcementMode: 'STRICT',
};

const qualifications = [{
  level: 'PHD',
  division: 'FIRST',
  verificationStatus: 'VERIFIED',
}];

describe('eligibility experience criteria', () => {
  it('passes when verified, non-overlapping experience meets the requirement', () => {
    const result = evaluateEligibility(rule, qualifications, [
      { experienceType: 'TEACHING', startDate: '2020-01-01', endDate: '2021-01-01', verified: true },
      { experienceType: 'RESEARCH', startDate: '2021-01-01', endDate: '2022-01-01', verified: true },
    ], [], 2023);

    expect(result.criteria.find((criterion) => criterion.criterion === 'MIN_EXPERIENCE')?.status).toBe('PASS');
  });

  it('returns unknown when only unverified experience could meet the requirement', () => {
    const result = evaluateEligibility(rule, qualifications, [
      { experienceType: 'TEACHING', startDate: '2019-01-01', endDate: '2022-01-01', verified: false },
    ], [], 2023);

    expect(result.criteria.find((criterion) => criterion.criterion === 'MIN_EXPERIENCE')?.status).toBe('UNKNOWN');
  });

  it('does not count overlapping positions twice', () => {
    const result = evaluateEligibility(rule, qualifications, [
      { experienceType: 'TEACHING', startDate: '2020-01-01', endDate: '2021-06-01', verified: true },
      { experienceType: 'RESEARCH', startDate: '2020-01-01', endDate: '2021-06-01', verified: true },
    ], [], 2023);

    expect(result.criteria.find((criterion) => criterion.criterion === 'MIN_EXPERIENCE')?.status).toBe('FAIL');
  });
});
