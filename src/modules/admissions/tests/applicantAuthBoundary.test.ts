import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';
import { requireApplicantAuth, requireAuth, requireAdmissionAuth } from '../../../middlewares/auth.js';

const app = express();
app.use((request, _response, next) => {
  const cookieHeader = request.headers.cookie ?? '';
  request.cookies = Object.fromEntries(cookieHeader.split(';').filter(Boolean).map((part) => {
    const [key, ...value] = part.trim().split('=');
    return [key, value.join('=')];
  }));
  next();
});
app.get('/applicant-only', requireApplicantAuth, (_request, response) => response.sendStatus(204));
app.get('/staff-only', requireAuth, (_request, response) => response.sendStatus(204));
app.get('/admission-only', requireAdmissionAuth, (_request, response) => response.sendStatus(204));
const server: Server = createServer(app);
let baseUrl: string;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('applicant routes reject staff and legacy admission session cookies', async () => {
  for (const cookie of ['campus_session=staff-token', 'admission_session=legacy-token']) {
    const response = await fetch(`${baseUrl}/applicant-only`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 401);
  }
});

test('staff and legacy admission routes reject applicant session cookies', async () => {
  for (const path of ['/staff-only', '/admission-only']) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { Cookie: 'applicant_session=applicant-token' } });
    assert.equal(response.status, 401);
  }
});
