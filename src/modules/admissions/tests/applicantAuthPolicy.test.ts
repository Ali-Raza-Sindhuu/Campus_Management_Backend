import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isApplicantOtpUsable,
  nextApplicantLoginFailure,
  normalizeApplicantNationalId,
} from '../applications/services/applicantAuthPolicy.js';

test('expired, consumed, and exhausted OTPs are rejected', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(isApplicantOtpUsable({ expiresAt: new Date(now.getTime() - 1), attempts: 0, consumedAt: null }, now), false);
  assert.equal(isApplicantOtpUsable({ expiresAt: new Date(now.getTime() + 1), attempts: 5, consumedAt: null }, now), false);
  assert.equal(isApplicantOtpUsable({ expiresAt: new Date(now.getTime() + 1), attempts: 0, consumedAt: now }, now), false);
  assert.equal(isApplicantOtpUsable({ expiresAt: new Date(now.getTime() + 1), attempts: 4, consumedAt: null }, now), true);
});

test('applicant login locks for fifteen minutes after the fifth failed attempt', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  assert.deepEqual(nextApplicantLoginFailure(3, now), { failedLoginAttempts: 4, lockedUntil: null });
  assert.deepEqual(nextApplicantLoginFailure(4, now), {
    failedLoginAttempts: 0,
    lockedUntil: new Date('2026-01-01T00:15:00.000Z'),
  });
});

test('national ID matching normalizes formatting consistently', () => {
  assert.equal(normalizeApplicantNationalId('12345-1234567-1'), '1234512345671');
  assert.equal(normalizeApplicantNationalId('12345 1234567 1'), '1234512345671');
});
