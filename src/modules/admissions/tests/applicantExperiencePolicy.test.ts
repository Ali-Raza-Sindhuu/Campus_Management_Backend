import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applicantSafeGrievance,
  applicantSafeTimeline,
  getApplicantNotificationPreferences,
} from '../applications/services/applicantExperienceService.js';

test('applicant timeline exposes only approved event labels and omits internal details', () => {
  const timeline = applicantSafeTimeline([
    { eventType: 'STATUS_SUBMITTED', occurredAt: '2026-03-01T10:00:00.000Z' },
    { eventType: 'DOCUMENT_CORRECTION_REQUESTED', occurredAt: '2026-03-02T10:00:00.000Z' },
    { eventType: 'OFFER_ACCEPTED_PENDING_FEE', occurredAt: '2026-03-03T10:00:00.000Z' },
  ]);
  assert.deepEqual(timeline.map(({ eventType, label }) => ({ eventType, label })), [
    { eventType: 'STATUS_SUBMITTED', label: 'Application submitted' },
    { eventType: 'OFFER_ACCEPTED_PENDING_FEE', label: 'Admission offer accepted' },
  ]);
  assert.equal('note' in timeline[0]!, false);
});

test('applicant grievance projection hides internal comments, staff IDs, and file paths', () => {
  const grievance = applicantSafeGrievance({
    id: 8,
    application_id: 3,
    assigned_to: 14,
    attachments: [{ documentId: 7, filePath: 'private/upload.pdf' }, { filePath: 'private/internal.pdf' }],
    comments: [
      { comment: 'Applicant-visible update', isInternal: false, authorId: 99 },
      { comment: 'Internal staff note', isInternal: true, authorId: 22 },
    ],
    followups: [{ actionType: 'TEST_MARKS_RECHECK', status: 'CREATED', result: { privateId: 4 } }],
  });
  assert.deepEqual(grievance.attachments, [{ documentId: 7 }]);
  assert.deepEqual(grievance.comments, [{ comment: 'Applicant-visible update', createdAt: undefined }]);
  assert.deepEqual(grievance.followups, [{ actionType: 'TEST_MARKS_RECHECK', status: 'CREATED', createdAt: undefined }]);
  assert.equal('assignedTo' in grievance, false);
});

test('notification preferences default on and preserve explicit applicant choices', () => {
  assert.deepEqual(getApplicantNotificationPreferences(null), {
    emailEnabled: true,
    smsEnabled: false,
    whatsappEnabled: false,
    inAppEnabled: true,
  });
  assert.deepEqual(getApplicantNotificationPreferences({
    notificationPreferences: { emailEnabled: false },
  }), {
    emailEnabled: false,
    smsEnabled: false,
    whatsappEnabled: false,
    inAppEnabled: true,
  });
});
