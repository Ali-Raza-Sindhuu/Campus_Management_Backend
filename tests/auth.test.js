import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';
import { matches } from '../src/modules/identity/permissions.catalog.js';
import { SYSTEM_ROLES } from '../src/modules/identity/roles.catalog.js';

/** Integration tests for /api/v1/auth and the admin guard chain, using throw-away users (the seeded Super Admin is never touched). */
const suffix = Date.now().toString(36);
const PASSWORD = 'Registrar-Test-2026';
const users = {
  registrar: { username: `t_registrar_${suffix}`, role: 'REGISTRAR', mustChange: 0 },
  noRole: { username: `t_norole_${suffix}`, role: null, mustChange: 0 },
  fresh: { username: `t_fresh_${suffix}`, role: 'REGISTRAR', mustChange: 1 },
  locked: { username: `t_locked_${suffix}`, role: 'REGISTRAR', mustChange: 0 },
};
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });

before(async () => {
  await connectDatabase();
  const hash = await hashPassword(PASSWORD);
  for (const user of Object.values(users)) {
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
      VALUES (:publicId, :username, :email, 'Test User', :hash, :mustChange, 'active')`,
    { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash, mustChange: user.mustChange }, QueryTypes.INSERT);
    user.id = id;
    if (user.role) await query(`INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role`, { id, role: user.role }, QueryTypes.INSERT);
  }
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});

after(async () => {
  const ids = Object.values(users).map((user) => user.id);
  const names = Object.values(users).map((user) => user.username.toLowerCase());
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier IN (:names)', { names }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id IN (:ids)', { ids }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

async function call(path, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

const login = (username, password = PASSWORD) => call('/auth/login', { method: 'POST', body: { identifier: username, password, portal: 'admin' } });

describe('permission catalogue', () => {
  test('wildcard patterns', () => {
    assert.ok(matches('*', 'finance.payments.view'));
    assert.ok(matches('finance.*', 'finance.payments.approve'));
    assert.ok(matches('*.view', 'campus.rooms.view'));
    assert.ok(matches('finance.payments.create|view', 'finance.payments.view'));
    assert.ok(!matches('finance.payments.create|view', 'finance.payments.approve'));
  });

  test('roles respect exceptions and auditors are read-only', () => {
    const officer = SYSTEM_ROLES.find((role) => role.code === 'ADMISSIONS_OFFICER');
    assert.ok(officer.permissions.includes('admissions.applications.update'));
    assert.ok(!officer.permissions.includes('admissions.offers.issue'));
    const auditor = SYSTEM_ROLES.find((role) => role.code === 'AUDITOR');
    assert.ok(auditor.permissions.every((code) => code.endsWith('.view') || code.endsWith('.export')));
  });
});

describe('auth and admin guards', () => {
  test('admin API needs a session', async () => {
    assert.equal((await call('/admin/academic/overview')).status, 401);
    const { status, body } = await call('/admin/dashboard');
    assert.equal(status, 401);
    assert.equal(body.code, 'AUTHENTICATION_REQUIRED');
  });

  test('wrong password and unknown user give the same answer', async () => {
    const wrong = await login(users.registrar.username, 'Wrong-password-1');
    const unknown = await login(`nobody_${suffix}`);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.message, unknown.body.message);
  });

  test('users without admin entitlement are refused', async () => {
    const { status, body } = await login(users.noRole.username);
    assert.equal(status, 403);
    assert.equal(body.code, 'PORTAL_NOT_ALLOWED');
  });

  test('registrar signs in, sees only permitted widgets, then signs out', async () => {
    const signedIn = await login(users.registrar.username.toUpperCase());
    assert.equal(signedIn.status, 200);
    assert.match(signedIn.cookie, /^cms_session=/);
    assert.equal(signedIn.body.data.isSuperAdmin, false);
    assert.ok(signedIn.body.data.permissions.includes('students.students.view'));

    const dashboard = await call('/admin/dashboard', { cookie: signedIn.cookie });
    assert.equal(dashboard.status, 200);
    assert.ok('academics' in dashboard.body.data.widgets);
    assert.ok(!('campus' in dashboard.body.data.widgets), 'registrar must not see campus widgets');

    const overview = await call('/admin/academic/overview', { cookie: signedIn.cookie });
    assert.equal(overview.status, 200);
    assert.ok(overview.body.data.totals.programs > 0);
    assert.ok(Array.isArray(overview.body.data.faculties) && overview.body.data.faculties.length > 0);
    assert.ok(Array.isArray(overview.body.data.programsWithoutCurriculum));

    assert.equal((await call('/auth/logout', { method: 'POST', cookie: signedIn.cookie })).status, 200);
    assert.equal((await call('/auth/me', { cookie: signedIn.cookie })).status, 401);
  });

  test('first sign-in forces a password change before admin access', async () => {
    const { cookie } = await login(users.fresh.username);
    const blocked = await call('/admin/dashboard', { cookie });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');

    const weak = await call('/auth/change-password', { method: 'POST', cookie, body: { currentPassword: PASSWORD, newPassword: 'short' } });
    assert.equal(weak.status, 422);
    assert.equal(weak.body.errors[0].path, 'newPassword');

    const changed = await call('/auth/change-password', { method: 'POST', cookie, body: { currentPassword: PASSWORD, newPassword: 'Brand-New-Pass-42' } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.user.mustChangePassword, false);
    assert.equal((await call('/admin/dashboard', { cookie })).status, 200);
  });

  test('five failed attempts lock the account', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) await login(users.locked.username, 'Wrong-password-1');
    const { status, body } = await login(users.locked.username);
    assert.equal(status, 423);
    assert.equal(body.code, 'ACCOUNT_LOCKED');
  });
});
