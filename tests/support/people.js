import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../../src/app.js';
import { connectDatabase, sequelize } from '../../src/db/connection.js';
import { publicId } from '../../src/modules/identity/crypto.js';

/** Shared by the rule tests: an API server, throw-away staff or portal users with a session, and their removal afterwards. */
export const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
export const insert = async (sql, values) => (await query(sql, values, QueryTypes.INSERT))[0];
export const run = (sql, values) => query(sql, values, QueryTypes.RAW);

export async function startApi(tag) {
  const suffix = `${tag}${Date.now().toString(36).slice(-5)}`.toUpperCase(); const people = {};
  await connectDatabase();
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  /** `as` is a user key, or null for a visitor without an account. */
  async function call(path, { method = 'GET', body, as = 'admin' } = {}) {
    const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(as ? { Cookie: people[as].cookie } : {}) }, body: body && JSON.stringify(body) }); const json = await response.json();
    return { status: response.status, code: json.code, message: json.message, data: json.data, paths: (json.errors ?? []).map((item) => [item.path].flat().join('.')) };
  }
  async function person(key, portal, role = null) {
    const username = `t_${key}_${suffix}`.toLowerCase(); const token = randomBytes(32).toString('base64url');
    const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, :name, '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local`, name: `Test ${key} ${suffix}` });
    if (role) await insert("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role });
    await insert("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, portal, hash: createHash('sha256').update(token).digest('hex') });
    people[key] = { id, cookie: `cms_session=${token}` };
    return id;
  }
  /** Runs the clean-up statements in order, then removes the people. Every statement may use :users and the given values. */
  async function stop(statements = [], values = {}) {
    const users = Object.values(people).map((row) => row.id);
    try {
      for (const sql of [...statements, 'DELETE FROM audit_logs WHERE actor_user_id IN (:users)', "DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", 'DELETE FROM user_roles WHERE user_id IN (:users)', 'DELETE FROM users WHERE id IN (:users)']) await run(sql, { users, ...values });
    } finally { server.close(); await sequelize.close(); } // an open server would keep the test run waiting for ever
  }
  const good = async (path, options, status = 200) => { const result = await call(path, options); assert.equal(result.status, status, `${path}: ${result.message} ${result.paths}`); return result.data; };
  return { suffix, people, call, good, person, stop };
}
