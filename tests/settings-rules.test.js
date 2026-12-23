import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';

/** Settings rules ST1–ST5 (docs/13 §14.1). The saved values are put back exactly afterwards. */
const suffix = Date.now().toString(36).slice(-5);
const s = { users: [] }; let server; let base; let keep;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, as = 'admin' } = {}) {
  const response = await fetch(`${base}/admin/settings${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: s[as] }, body: body && JSON.stringify(body) });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, paths: (json.errors ?? []).map((item) => [item.path].flat().join('.')) };
}
const put = (path, body, as) => call(path, { method: 'PUT', body, as });
const site = async () => (await (await fetch(`${base}/public/institution`)).json()).data;
async function person(key, role) {
  const username = `t_set_${key}_${suffix}`; const token = randomBytes(32).toString('base64url');
  const [id] = await query("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Settings Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` }, QueryTypes.INSERT);
  s.users.push(id);
  if (role) await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role }, QueryTypes.INSERT);
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  s[key] = `cms_session=${token}`;
}
before(async () => {
  await connectDatabase();
  server = app.listen(0); base = `http://127.0.0.1:${server.address().port}/api/v1`;
  keep = { settings: await query('SELECT id, value, version FROM settings'), profile: (await query('SELECT * FROM institution_profile ORDER BY id LIMIT 1'))[0] };
  await person('admin', 'SUPER_ADMIN'); await person('nobody', 'CONTENT_EDITOR');
});
after(async () => {
  for (const row of keep.settings) await query('UPDATE settings SET value = :value, version = :version WHERE id = :id', { ...row, value: typeof row.value === 'string' ? row.value : JSON.stringify(row.value) }, QueryTypes.UPDATE);
  await query('UPDATE institution_profile SET phone = :phone, social_links = :links, version = :version WHERE id = :id', { phone: keep.profile.phone, links: typeof keep.profile.social_links === 'string' ? keep.profile.social_links : JSON.stringify(keep.profile.social_links), version: keep.profile.version, id: keep.profile.id }, QueryTypes.UPDATE);
  for (const sql of ['DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', "DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", 'DELETE FROM user_roles WHERE user_id IN (:ids)', 'DELETE FROM users WHERE id IN (:ids)']) await query(sql, { ids: s.users }, QueryTypes.RAW);
  server.close(); await sequelize.close();
});

describe('Settings rules', () => {
  test('ST1 the profile is saved, shown on the website, and never over a newer copy', async () => {
    const { data } = await call('/institution'); const { id, createdAt, updatedAt, timezone, currency, logoUrl, ...profile } = data.profile;
    const clean = Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value ?? '']));
    const body = { ...clean, phone: '+92 42 000 1111', socialLinks: { facebook: 'https://facebook.com/test', instagram: '', linkedin: '', youtube: '', x: '' } };
    const saved = await put('/institution', body);
    assert.equal(saved.status, 200); assert.equal(saved.data.profile.version, profile.version + 1);
    const shown = await site();
    assert.equal(shown.phone, '+92 42 000 1111'); assert.deepEqual(shown.socialLinks, { facebook: 'https://facebook.com/test' }); assert.equal(shown.version, undefined);
    assert.equal((await put('/institution', body)).code, 'VERSION_CONFLICT');
    const bad = await put('/institution', { ...body, version: profile.version + 1, name: '', email: 'x', socialLinks: { ...body.socialLinks, x: 'javascript:alert(1)' } });
    assert.equal(bad.status, 422); assert.deepEqual(bad.paths.sort(), ['email', 'name', 'socialLinks.x']);
  });
  test('ST1 website facts have their own version', async () => {
    const { data } = await call('/institution');
    const saved = await put('/facts/stats', { version: data.versions.stats, value: { students: 100, alumni: 5, faculty: 7, internationalPartners: 2 } });
    assert.equal(saved.data.facts.stats.students, 100); assert.equal((await site()).stats.students, 100);
    assert.equal((await put('/facts/stats', { version: data.versions.stats, value: { students: 1, alumni: 1, faculty: 1, internationalPartners: 1 } })).code, 'VERSION_CONFLICT');
    assert.equal((await put('/facts/highlights', { version: data.versions.highlights, value: [] })).status, 422);
  });
  test('ST2, ST3 academic rules refuse limits that contradict each other and keep the reason', async () => {
    const { data } = await call('/academic-rules'); const { minCreditsWarning, repeatPolicy, ...value } = data.value; const body = { version: data.version, reason: 'Academic Council, test', ...value };
    assert.equal((await put('/academic-rules', body)).code, 'INVALID_STATE');
    assert.deepEqual((await put('/academic-rules', { ...body, reason: '' })).paths, ['reason']);
    assert.deepEqual((await put('/academic-rules', { ...body, creditLoad: { ...value.creditLoad, normalMax: 25 } })).paths, ['creditLoad.overloadMax']);
    assert.deepEqual((await put('/academic-rules', { ...body, attendanceMinPercent: 5, attendanceCondonePercent: 5 })).paths, ['attendanceCondonePercent']);
    const saved = await put('/academic-rules', { ...body, withdrawWeeks: value.withdrawWeeks + 1, creditLoad: { ...value.creditLoad, min: 10 } });
    assert.equal(saved.status, 200); assert.equal(saved.data.value.minCreditsWarning, 10); assert.equal(saved.data.value.repeatPolicy, repeatPolicy);
    assert.equal(saved.data.history[0].reason, 'Academic Council, test'); assert.equal(saved.data.history[0].before.withdrawWeeks, value.withdrawWeeks); assert.equal(saved.data.history[0].after.withdrawWeeks, value.withdrawWeeks + 1);
  });
  test('ST4 numbers show the last one given', async () => {
    const { data } = await call('/numbers'); const invoice = data.find((row) => row.name === 'Fee invoice');
    const [last] = await query('SELECT invoice_no AS no FROM invoices ORDER BY id DESC LIMIT 1');
    assert.equal(invoice.last, last?.no ?? null);
  });
  test('ST5 document texts reach the printed documents; ST1 permissions hold', async () => {
    const { data } = await call('/documents');
    assert.equal((await put('/documents', { version: data.version, ...data.value, examSigner: 'Head of Exams' })).data.value.examSigner, 'Head of Exams');
    assert.equal((await site()).documents.examSigner, 'Head of Exams');
    for (const path of ['/institution', '/numbers', '/documents', '/academic-rules']) assert.equal((await call(path, { as: 'nobody' })).status, 403, path);
    assert.equal((await put('/academic-rules', {}, 'nobody')).status, 403);
  });
});
