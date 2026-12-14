import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';

/** Integration tests for /api/v1/public against the seeded development database (npm run setup). */
let server;
let base;

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1/public`;
});

after(async () => {
  server.close();
  await sequelize.close();
});

const get = async (path) => {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json() };
};

describe('public read API', () => {
  test('home returns every section the home page needs', async () => {
    const { status, body } = await get('/home');
    assert.equal(status, 200);
    for (const key of ['institution', 'banners', 'stats', 'faculties', 'featuredPrograms', 'news', 'events', 'testimonials', 'buildings']) {
      assert.ok(key in body.data, `missing ${key}`);
    }
    assert.equal(body.data.institution.id, undefined, 'internal ids must not leak');
  });

  test('programme detail includes curriculum, admission and fees', async () => {
    const { status, body } = await get('/programs/BSCS');
    assert.equal(status, 200);
    assert.ok(body.data.curriculum.semesters.length > 0);
    assert.equal(typeof body.data.admission.isOpen, 'boolean');
    assert.ok(body.data.feeStructure.semesterTotal > 0);
    assert.equal(body.data.programId, undefined);
  });

  test('programme filters narrow the list', async () => {
    const all = await get('/programs');
    const bs = await get('/programs?level=BS');
    assert.ok(bs.body.data.length > 0 && bs.body.data.length < all.body.data.length);
    assert.ok(bs.body.data.every((program) => program.levelCode === 'BS'));
  });

  test('lists are paginated with meta', async () => {
    const { body } = await get('/posts?type=news&pageSize=2');
    assert.equal(body.data.length, 2);
    assert.equal(body.meta.pageSize, 2);
  });

  test('unknown records return NOT_FOUND', async () => {
    const { status, body } = await get('/programs/NOPE');
    assert.equal(status, 404);
    assert.equal(body.code, 'NOT_FOUND');
  });

  test('invalid query is rejected with VALIDATION_FAILED', async () => {
    const { status, body } = await get('/campus/buildings?type=spaceship');
    assert.equal(status, 422);
    assert.equal(body.code, 'VALIDATION_FAILED');
  });
});

describe('public forms', () => {
  test('contact form validates fields', async () => {
    const response = await fetch(`${base}/contact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'A', email: 'x' }) });
    const body = await response.json();
    assert.equal(response.status, 422);
    assert.ok(body.errors.some((error) => error.path === 'email'));
  });

  test('honeypot submissions are accepted silently and not stored', async () => {
    const [[before]] = await sequelize.query('SELECT COUNT(*) AS c FROM admission_leads');
    const response = await fetch(`${base}/admissions/leads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bot', email: 'bot@example.com', phone: '03001234567', consent: true, website: 'http://spam' }),
    });
    const [[afterCount]] = await sequelize.query('SELECT COUNT(*) AS c FROM admission_leads');
    assert.equal(response.status, 201);
    assert.equal(Number(afterCount.c), Number(before.c));
  });

  test('career application rejects non-PDF files', async () => {
    const form = new FormData();
    Object.entries({ fullName: 'Test Person', email: `t${Date.now()}@example.com`, phone: '03001234567', cnic: '35202-7654321-1', highestQualification: 'MS', experienceYears: '2' })
      .forEach(([key, value]) => form.append(key, value));
    form.append('cv', new Blob(['not a pdf'], { type: 'application/pdf' }), 'cv.pdf');
    const response = await fetch(`${base}/careers/vacancies/admissions-officer/applications`, { method: 'POST', body: form });
    assert.equal(response.status, 422);
  });
});
