import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';
import { assertApprovalChainStages, assertRequisitionStatus } from '../src/services/hr/recruitmentService.js';
import { HrError } from '../src/services/hr/hrErrors.js';

describe('staffing requisition workflow contracts', () => {
  it('requires authentication for requisition listing', async () => {
    const response = await request(app).get('/api/v1/admin/hr/recruitment/requisitions');
    expect(response.status).toBe(401);
  });

  it('requires authentication for requisition creation', async () => {
    const response = await request(app).post('/api/v1/admin/hr/recruitment/requisitions').send({});
    expect(response.status).toBe(401);
  });

  it('requires authentication for all requisition decisions', async () => {
    for (const action of ['submit', 'approve', 'reject', 'return', 'resubmit', 'cancel', 'open', 'close', 'fill']) {
      const response = await request(app).post(`/api/v1/admin/hr/recruitment/requisitions/1/${action}`).send({});
      expect(response.status).toBe(401);
    }
  });

  it('allows submit only from DRAFT and resubmit only after correction', () => {
    expect(() => assertRequisitionStatus({ status: 'DRAFT' }, ['DRAFT'], 'submit')).not.toThrow();
    expect(() => assertRequisitionStatus({ status: 'NEEDS_CORRECTION' }, ['DRAFT'], 'submit')).toThrow(HrError);
    expect(() => assertRequisitionStatus({ status: 'NEEDS_CORRECTION' }, ['NEEDS_CORRECTION'], 'resubmit')).not.toThrow();
    expect(() => assertRequisitionStatus({ status: 'APPROVED' }, ['DRAFT'], 'submit')).toThrow(HrError);
  });

  it('requires approval chain stage numbers to be consecutive', () => {
    expect(() => assertApprovalChainStages([{ stageNo: 1, roleName: 'DEPARTMENT_HEAD' }, { stageNo: 2, roleName: 'HR_MANAGER' }])).not.toThrow();
    expect(() => assertApprovalChainStages([{ stageNo: 1, roleName: 'DEPARTMENT_HEAD' }, { stageNo: 3, roleName: 'HR_MANAGER' }])).toThrow(HrError);
  });

  it('rejects approval from a draft and cancellation from a filled requisition', () => {
    expect(() => assertRequisitionStatus({ status: 'DRAFT' }, ['SUBMITTED'], 'approve')).toThrow(HrError);
    expect(() => assertRequisitionStatus({ status: 'FILLED' }, ['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'OPEN'], 'cancel')).toThrow(HrError);
  });

  it('allows resubmit only after correction and open only after approval', () => {
    expect(() => assertRequisitionStatus({ status: 'NEEDS_CORRECTION' }, ['NEEDS_CORRECTION'], 'resubmit')).not.toThrow();
    expect(() => assertRequisitionStatus({ status: 'SUBMITTED' }, ['NEEDS_CORRECTION'], 'resubmit')).toThrow(HrError);
    expect(() => assertRequisitionStatus({ status: 'APPROVED' }, ['APPROVED'], 'open')).not.toThrow();
    expect(() => assertRequisitionStatus({ status: 'SUBMITTED' }, ['APPROVED'], 'open')).toThrow(HrError);
  });
});
