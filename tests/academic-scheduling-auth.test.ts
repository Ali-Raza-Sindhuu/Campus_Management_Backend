import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../src/app.js';

describe('academic scheduling administration contracts', () => {
  it('requires an authenticated administrator to read the institution profile', async () => {
    const response = await request(app).get('/api/v1/admin/institution/profile');
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated academic administrator to manage rooms', async () => {
    const response = await request(app).get('/api/v1/admin/academic/rooms');
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });

  it('requires an authenticated academic administrator to manage timetable slots', async () => {
    const response = await request(app).post('/api/v1/admin/academic/timetable').send({});
    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Authentication required');
  });
});
