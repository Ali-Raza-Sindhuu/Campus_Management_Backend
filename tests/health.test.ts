import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('health API', () => {
  it('returns the service health contract', async () => {
    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toMatchObject({
      service: 'University CMS API',
      status: 'healthy',
      environment: expect.any(String),
      version: '1.0.0',
    });
    expect(response.body.data.timestamp).toEqual(expect.any(String));
  });

  it('reports unavailable readiness until the database is connected', async () => {
    const response = await request(app).get('/api/v1/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.data.status).toBe('not_ready');
  });

  it('allows only the configured frontend origin', async () => {
    const response = await request(app).get('/api/v1/health').set('Origin', 'http://localhost:5173');

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('returns a JSON 404 response for an unknown route', async () => {
    const response = await request(app).get('/api/v1/unknown');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, message: 'Route not found' });
  });
});
