import { describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';

describe('course registration API endpoints', () => {
  it('requires authentication to browse student registration offerings', async () => {
    const res = await request(app).get('/api/v1/student/registration/offerings?semesterId=1');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('requires authentication to register for a course as a student', async () => {
    const res = await request(app)
      .post('/api/v1/student/registrations')
      .send({ offeringId: 1, sectionId: 1 });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('requires administrator role for admin registrations', async () => {
    const res = await request(app)
      .post('/api/v1/admin/registrations')
      .send({ studentUserId: 2, offeringId: 1, sectionId: 1 });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('requires administrator role to evaluate progression', async () => {
    const res = await request(app)
      .post('/api/v1/admin/students/2/progressions/evaluate')
      .send({ semesterId: 1 });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('requires authentication to check programme completion', async () => {
    const res = await request(app).get('/api/v1/student/completion-check');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });
});
