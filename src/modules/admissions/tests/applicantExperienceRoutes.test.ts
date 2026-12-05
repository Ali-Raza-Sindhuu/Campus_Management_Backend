import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';
import applicantExperienceRoutes from '../applications/routes/applicantExperienceRoutes.js';
import admissionAidRoutes from '../applications/routes/admissionAidRoutes.js';
import admissionCommunicationsRoutes from '../applications/routes/admissionCommunicationsRoutes.js';
import admissionConditionalCommitteeRoutes from '../applications/routes/admissionConditionalCommitteeRoutes.js';
import admissionDocumentRoutes from '../applications/routes/admissionDocumentRoutes.js';
import admissionSpecialCasesRoutes from '../applications/routes/admissionSpecialCasesRoutes.js';
import admissionTransferRoutes from '../applications/routes/admissionTransferRoutes.js';

const app = express();
app.use(express.json());
app.use('/api/v1', applicantExperienceRoutes);
app.use('/api/v1', admissionAidRoutes);
app.use('/api/v1', admissionCommunicationsRoutes);
app.use('/api/v1', admissionConditionalCommitteeRoutes);
app.use('/api/v1', admissionDocumentRoutes);
app.use('/api/v1', admissionSpecialCasesRoutes);
app.use('/api/v1', admissionTransferRoutes);
const server: Server = createServer(app);
let baseUrl: string;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('tracking requires the applicant session realm', async () => {
  const response = await fetch(`${baseUrl}/applicant/applications/1/tracking`);
  assert.equal(response.status, 401);
  assert.equal((await response.json() as { message: string }).message, 'Authentication required');
});

test('new applicant admission routes require the applicant session realm', async () => {
  const requests: Array<{ path: string; method?: string }> = [
    { path: '/applicant/applications/1/scholarship-schemes' },
    { path: '/applicant/applications/1/international' },
    { path: '/applicant/applications/1/transfer-credit' },
    { path: '/applicant/applications/1/conditions' },
    { path: '/applicant/applications/1/documents/supplemental', method: 'POST' },
    { path: '/applicant/appointments/1/cancel', method: 'POST' },
  ];
  for (const request of requests) {
    const response = await fetch(`${baseUrl}${request.path}`, { method: request.method ?? 'GET' });
    assert.equal(response.status, 401, request.path);
    assert.equal((await response.json() as { message: string }).message, 'Authentication required');
  }
});

test('public inquiry honeypot is nondisclosing and rate limited', async () => {
  const body = {
    name: 'Example Applicant',
    email: 'example@example.test',
    consent: true,
    website: 'filled-by-bot',
  };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await fetch(`${baseUrl}/applicant/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 202);
    assert.deepEqual((await response.json() as { data: { received: boolean } }).data, { received: true });
  }
  const limited = await fetch(`${baseUrl}/applicant/inquiries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json() as { code: string }).code, 'RATE_LIMITED');
});
