import { describe, expect, it } from 'vitest';
import {
  canAdvanceApplicationToReview,
  getAdmissionReadiness,
} from '../src/services/admissionReadiness.js';

const good = { paymentTiming: 'BEFORE_SUBMISSION' as const, applicationStatus: 'SUBMITTED', paymentStatus: 'PAID', eligibilityPassed: true, requiredDocuments: [{ required: true, verificationStatus: 'VERIFIED' }] };
describe('admission pathway readiness', () => {
  it('moves a submitted application to review only after payment and every required document are verified', () => {
    const ready = {
      applicationStatus: 'SUBMITTED',
      applicationFee: 1500,
      paymentStatus: 'PAID',
      requiredDocumentTypes: ['PHOTOGRAPH', 'SIGNATURE', 'TRANSCRIPT'],
      documents: [
        { documentType: 'PHOTOGRAPH', verificationStatus: 'VERIFIED' },
        { documentType: 'SIGNATURE', verificationStatus: 'VERIFIED' },
        { documentType: 'TRANSCRIPT', verificationStatus: 'VERIFIED' },
      ],
    };

    expect(canAdvanceApplicationToReview(ready)).toBe(true);
    expect(canAdvanceApplicationToReview({ ...ready, paymentStatus: 'PENDING_VERIFICATION' })).toBe(false);
    expect(canAdvanceApplicationToReview({ ...ready, documents: ready.documents.slice(0, 2) })).toBe(false);
    expect(canAdvanceApplicationToReview({ ...ready, applicationStatus: 'NEEDS_CORRECTION' })).toBe(false);
  });

  it('does not require a payment when the application fee is zero', () => {
    expect(
      canAdvanceApplicationToReview({
        applicationStatus: 'SUBMITTED',
        applicationFee: 0,
        paymentStatus: 'UNPAID',
        requiredDocumentTypes: ['PHOTOGRAPH'],
        documents: [{ documentType: 'PHOTOGRAPH', verificationStatus: 'VERIFIED' }],
      }),
    ).toBe(true);
  });

  it('requires submitted, paid, eligible and verified documents for direct-admission review readiness', () => {
    expect(getAdmissionReadiness(good).ready).toBe(true);
    expect(getAdmissionReadiness({ ...good, paymentStatus: 'UNPAID' }).blockers).toContain('paymentSatisfied');
    expect(getAdmissionReadiness({ ...good, eligibilityPassed: false }).blockers).toContain('eligibility');
    expect(getAdmissionReadiness({ ...good, requiredDocuments: [{ required: true, verificationStatus: 'PENDING' }] }).ready).toBe(false);
  });
  it('supports direct administrative review after payment is complete', () => {
    const result = getAdmissionReadiness({ ...good, paymentTiming: 'AFTER_SUBMISSION', paymentStatus: 'PAID' });
    expect(result).toMatchObject({ ready: true, stage: 'ADMIN_REVIEW_READINESS', checks: { paymentSatisfied: true } });
    expect(getAdmissionReadiness({ ...good, paymentTiming: 'AFTER_SUBMISSION', paymentStatus: 'UNPAID' }).ready).toBe(false);
  });
});
