import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * HR rules HR1–HR20 (docs/13 §11.0) through the API, with two staff users so HR12 (segregation of duties) is real:
 * an HR manager (who also coordinates Academics, for HR14) and a payroll officer.
 * Leave and payroll use 2091 dates so they never touch real months. Every row it creates is removed afterwards,
 * and the loan balances the test payroll approval touches are restored.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const digits = String(Date.now()).slice(-6);
const PASSWORD = 'Hr-Rules-Test-2026';
const MONTH = `2091-${String(1 + (Number(digits) % 12)).padStart(2, '0')}`;
const users = { manager: { username: `t_hrm_${suffix.toLowerCase()}`, roles: ['HR_MANAGER', 'ACADEMIC_COORDINATOR'] }, officer: { username: `t_hrp_${suffix.toLowerCase()}`, roles: ['PAYROLL_OFFICER'] } };
const ids = { employees: [], vacancies: [], candidates: [], runs: [] };
let server;
let base;
let loans = [];

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, as = 'manager' } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: users[as].cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const cnic = (n) => `35202-${digits}${n}-${n}`;
const person = (n, extra = {}) => ({
  fullName: `Rules Tester ${suffix} ${n}`, fatherName: 'Abdul Test', cnic: cnic(n), dob: '1990-05-10', gender: n % 2 ? 'male' : 'female',
  phone: '0300-1234567', personalEmail: `hr.${suffix.toLowerCase()}.${n}@test.local`, departmentId: ids.department, designationId: ids.lecturer,
  employmentType: 'permanent', joiningDate: '2026-07-01', qualifications: [{ degree: 'MS Computer Science', institution: 'FAST-NU', year: 2015, hecAttested: true }], ...extra,
});
/** The n-th weekday (Mon–Fri) of the test month, as YYYY-MM-DD. */
const weekday = (n) => {
  const date = new Date(`${MONTH}-01T00:00:00Z`);
  let count = 0;
  for (;;) { const day = date.getUTCDay(); if (day !== 0 && day !== 6 && ++count === n) return date.toISOString().slice(0, 10); date.setUTCDate(date.getUTCDate() + 1); }
};

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const user of Object.values(users)) {
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, 'HR Tester', :hash, 0, 'active')`,
      { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
    user.id = id;
    for (const role of user.roles) await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role", { id, role }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
    user.cookie = response.headers.get('set-cookie').split(';')[0];
  }
  const [cs] = await query("SELECT id FROM departments WHERE code = 'CS'");
  const [lecturer] = await query("SELECT id FROM designations WHERE code = 'LECTURER'");
  const [casual] = await query("SELECT id FROM leave_types WHERE code = 'CASUAL'");
  const [section] = await query(`SELECT s.id, s.version FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id
    WHERE c.credit_hours_theory + c.credit_hours_lab >= 4 AND t.status IN ('planned', 'registration', 'in_progress') ORDER BY s.id LIMIT 1`);
  Object.assign(ids, { department: cs.id, lecturer: lecturer.id, casual: casual.id, section });
  loans = await query('SELECT id, remaining_balance, status FROM employee_loans');
});

after(async () => {
  for (const loan of loans) await query('UPDATE employee_loans SET remaining_balance = :remaining_balance, status = :status WHERE id = :id', loan, QueryTypes.UPDATE);
  for (const run of ids.runs) {
    await query('DELETE FROM loan_installments WHERE payroll_run_id = :run', { run }, QueryTypes.DELETE);
    await query('DELETE l FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id WHERE p.payroll_run_id = :run', { run }, QueryTypes.DELETE);
    await query('DELETE FROM payslips WHERE payroll_run_id = :run', { run }, QueryTypes.DELETE);
    await query('DELETE FROM payroll_runs WHERE id = :run', { run }, QueryTypes.DELETE);
  }
  for (const id of ids.vacancies) await query('DELETE FROM candidate_applications WHERE vacancy_id = :id', { id }, QueryTypes.DELETE);
  for (const id of ids.candidates) await query('DELETE FROM candidates WHERE id = :id', { id }, QueryTypes.DELETE);
  const employees = (await query("SELECT id, user_id AS userId FROM employees WHERE full_name LIKE :like", { like: `Rules Tester ${suffix}%` }));
  if (ids.section) await query('UPDATE class_sections SET instructor_employee_id = :instructor WHERE id = :id', { instructor: ids.sectionInstructor ?? null, id: ids.section.id }, QueryTypes.UPDATE);
  for (const { id, userId } of employees) {
    for (const table of ['employee_qualifications', 'employee_experiences', 'employee_salary_structures', 'leave_balances', 'leave_requests', 'staff_attendance', 'contracts', 'training_nominations', 'appraisals']) {
      await query(`DELETE FROM ${table} WHERE employee_id = :id`, { id }, QueryTypes.DELETE);
    }
    await query('UPDATE departments SET hod_employee_id = NULL WHERE hod_employee_id = :id', { id }, QueryTypes.UPDATE);
    await query('DELETE t FROM onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id WHERE c.employee_id = :id', { id }, QueryTypes.DELETE);
    await query('DELETE FROM onboarding_checklists WHERE employee_id = :id', { id }, QueryTypes.DELETE);
    await query('DELETE FROM employees WHERE id = :id', { id }, QueryTypes.DELETE);
    if (userId) {
      await query('DELETE FROM user_roles WHERE user_id = :userId', { userId }, QueryTypes.DELETE);
      await query('DELETE FROM users WHERE id = :userId', { userId }, QueryTypes.DELETE);
    }
  }
  if (ids.hodRestore) await query('UPDATE departments SET hod_employee_id = :hod, hod_name = :name WHERE id = :id', ids.hodRestore, QueryTypes.UPDATE);
  for (const id of ids.vacancies) await query('DELETE FROM vacancies WHERE id = :id', { id }, QueryTypes.DELETE);
  if (ids.tinyDesignation) {
    await query('DELETE FROM teaching_load_rules WHERE designation_id = :id', { id: ids.tinyDesignation }, QueryTypes.DELETE);
    await query('DELETE FROM designations WHERE id = :id', { id: ids.tinyDesignation }, QueryTypes.DELETE);
  }
  for (const user of Object.values(users)) {
    await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :id", { id: user.id }, QueryTypes.DELETE);
    await query('DELETE FROM login_attempts WHERE identifier = :name', { name: user.username }, QueryTypes.DELETE);
    await query('DELETE FROM audit_logs WHERE actor_user_id = :id', { id: user.id }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id = :id', { id: user.id }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id = :id', { id: user.id }, QueryTypes.DELETE);
  }
  server.close();
  await sequelize.close();
});

describe('HR rules', () => {
  test('HR1–HR3: employee number, encrypted unique CNIC, faculty flag from the designation', async () => {
    const created = await call('/admin/hr/employees', { method: 'POST', body: person(1) });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids.employee = created.body.data.id;
    assert.match(created.body.data.employeeNo, /^EMP-2026-\d{4}$/);
    const [row] = await query('SELECT cnic_ciphertext, cnic_masked, is_faculty, status FROM employees WHERE id = :id', { id: ids.employee });
    assert.notEqual(row.cnic_ciphertext, cnic(1), 'CNIC is stored encrypted');
    assert.equal(row.cnic_masked, `35202-*******-1`);
    assert.equal(row.is_faculty, 1);
    assert.equal(row.status, 'onboarding');
    const duplicate = await call('/admin/hr/employees', { method: 'POST', body: person(2, { cnic: cnic(1) }) });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code ?? duplicate.body.error?.code, 'DUPLICATE_CNIC');
    const badIban = await call('/admin/hr/employees', { method: 'POST', body: person(2, { bankIban: 'PK12' }) });
    assert.equal(badIban.status, 422);
  });

  test('HR4–HR5: activation waits for the joining gate; balances are prorated', async () => {
    const blocked = await call(`/admin/hr/employees/${ids.employee}/activate`, { method: 'POST' });
    assert.equal(blocked.status, 409);
    const tasks = await query(`SELECT t.id, t.version, t.task_code FROM onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id WHERE c.employee_id = :id`, { id: ids.employee });
    for (const task of tasks.filter((t) => ['JOINING_REPORT', 'APPOINTMENT_LETTER', 'MEDICAL'].includes(t.task_code))) {
      const done = await call(`/admin/hr/onboarding/tasks/${task.id}`, { method: 'PATCH', body: { status: 'completed', version: task.version } });
      assert.equal(done.status, 200, JSON.stringify(done.body));
    }
    const activated = await call(`/admin/hr/employees/${ids.employee}/activate`, { method: 'POST' });
    assert.equal(activated.status, 201, JSON.stringify(activated.body));
    const [balance] = await query("SELECT b.entitled_days FROM leave_balances b JOIN leave_types t ON t.id = b.leave_type_id WHERE b.employee_id = :id AND t.code = 'EARNED' AND b.year = 2026", { id: ids.employee });
    const [type] = await query("SELECT annual_days FROM leave_types WHERE code = 'EARNED'");
    assert.ok(Number(balance.entitled_days) < Number(type.annual_days), 'a July joiner gets a prorated earned-leave balance');
  });

  test('HR6–HR9: server-counted days, casual limit, overlap, approval writes the register, cancel restores', async () => {
    const tooLong = await call('/admin/hr/leave-requests', { method: 'POST', body: { employeeId: ids.employee, leaveTypeId: ids.casual, fromDate: weekday(1), toDate: weekday(6), reason: 'Long casual' } });
    assert.equal(tooLong.status, 409);
    const asked = await call('/admin/hr/leave-requests', { method: 'POST', body: { employeeId: ids.employee, leaveTypeId: ids.casual, fromDate: weekday(4), toDate: weekday(6), reason: 'Family wedding' } });
    assert.equal(asked.status, 201, JSON.stringify(asked.body));
    assert.equal(Number(asked.body.data.days), 3, 'weekends between the dates are not counted');
    const overlap = await call('/admin/hr/leave-requests', { method: 'POST', body: { employeeId: ids.employee, leaveTypeId: ids.casual, fromDate: weekday(6), toDate: weekday(6), reason: 'Overlap' } });
    assert.equal(overlap.status, 409);
    const context = await call(`/admin/hr/leave-requests/${asked.body.data.id}/review`);
    assert.equal(context.status, 200);
    assert.equal(context.body.data.workingDates.length, 3);
    const approved = await call(`/admin/hr/leave-requests/${asked.body.data.id}/approve`, { method: 'POST', body: {} });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const [{ onLeave }] = await query("SELECT COUNT(*) AS onLeave FROM staff_attendance WHERE employee_id = :id AND status = 'on_leave'", { id: ids.employee });
    assert.equal(Number(onLeave), 3);
    const cancelled = await call(`/admin/hr/leave-requests/${asked.body.data.id}/cancel`, { method: 'POST' });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    const [{ remaining }] = await query("SELECT COUNT(*) AS remaining FROM staff_attendance WHERE employee_id = :id AND status = 'on_leave'", { id: ids.employee });
    assert.equal(Number(remaining), 0);
  });

  test('HR10: attendance after 09:15 is late; a future date is refused', async () => {
    const late = await call('/admin/hr/attendance', { method: 'POST', body: { employeeId: ids.employee, date: '2026-12-01', status: 'present', checkIn: '09:40' } });
    assert.equal(late.status, 200, JSON.stringify(late.body));
    const [row] = await query("SELECT status FROM staff_attendance WHERE employee_id = :id AND attendance_date = '2026-12-01'", { id: ids.employee });
    assert.equal(row.status, 'late');
    const future = await call('/admin/hr/attendance', { method: 'POST', body: { employeeId: ids.employee, date: '2091-01-02', status: 'present', checkIn: '08:30' } });
    assert.ok([409, 422].includes(future.status));
  });

  test('HR14: Academic refuses an instructor beyond the designation teaching load', async () => {
    const designation = await call('/admin/hr/designations', { method: 'POST', body: { code: `T_${suffix}`, title: `Test cadre ${suffix}`, category: 'teaching', maxCreditHours: 3 } });
    assert.equal(designation.status, 201, JSON.stringify(designation.body));
    ids.tinyDesignation = designation.body.data.id;
    const created = await call('/admin/hr/employees', { method: 'POST', body: person(3, { designationId: ids.tinyDesignation }) });
    assert.equal(created.status, 201);
    await query("UPDATE employees SET status = 'active' WHERE id = :id", { id: created.body.data.id }, QueryTypes.UPDATE);
    const [section] = await query('SELECT instructor_employee_id, version FROM class_sections WHERE id = :id', { id: ids.section.id });
    ids.sectionInstructor = section.instructor_employee_id;
    const refused = await call(`/admin/academic/class-sections/${ids.section.id}`, { method: 'PATCH', body: { instructorEmployeeId: created.body.data.id, version: section.version } });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.code ?? refused.body.error?.code, 'TEACHING_LOAD_EXCEEDED');
  });

  test('HR15: appointing a head links the employee to the department', async () => {
    const [before] = await query('SELECT id, hod_employee_id AS hod, hod_name AS name FROM departments WHERE id = :id', { id: ids.department });
    ids.hodRestore = before;
    const appointed = await call(`/admin/hr/employees/${ids.employee}/appoint`, { method: 'POST', body: { kind: 'hod', departmentId: ids.department } });
    assert.equal(appointed.status, 200, JSON.stringify(appointed.body));
    const [after] = await query('SELECT hod_employee_id FROM departments WHERE id = :id', { id: ids.department });
    assert.equal(Number(after.hod_employee_id), Number(ids.employee));
  });

  test('HR16: recruitment moves one stage at a time, rejection needs a reason, Hire creates the employee', async () => {
    const vacancy = await call('/admin/hr/vacancies', { method: 'POST', body: { title: `Lecturer test ${suffix}`, departmentId: ids.department, designationId: ids.lecturer, employmentType: 'contract', positions: 1, description: 'Teach programming fundamentals and supervise labs.', closesOn: '2091-12-31' } });
    assert.equal(vacancy.status, 201, JSON.stringify(vacancy.body));
    ids.vacancies.push(vacancy.body.data.id);
    const published = await call(`/admin/hr/vacancies/${vacancy.body.data.id}/status`, { method: 'POST', body: { status: 'published' } });
    assert.equal(published.status, 200);
    const [candidateId] = await query("INSERT INTO candidates (full_name, email, phone, cnic, highest_qualification, experience_years) VALUES (:name, :email, '0300-7654321', :cnic, 'MS Software Engineering', 3)",
      { name: `Rules Tester ${suffix} Candidate`, email: `cand.${suffix.toLowerCase()}@test.local`, cnic: cnic(4) }, QueryTypes.INSERT);
    ids.candidates.push(candidateId);
    const [applicationId] = await query("INSERT INTO candidate_applications (reference_no, vacancy_id, candidate_id, stage) VALUES (:ref, :vacancy, :candidateId, 'applied')",
      { ref: `T-${suffix}-${digits}`, vacancy: vacancy.body.data.id, candidateId }, QueryTypes.INSERT);
    const version = async () => (await query('SELECT version FROM candidate_applications WHERE id = :applicationId', { applicationId }))[0].version;
    const skip = await call(`/admin/hr/applications/${applicationId}/move`, { method: 'POST', body: { stage: 'interview', version: await version(), interviewAt: '2091-02-01T10:00' } });
    assert.equal(skip.status, 409);
    const noReason = await call(`/admin/hr/applications/${applicationId}/move`, { method: 'POST', body: { stage: 'rejected', version: await version() } });
    assert.equal(noReason.status, 422);
    for (const body of [{ stage: 'shortlisted' }, { stage: 'interview', interviewAt: '2091-02-01T10:00' }, { stage: 'selected', panelScore: 8 }, { stage: 'offered', offeredSalary: 150000, offeredJoiningDate: '2091-03-01' }]) {
      const moved = await call(`/admin/hr/applications/${applicationId}/move`, { method: 'POST', body: { ...body, version: await version() } });
      assert.equal(moved.status, 200, `${body.stage}: ${JSON.stringify(moved.body)}`);
    }
    const hired = await call(`/admin/hr/applications/${applicationId}/hire`, { method: 'POST', body: { version: await version(), fatherName: 'Candidate Father', dob: '1993-01-01', gender: 'female' } });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    assert.equal(hired.body.data.status, 'onboarding');
    const [closed] = await query('SELECT status FROM vacancies WHERE id = :id', { id: vacancy.body.data.id });
    assert.equal(closed.status, 'closed', 'the only post is filled');
  });

  test('HR17: a visiting contract longer than six months is refused', async () => {
    const tooLong = await call('/admin/hr/contracts', { method: 'POST', body: { employeeId: ids.employee, contractType: 'visiting', startsOn: '2091-01-01', endsOn: '2091-12-31' } });
    assert.equal(tooLong.status, 422);
    const noEnd = await call('/admin/hr/contracts', { method: 'POST', body: { employeeId: ids.employee, contractType: 'fixed_term', startsOn: '2091-01-01' } });
    assert.equal(noEnd.status, 422);
  });

  test('HR11–HR12: one run per month; the calculator cannot approve', async () => {
    const [scale] = await query("SELECT id FROM pay_scales WHERE code = 'BPS-18'");
    const pkg = await call(`/admin/hr/employees/${ids.employee}/pay-package`, { method: 'POST', body: { payScaleId: scale.id, payStage: 2, startsOn: '2026-07-01' }, as: 'officer' });
    assert.equal(pkg.status, 200, JSON.stringify(pkg.body));
    const created = await call('/admin/hr/payroll-runs', { method: 'POST', body: { month: MONTH }, as: 'officer' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids.runs.push(created.body.data.id);
    const again = await call('/admin/hr/payroll-runs', { method: 'POST', body: { month: MONTH }, as: 'officer' });
    assert.equal(again.status, 409);
    const calculated = await call(`/admin/hr/payroll-runs/${created.body.data.id}/calculate`, { method: 'POST', as: 'officer' });
    assert.equal(calculated.status, 200, JSON.stringify(calculated.body));
    assert.ok(calculated.body.data.payslips.length > 0);
    const slip = calculated.body.data.payslips.find((p) => Number(p.employeeId) === Number(ids.employee));
    assert.ok(slip, 'the activated test employee is paid');
    assert.ok(Number(slip.tax) >= 0 && Number(slip.net) < Number(slip.gross));
    const managerCalc = await call(`/admin/hr/payroll-runs/${created.body.data.id}/calculate`, { method: 'POST' });
    assert.equal(managerCalc.status, 200);
    const self = await call(`/admin/hr/payroll-runs/${created.body.data.id}/approve`, { method: 'POST', body: { version: managerCalc.body.data.version } });
    assert.equal(self.status, 409);
    assert.equal(self.body.code ?? self.body.error?.code, 'SEGREGATION_OF_DUTIES');
    const recalculated = await call(`/admin/hr/payroll-runs/${created.body.data.id}/calculate`, { method: 'POST', as: 'officer' });
    const approved = await call(`/admin/hr/payroll-runs/${created.body.data.id}/approve`, { method: 'POST', body: { version: recalculated.body.data.version } });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.status, 'approved');
  });
});
