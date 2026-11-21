import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('academic structure administration contracts', () => {
  it('requires an authenticated administrator to list academic units', async () => {
    const response = await request(app).get('/api/v1/admin/academic-units');
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated administrator to create degree types', async () => {
    const response = await request(app)
      .post('/api/v1/admin/degree-types')
      .send({ code: 'UG', name: 'Undergraduate' });
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated administrator for academic calendar mutations', async () => {
    const response = await request(app)
      .post('/api/v1/admin/calendar-events')
      .send({ academicYearId: 1, title: 'Classes begin', eventType: 'CLASSES_BEGIN', startsAt: '2026-09-01T00:00:00.000Z', endsAt: '2026-09-01T01:00:00.000Z' });
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated administrator for semester queries', async () => {
    const response = await request(app).get('/api/v1/admin/semesters');
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated user to access the academic workspace snapshot', async () => {
    const response = await request(app).get('/api/v1/admin/module-workspaces/academic');
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated user to update the academic workspace snapshot', async () => {
    const response = await request(app)
      .put('/api/v1/admin/module-workspaces/academic')
      .send({ revision: 0, data: {} });
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });
});
