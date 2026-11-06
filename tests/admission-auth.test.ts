import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('admission authentication and registration contracts', () => {
  it('rejects student registration when password confirmation is missing', async () => {
    const response = await request(app)
      .post('/api/v1/student/register')
      .send({
        name: 'Student Example',
        email: 'student@example.test',
        phone: '+923001234567',
        password: 'a-long-test-password',
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid registration details');
    expect(response.body.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['passwordConfirmation'] }),
    ]));
  });

  it('rejects mismatched registration password confirmation', async () => {
    const response = await request(app)
      .post('/api/v1/student/register')
      .send({
        name: 'Student Example',
        email: 'student@example.test',
        phone: '+923001234567',
        password: 'a-long-test-password',
        passwordConfirmation: 'a-different-long-password',
      });

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['passwordConfirmation'], message: 'Passwords do not match' }),
    ]));
  });

  it('requires an authenticated administrator to view application documents', async () => {
    const response = await request(app).get('/api/v1/admin/admissions/documents/1');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated administrator to reject a payment', async () => {
    const response = await request(app)
      .post('/api/v1/admin/admissions/payments/1/reject')
      .send({ reason: 'Invalid payment reference' });

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated administrator to update admission requirements', async () => {
    const response = await request(app)
      .patch('/api/v1/admin/admission-sessions/1/programs/1')
      .send({ requiredQualifications: ['MATRIC'] });

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated student to list applications', async () => {
    const response = await request(app).get('/api/v1/student/applications');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated admission account to simulate a card payment', async () => {
    const response = await request(app)
      .post('/api/v1/student/applications/1/simulated-card-payment')
      .send({});

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('does not expose bank-reference payment submission', async () => {
    const response = await request(app)
      .post('/api/v1/student/applications/1/payments')
      .send({ paymentMethod: 'Bank transfer', transactionReference: 'BANK-REF-1' });

    expect(response.status).toBe(404);
  });

  it('requires an authenticated administrator to list admission applications', async () => {
    const response = await request(app).get('/api/v1/admin/admissions/applications');

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('rejects state-changing requests from an unconfigured origin', async () => {
    const response = await request(app)
      .post('/api/v1/student/login')
      .set('Origin', 'https://untrusted.example')
      .send({ email: 'student@example.test', password: 'a-long-test-password' });

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('Request origin is not allowed');
  });
});
