import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('centralized HR QA environment contracts', () => {
  it('requires authentication for the QA overview', async () => {
    const response = await request(app).get('/api/v1/admin/hr/qa/overview');
    expect(response.status).toBe(401);
  });

  it('requires authentication for QA run creation', async () => {
    const response = await request(app).post('/api/v1/admin/hr/qa/runs').send({
      moduleCode: 'recruitment-requisitions',
      runLabel: 'Fictional QA run',
    });
    expect(response.status).toBe(401);
  });

  it('requires authentication for mock adapter discovery', async () => {
    const response = await request(app).get('/api/v1/admin/hr/qa/mock-adapters');
    expect(response.status).toBe(401);
  });
});
