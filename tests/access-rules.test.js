import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId, verifyPassword } from '../src/modules/identity/crypto.js';

/** Security module rules SE1–SE10 (docs/13 §14.0) through the API, with accounts and roles of its own. Everything is removed afterwards. */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const w = { users: {}, roles: {}, ids: [], roleIds: [] };
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];

async function session(userId) {
  const token = randomBytes(32).toString('base64url');
  const id = await insert("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :userId, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { userId, hash: createHash('sha256').update(token).digest('hex') });
  return { id, cookie: `cms_session=${token}` };
}
async function account(key, role) {
  const username = `t_sec_${key}_${suffix}`;
  const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, :name, '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local`, name: `Security Test ${key}` });
  if (role) await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role }, QueryTypes.INSERT);
  w.ids.push(id);
  const { id: sessionId, cookie } = await session(id);
  w.users[key] = { id, username, sessionId, cookie };
}
async function call(as, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}/admin${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: typeof as === 'string' ? w.users[as].cookie : as.cookie }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json = {}; try { json = JSON.parse(text); } catch { /* csv */ }
  return { status: response.status, code: json.code, data: json.data, meta: json.meta, text };
}
const post = (as, path, body = {}) => call(as, path, { method: 'POST', body });
const put = (as, path, body) => call(as, path, { method: 'PUT', body });
const roleId = async (code) => (await query('SELECT id FROM roles WHERE code = :code', { code }))[0].id;
const one = async (sql, replacements) => (await query(sql, replacements))[0];

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await account('root', 'SUPER_ADMIN');
  await account('it', 'IT_ADMIN');
  await account('auditor', 'AUDITOR');
  await account('clerk', null);
  for (const code of ['SUPER_ADMIN', 'IT_ADMIN', 'FINANCE_MANAGER', 'LIBRARIAN']) w.roles[code] = Number(await roleId(code));
});

