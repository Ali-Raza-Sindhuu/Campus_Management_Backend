import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ApplicantApplicationError,
  assertApplicantEditableState,
  assertApplicantCorrectionScope,
  assertApplicantVersion,
  cycleApplicationWindow,
  collectApplicantSubmissionErrors,
} from '../applications/services/applicantApplicationService.js';
import { AdmissionDocumentError, validateAdmissionDocumentUpload } from '../applications/services/admissionDocumentScrutinyService.js';

test('application window accepts late submissions only through the configured late close', () => {
  const cycle = {
    applicationOpenAt: new Date('2026-01-01T00:00:00.000Z'),
    applicationCloseAt: new Date('2026-02-01T00:00:00.000Z'),
    lateCloseAt: new Date('2026-02-10T00:00:00.000Z'),
    applicationStartDate: '2026-01-01',
    applicationEndDate: '2026-02-01',
    status: 'OPEN',
    isActive: true,
  };
  assert.equal(cycleApplicationWindow(cycle, new Date('2026-02-05T00:00:00.000Z')).open, true);
  assert.equal(cycleApplicationWindow(cycle, new Date('2026-02-05T00:00:00.000Z')).late, true);
  assert.equal(cycleApplicationWindow(cycle, new Date('2026-02-10T00:00:00.001Z')).open, false);
  assert.equal(cycleApplicationWindow({ ...cycle, status: 'CLOSED' }, new Date('2026-01-15T00:00:00.000Z')).open, false);
});

test('stale application versions return a conflict with the current version', () => {
  assert.throws(
    () => assertApplicantVersion(4, 5),
    (error: unknown) => error instanceof ApplicantApplicationError
      && error.status === 409
      && error.code === 'VERSION_CONFLICT'
      && error.errors[0]?.currentVersion === 5,
  );
  assert.doesNotThrow(() => assertApplicantVersion(5, 5));
});

test('correction edits are limited to explicitly flagged fields and checklist items', () => {
  assert.doesNotThrow(() => assertApplicantCorrectionScope(
    ['personal.dateOfBirth', 'educationRecords'],
    [7],
    ['personal.dateOfBirth'],
    7,
  ));
  assert.throws(
    () => assertApplicantCorrectionScope(['personal.dateOfBirth'], [], ['personal.address']),
    (error: unknown) => error instanceof ApplicantApplicationError && error.code === 'CORRECTION_SCOPE',
  );
  assert.throws(
    () => assertApplicantCorrectionScope([], [7], [], 8),
    (error: unknown) => error instanceof ApplicantApplicationError && error.code === 'CORRECTION_SCOPE',
  );
});

test('submitted applications are read only while active correction requests remain editable', () => {
  const now = new Date('2026-03-01T00:00:00.000Z');
  assert.throws(
    () => assertApplicantEditableState({ status: 'SUBMITTED', cycleOpen: true, correctionDeadlineAt: null, now }),
    (error: unknown) => error instanceof ApplicantApplicationError && error.code === 'APPLICATION_READ_ONLY',
  );
  assert.throws(
    () => assertApplicantEditableState({ status: 'DRAFT', cycleOpen: false, correctionDeadlineAt: null, now }),
    (error: unknown) => error instanceof ApplicantApplicationError && error.code === 'CYCLE_CLOSED',
  );
  assert.doesNotThrow(() => assertApplicantEditableState({
    status: 'NEEDS_CORRECTION',
    cycleOpen: false,
    correctionDeadlineAt: new Date('2026-03-02T00:00:00.000Z'),
    now,
  }));
});

test('submission validation returns missing fields, required documents, and fee blockers together', () => {
  const errors = collectApplicantSubmissionErrors({
    profile: {},
    guardian: {},
    declarationAccepted: false,
    educationRecordCount: 0,
    preferenceCount: 0,
    cycleOpen: false,
    requiredChecklist: [{ id: 8, documentType: 'TRANSCRIPT' }],
    requiredDocumentTypes: ['PHOTO'],
    documents: [],
    feeRequired: true,
    paymentStatus: 'UNPAID',
  });
  assert.deepEqual(errors.map((error) => error.field), [
    'cycle',
    'declarationAccepted',
    'applicantProfile.fullName',
    'applicantProfile.dateOfBirth',
    'applicantProfile.nationality',
    'applicantProfile.address',
    'applicantGuardian.guardianName',
    'applicantGuardian.phone',
    'educationRecords',
    'programPreferences',
    'documents',
    'documents',
    'paymentStatus',
  ]);
  assert.equal(errors.some((error) => error.checklistItemId === 8), true);
});

test('document upload enforces checklist MIME, size, and content-signature rules', () => {
  const file = {
    buffer: Buffer.from('%PDF-1.4 sample'),
    mimetype: 'application/pdf',
    size: 15,
  };
  assert.doesNotThrow(() => validateAdmissionDocumentUpload({
    file,
    allowedMimeTypes: ['application/pdf'],
    maximumSizeBytes: 20,
  }));
  assert.throws(
    () => validateAdmissionDocumentUpload({ file, allowedMimeTypes: ['image/png'], maximumSizeBytes: 20 }),
    (error: unknown) => error instanceof AdmissionDocumentError && error.status === 422,
  );
  assert.throws(
    () => validateAdmissionDocumentUpload({ file: { ...file, size: 21 }, allowedMimeTypes: ['application/pdf'], maximumSizeBytes: 20 }),
    (error: unknown) => error instanceof AdmissionDocumentError && error.errors[0]?.maximumSizeBytes === 20,
  );
  assert.throws(
    () => validateAdmissionDocumentUpload({ file: { ...file, buffer: Buffer.from('not a PDF') }, allowedMimeTypes: ['application/pdf'], maximumSizeBytes: 20 }),
    (error: unknown) => error instanceof AdmissionDocumentError && error.message.includes('content does not match'),
  );
});
