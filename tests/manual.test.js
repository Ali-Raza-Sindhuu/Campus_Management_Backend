import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { manual } from '../src/modules/manual/build.js';
import { MANUAL_PAGES } from '../src/modules/manual/pages.js';
import { systemMap } from '../src/modules/manual/system-map.js';

/** User Manual (docs/13 A-981 … A-983): the content is complete and every page has its own permission. */
const suffix = Date.now().toString(36).slice(-5);
const state = { users: [], roles: [], cookies: {} };
let server;
let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const get = (path, as) => fetch(`${base}/admin/manual/${path}`, { headers: as ? { Cookie: state.cookies[as] } : {} });

/** A user with a role that holds exactly the given permission codes. */
async function person(key, codes) {
  const username = `t_man_${key}_${suffix}`;
  const token = randomBytes(32).toString('base64url');
  const [userId] = await query("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Manual Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` }, QueryTypes.INSERT);
  state.users.push(userId);
  const code = `T_MAN_${key}_${suffix}`.toUpperCase();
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
  for (const page of MANUAL_PAGES) await person(page.slug, [page.permission]);
});

after(async () => {
  for (const sql of ["DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", 'DELETE FROM user_roles WHERE user_id IN (:users)', 'DELETE FROM users WHERE id IN (:users)', 'DELETE FROM role_permissions WHERE role_id IN (:roles)', 'DELETE FROM roles WHERE id IN (:roles)']) {
    await query(sql, state, QueryTypes.RAW);
  }
  server.close();
  await sequelize.close();
});

describe('User manual content', () => {
  test('every feature has a unique id, real text and its own flow and form', () => {
    assert.equal(new Set(manual.features.map((feature) => feature.id)).size, manual.features.length);
    for (const feature of manual.features) {
      assert.ok(feature.name && feature.group && feature.description && feature.note && feature.path.startsWith('/admin'), feature.id);
      assert.ok(feature.steps.length >= 3, `${feature.id}: at least 3 steps`);
      const flow = manual.flows[feature.id];
      assert.ok(flow, `${feature.id}: no flow`);
      assert.ok(flow.needs.length >= 1, `${feature.id}: needs`);
      assert.equal(flow.stages.length, 3, `${feature.id}: exactly 3 stages`);
      assert.equal(flow.arrows.length, 2, `${feature.id}: 2 arrow labels`);
      assert.ok(flow.returnLabel, `${feature.id}: return label`);
      const form = manual.forms[feature.id];
      assert.ok(form && form.sections.length, `${feature.id}: no form example`);
      assert.ok(form.sections.every((section) => section.fields.length), `${feature.id}: empty section`);
      assert.ok(form.data.rows.length && form.data.rows.every((row) => row.length === form.data.columns.length), `${feature.id}: sample data`);
    }
  });

  test('every form link resolves', () => {
    for (const [id, flow] of Object.entries(manual.flows)) {
      for (const item of [...flow.needs, ...flow.stages, ...flow.stages.flatMap((stage) => stage.links ?? [])]) assert.ok(Object.hasOwn(manual.forms, item.form), `${id} points at unknown form "${item.form}"`);
    }
  });

  test('all 13 modules are covered and the system map points at them', () => {
    assert.equal(manual.modules.filter((name) => name !== 'Overview').length, 13);
    for (const node of systemMap.nodes) assert.ok(manual.modules.includes(node.group), node.group);
    const ids = new Set(systemMap.nodes.map((node) => node.id));
    for (const edge of systemMap.edges) assert.ok(ids.has(edge.from) && ids.has(edge.to), `${edge.from} → ${edge.to}`);
  });

  const nav = new URL('../../Campus_Management_Frontend/src/portals/admin/nav.js', import.meta.url);
  test('every live admin page is documented', { skip: !existsSync(nav) && 'the frontend repository is not beside this one' }, () => {
    const live = readFileSync(nav, 'utf8').split('\n').filter((line) => line.includes("status: 'live'"))
      .map((line) => line.match(/'(\/admin[^']*)'/)?.[1]).filter((path) => path && !path.startsWith('/admin/manual'));
    assert.ok(live.length > 90, 'the nav was read');
    const documented = new Set(manual.features.map((feature) => feature.path));
    assert.deepEqual([...live, '/admin/profile'].filter((path) => !documented.has(path)), []);
  });
});

describe('User manual access', () => {
  test('401 without a session, 403 without the permission', async () => {
    for (const path of [...MANUAL_PAGES.map((page) => page.slug), 'modules-flows/forms/faculties']) {
      assert.equal((await get(path)).status, 401, path);
      assert.equal((await get(path, 'none')).status, 403, path);
    }
  });

  test('each permission opens its own page only, privately', async () => {
    for (const page of MANUAL_PAGES) {
      for (const target of MANUAL_PAGES) {
        const response = await get(target.slug, page.slug);
        assert.equal(response.status, page === target ? 200 : 403, `${page.slug} → ${target.slug}`);
        if (page === target) assert.equal(response.headers.get('cache-control'), 'private, no-store');
      }
      const form = await get('modules-flows/forms/faculties', page.slug);
      assert.equal(form.status, page.slug === 'modules-flows' ? 200 : 403, `${page.slug} → form`);
    }
  });

  test('every form example is served; an unknown id is 404', async () => {
    for (const id of Object.keys(manual.forms)) assert.equal((await get(`modules-flows/forms/${id}`, 'modules-flows')).status, 200, id);
    for (const id of ['not-a-form', '__proto__', 'constructor']) assert.equal((await get(`modules-flows/forms/${id}`, 'modules-flows')).status, 404, id);
  });
});