after(async () => {
  const ids = w.ids.length ? w.ids : [0]; const roles = w.roleIds.length ? w.roleIds : [0];
  await query('DELETE FROM user_roles WHERE user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query('DELETE FROM role_permissions WHERE role_id IN (:roles)', { roles }, QueryTypes.DELETE);
  await query('DELETE FROM roles WHERE id IN (:roles) AND is_system = 0', { roles }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id IN (:ids)', { ids }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('Security module', { concurrency: false }, () => {
  test('SE1 a new account gets a one-time password that works, must be changed, and is not in the log', async () => {
    const body = { fullName: 'New Person', username: `T_sec_new_${suffix}`, email: `t_sec_new_${suffix}@test.local`, roles: [] };
    const made = await post('it', '/access/users', body);
    assert.equal(made.status, 201);
    w.ids.push(made.data.id); w.newId = made.data.id;
    const row = await one('SELECT password_hash, must_change_password FROM users WHERE id = :id', { id: made.data.id });
    assert.ok(await verifyPassword(made.data.temporaryPassword, row.password_hash));
    assert.equal(Number(row.must_change_password), 1);
    const log = await one("SELECT `after` FROM audit_logs WHERE entity_type = 'user' AND entity_id = :id AND action = 'create'", { id: String(made.data.id) });
    assert.ok(!JSON.stringify(log).includes(made.data.temporaryPassword));
    assert.equal((await post('it', '/access/users', body)).status, 422);
    assert.equal((await post('auditor', '/access/users', { ...body, username: 'x_other' })).status, 403);
  });

  test('SE2 nobody gives, or touches, more access than they hold', async () => {
    const give = (as, id, ...codes) => put(as, `/access/users/${id}/roles`, { roles: codes.map((code) => ({ roleId: w.roles[code] })) });
    assert.equal((await give('it', w.newId, 'SUPER_ADMIN')).code, 'ROLE_ABOVE_YOU');
    assert.equal((await give('it', w.newId, 'FINANCE_MANAGER')).code, 'ROLE_ABOVE_YOU');
    assert.equal((await give('it', w.newId, 'IT_ADMIN')).status, 200);
    assert.equal((await give('root', w.newId, 'FINANCE_MANAGER')).status, 200);
    // The account now holds more than the IT admin: no reset, no disabling, no email change (all would be a takeover).
    assert.equal((await post('it', `/access/users/${w.newId}/reset-password`)).status, 403);
    assert.equal((await post('it', `/access/users/${w.newId}/status`, { status: 'disabled', reason: 'Test' })).status, 403);
    assert.equal((await put('it', `/access/users/${w.users.root.id}`, { fullName: 'Taken Over', email: 'x@test.local', version: 1 })).status, 403);
  });

  test('SE3 no one changes their own roles or disables themselves', async () => {
    assert.equal((await put('it', `/access/users/${w.users.it.id}/roles`, { roles: [] })).code, 'OWN_ACCOUNT');
    assert.equal((await post('root', `/access/users/${w.users.root.id}/status`, { status: 'disabled', reason: 'Test' })).code, 'OWN_ACCOUNT');
    assert.equal((await post('root', `/access/users/${w.users.root.id}/reset-password`)).code, 'OWN_ACCOUNT');
  });

  test('SE4 a reset ends every session and replaces the password', async () => {
    const live = await session(w.users.clerk.id);
    const reset = await post('it', `/access/users/${w.users.clerk.id}/reset-password`);
    assert.equal(reset.status, 200);
    const row = await one('SELECT password_hash, must_change_password FROM users WHERE id = :id', { id: w.users.clerk.id });
    assert.ok(await verifyPassword(reset.data.temporaryPassword, row.password_hash));
    assert.equal(Number(row.must_change_password), 1);
    assert.equal((await call(live, '/access/users')).status, 401);
  });

  test('SE5 disabling needs a reason and ends the sessions; enabling restores sign-in', async () => {
    const live = await session(w.users.clerk.id);
    const status = (body) => post('it', `/access/users/${w.users.clerk.id}/status`, body);
    assert.equal((await status({ status: 'disabled' })).status, 422);
    assert.equal((await status({ status: 'disabled', reason: 'Left the university' })).status, 200);
    assert.equal((await call(live, '/access/users')).status, 401);
    assert.equal((await status({ status: 'disabled', reason: 'Again' })).status, 409);
    assert.equal((await post('it', `/access/users/${w.users.clerk.id}/reset-password`)).status, 409);
    assert.equal((await status({ status: 'active' })).status, 200);
  });

  test('SE6 a system role cannot be edited or deleted', async () => {
    const role = (await call('root', `/access/roles/${w.roles.LIBRARIAN}`)).data;
    assert.equal((await put('root', `/access/roles/${role.id}`, { name: 'X role', permissions: ['library.catalogue.view'], status: 'active', version: role.version })).code, 'SYSTEM_ROLE');
    assert.equal((await call('root', `/access/roles/${role.id}`, { method: 'DELETE' })).code, 'SYSTEM_ROLE');
  });

  test('SE7 custom roles: view is added, only held permissions, not one’s own role', async () => {
    const name = `Desk ${suffix}`;
    assert.equal((await post('it', '/access/roles', { name, permissions: ['finance.payments.create'] })).code, 'ROLE_ABOVE_YOU');
    assert.equal((await post('it', '/access/roles', { name, permissions: ['no.such.code'] })).status, 422);
    const made = await post('it', '/access/roles', { name, permissions: ['access.users.create'] });
    assert.equal(made.status, 201);
    w.roleIds.push(made.data.id); w.custom = made.data;
    assert.deepEqual(made.data.permissions.sort(), ['access.users.create', 'access.users.view']);
    assert.equal((await post('it', '/access/roles', { name, permissions: ['access.users.view'] })).status, 422);
    const save = (as, body) => put(as, `/access/roles/${made.data.id}`, { name, permissions: ['access.users.view'], status: 'active', version: made.data.version, ...body });
    assert.equal((await save('it', { permissions: ['access.users.view', 'finance.payments.view'] })).code, 'ROLE_ABOVE_YOU');
    await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:user, :role, 'global', 0)", { user: w.users.it.id, role: made.data.id }, QueryTypes.INSERT);
    assert.equal((await save('it', {})).code, 'OWN_ACCOUNT');
    assert.equal((await save('root', {})).status, 200);
    assert.equal((await save('root', {})).code, 'VERSION_CONFLICT');
  });

  test('SE8 a role in use cannot be deleted; an expired role gives nothing', async () => {
    assert.equal((await call('root', `/access/roles/${w.custom.id}`, { method: 'DELETE' })).code, 'IN_USE');
    await query('DELETE FROM user_roles WHERE user_id = :user AND role_id = :role', { user: w.users.it.id, role: w.custom.id }, QueryTypes.DELETE);
    assert.equal((await put('root', `/access/users/${w.users.clerk.id}/roles`, { roles: [{ roleId: Number(w.custom.id), validFrom: '2020-01-01', validTo: '2020-02-01' }] })).status, 200);
    await query('UPDATE users SET must_change_password = 0 WHERE id = :id', { id: w.users.clerk.id }, QueryTypes.UPDATE);
    assert.equal((await call(await session(w.users.clerk.id), '/access/users')).status, 403);
    await put('root', `/access/users/${w.users.clerk.id}/roles`, { roles: [] });
    assert.equal((await call('root', `/access/roles/${w.custom.id}`, { method: 'DELETE' })).status, 200);
  });

  test('SE9 idle sessions are not listed; own and stronger sessions cannot be ended', async () => {
    const idle = await session(w.users.clerk.id); const live = await session(w.users.clerk.id);
    await query('UPDATE auth_sessions SET last_seen_at = DATE_SUB(NOW(3), INTERVAL 31 MINUTE) WHERE id = :id', { id: idle.id }, QueryTypes.UPDATE);
    const ids = (await call('it', '/access/sessions?q=t_sec_')).data.sessions.map((row) => Number(row.id));
    assert.ok(ids.includes(Number(live.id)) && !ids.includes(Number(idle.id)));
    assert.equal((await call('it', `/security/sessions/${w.users.it.sessionId}`, { method: 'DELETE' })).code, 'OWN_ACCOUNT');
    assert.equal((await call('it', `/security/sessions/${w.users.root.sessionId}`, { method: 'DELETE' })).status, 403);
    assert.equal((await call('it', `/security/sessions/${live.id}`, { method: 'DELETE' })).status, 200);
  });

  test('SE10 the log filters, hides secrets, exports safely, and records the export', async () => {
    const id = await insert("INSERT INTO audit_logs (actor_user_id, actor_realm, action, entity_type, entity_id, `after`) VALUES (:actor, 'member', 'update', 'sec_test', '=1+1', :value)", { actor: w.users.it.id, value: JSON.stringify({ name: 'Visible', passwordHash: 'abc123', person: { cnic: '35202-1234567-1' } }) });
    const detail = await call('auditor', `/access/audit-log/${id}`);
    assert.equal(detail.data.after.name, 'Visible');
    assert.ok(!detail.text.includes('abc123') && !detail.text.includes('35202-1234567-1'));
    assert.equal((await call('auditor', '/access/audit-log?entityType=sec_test')).meta.total, 1);
    const csv = await call('auditor', '/access/audit-log/export?entityType=sec_test');
    assert.ok(csv.text.includes(`"'=1+1"`) && !csv.text.includes('abc123'));
    assert.ok(await one("SELECT id FROM audit_logs WHERE actor_user_id = :id AND action = 'export'", { id: w.users.auditor.id }));
    assert.equal((await call('clerk', '/access/audit-log')).status, 401);
  });
});
