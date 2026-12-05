import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deferralFitsWindow,
  deferralRequestIsAllowed,
  deferralSeatLedgerEvents,
  offerConditionStatus,
  refereeInvitationState,
  refereeReminderDue,
} from '../applications/services/admissionConditionalPolicies.js';
import {
  assertSupervisorCapacity,
  consolidateCommitteeScores,
  scoreCommitteeRubric,
} from '../applications/services/committeeReviewPolicy.js';
import { previewMeritFormula } from '../applications/services/admissionMeritFormulaService.js';

test('conditional offers confirm only when every condition resolves and lapse on a failed or expired condition', () => {
  assert.equal(offerConditionStatus([]), 'NONE');
  assert.equal(offerConditionStatus(['PENDING', 'VERIFIED']), 'CONDITIONAL');
  assert.equal(offerConditionStatus(['VERIFIED', 'WAIVED']), 'CONFIRMED');
  assert.equal(offerConditionStatus(['VERIFIED', 'EXPIRED']), 'REVOKED');
});

test('deferral request is blocked after the cycle limit and exactly at the configured date window', () => {
  assert.equal(deferralRequestIsAllowed({
    requestDeadline: '2026-06-30',
    today: '2026-06-30',
    requestCount: 0,
    maximumRequests: 1,
    acceptedOffer: true,
  }).allowed, true);
  assert.equal(deferralRequestIsAllowed({
    requestDeadline: '2026-06-30',
    today: '2026-06-30',
    requestCount: 1,
    maximumRequests: 1,
    acceptedOffer: true,
  }).allowed, false);
  assert.equal(deferralRequestIsAllowed({
    requestDeadline: null,
    today: '2026-06-01',
    requestCount: 0,
    maximumRequests: 1,
    acceptedOffer: true,
  }).allowed, false);
  assert.equal(deferralFitsWindow('2026-01-31', '2026-02-28', 1), true);
  assert.equal(deferralFitsWindow('2026-01-31', '2026-03-01', 1), false);
});

test('deferred seat ledger uses a matching source release and target allocation pair', () => {
  const events = deferralSeatLedgerEvents(18);
  assert.deepEqual(events.source, { eventType: 'DEFERRED_OUT', seatDelta: -1, eventKey: 'deferral:18:seat-out' });
  assert.deepEqual(events.target, { eventType: 'DEFERRED_IN', seatDelta: 1, eventKey: 'deferral:18:seat-in' });
});

test('committee rubric weighting excludes conflicted reviewers and blocks incomplete consolidation', () => {
  const rubric = [
    { code: 'ACADEMIC', label: 'Academic record', weight: 60 },
    { code: 'STATEMENT', label: 'Statement of purpose', weight: 40 },
  ];
  assert.equal(scoreCommitteeRubric(rubric, { ACADEMIC: 80, STATEMENT: 90 }), 84);
  assert.equal(consolidateCommitteeScores([
    { status: 'SCORED', totalScore: 80 },
    { status: 'CONFLICTED', totalScore: null },
    { status: 'SCORED', totalScore: 90 },
  ]), 85);
  assert.throws(() => consolidateCommitteeScores([
    { status: 'SCORED', totalScore: 80 },
    { status: 'ASSIGNED', totalScore: null },
  ]));
});

test('referee links expire and cannot be reused after submission', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  assert.equal(refereeInvitationState({ status: 'PENDING', expiresAt: new Date('2026-06-02T00:00:00.000Z'), now }), 'PENDING');
  assert.equal(refereeInvitationState({ status: 'PENDING', expiresAt: now, now }), 'EXPIRED');
  assert.equal(refereeInvitationState({ status: 'SUBMITTED', expiresAt: new Date('2026-06-02T00:00:00.000Z'), now }), 'SUBMITTED');
  assert.equal(refereeReminderDue({
    status: 'PENDING',
    expiresAt: new Date('2026-06-02T00:00:00.000Z'),
    now,
    windowMs: 24 * 60 * 60 * 1000,
  }), true);
  assert.equal(refereeReminderDue({
    status: 'SUBMITTED',
    expiresAt: new Date('2026-06-02T00:00:00.000Z'),
    now,
    windowMs: 24 * 60 * 60 * 1000,
  }), false);
  assert.equal(refereeReminderDue({
    status: 'PENDING',
    expiresAt: now,
    now,
    windowMs: 24 * 60 * 60 * 1000,
  }), false);
});

test('supervisor matching enforces active eligibility and capacity', () => {
  assert.doesNotThrow(() => assertSupervisorCapacity({ eligible: true, maximum: 3, assigned: 2 }));
  assert.throws(() => assertSupervisorCapacity({ eligible: false, maximum: 3, assigned: 0 }));
  assert.throws(() => assertSupervisorCapacity({ eligible: true, maximum: 2, assigned: 2 }));
});

test('consolidated committee score is usable as an optional merit component', () => {
  const result = previewMeritFormula({
    components: [{ type: 'COMMITTEE_SCORE', weight: 100 }],
    tieBreakOrder: ['COMMITTEE_SCORE', 'SEEDED_RANDOM'],
    randomSeed: 'committee-run',
  }, {
    applicationId: 7,
    scores: { COMMITTEE_SCORE: 82.5 },
  });
  assert.equal(result.score, 82.5);
  assert.equal(result.breakdown[0]?.normalizedPercentage, 82.5);
});
