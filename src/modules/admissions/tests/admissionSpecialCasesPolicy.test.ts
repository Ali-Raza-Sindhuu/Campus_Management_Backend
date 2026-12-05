import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  englishExemptionApplies,
  englishTestIsCurrent,
  groupAccommodationFlags,
  maskedInternationalProfile,
  quotaClaimCounts,
  sisStudentClaimMatches,
} from '../applications/services/specialCasesPolicy.js';

test('English proficiency exemptions match configured country and instruction-language rules only', () => {
  const rules = [
    { countryCode: 'PK', instructionLanguage: null, isActive: true },
    { countryCode: null, instructionLanguage: 'English', isActive: true },
    { countryCode: 'GB', instructionLanguage: null, isActive: false },
  ];
  assert.equal(englishExemptionApplies('PK', 'Urdu', rules), true);
  assert.equal(englishExemptionApplies('FR', 'ENGLISH', rules), true);
  assert.equal(englishExemptionApplies('GB', 'French', rules), false);
  assert.equal(englishExemptionApplies('FR', 'French', rules), false);
});

test('expired English scores do not remain valid at the expiry boundary', () => {
  assert.equal(englishTestIsCurrent('2026-12-05', '2026-12-05'), true);
  assert.equal(englishTestIsCurrent('2026-12-04', '2026-12-05'), false);
  assert.equal(englishTestIsCurrent(null, '2026-12-05'), false);
});

test('SIS claim lookup distinguishes a current student from a graduated student', () => {
  assert.equal(sisStudentClaimMatches('SIBLING', {
    accountStatus: 'ACTIVE', admissionStatus: 'ACTIVE', graduationStatus: null,
  }), true);
  assert.equal(sisStudentClaimMatches('ALUMNI_CHILD', {
    accountStatus: 'ACTIVE', admissionStatus: 'WITHDRAWN', graduationStatus: 'DEGREE_ISSUED',
  }), true);
  assert.equal(sisStudentClaimMatches('SIBLING', null), false);
  assert.equal(sisStudentClaimMatches('ALUMNI_CHILD', {
    accountStatus: 'ACTIVE', admissionStatus: 'ACTIVE', graduationStatus: 'APPLIED',
  }), false);
});

test('only reviewer-verified quota claims count and passport fields are masked', () => {
  assert.equal(quotaClaimCounts('PENDING'), false);
  assert.equal(quotaClaimCounts('REJECTED'), false);
  assert.equal(quotaClaimCounts('VERIFIED'), true);
  const profile = maskedInternationalProfile({ passportNumber: 'AB1234567', visaNumber: 'VISA9876' });
  assert.equal(profile.passportNumber, 'AB******7');
  assert.equal(profile.visaNumber, 'VI*****6');
});

test('approved accommodation rows become flags scoped to each applicant', () => {
  const flags = groupAccommodationFlags([
    { applicationId: 3, type: 'EXTRA_TIME', details: '25 percent' },
    { applicationId: 3, type: 'ACCESSIBLE_SEATING', details: null },
    { applicationId: 4, type: 'OTHER', details: 'Approved note' },
  ]);
  assert.deepEqual(flags.get(3), [
    { type: 'EXTRA_TIME', details: '25 percent' },
    { type: 'ACCESSIBLE_SEATING', details: null },
  ]);
  assert.deepEqual(flags.get(4), [{ type: 'OTHER', details: 'Approved note' }]);
});
