import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canEvaluateTransferFully,
  canReapply,
  isDifferentTransferReviewer,
  transferCourseAgeAllowed,
  transferCreditLimit,
  transferGradeAllowed,
} from '../applications/services/transferCreditPolicy.js';

test('transfer-credit cap is the lower of the program percentage and pathway hours', () => {
  assert.equal(transferCreditLimit({ programCredits: 120, maximumPercent: 50, pathwayMaximum: 70 }), 60);
  assert.equal(transferCreditLimit({ programCredits: 120, maximumPercent: 75, pathwayMaximum: 60 }), 60);
});

test('transfer evaluation enforces grade and course-age policy at their boundaries', () => {
  assert.equal(transferGradeAllowed('B', 'B'), true);
  assert.equal(transferGradeAllowed('C+', 'B'), false);
  assert.equal(transferCourseAgeAllowed({ completedAt: '2021-12-05', maximumAgeYears: 5, today: '2026-12-05' }), true);
  assert.equal(transferCourseAgeAllowed({ completedAt: '2021-12-04', maximumAgeYears: 5, today: '2026-12-05' }), false);
});

test('full transfer evaluation requires verified transcripts and every course description', () => {
  assert.equal(canEvaluateTransferFully({ transcriptVerified: true, courseDescriptions: ['A full course outline'] }), true);
  assert.equal(canEvaluateTransferFully({ transcriptVerified: false, courseDescriptions: ['A full course outline'] }), false);
  assert.equal(canEvaluateTransferFully({ transcriptVerified: true, courseDescriptions: [''] }), false);
});

test('a transfer re-evaluation must be handled by neither the original evaluator nor approver', () => {
  assert.equal(isDifferentTransferReviewer({ evaluatorId: 10, approverId: 11, reevaluatorId: 12 }), true);
  assert.equal(isDifferentTransferReviewer({ evaluatorId: 10, approverId: 11, reevaluatorId: 10 }), false);
  assert.equal(isDifferentTransferReviewer({ evaluatorId: 10, approverId: 11, reevaluatorId: 11 }), false);
});

test('reapplication policy can restrict prior decisions and total applications', () => {
  assert.equal(canReapply({ policy: 'ALLOW', priorStatuses: ['ENROLLED'], maximumApplications: null }), true);
  assert.equal(canReapply({ policy: 'DENY', priorStatuses: ['REJECTED'], maximumApplications: null }), false);
  assert.equal(canReapply({ policy: 'PRIOR_REJECTED_ONLY', priorStatuses: ['REJECTED'], maximumApplications: null }), true);
  assert.equal(canReapply({ policy: 'PRIOR_REJECTED_ONLY', priorStatuses: ['WITHDRAWN'], maximumApplications: null }), false);
  assert.equal(canReapply({ policy: 'ALLOW', priorStatuses: ['REJECTED'], maximumApplications: 1 }), false);
});
