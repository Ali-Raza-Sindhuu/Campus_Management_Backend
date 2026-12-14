import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { config } from '../src/config/env.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/** A-201 Faculties / A-202 Departments admin API — throw-away users and records, hard-deleted afterwards. */
const suffix = Date.now().toString(36).slice(-6).toUpperCase();
const PASSWORD = 'Structure-Test-2026';
const FACULTY_CODE = `TF${suffix}`;
const DEPARTMENT_CODE = `TD${suffix}`;
const users = {
  coordinator: { username: `t_coord_${suffix.toLowerCase()}`, role: 'ACADEMIC_COORDINATOR' },
  registrar: { username: `t_reg_${suffix.toLowerCase()}`, role: 'REGISTRAR' },
};
const cookies = {};
let server;
let base;
let heroImageUrl;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });

async function call(path, { method = 'GET', body, formData, as = 'coordinator' } = {}) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookies[as] ? { Cookie: cookies[as] } : {}) };
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: formData ?? (body ? JSON.stringify(body) : undefined),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await connectDatabase();
  const hash = await hashPassword(PASSWORD);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [key, user] of Object.entries(users)) {
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
      VALUES (:publicId, :username, :email, 'Structure Tester', :hash, 0, 'active')`,
    { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash }, QueryTypes.INSERT);
    user.id = id;
    await query('INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role', { id, role: user.role }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }),
    });
    cookies[key] = response.headers.get('set-cookie').split(';')[0];
  }
});

after(async () => {
  if (heroImageUrl) {
    const storedFile = path.join(config.storage.publicDirectory, ...heroImageUrl.replace('/media/', '').split('/'));
    await unlink(storedFile).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
  const ids = Object.values(users).map((user) => user.id);
  await query('DELETE FROM departments WHERE code IN (:codes)', { codes: [DEPARTMENT_CODE, `${DEPARTMENT_CODE}X`] }, QueryTypes.DELETE);
  await query('DELETE FROM faculties WHERE code = :code', { code: FACULTY_CODE }, QueryTypes.DELETE);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier IN (:names)', { names: Object.values(users).map((user) => user.username) }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id IN (:ids)', { ids }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('faculties & departments admin API', () => {
  let faculty;
  let department;

  test('registrar can read the structure but not change it', async () => {
    const list = await call('/admin/academic/faculties', { as: 'registrar' });
    assert.equal(list.status, 200);
    assert.ok(list.body.meta.total >= 5);
    assert.ok(list.body.data.every((row) => typeof row.departmentCount === 'number'));
    const create = await call('/admin/academic/faculties', { method: 'POST', as: 'registrar', body: { code: 'NOPE', name: 'Not allowed' } });
    assert.equal(create.status, 403);
  });

  test('lists validate sort and filters', async () => {
    assert.equal((await call('/admin/academic/faculties?sort=-departments')).status, 200);
    const badSort = await call('/admin/academic/faculties?sort=password');
    assert.equal(badSort.status, 422);
    assert.equal(badSort.body.errors[0].path, 'sort');
    const badStatus = await call('/admin/academic/departments?filter[status]=gone');
    assert.equal(badStatus.status, 422);
  });

  test('create a faculty, reject duplicates and bad input', async () => {
    const invalid = await call('/admin/academic/faculties', { method: 'POST', body: { code: 'a b', name: 'X' } });
    assert.equal(invalid.status, 422);
    assert.deepEqual(invalid.body.errors.map((error) => error.path).sort(), ['code', 'name']);

    const rooms = await call('/admin/lookups/rooms?search=a');
    assert.equal(rooms.status, 200);
    assert.ok(rooms.body.data.length > 0 && rooms.body.data[0].label);

    const created = await call('/admin/academic/faculties', {
      method: 'POST',
      body: { code: FACULTY_CODE.toLowerCase(), name: 'Faculty of Testing', deanName: 'Dr. Test', summary: '', officeRoomId: rooms.body.data[0].id, isPublic: false },
    });
    assert.equal(created.status, 201);
    faculty = created.body.data;
    assert.equal(faculty.code, FACULTY_CODE);
    assert.equal(faculty.summary, null);
    assert.equal(faculty.status, 'active');
    assert.equal(faculty.isPublic, false);
    assert.ok(faculty.officeRoomLabel);

    const duplicate = await call('/admin/academic/faculties', { method: 'POST', body: { code: FACULTY_CODE, name: 'Again' } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'DUPLICATE');
    assert.equal(duplicate.body.errors[0].path, 'code');
  });

  test('uploads only valid faculty images and serves them publicly', async () => {
    const invalidForm = new FormData();
    invalidForm.append('heroImage', new Blob(['not an image'], { type: 'image/png' }), 'bad.png');
    const invalid = await call('/admin/academic/faculties/hero-image', { method: 'POST', formData: invalidForm });
    assert.equal(invalid.status, 422);

    const formData = new FormData();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/afQAAAAASUVORK5CYII=', 'base64');
    formData.append('heroImage', new Blob([png], { type: 'image/png' }), 'faculty.png');
    const uploaded = await call('/admin/academic/faculties/hero-image', { method: 'POST', formData });
    assert.equal(uploaded.status, 200);
    heroImageUrl = uploaded.body.data.heroImageUrl;
    assert.match(heroImageUrl, /^\/media\/faculties\/[0-9a-f-]+\.png$/);

    const imageResponse = await fetch(`${base.replace(/\/api\/v1$/, '')}${heroImageUrl}`);
    assert.equal(imageResponse.status, 200);
    assert.match(imageResponse.headers.get('content-type'), /image\/png/);

    const forbiddenForm = new FormData();
    forbiddenForm.append('heroImage', new Blob([png], { type: 'image/png' }), 'faculty.png');
    const forbidden = await call('/admin/academic/faculties/hero-image', { method: 'POST', formData: forbiddenForm, as: 'registrar' });
    assert.equal(forbidden.status, 403);
  });

  test('updates need the current version', async () => {
    const updated = await call(`/admin/academic/faculties/${faculty.id}`, { method: 'PATCH', body: { name: 'Faculty of Testing & QA', version: faculty.version } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.version, faculty.version + 1);
    const stale = await call(`/admin/academic/faculties/${faculty.id}`, { method: 'PATCH', body: { name: 'Lost update', version: faculty.version } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'VERSION_CONFLICT');
    faculty = updated.body.data;
  });

  test('departments belong to a faculty and block its deletion', async () => {
    const missingFaculty = await call('/admin/academic/departments', { method: 'POST', body: { code: DEPARTMENT_CODE, name: 'Department of Tests', facultyId: 999999 } });
    assert.equal(missingFaculty.status, 422);
    assert.equal(missingFaculty.body.errors[0].path, 'facultyId');

    const created = await call('/admin/academic/departments', {
      method: 'POST', body: { code: DEPARTMENT_CODE, name: 'Department of Tests', facultyId: faculty.id, email: 'tests@northbridge.edu.pk', hodName: 'Dr. Lead' },
    });
    assert.equal(created.status, 201);
    department = created.body.data;
    assert.equal(department.facultyCode, FACULTY_CODE);

    const blocked = await call(`/admin/academic/faculties/${faculty.id}`, { method: 'DELETE' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'IN_USE');

    const detail = await call(`/admin/academic/departments/${DEPARTMENT_CODE.toLowerCase()}`);
    assert.equal(detail.status, 200);
    assert.deepEqual([detail.body.data.programs, detail.body.data.courses, detail.body.data.rooms].map(Array.isArray), [true, true, true]);

    const seeded = await call('/admin/academic/departments/CS');
    assert.equal(seeded.status, 200);
    assert.ok(seeded.body.data.programs.length > 0 && seeded.body.data.courses.length > 0);
    const seededDelete = await call(`/admin/academic/departments/${seeded.body.data.id}`, { method: 'DELETE' });
    assert.equal(seededDelete.status, 409);
  });

  test('status changes go through activate/deactivate and are audited', async () => {
    const off = await call(`/admin/academic/departments/${department.id}/deactivate`, { method: 'POST' });
    assert.equal(off.status, 200);
    assert.equal(off.body.data.status, 'inactive');
    const filtered = await call(`/admin/academic/departments?filter[status]=inactive&filter[faculty]=${FACULTY_CODE}`);
    assert.deepEqual(filtered.body.data.map((row) => row.code), [DEPARTMENT_CODE]);
    const activity = await call(`/admin/academic/departments/${department.id}/activity`);
    assert.deepEqual(activity.body.data.map((row) => row.action), ['deactivate', 'create']);
    assert.deepEqual(activity.body.data[0].after, { status: 'inactive' });
  });

  test('delete department then faculty; codes are never reused', async () => {
    assert.equal((await call(`/admin/academic/departments/${department.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await call(`/admin/academic/departments/${department.id}`)).status, 404);
    assert.equal((await call(`/admin/academic/faculties/${faculty.id}`, { method: 'DELETE' })).status, 200);
    const reuse = await call('/admin/academic/faculties', { method: 'POST', body: { code: FACULTY_CODE, name: 'Faculty reborn' } });
    assert.equal(reuse.status, 409);
    assert.match(reuse.body.message, /deleted/);
  });
});
