import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Academic structure rules R1–R10 (docs/13 §4.0): status flows down the tree, programmes fit their degree level,
 * programme lifecycle, PLO edits keep CLO mappings, and the hierarchy endpoint. Throw-away records, hard-deleted after.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const PASSWORD = 'Structure-Rules-2026';
const F = `RF${suffix}`;
const D = `RD${suffix}`;
const P = `RP${suffix}`;
const COURSE = `RC-${suffix}`;
const user = { username: `t_rules_${suffix.toLowerCase()}` };
let cookie;
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });

async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
    VALUES (:publicId, :username, :email, 'Rules Tester', :hash, 0, 'active')`,
  { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
  user.id = id;
  await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ACADEMIC_COORDINATOR'", { id }, QueryTypes.INSERT);
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }),
  });
  cookie = response.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  await query('DELETE m FROM clo_plo_mappings m JOIN course_learning_outcomes c ON c.id = m.clo_id JOIN courses co ON co.id = c.course_id WHERE co.code = :code', { code: COURSE }, QueryTypes.DELETE);
  await query('DELETE FROM courses WHERE code = :code', { code: COURSE }, QueryTypes.DELETE);
  await query('DELETE FROM program_learning_outcomes WHERE program_id IN (SELECT id FROM programs WHERE code LIKE :code)', { code: `${P}%` }, QueryTypes.DELETE);
  await query('DELETE FROM programs WHERE code LIKE :code', { code: `${P}%` }, QueryTypes.DELETE);
  await query('DELETE FROM departments WHERE code LIKE :code', { code: `${D}%` }, QueryTypes.DELETE);
  await query('DELETE FROM faculties WHERE code LIKE :code', { code: `${F}%` }, QueryTypes.DELETE);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :id", { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier = :name', { name: user.username }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id = :id', { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id = :id', { id: user.id }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('academic structure rules', () => {
  let faculty;
  let department;
  let program;
  let bs;
  const programBody = () => ({
    code: P, name: 'BS Rules Engineering', shortName: 'RE', departmentId: department.id, degreeLevelId: bs.id,
    durationYears: 4, totalSemesters: 8, totalCreditHours: 130,
  });

  test('setup: faculty, department, BS level', async () => {
    faculty = (await call('/admin/academic/faculties', { method: 'POST', body: { code: F, name: 'Faculty of Rules', deanName: 'Dr. Rule' } })).body.data;
    department = (await call('/admin/academic/departments', { method: 'POST', body: { code: D, name: 'Department of Rules', facultyId: faculty.id } })).body.data;
    bs = (await call('/admin/academic/degree-levels')).body.data.find((level) => level.code === 'BS');
    assert.ok(faculty.id && department.id && bs.id);
  });

  test('R2/R8: no department under an inactive faculty; faculty cannot go inactive over active departments', async () => {
    const blocked = await call(`/admin/academic/faculties/${faculty.id}/deactivate`, { method: 'POST' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'INVALID_STATE');
    assert.match(blocked.body.message, new RegExp(D));

    assert.equal((await call(`/admin/academic/departments/${department.id}/deactivate`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/academic/faculties/${faculty.id}/deactivate`, { method: 'POST' })).status, 200);

    const child = await call('/admin/academic/departments', { method: 'POST', body: { code: `${D}X`, name: 'Orphan', facultyId: faculty.id } });
    assert.equal(child.status, 422);
    assert.equal(child.body.errors[0].path, 'facultyId');

    const reactivate = await call(`/admin/academic/departments/${department.id}/activate`, { method: 'POST' });
    assert.equal(reactivate.status, 409);
    assert.match(reactivate.body.message, /faculty/i);

    assert.equal((await call(`/admin/academic/faculties/${faculty.id}/activate`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/academic/departments/${department.id}/activate`, { method: 'POST' })).status, 200);
  });

  test('R4–R6: programme must fit its degree level and a teachable load', async () => {
    const short = await call('/admin/academic/programs', { method: 'POST', body: { ...programBody(), durationYears: 2, totalSemesters: 4 } });
    assert.equal(short.status, 422);
    assert.equal(short.body.errors[0].path, 'durationYears');

    const thin = await call('/admin/academic/programs', { method: 'POST', body: { ...programBody(), totalCreditHours: 100 } });
    assert.equal(thin.status, 422);
    assert.equal(thin.body.errors[0].path, 'totalCreditHours');

    const crammed = await call('/admin/academic/programs', { method: 'POST', body: { ...programBody(), totalSemesters: 5 } });
    assert.equal(crammed.status, 422);
    assert.match(crammed.body.errors[0].message, /per semester/);

    const twice = await call('/admin/academic/programs', { method: 'POST', body: { ...programBody(), plos: [{ code: 'PLO1', statement: 'Apply computing knowledge.' }, { code: 'plo1', statement: 'Design solutions to problems.' }] } });
    assert.equal(twice.status, 422);
    assert.equal(twice.body.errors[0].path, 'plos.1.code');
  });

  test('R7: every programme starts as a draft and needs a PLO to go live', async () => {
    const created = await call('/admin/academic/programs', { method: 'POST', body: { ...programBody(), status: 'active' } });
    assert.equal(created.status, 201);
    program = created.body.data;
    assert.equal(program.status, 'draft');

    const notReady = await call(`/admin/academic/programs/${program.id}/activate`, { method: 'POST' });
    assert.equal(notReady.status, 409);
    assert.match(notReady.body.message, /PLO/);

    const detail = await call(`/admin/academic/programs/${program.id}`);
    assert.deepEqual(detail.body.data.readiness.map((item) => item.done), [true, true, false]);
    assert.deepEqual(detail.body.data.nextStatuses, ['active']);

    const withPlos = await call(`/admin/academic/programs/${program.id}`, {
      method: 'PATCH',
      body: { version: program.version, plos: [{ code: 'PLO1', statement: 'Apply engineering knowledge.' }, { code: 'PLO2', statement: 'Communicate effectively.' }] },
    });
    assert.equal(withPlos.status, 200);
    program = withPlos.body.data;

    const live = await call(`/admin/academic/programs/${program.id}/activate`, { method: 'POST' });
    assert.equal(live.status, 200);
    assert.equal(live.body.data.status, 'active');

    const patchStatus = await call(`/admin/academic/programs/${program.id}`, { method: 'PATCH', body: { version: live.body.data.version, status: 'draft', name: 'BS Rules Engineering (2026)' } });
    assert.equal(patchStatus.status, 200);
    assert.equal(patchStatus.body.data.status, 'active', 'status is ignored by PATCH');
    program = patchStatus.body.data;
  });

  test('R8: department with an active programme cannot go inactive; programme cannot move to an inactive department', async () => {
    const blocked = await call(`/admin/academic/departments/${department.id}/deactivate`, { method: 'POST' });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, new RegExp(P));

    const other = (await call('/admin/academic/departments', { method: 'POST', body: { code: `${D}2`, name: 'Department of Spare Rules', facultyId: faculty.id } })).body.data;
    await call(`/admin/academic/departments/${other.id}/deactivate`, { method: 'POST' });
    const move = await call(`/admin/academic/programs/${program.id}`, { method: 'PATCH', body: { version: program.version, departmentId: other.id } });
    assert.equal(move.status, 422);
    assert.equal(move.body.errors[0].path, 'departmentId');
  });

  test('R9: editing PLOs keeps the CLO mappings; removing a mapped PLO is refused', async () => {
    const [courseId] = await query("INSERT INTO courses (code, title, department_id, credit_hours_theory) VALUES (:code, 'Rules 101', :departmentId, 3)", { code: COURSE, departmentId: department.id }, QueryTypes.INSERT);
    const [cloId] = await query("INSERT INTO course_learning_outcomes (course_id, code, statement) VALUES (:courseId, 'CLO1', 'Explain rules.')", { courseId }, QueryTypes.INSERT);
    const plo1 = program.plos.find((plo) => plo.code === 'PLO1');
    await query('INSERT INTO clo_plo_mappings (clo_id, plo_id) VALUES (:cloId, :ploId)', { cloId, ploId: plo1.id }, QueryTypes.INSERT);

    const reworded = await call(`/admin/academic/programs/${program.id}`, {
      method: 'PATCH',
      body: { version: program.version, plos: program.plos.map((plo) => ({ ...plo, statement: `${plo.statement} (revised)` })).reverse() },
    });
    assert.equal(reworded.status, 200);
    const [{ total }] = await query('SELECT COUNT(*) AS total FROM clo_plo_mappings WHERE plo_id = :ploId', { ploId: plo1.id });
    assert.equal(Number(total), 1, 'mapping survives a reword and reorder');
    assert.equal(reworded.body.data.plos.find((plo) => plo.id === plo1.id).code, 'PLO1');

    const dropMapped = await call(`/admin/academic/programs/${program.id}`, {
      method: 'PATCH', body: { version: reworded.body.data.version, plos: reworded.body.data.plos.filter((plo) => plo.id !== plo1.id) },
    });
    assert.equal(dropMapped.status, 409);
    assert.equal(dropMapped.body.code, 'IN_USE');
  });

  test('R7: lifecycle — suspend, re-activate, discontinue is final', async () => {
    assert.equal((await call(`/admin/academic/programs/${program.id}/suspend`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/academic/programs/${program.id}/activate`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/academic/programs/${program.id}/discontinue`, { method: 'POST' })).status, 200);
    const back = await call(`/admin/academic/programs/${program.id}/activate`, { method: 'POST' });
    assert.equal(back.status, 409);
    assert.match(back.body.message, /discontinued/);
    const remove = await call(`/admin/academic/programs/${program.id}`, { method: 'DELETE' });
    assert.equal(remove.status, 409, 'only drafts can be deleted');
  });

  test('hierarchy: one tree with totals and data-quality issues', async () => {
    const tree = await call('/admin/academic/structure');
    assert.equal(tree.status, 200);
    const node = tree.body.data.faculties.find((row) => row.code === F);
    assert.ok(node);
    const own = node.departments.find((row) => row.code === D);
    assert.deepEqual(own.programs.map((row) => row.code), [P]);
    assert.ok(tree.body.data.totals.faculties >= 6);
    assert.ok(tree.body.data.issues.some((issue) => issue.code === D && /head of department/.test(issue.message)));
  });
});
