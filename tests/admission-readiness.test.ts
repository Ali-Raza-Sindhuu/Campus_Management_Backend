import { describe, expect, it } from 'vitest';
import { getAdmissionReadiness } from '../src/services/admissionReadiness.js';

const good = { paymentTiming: 'BEFORE_SUBMISSION' as const, applicationStatus: 'SUBMITTED', paymentStatus: 'PAID', eligibilityPassed: true, requiredDocuments: [{ required: true, verificationStatus: 'VERIFIED' }] };
describe('admission pathway readiness', () => {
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
