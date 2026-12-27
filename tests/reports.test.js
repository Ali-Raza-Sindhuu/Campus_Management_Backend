import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { PERMISSIONS } from '../src/modules/identity/permissions.catalog.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { REPORTS } from '../src/modules/reports/catalogue.js';

/** Reports (docs/13 A-921, RP1–RP4). */
const suffix = Date.now().toString(36).slice(-5);
const state = { users: [], roles: [], cookies: {} };
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const call = async (path, as, body) => {
  const response = await fetch(`${base}/admin/reports${path}`, { method: body ? 'POST' : 'GET', headers: { Origin: 'http://localhost:5173', ...(body && { 'Content-Type': 'application/json' }), ...(as && { Cookie: state.cookies[as] }) }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

async function person(key, codes) {
  const username = `t_rep_${key}_${suffix}`; const token = randomBytes(32).toString('base64url'); const code = `T_REP_${key}_${suffix}`.toUpperCase();
  const [userId] = await query("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Report Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@example.test` }, QueryTypes.INSERT);
  state.users.push(userId);
  const [roleId] = await query("INSERT INTO roles (code, name, is_system, status) VALUES (:code, :code, 0, 'active')", { code }, QueryTypes.INSERT);
  state.roles.push(roleId);
  await query('INSERT INTO role_permissions (role_id, permission_id) SELECT :roleId, id FROM permissions WHERE code IN (:codes)', { roleId, codes: ['dashboard.overview.view', ...codes] }, QueryTypes.RAW);
  await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:userId, :roleId, 'global', 0)", { userId, roleId }, QueryTypes.RAW);
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :userId, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { userId, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.RAW);
  state.cookies[key] = `cms_session=${token}`;
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await person('none', []);
  await person('students', ['reports.catalogue.view', 'students.students.view']);
  await person('all', ['reports.catalogue.view', 'reports.catalogue.export', ...new Set(REPORTS.map((item) => item.permission))]);
});

after(async () => {
  for (const sql of ["DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", 'DELETE FROM user_roles WHERE user_id IN (:users)', 'DELETE FROM users WHERE id IN (:users)', 'DELETE FROM role_permissions WHERE role_id IN (:roles)', 'DELETE FROM roles WHERE id IN (:roles)']) await query(sql, state, QueryTypes.RAW);
  server.close();
  await sequelize.close();
});

describe('Reports', () => {
  test('every report uses a permission that exists', () => {
    const known = new Set(PERMISSIONS.map((item) => item.code ?? item));
    for (const item of REPORTS) assert.ok(known.has(item.permission), `${item.key}: ${item.permission}`);
    assert.equal(new Set(REPORTS.map((item) => item.key)).size, REPORTS.length);
  });

  test('RP1: only reports of permitted modules are listed and opened', async () => {
    assert.equal((await call('')).status, 401);
    assert.equal((await call('', 'none')).status, 403);
    const { body } = await call('', 'students');
    assert.deepEqual([...new Set(body.data.map((item) => item.module))], ['Students']);
    assert.equal((await call('/payroll', 'students')).status, 404);
    assert.equal((await call('/programme-strength', 'students')).status, 200);
  });

  test('every report runs, names its columns and adds up its totals', async () => {
    const { body: list } = await call('', 'all');
    assert.equal(list.data.length, REPORTS.length);
    for (const { key } of list.data) {
      const { status, body } = await call(`/${key}?from=2024-01-01&to=2026-12-31`, 'all');
      assert.equal(status, 200, `${key}: ${body.message}`);
      const { columns, rows, totals, chart } = body.data;
      const names = columns.map((column) => column.key);
      for (const row of rows.slice(0, 5)) assert.deepEqual(names.filter((name) => !(name in row)), [], key);
      for (const [name, total] of Object.entries(totals)) assert.ok(Math.abs(rows.reduce((sum, row) => sum + (row[name] ?? 0), 0) - total) < 0.02, `${key}.${name}`);
      if (chart) assert.ok(names.includes(chart.label) && names.includes(chart.value), `${key}: chart`);
    }
  });

  test('RP2: the figures agree with the tables', async () => {
    const [{ total }] = await query("SELECT COUNT(*) AS total FROM students WHERE status IN ('active', 'on_leave', 'suspended')");
    assert.equal((await call('/programme-strength', 'all')).body.data.totals.students, Number(total));
    const [{ received }] = await query("SELECT COALESCE(SUM(amount), 0) AS received FROM payments WHERE status = 'verified'");
    assert.equal((await call('/daily-collections?from=2000-01-01&to=2100-01-01', 'all')).body.data.totals.amount, Number(received));
  });

  test('RP3: wrong dates are refused', async () => {
    assert.equal((await call('/inquiries?from=2026-02-01&to=2026-01-01', 'all')).status, 422);
    assert.equal((await call('/inquiries?from=yesterday', 'all')).status, 422);
  });

  test('RP4: an export needs its own permission and is audited', async () => {
    assert.equal((await call('/programme-strength/export', 'students', {})).status, 403);
    const { status, body } = await call('/programme-strength/export', 'all', {});
    assert.equal(status, 200);
    assert.ok(body.data.rows.length && body.data.columns.length);
    const [entry] = await query("SELECT `after` FROM audit_logs WHERE actor_user_id IN (:users) AND entity_type = 'report' ORDER BY id DESC LIMIT 1", state);
    assert.match(typeof entry.after === 'string' ? entry.after : JSON.stringify(entry.after), /programme-strength/);
  });
});
