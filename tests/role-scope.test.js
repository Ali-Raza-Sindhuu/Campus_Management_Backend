import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { SCOPED_CODES, SHARED_CODES } from '../src/modules/identity/permissions.catalog.js';
import { up as migration } from '../src/db/migrations/0056-role-scope.js';

/** Role scope RS1–RS10 (docs/13 §14.0) through the API: two test departments in two test faculties, each with a HOD, a student and a submitted result. */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const w = { users: {}, ids: {}, A: {}, B: {} };
const made = [];
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const one = async (sql, replacements) => (await query(sql, replacements))[0];
const add = async (table, row) => {
  const keys = Object.keys(row);
  const [id] = await query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`, row, QueryTypes.INSERT);
  made.unshift([table, id]);
  return id;
};
const roleId = async (code) => Number((await one('SELECT id FROM roles WHERE code = :code', { code })).id);

async function account(key, role, scopeType = 'global', scopeId = 0) {
  const username = `t_rs_${key}_${suffix}`.toLowerCase();
  const id = await add('users', { public_id: publicId(), username, email: `${username}@test.local`, full_name: `Scope Test ${key}`, password_hash: '!test', must_change_password: 0, status: 'active' });
  if (role) await query('INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:id, :role, :scopeType, :scopeId)', { id, role: await roleId(role), scopeType, scopeId }, QueryTypes.INSERT);
  const token = randomBytes(32).toString('base64url');
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  w.users[key] = { id: Number(id), cookie: `cms_session=${token}` };
  return id;
}
async function call(as, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: w.users[as].cookie }, body: body ? JSON.stringify(body) : undefined });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, message: json.message };
}
const get = (as, path) => call(as, `/admin${path}`);
const post = (as, path, body = {}) => call(as, `/admin${path}`, { method: 'POST', body });
const setRoles = (id, roles, as = 'root') => call(as, `/admin/access/users/${id}/roles`, { method: 'PUT', body: { roles } });
const setResult = (side, status, by) => query('UPDATE section_results SET status = :status, submitted_by = :by, version = version + 1 WHERE class_section_id = :id', { status, by, id: w[side].section }, QueryTypes.UPDATE);

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await account('root', 'SUPER_ADMIN'); await account('ctrl', 'EXAM_CONTROLLER'); await account('hr', 'HR_MANAGER'); await account('person', null); await account('sender', null);
  const level = await one('SELECT degree_level_id AS id FROM programs LIMIT 1');
  const designation = await one('SELECT id FROM designations LIMIT 1');
  const leaveType = await one('SELECT id FROM leave_types LIMIT 1');
  const year = await one('SELECT id FROM academic_years ORDER BY id LIMIT 1');
  w.term = await add('terms', { academic_year_id: year.id, code: `RS${suffix}`, name: 'Scope test term', term_type: 'fall', starts_on: '2095-01-10', ends_on: '2095-05-10', classes_start_on: '2095-01-10', status: 'exams' });
  for (const side of ['A', 'B']) {
    const s = w[side];
    s.faculty = await add('faculties', { code: `RF${side}${suffix}`, name: `Scope faculty ${side}` });
    s.department = Number(await add('departments', { faculty_id: s.faculty, code: `RD${side}${suffix}`, name: `Scope department ${side}` }));
    s.program = await add('programs', { department_id: s.department, degree_level_id: level.id, code: `RP${side}${suffix}`, name: `Scope programme ${side}`, short_name: `RP${side}`, total_semesters: 8, total_credit_hours: 130, status: 'active' });
    s.curriculum = await add('curricula', { program_id: s.program, code: `RC${side}${suffix}`, name: `Scope scheme ${side}`, effective_from_batch_year: 2095, total_credit_hours: 130, status: 'submitted' });
    s.batch = await add('batches', { program_id: s.program, curriculum_id: s.curriculum, intake_term_id: w.term, code: `RB${side}${suffix}`, name: `Scope batch ${side}`, status: 'active' });
    s.course = await add('courses', { code: `R${side}${suffix}`, title: `Scope course ${side}`, department_id: s.department, credit_hours_theory: 3, credit_hours_lab: 0, course_type: 'core', status: 'active' });
    const studentUser = await account(`student${side}`, null);
    s.student = await add('students', { public_id: publicId(), user_id: studentUser, registration_no: `RS-${suffix}-${side}`, admission_source: 'import', program_id: s.program, batch_id: s.batch, admission_term_id: w.term, full_name: `Scope Student ${side}`, status: 'active' });
    const hod = await account(`hod${side}`, 'HOD', 'department', s.department);
    const teacher = await account(`teacher${side}`, null);
    const employee = (user, name, no) => add('employees', { public_id: publicId(), employee_no: `RS-${suffix}-${side}${no}`, user_id: user, full_name: name, department_id: s.department, designation_id: designation.id, employment_type: 'permanent', is_faculty: 1, joining_date: '2020-01-01', status: 'active' });
    s.hodEmployee = await employee(hod, `Scope Head ${side}`, 1);
    s.teacherEmployee = await employee(teacher, `Scope Teacher ${side}`, 2);
    // The offering is for the batch of the other department: the course decides who approves (RS6).
    s.offering = await add('course_offerings', { term_id: w.term, course_id: s.course, department_id: s.department, status: 'open' });
    s.section = await add('class_sections', { course_offering_id: s.offering, code: 'A', max_seats: 40, enrolled_count: 0, instructor_employee_id: s.teacherEmployee, status: 'active' });
    await add('section_results', { class_section_id: s.section, status: 'submitted', submitted_by: teacher, approvals: '{}' });
    const enrollment = await add('student_enrollments', { student_id: s.student, class_section_id: s.section, term_id: w.term, status: 'completed' });
    s.result = await add('student_course_results', { student_enrollment_id: enrollment, total_percent: 60, letter_grade: 'C', grade_point: 2, quality_points: 6, credit_hours: 3, is_passed: 1, result_status: 'published' });
    s.change = await add('grade_change_requests', { student_course_result_id: s.result, old_grade: 'C', new_grade: 'B', reason: 'Scope test totalling', requested_by: w.users.ctrl.id, status: 'pending', approvals: '{}' });
    const leave = (id) => add('leave_requests', { employee_id: id, leave_type_id: leaveType.id, from_date: '2095-02-01', to_date: '2095-02-02', days: 2, reason: 'Scope test', status: 'submitted' });
    s.leave = await leave(s.teacherEmployee); s.ownLeave = await leave(s.hodEmployee);
  }
  await query('UPDATE departments SET hod_employee_id = :e WHERE id = :d', { e: w.A.hodEmployee, d: w.A.department }, QueryTypes.UPDATE);
  await account('dean', 'DEAN', 'faculty', w.A.faculty);
  await account('bare', 'HOD');
});

after(async () => {
  try {
    await query('UPDATE departments SET hod_employee_id = NULL WHERE id IN (:ids)', { ids: [w.A.department, w.B.department] }, QueryTypes.UPDATE);
    const users = Object.values(w.users).map((user) => user.id);
    await query('DELETE FROM user_roles WHERE user_id IN (:users)', { users }, QueryTypes.DELETE);
    await query('DELETE FROM audit_logs WHERE actor_user_id IN (:users)', { users }, QueryTypes.DELETE);
    await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", { users }, QueryTypes.DELETE);
    await query('DELETE FROM leave_balances WHERE employee_id IN (:ids)', { ids: [w.A.hodEmployee, w.A.teacherEmployee, w.B.hodEmployee, w.B.teacherEmployee] }, QueryTypes.DELETE);
    for (const [table, id] of made) await query(`DELETE FROM ${table} WHERE id = :id`, { id }, QueryTypes.DELETE);
  } finally { server.close(); await sequelize.close(); }
});

describe('role scope RS1–RS10', () => {
  test('RS1 a HOD role without a department opens nothing', async () => {
    assert.equal((await get('bare', '/students')).status, 403);
    assert.equal((await get('bare', '/academic/courses')).status, 403);
  });

  test('RS4 a scoped role is refused on every admin GET that does not declare its scope', async () => {
    for (const path of ['/finance/invoices', '/hr/employees', '/hr/payroll-runs', '/access/users', '/access/audit-log', '/exams/transcripts', '/students/holds', '/registration/windows', '/library/items', `/exams/sessions?termId=${w.term}`]) {
      for (const as of ['hodA', 'dean']) assert.ok([403, 404].includes((await get(as, path)).status), `${as} ${path}`);
    }
    const me = await call('dean', '/auth/me');
    assert.ok(me.data.permissions.every((code) => SHARED_CODES.has(code) || SCOPED_CODES.has(code)), 'RS10: nothing of finance, payroll or access');
    assert.deepEqual(me.data.scopes['students.students.view'], [w.A.department]);
  });

  test('RS5 lists show the own department only; the catalogue stays open', async () => {
    const seen = async (as, path, key) => (await get(as, path)).data.map((row) => String(row[key]));
    for (const as of ['hodA', 'dean']) {
      assert.deepEqual(await seen(as, '/students?pageSize=200', 'registrationNo'), [`RS-${suffix}-A`]);
      assert.deepEqual(await seen(as, '/academic/batches?pageSize=100', 'code'), [`RBA${suffix}`]);
      assert.deepEqual(await seen(as, '/lookups/batches', 'code'), [`RBA${suffix}`]);
      assert.deepEqual(await seen(as, `/academic/class-sections?termId=${w.term}`, 'courseCode'), [`RA${suffix}`]);
      assert.deepEqual(await seen(as, `/academic/course-offerings?termId=${w.term}`, 'courseCode'), [`RA${suffix}`]);
      assert.deepEqual(await seen(as, `/exams/section-results?termId=${w.term}`, 'courseCode'), [`RA${suffix}`]);
      assert.deepEqual(await seen(as, '/exams/grade-changes', 'courseCode'), [`RA${suffix}`]);
      assert.equal((await get(as, '/hr/leave-requests')).data.length, 2);
      assert.equal((await get(as, '/hr/leave-balances?year=2095')).data.employees.length, 2);
      assert.equal((await get(as, `/academic/workload?termId=${w.term}`)).data.instructors.length, 1);
      assert.equal(Number((await get(as, '/students/summary')).data.total), 1);
      assert.deepEqual((await get(as, '/students/lookups')).data.batches.map((row) => row.code), [`RBA${suffix}`]);
      assert.equal((await get(as, '/academic/faculties')).status, 200);
    }
    assert.equal((await get('root', `/exams/section-results?termId=${w.term}`)).data.length, 2, 'a university-wide role sees both');
  });

  test('RS7 a record of another department answers 404, for reading and for changing', async () => {
    const paths = (s) => [`/students/${s.student}`, `/academic/batches/${s.batch}`, `/academic/class-sections/${s.section}`, `/exams/section-results/${s.section}`, `/hr/leave-requests/${s.leave}/review`];
    for (const path of paths(w.A)) assert.equal((await get('hodA', path)).status, 200, path);
    for (const path of [...paths(w.B), `/students/${w.B.student}/photo`]) assert.equal((await get('hodA', path)).status, 404, path);
    assert.equal((await post('hodA', `/exams/section-results/${w.B.section}/approve`)).status, 404);
    assert.equal((await post('hodA', `/exams/section-results/${w.B.section}/return`, { note: 'Not my department' })).status, 404);
    assert.equal((await post('hodA', `/exams/grade-changes/${w.B.change}/review`, { decision: 'approve', version: 1 })).status, 404);
    assert.equal((await post('hodA', `/hr/leave-requests/${w.B.leave}/reject`, { note: 'Not my department' })).status, 404);
    assert.equal((await post('hodA', `/academic/class-sections/${w.B.section}/cancel`)).status, 404);
    assert.equal((await post('dean', `/academic/curricula/${w.B.curriculum}/return`, { note: 'Other faculty' })).status, 404);
    assert.equal((await one('SELECT status FROM section_results WHERE class_section_id = :id', { id: w.B.section })).status, 'submitted');
  });

  test('RS8 the HOD of the course approves; the Controller and the Dean cannot take that step', async () => {
    const path = `/exams/section-results/${w.A.section}`;
    assert.equal((await post('ctrl', `${path}/approve`)).status, 403);
    const dean = await post('dean', `${path}/approve`);
    assert.equal(dean.status, 403); assert.match(dean.message, /Head of Department approves this first/);
    assert.equal((await get('dean', path)).data.mayApprove, false);
    assert.equal((await get('hodA', path)).data.mayApprove, true);
    assert.equal((await post('hodA', `${path}/approve`)).status, 200);
    assert.equal((await post('hodA', `${path}/controller-approve`)).status, 403);
    assert.equal((await post('ctrl', `${path}/return`, { note: 'Check the totals' })).status, 200, 'the Controller can still return');
    assert.equal((await post('hodA', `/exams/grade-changes/${w.A.change}/review`, { decision: 'approve', version: 1 })).status, 200);
  });

  test('RS8 when the HOD submitted or teaches the section, the Dean stands in', async () => {
    const path = `/exams/section-results/${w.A.section}`;
    await setResult('A', 'submitted', w.users.hodA.id);
    const own = await post('hodA', `${path}/approve`);
    assert.equal(own.status, 403); assert.equal(own.code, 'SELF_APPROVAL');
    assert.equal((await post('dean', `${path}/approve`)).status, 200);
    await setResult('A', 'submitted', w.users.sender.id);
    await query('UPDATE class_sections SET co_instructor_employee_id = :e WHERE id = :id', { e: w.A.hodEmployee, id: w.A.section }, QueryTypes.UPDATE);
    assert.equal((await post('hodA', `${path}/approve`)).code, 'SELF_APPROVAL');
    assert.equal((await get('dean', path)).data.mayApprove, true);
    await query('UPDATE class_sections SET co_instructor_employee_id = NULL WHERE id = :id', { id: w.A.section }, QueryTypes.UPDATE);
  });

  test('RS8 leave: the HOD decides for the department but never their own', async () => {
    assert.equal((await get('hodA', `/hr/leave-requests/${w.A.leave}/review`)).data.mayDecide, true);
    assert.equal((await get('hodA', `/hr/leave-requests/${w.A.ownLeave}/review`)).data.mayDecide, false);
    assert.equal((await post('hodA', `/hr/leave-requests/${w.A.ownLeave}/reject`, { note: 'My own' })).code, 'SELF_APPROVAL');
    assert.equal((await post('dean', `/hr/leave-requests/${w.A.leave}/reject`, { note: 'View only' })).status, 403);
    assert.equal((await post('hodA', `/hr/leave-requests/${w.A.leave}/reject`, { note: 'Exam duty' })).status, 200);
    assert.equal((await post('hr', `/hr/leave-requests/${w.A.ownLeave}/reject`, { note: 'Exam duty' })).status, 200);
  });

  test('RS1/RS2/RS3/RS9 giving the roles', async () => {
    const [hod, dean, librarian] = await Promise.all(['HOD', 'DEAN', 'LIBRARIAN'].map(roleId));
    const id = w.users.person.id;
    assert.equal((await setRoles(id, [{ roleId: hod }])).status, 422, 'a department is required');
    assert.equal((await setRoles(id, [{ roleId: dean, scopeId: 999999 }])).status, 422);
    assert.equal((await setRoles(id, [{ roleId: librarian, scopeId: w.A.department }])).status, 422);
    assert.equal((await setRoles(id, [{ roleId: hod, scopeId: w.A.department }, { roleId: hod, scopeId: w.A.department }])).status, 422);
    const both = await setRoles(id, [{ roleId: hod, scopeId: w.A.department }, { roleId: hod, scopeId: w.B.department }, { roleId: librarian }]);
    assert.equal(both.status, 200);
    assert.deepEqual(both.data.roles.filter((role) => role.code === 'HOD').map((role) => role.scopeCode), [`RDA${suffix}`, `RDB${suffix}`]);
    assert.equal((await get('person', '/students?pageSize=200')).data.length, 2, 'two departments, two students');
    assert.equal((await setRoles(w.users.sender.id, [{ roleId: hod, scopeId: w.B.department }], 'hodA')).status, 403, 'a HOD gives no roles');
    assert.equal((await setRoles(id, [{ roleId: dean, scopeId: w.B.faculty }])).status, 200);
    assert.deepEqual((await get('person', '/students?pageSize=200')).data.map((row) => row.registrationNo), [`RS-${suffix}-B`]);
    assert.equal((await setRoles(id, [{ roleId: hod, scopeId: w.A.department, validTo: '2020-01-01' }])).status, 200);
    assert.equal((await get('person', '/students')).status, 403, 'an acting HOD loses access after the end date');
    assert.deepEqual((await get('root', `/access/users/${w.users.hodA.id}`)).data.headOf.map((row) => Number(row.id)), [w.A.department]);
  });

  test('migration 0056 takes the scope from the HR appointment and leaves the rest closed', async () => {
    const hod = await roleId('HOD');
    await query('DELETE FROM user_roles WHERE user_id IN (:ids)', { ids: [w.users.hodA.id] }, QueryTypes.DELETE);
    await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:id, :hod, 'global', 0)", { id: w.users.hodA.id, hod }, QueryTypes.INSERT);
    for (const statement of migration) await sequelize.query(statement);
    const scopeOf = (id) => query('SELECT scope_type, scope_id FROM user_roles WHERE user_id = :id', { id });
    assert.deepEqual((await scopeOf(w.users.hodA.id)).map((row) => [row.scope_type, Number(row.scope_id)]), [['department', w.A.department]]);
    assert.deepEqual((await scopeOf(w.users.bare.id)).map((row) => row.scope_type), ['global']);
  });
});
