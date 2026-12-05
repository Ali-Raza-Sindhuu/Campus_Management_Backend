import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appointmentHasCapacity,
  communicationAllowed,
  communicationRetryAt,
  nextOutsideQuietHours,
  referralCode,
  retentionAccountIds,
  retentionEligible,
  withinQuietHours,
} from '../applications/services/admissionCommunicationsPolicy.js';

test('quiet hours support intervals crossing midnight and defer delivery until the end', () => {
  const now = new Date('2026-03-10T23:15:00.000Z');
  assert.equal(withinQuietHours({ now, start: '22:00', end: '06:00', timeZone: 'UTC' }), true);
  assert.equal(nextOutsideQuietHours({ now, start: '22:00', end: '06:00', timeZone: 'UTC' }).toISOString(), '2026-03-11T06:00:00.000Z');
});

test('nonessential communication respects opt-out while essential communication remains allowed', () => {
  assert.equal(communicationAllowed({ essential: false, optedIn: false }), false);
  assert.equal(communicationAllowed({ essential: false, optedIn: true }), true);
  assert.equal(communicationAllowed({ essential: true, optedIn: false }), true);
});

test('communication retries use bounded exponential backoff', () => {
  const now = new Date('2026-03-10T12:00:00.000Z');
  assert.equal(communicationRetryAt(now, 0).toISOString(), '2026-03-10T12:01:00.000Z');
  assert.equal(communicationRetryAt(now, 3).toISOString(), '2026-03-10T12:08:00.000Z');
  assert.equal(communicationRetryAt(now, 10).toISOString(), '2026-03-10T13:00:00.000Z');
});

test('appointment capacity rejects full or invalid capacities', () => {
  assert.equal(appointmentHasCapacity(2, 1), true);
  assert.equal(appointmentHasCapacity(2, 2), false);
  assert.equal(appointmentHasCapacity(0, 0), false);
});

test('retention eligibility includes the exact configured threshold', () => {
  const now = new Date('2026-03-10T00:00:00.000Z');
  assert.equal(retentionEligible({
    status: 'REJECTED',
    statusChangedAt: new Date('2026-03-08T00:00:00.000Z'),
    now,
    retentionDays: 2,
  }), true);
  assert.equal(retentionEligible({
    status: 'ENROLLED',
    statusChangedAt: new Date('2026-03-01T00:00:00.000Z'),
    now,
    retentionDays: 2,
  }), false);
});

test('retention dry-run and run share the same sorted, capped account selection', () => {
  const candidates = [7, 3, 7, 2];
  assert.deepEqual(retentionAccountIds(candidates), [2, 3, 7]);
  assert.deepEqual(retentionAccountIds([4, 3, 2, 1], 2), [1, 2]);
});

test('referral codes are normalized consistently', () => {
  assert.equal(referralCode('  school-2026  '), 'SCHOOL-2026');
});
