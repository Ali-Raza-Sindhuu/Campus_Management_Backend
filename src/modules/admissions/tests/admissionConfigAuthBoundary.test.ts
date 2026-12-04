import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';
import admissionConfigRoutes from '../applications/routes/admissionConfigRoutes.js';
import authRoutes from '../../auth/accounts/routes/authRoutes.js';

const app = express();
app.use(express.json());
app.use('/api/v1', admissionConfigRoutes);
app.use('/api/v1', authRoutes);

const server: Server = createServer(app);
let baseUrl: string;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('does not apply admission-config auth to the administrator login route', async () => {
  const response = await fetch(`${baseUrl}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, 'Invalid login details');
});

test('continues requiring authentication for admission-config routes', async () => {
  const response = await fetch(`${baseUrl}/admin/fee-heads`);

  assert.equal(response.status, 401);
  assert.equal((await response.json()).message, 'Authentication required');
});
