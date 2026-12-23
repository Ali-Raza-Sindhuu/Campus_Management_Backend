import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';

/** Announcement rules AN1–AN6 (docs/13 §13.1). Own programme, batch and people; removed afterwards. */
const suffix = Date.now().toString(36).slice(-5).toUpperCase(); const w = { users: [], students: [], items: [] }; let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type }); const insert = async (sql, values) => (await query(sql, values, QueryTypes.INSERT))[0];
async function call(path, { method = 'GET', body, as = 'admin' } = {}) {
  const response = await fetch(`${base}/${as.startsWith('s') ? 'student' : 'admin'}${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: w[as] }, body: body && JSON.stringify(body) }); const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, paths: (json.errors ?? []).map((item) => [item.path].flat().join('.')) };
}
const post = (path, body = {}, as) => call(path, { method: 'POST', body, as });
async function login(key, portal, role) {
  const username = `t_an_${key}_${suffix}`; const token = randomBytes(32).toString('base64url'); const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Notice Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` }); w.users.push(id);
  if (role) await insert("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role });
  await insert("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, portal, hash: createHash('sha256').update(token).digest('hex') }); w[key] = `cms_session=${token}`; return id;
}
before(async () => {
  await connectDatabase(); server = app.listen(0); base = `http://127.0.0.1:${server.address().port}/api/v1`; await login('admin', 'admin', 'SUPER_ADMIN'); await login('other', 'admin', 'CONTENT_EDITOR');
  w.like = (await query('SELECT b.id, b.program_id, b.curriculum_id, b.intake_term_id, p.department_id FROM batches b JOIN programs p ON p.id = b.program_id ORDER BY b.id LIMIT 1'))[0];
  w.batch = await insert("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:program_id, :curriculum_id, :intake_term_id, :code, 'Notice test batch', 'active')", { ...w.like, code: `T-AN-${suffix}` });
  for (const [key, batch] of [['s1', w.batch], ['s2', null]]) { const userId = await login(key, 'student'); w.students.push(await insert("INSERT INTO students (public_id, user_id, registration_no, program_id, batch_id, admission_term_id, full_name, status) VALUES (:p, :userId, :no, :program, :batch, :term, 'Notice Test', 'active')", { p: publicId(), userId, no: `T-AN-${key}-${suffix}`, program: w.like.program_id, batch, term: w.like.intake_term_id })); }
});
after(async () => {
  if (w.items.length) await query('DELETE FROM announcements WHERE id IN (:ids)', { ids: w.items }, QueryTypes.RAW);
  for (const sql of ['DELETE FROM announcement_reads WHERE user_id IN (:users)', 'DELETE FROM students WHERE id IN (:students)', 'DELETE FROM batches WHERE id = :batch', 'DELETE FROM audit_logs WHERE actor_user_id IN (:users)', "DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", 'DELETE FROM user_roles WHERE user_id IN (:users)', 'DELETE FROM users WHERE id IN (:users)']) await query(sql, w, QueryTypes.RAW);
  server.close(); await sequelize.close();
});
const draft = async (extra = {}) => { const result = await post('/comms/announcements', { title: `Notice ${suffix}`, body: 'Text of the notice', audience: 'students', batchId: w.batch, ...extra }); if (result.data?.id) w.items.push(result.data.id); return result; };
const seen = async (id, as) => (await call('/announcements', { as })).data.items.find((row) => Number(row.id) === Number(id));
const local = (minutes) => new Date(Date.now() + (300 + minutes) * 60_000).toISOString().slice(0, 16);

describe('Announcements', () => {
  test('AN1 only the chosen people see it', async () => {
    assert.deepEqual((await draft({ audience: 'teachers' })).paths, ['audience']); assert.equal((await call(`/comms/audience/count?audience=students&batchId=${w.batch}`)).data.total, 1);
    const { data } = await draft(); assert.equal(await seen(data.id, 's1'), undefined);
    assert.equal((await post(`/comms/announcements/${data.id}/publish`)).status, 200); assert.ok(await seen(data.id, 's1')); assert.equal(await seen(data.id, 's2'), undefined); assert.equal(await seen(data.id, 'other'), undefined);
    assert.equal((await post(`/comms/announcements/${data.id}/publish`)).status, 409); w.live = data.id;
  });
  test('AN2 it starts and ends at its times', async () => {
    const { data } = await draft();
    assert.deepEqual((await post(`/comms/announcements/${data.id}/publish`, { publishAt: local(-5) })).paths, ['publishAt']); assert.deepEqual((await post(`/comms/announcements/${data.id}/publish`, { publishAt: local(60), expiresAt: local(30) })).paths, ['expiresAt']);
    assert.equal((await post(`/comms/announcements/${data.id}/publish`, { publishAt: local(60), expiresAt: local(120) })).data.state, 'scheduled'); assert.equal(await seen(data.id, 's1'), undefined);
    await query('UPDATE announcements SET publish_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 HOUR) WHERE id = :id', { id: data.id }, QueryTypes.RAW); assert.ok(await seen(data.id, 's1'));
    await query('UPDATE announcements SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 HOUR) WHERE id = :id', { id: data.id }, QueryTypes.RAW); assert.equal(await seen(data.id, 's1'), undefined); assert.equal((await call(`/comms/announcements/${data.id}`)).data.state, 'ended');
  });
  test('AN3 after publishing the words can be corrected, not the people; drafts only are deleted', async () => {
    const { data } = await call(`/comms/announcements/${w.live}`); const body = { version: data.version, title: 'Corrected title', body: data.body, audience: 'students', batchId: w.batch };
    assert.deepEqual((await call(`/comms/announcements/${w.live}`, { method: 'PUT', body: { ...body, batchId: null } })).paths, ['audience']); assert.equal((await call(`/comms/announcements/${w.live}`, { method: 'PUT', body })).status, 200);
    assert.equal((await call(`/comms/announcements/${w.live}`, { method: 'PUT', body })).code, 'VERSION_CONFLICT'); const item = await seen(w.live, 's1'); assert.equal(item.title, 'Corrected title'); assert.ok(item.correctedAt);
    assert.equal((await call(`/comms/announcements/${w.live}`, { method: 'DELETE' })).status, 409); const next = await draft(); assert.equal((await call(`/comms/announcements/${next.data.id}`, { method: 'DELETE' })).status, 200);
  });
  test('AN4 a reader counts once, and only for what they can see', async () => {
    await Promise.all([1, 2, 3].map(() => post(`/announcements/${w.live}/read`, {}, 's1'))); await post(`/announcements/${w.live}/read`, {}, 's2');
    assert.equal((await call(`/comms/announcements/${w.live}`)).data.readers, 1); assert.ok((await seen(w.live, 's1')).readAt);
  });
  test('AN5, AN6 never to nobody; withdrawing takes it away and needs a reason', async () => {
    await query("UPDATE students SET status = 'withdrawn' WHERE id = :id", { id: w.students[0] }, QueryTypes.RAW); const { data } = await draft(); assert.equal((await post(`/comms/announcements/${data.id}/publish`)).code, 'NOBODY');
    await query("UPDATE students SET status = 'active' WHERE id = :id", { id: w.students[0] }, QueryTypes.RAW); assert.deepEqual((await post(`/comms/announcements/${w.live}/withdraw`)).paths, ['reason']);
    assert.equal((await post(`/comms/announcements/${w.live}/withdraw`, { reason: 'Wrong date' })).data.state, 'withdrawn'); assert.equal(await seen(w.live, 's1'), undefined);
    assert.equal((await call('/comms/announcements', { as: 'other' })).status, 403); assert.equal((await call('/announcements', { as: 'other' })).status, 200);
  });
});
