import { describe, expect, it } from 'vitest';
import {
  evaluateDirectAdmissionReadiness,
  isApplicationActionBlockedByFee,
} from '../src/services/admissionReadiness.js';

const valid = {
  applicationStatus: 'SUBMITTED', paymentStatus: 'PAID', paymentTiming: 'AFTER_SUBMISSION' as const,
  offeringAvailable: true, minimumPercentage: 60, requiredQualifications: ['INTERMEDIATE'],
  academicRecords: [{ qualificationLevel: 'INTERMEDIATE', obtainedMarks: 720, totalMarks: 1000 }],
  requiredDocuments: [{ documentType: 'TRANSCRIPT', required: true, verificationStatus: 'VERIFIED' }],
};

describe('direct-admission readiness', () => {
  it('permits administrator review only when submission, payment, academic, offering, and document checks pass', () => {
    expect(evaluateDirectAdmissionReadiness(valid).ready).toBe(true);
  });
  it('reports missing payment, qualification, documents, and unavailability as blockers', () => {
    const result = evaluateDirectAdmissionReadiness({ ...valid, paymentStatus: 'UNPAID', offeringAvailable: false, academicRecords: [], requiredDocuments: [{ documentType: 'TRANSCRIPT', required: true, verificationStatus: 'PENDING' }] });
    expect(result.blockers).toEqual(expect.arrayContaining(['PROCESSING_FEE_NOT_SATISFIED', 'PROGRAMME_OFFERING_UNAVAILABLE', 'QUALIFICATIONS_MISSING:INTERMEDIATE', 'DOCUMENT_NOT_VERIFIED:TRANSCRIPT']));
  });
  it('rejects academic records with invalid marks or below configured minimums', () => {
    expect(evaluateDirectAdmissionReadiness({ ...valid, academicRecords: [{ qualificationLevel: 'INTERMEDIATE', obtainedMarks: 590, totalMarks: 1000 }] }).blockers).toContain('MINIMUM_PERCENTAGE_NOT_MET');
    expect(evaluateDirectAdmissionReadiness({ ...valid, academicRecords: [{ qualificationLevel: 'INTERMEDIATE', obtainedMarks: 1100, totalMarks: 1000 }] }).blockers).toContain('ACADEMIC_RECORD_INVALID');
  });
});

describe('application fee progression gate', () => {
  it('blocks review and eligibility advancement until a positive fee is paid or waived', () => {
    for (const action of ['UNDER_REVIEW', 'VERIFIED', 'ELIGIBLE']) {
      expect(isApplicationActionBlockedByFee(action, 5000, 'UNPAID')).toBe(true);
      expect(isApplicationActionBlockedByFee(action, 5000, 'PENDING_VERIFICATION')).toBe(true);
      expect(isApplicationActionBlockedByFee(action, 5000, 'PAID')).toBe(false);
      expect(isApplicationActionBlockedByFee(action, 5000, 'WAIVED')).toBe(false);
    }
  });

  it('preserves correction and rejection actions and does not gate programmes with no fee', () => {
    expect(isApplicationActionBlockedByFee('NEEDS_CORRECTION', 5000, 'UNPAID')).toBe(false);
    expect(isApplicationActionBlockedByFee('INELIGIBLE', 5000, 'UNPAID')).toBe(false);
    expect(isApplicationActionBlockedByFee('UNDER_REVIEW', 0, 'UNPAID')).toBe(false);
  });
});
