import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import { AdmissionInquiry } from '../src/models/admissionManagement.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admission inquiry API', () => {
  it('validates and stores a public contact inquiry', async () => {
    const savedInquiry = AdmissionInquiry.build({
      id: 41,
      reference: 'WEB-01234567890123456789',
      status: 'NEW',
    });
    const create = vi.spyOn(AdmissionInquiry, 'create').mockResolvedValue(savedInquiry);

    const response = await request(app)
      .post('/api/v1/admission/inquiries')
      .send({
        name: 'Test Applicant',
        email: 'applicant@example.test',
        subject: 'Admission requirements',
        message: 'Please share the entry requirements for this programme.',
      });

    expect(response.status).toBe(201);
    expect(response.body.data).toEqual({
      id: 41,
      reference: 'WEB-01234567890123456789',
      status: 'NEW',
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      fullName: 'Test Applicant',
      email: 'applicant@example.test',
      source: 'EMAIL',
      notes: 'Subject: Admission requirements\n\nPlease share the entry requirements for this programme.',
      status: 'NEW',
    }));
  });

  it('rejects invalid public inquiry payloads', async () => {
    const response = await request(app)
      .post('/api/v1/admission/inquiries')
      .send({ name: 'A', email: 'not-an-email', subject: '', message: 'short' });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid inquiry details');
  });

  it('requires an administrator to list or update inquiries', async () => {
    const listResponse = await request(app).get('/api/v1/admin/admissions/inquiries');
    const updateResponse = await request(app)
      .patch('/api/v1/admin/admissions/inquiries/1')
      .send({ status: 'CONTACTED' });

    expect(listResponse.status).toBe(401);
    expect(updateResponse.status).toBe(401);
  });
});
