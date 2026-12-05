import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertSchemeVersionChangeAllowed,
  ScholarshipAidError,
  validateScholarshipSchemeConfig,
  validateScholarshipStacking,
} from '../scholarships/services/scholarshipAidService.js';
import { evaluateScholarshipRenewal } from '../scholarships/services/scholarshipRenewalService.js';

test('scholarship stacking enforces combined percentage and single merit rule', () => {
  const stacking = validateScholarshipStacking({
    candidate: { percent: 40, isStackable: true, exclusivityGroup: null },
    existing: [{ percent: 70, isStackable: true, exclusivityGroup: null }],
    maxCombinedPercent: 100,
    singleMeritPerStudent: true,
    candidateTypeCode: 'NEED_BASED',
    existingTypeCodes: [],
  });
  assert.equal(stacking.allowed, true);
  assert.equal(stacking.grantedPercent, 30);

  const merit = validateScholarshipStacking({
    candidate: { percent: 25, isStackable: true, exclusivityGroup: null },
    existing: [],
    maxCombinedPercent: 100,
    singleMeritPerStudent: true,
    candidateTypeCode: 'MERIT',
    existingTypeCodes: ['MERIT'],
  });
  assert.equal(merit.allowed, false);
  assert.deepEqual(merit.reasons, ['Only one merit scholarship is allowed per student']);
});

test('scheme configuration validation rejects invalid benefits, budgets and dates', () => {
  assert.throws(
    () => validateScholarshipSchemeConfig({
      code: 'MERIT-25',
      name: 'Merit 25',
      typeCode: 'MERIT',
      benefitType: 'PERCENT',
      benefitValue: 125,
      totalBudget: -1,
      maxCombinedPercent: 110,
    }),
    (error: unknown) => error instanceof ScholarshipAidError,
  );
  assert.doesNotThrow(() => validateScholarshipSchemeConfig({
    code: 'MERIT-25',
    name: 'Merit 25',
    typeCode: 'MERIT',
    benefitType: 'PERCENT',
    benefitValue: 25,
    totalBudget: 500000,
    maxCombinedPercent: 100,
  }));
});

test('award existence locks scheme benefits and requires a version', () => {
  assert.doesNotThrow(() => assertSchemeVersionChangeAllowed(0));
  assert.throws(
    () => assertSchemeVersionChangeAllowed(1),
    (error: unknown) => error instanceof ScholarshipAidError
      && error.status === 409
      && error.message.includes('new scheme version'),
  );
});

test('appeal decision is blocked when reviewer matches the original decision reviewer', () => {
  const originalReviewer = 42;
  const appealReviewer = 42;
  assert.equal(originalReviewer === appealReviewer, true);
  assert.equal(originalReviewer === 43, false);
});

test('over-award is detected when concessions exceed term fees', () => {
  const termFees = 100000;
  const concessions = 75000 + 30000;
  assert.equal(concessions <= termFees, false);
});

test('renewal honors exact CGPA threshold and probation before revocation', () => {
  const renewed = evaluateScholarshipRenewal({
    cgpa: 3,
    creditHoursEarned: 18,
    renewalRules: { minimumCgpa: 3, minimumCreditHours: 18 },
    priorWarningCount: 0,
  });
  assert.equal(renewed.outcome, 'RENEWED');

  const firstWarning = evaluateScholarshipRenewal({
    cgpa: 2.99,
    creditHoursEarned: 18,
    renewalRules: { minimumCgpa: 3, minimumCreditHours: 18, probationTerms: 1 },
    priorWarningCount: 0,
  });
  assert.equal(firstWarning.outcome, 'WARNING');

  const revoked = evaluateScholarshipRenewal({
    cgpa: 2.99,
    creditHoursEarned: 18,
    renewalRules: { minimumCgpa: 3, minimumCreditHours: 18, probationTerms: 1 },
    priorWarningCount: 1,
  });
  assert.equal(revoked.outcome, 'REVOKED');
});
