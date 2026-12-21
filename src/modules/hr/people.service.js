import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { encryptField, hashField, maskCnic } from '../../shared/lib/secureField.js';
import { publicId } from '../identity/crypto.js';
import { audit } from '../identity/auth.service.js';
import { activateEmployee as createPortalAccount } from './employees.service.js';
import { ensureLeaveBalances } from './time.service.js';

/** People sub-part of HR — docs/13 §11.0 rules HR1–HR4, HR14, HR15. */

const conflict = (message, code = 'VALIDATION_FAILED') => new AppError(409, code, message);
const invalid = (field, message) => new AppError(422, 'VALIDATION_FAILED', message, [{ path: field, message }]);
const exec = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction, type: QueryTypes.UPDATE });
const insert = async (sql, replacements, transaction) => (await sequelize.query(sql, { replacements, transaction, type: QueryTypes.INSERT }))[0];

/** Joining checklist (HR4). `gate` items must be completed before the portal account is activated. */
export const ONBOARDING_TASKS = [
  ['JOINING_REPORT', 'Joining report received', true],
  ['APPOINTMENT_LETTER', 'Signed appointment letter on file', true],
  ['MEDICAL', 'Medical fitness certificate', true],
  ['CREDENTIALS', 'Degrees verified (HEC attested)', false],
  ['CHARACTER', 'Character certificate', false],
  ['STAFF_ID', 'Staff ID card issued', false],
  ['OFFICE', 'Office room assigned', false],
  ['IT_ACCOUNT', 'Portal account activated', false],
  ['ORIENTATION', 'Orientation completed', false],
];
export const GATE_TASKS = ONBOARDING_TASKS.filter(([, , gate]) => gate).map(([code]) => code);

export async function hrLookups() {
  const [departments, faculties, designations, rooms, leaveTypes, employees, payScales] = await Promise.all([
    select("SELECT id, code, name, faculty_id FROM departments WHERE deleted_at IS NULL AND status = 'active' ORDER BY name"),
    select("SELECT id, code, name FROM faculties WHERE deleted_at IS NULL AND status = 'active' ORDER BY name"),
    select(`SELECT g.id, g.code, g.title, g.category, g.bps_grade, g.min_qualification, g.status, r.max_credit_hours
      FROM designations g LEFT JOIN teaching_load_rules r ON r.designation_id = g.id ORDER BY g.category, g.title`),
    select("SELECT id, code, name FROM rooms WHERE status = 'active' AND deleted_at IS NULL AND room_type IN ('office','faculty_office','staff_room') ORDER BY code"),
    select("SELECT id, code, name, annual_days, carry_forward FROM leave_types WHERE status = 'active' ORDER BY name"),
    select(`SELECT e.id, e.employee_no, e.full_name, e.department_id, e.is_faculty, e.status, e.user_id, g.title AS designation_title
      FROM employees e JOIN designations g ON g.id = e.designation_id
      WHERE e.status IN ('onboarding','active','on_leave','suspended') ORDER BY e.full_name`),
    select("SELECT id, code, name, min_salary, annual_increment, max_salary FROM pay_scales WHERE status = 'active' ORDER BY min_salary"),
  ]);
  return { departments, faculties, designations, rooms, leaveTypes, employees, payScales };
}

export async function listEmployees(filters = {}) {
  const clauses = ['1 = 1'];
  if (filters.q) clauses.push('(e.full_name LIKE :q OR e.employee_no LIKE :q OR e.personal_email LIKE :q)');
  if (filters.departmentId) clauses.push('e.department_id = :departmentId');
  if (filters.designationId) clauses.push('e.designation_id = :designationId');
  if (filters.status) clauses.push('e.status = :status');
  if (filters.employmentType) clauses.push('e.employment_type = :employmentType');
  if (filters.isFaculty !== undefined) clauses.push('e.is_faculty = :isFaculty');
  return select(`SELECT e.id, e.employee_no, e.full_name, e.personal_email, e.phone, e.department_id, e.designation_id, e.employment_type,
      e.is_faculty, e.joining_date, e.status, e.user_id, d.name AS department_name, d.code AS department_code,
      g.title AS designation_title, g.bps_grade
    FROM employees e JOIN departments d ON d.id = e.department_id JOIN designations g ON g.id = e.designation_id
    WHERE ${clauses.join(' AND ')} ORDER BY e.full_name`,
  { ...filters, q: filters.q ? `%${filters.q}%` : undefined, isFaculty: filters.isFaculty === undefined ? undefined : Number(filters.isFaculty) });
}

async function assertJob(input, selfId = null) {
  const [department, designation] = await Promise.all([
    selectOne("SELECT id FROM departments WHERE id = :departmentId AND deleted_at IS NULL AND status = 'active'", input),
    selectOne("SELECT id, category FROM designations WHERE id = :designationId AND status = 'active'", input),
  ]);
  if (!department) throw invalid('departmentId', 'Choose an active department.');
  if (!designation) throw invalid('designationId', 'Choose an active designation.');
  if (input.reportingToEmployeeId) {
    if (selfId && Number(input.reportingToEmployeeId) === Number(selfId)) throw invalid('reportingToEmployeeId', 'An employee cannot report to themselves.');
    const manager = await selectOne("SELECT id FROM employees WHERE id = :reportingToEmployeeId AND status IN ('active','on_leave')", input);
    if (!manager) throw invalid('reportingToEmployeeId', 'Reporting-to must be an active employee.');
  }
  if (input.payScaleId) {
    const scale = await selectOne("SELECT id FROM pay_scales WHERE id = :payScaleId AND status = 'active'", input);
    if (!scale) throw invalid('payScaleId', 'Choose an active pay scale.');
  }
  return { isFaculty: designation.category === 'teaching' ? 1 : 0 };
}

async function assertCnic(cnic, selfId = null) {
  const hash = hashField(cnic);
  const clash = await selectOne('SELECT employee_no FROM employees WHERE cnic_hash = :hash AND (:selfId IS NULL OR id <> :selfId)', { hash, selfId });
  if (clash) throw new AppError(409, 'DUPLICATE_CNIC', `This CNIC already belongs to employee ${clash.employeeNo}.`, [{ path: 'cnic', message: 'CNIC already on record.' }]);
  return { cnicCiphertext: encryptField(cnic), cnicHash: hash, cnicMasked: maskCnic(cnic) };
}

async function nextEmployeeNo(joiningDate, transaction) {
  const year = String(joiningDate).slice(0, 4);
  const [row] = await sequelize.query("SELECT MAX(CAST(SUBSTRING_INDEX(employee_no, '-', -1) AS UNSIGNED)) AS last FROM employees WHERE employee_no LIKE :prefix FOR UPDATE",
    { replacements: { prefix: `EMP-${year}-%` }, transaction, type: QueryTypes.SELECT });
  return `EMP-${year}-${String(Number(row?.last ?? 0) + 1).padStart(4, '0')}`;
}

/** HR1–HR4. Used by A-703 and by recruitment "Hire" (HR16). */
export async function createEmployee(input, actor, outerTransaction = null) {
  const { isFaculty } = await assertJob(input);
  const secured = await assertCnic(input.cnic);
  const work = async (transaction) => {
    const employeeNo = await nextEmployeeNo(input.joiningDate, transaction);
    const id = await insert(`INSERT INTO employees (public_id, employee_no, full_name, father_name, cnic_ciphertext, cnic_hash, cnic_masked, dob, gender,
        marital_status, phone, personal_email, address, department_id, designation_id, employment_type, is_faculty, joining_date,
        reporting_to_employee_id, office_room_id, bank_name, bank_iban, pay_scale_id, pay_stage, status)
      VALUES (:publicId, :employeeNo, :fullName, :fatherName, :cnicCiphertext, :cnicHash, :cnicMasked, :dob, :gender, :maritalStatus, :phone,
        :personalEmail, :address, :departmentId, :designationId, :employmentType, :isFaculty, :joiningDate, :reportingToEmployeeId,
        :officeRoomId, :bankName, :bankIban, :payScaleId, :payStage, 'onboarding')`, {
      publicId: publicId(), employeeNo, ...secured, isFaculty,
      fullName: input.fullName, fatherName: input.fatherName ?? null, dob: input.dob ?? null, gender: input.gender ?? null,
      maritalStatus: input.maritalStatus ?? null, phone: input.phone ?? null, personalEmail: input.personalEmail.toLowerCase(),
      address: input.address ? JSON.stringify({ line: input.address }) : null, departmentId: input.departmentId, designationId: input.designationId,
      employmentType: input.employmentType, joiningDate: input.joiningDate, reportingToEmployeeId: input.reportingToEmployeeId ?? null,
      officeRoomId: input.officeRoomId ?? null, bankName: input.bankName ?? null, bankIban: input.bankIban ?? null,
      payScaleId: input.payScaleId ?? null, payStage: input.payScaleId ? (input.payStage ?? 0) : null,
    }, transaction);
    for (const q of input.qualifications ?? []) {
      await insert('INSERT INTO employee_qualifications (employee_id, degree, institution, year, result, hec_attested) VALUES (:id, :degree, :institution, :year, :result, :hecAttested)',
        { id, degree: q.degree, institution: q.institution, year: q.year ?? null, result: q.result ?? null, hecAttested: q.hecAttested ? 1 : 0 }, transaction);
    }
    for (const x of input.experiences ?? []) {
      await insert('INSERT INTO employee_experiences (employee_id, employer, title, starts_on, ends_on) VALUES (:id, :employer, :title, :startsOn, :endsOn)',
        { id, employer: x.employer, title: x.title, startsOn: x.startsOn ?? null, endsOn: x.endsOn ?? null }, transaction);
    }
    const checklistId = await insert("INSERT INTO onboarding_checklists (employee_id, status) VALUES (:id, 'in_progress')", { id }, transaction);
    for (const [index, [code, title]] of ONBOARDING_TASKS.entries()) {
      await insert('INSERT INTO onboarding_tasks (checklist_id, task_code, title, sort_order) VALUES (:checklistId, :code, :title, :sort)', { checklistId, code, title, sort: index + 1 }, transaction);
    }
    await ensureLeaveBalances(id, Number(String(input.joiningDate).slice(0, 4)), transaction);
    return { id, employeeNo };
  };
  const result = outerTransaction ? await work(outerTransaction) : await sequelize.transaction(work);
  await audit({ userId: actor.userId, action: 'create', entityType: 'employee', entityId: result.id, after: { employeeNo: result.employeeNo, fullName: input.fullName }, context: actor.context });
  return outerTransaction ? result : getEmployee(result.id);
}

export async function updateEmployee(id, input, actor) {
  const before = await selectOne('SELECT * FROM employees WHERE id = :id', { id });
  if (!before) throw notFound('Employee not found');
  if (Number(before.version) !== Number(input.version)) throw conflict('This employee changed. Reload and try again.', 'VERSION_CONFLICT');
  const { isFaculty } = await assertJob(input, id);
  const secured = input.cnic ? await assertCnic(input.cnic, id) : {};
  await exec(`UPDATE employees SET full_name = :fullName, father_name = :fatherName, dob = :dob, gender = :gender, marital_status = :maritalStatus,
      phone = :phone, personal_email = :personalEmail, address = :address, department_id = :departmentId, designation_id = :designationId,
      employment_type = :employmentType, is_faculty = :isFaculty, reporting_to_employee_id = :reportingToEmployeeId, office_room_id = :officeRoomId,
      bank_name = :bankName, bank_iban = :bankIban, pay_scale_id = :payScaleId, pay_stage = :payStage
      ${input.cnic ? ', cnic_ciphertext = :cnicCiphertext, cnic_hash = :cnicHash, cnic_masked = :cnicMasked' : ''}, version = version + 1
    WHERE id = :id AND version = :version`, {
    id, version: input.version, isFaculty, ...secured, fullName: input.fullName, fatherName: input.fatherName ?? null, dob: input.dob ?? null,
    gender: input.gender ?? null, maritalStatus: input.maritalStatus ?? null, phone: input.phone ?? null, personalEmail: input.personalEmail.toLowerCase(),
    address: input.address ? JSON.stringify({ line: input.address }) : null, departmentId: input.departmentId, designationId: input.designationId,
    employmentType: input.employmentType, reportingToEmployeeId: input.reportingToEmployeeId ?? null, officeRoomId: input.officeRoomId ?? null,
    bankName: input.bankName ?? null, bankIban: input.bankIban ?? null, payScaleId: input.payScaleId ?? null, payStage: input.payScaleId ? (input.payStage ?? 0) : null,
  });
  await audit({ userId: actor.userId, action: 'update', entityType: 'employee', entityId: id, before: { departmentId: before.departmentId, designationId: before.designationId }, after: { departmentId: input.departmentId, designationId: input.designationId }, context: actor.context });
  return getEmployee(id);
}

/** Credit hours an employee teaches in a term (HR14), excluding one section when re-assigning it. */
export async function teachingLoad(employeeId, termId, excludeSectionId = null) {
  const row = await selectOne(`SELECT COALESCE(SUM(c.credit_hours_theory + c.credit_hours_lab), 0) AS credit_hours, COUNT(s.id) AS sections
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE o.term_id = :termId AND s.status <> 'cancelled' AND (s.instructor_employee_id = :employeeId OR s.co_instructor_employee_id = :employeeId)
      AND (:excludeSectionId IS NULL OR s.id <> :excludeSectionId)`, { employeeId, termId, excludeSectionId });
  const rule = await selectOne('SELECT r.max_credit_hours FROM employees e JOIN teaching_load_rules r ON r.designation_id = e.designation_id WHERE e.id = :employeeId', { employeeId });
  return { creditHours: Number(row.creditHours), sections: Number(row.sections), maxCreditHours: rule ? Number(rule.maxCreditHours) : null };
}

const currentTerm = () => selectOne(`SELECT id, code, name FROM terms WHERE status <> 'cancelled'
  ORDER BY (CURDATE() BETWEEN starts_on AND ends_on) DESC, ABS(DATEDIFF(starts_on, CURDATE())) LIMIT 1`);

export async function getEmployee(id) {
  const employee = await selectOne(`SELECT e.id, e.public_id, e.employee_no, e.user_id, e.full_name, e.father_name, e.cnic_masked, e.dob, e.gender,
      e.marital_status, e.phone, e.personal_email, e.address, e.department_id, e.designation_id, e.employment_type, e.is_faculty, e.joining_date,
      e.reporting_to_employee_id, e.office_room_id, e.bank_name, e.bank_iban, e.pay_scale_id, e.pay_stage, e.status, e.version,
      d.name AS department_name, d.code AS department_code, d.faculty_id, g.title AS designation_title, g.category AS designation_category, g.bps_grade,
      m.full_name AS reporting_to_name, r.code AS room_code, u.username, ps.code AS pay_scale_code, ps.min_salary, ps.annual_increment,
      DATEDIFF(CURDATE(), e.joining_date) AS days_in_service
    FROM employees e JOIN departments d ON d.id = e.department_id JOIN designations g ON g.id = e.designation_id
    LEFT JOIN employees m ON m.id = e.reporting_to_employee_id LEFT JOIN rooms r ON r.id = e.office_room_id
    LEFT JOIN users u ON u.id = e.user_id LEFT JOIN pay_scales ps ON ps.id = e.pay_scale_id WHERE e.id = :id`, { id });
  if (!employee) throw notFound('Employee not found');
  if (typeof employee.address === 'string') employee.address = JSON.parse(employee.address);
  employee.address = employee.address?.line ?? null;
  employee.basicPay = employee.payScaleId ? Number(employee.minSalary) + Number(employee.annualIncrement) * Number(employee.payStage ?? 0) : null;
  const term = await currentTerm();
  if (['onboarding', 'active', 'on_leave', 'suspended'].includes(employee.status)) await ensureLeaveBalances(id, new Date().getFullYear());
  const [qualifications, experiences, contracts, leaveBalances, leaveRequests, attendance, sections, advising, headOf, deanOf, salary, payslips, onboarding, activity, load] = await Promise.all([
    select('SELECT id, degree, institution, year, result, hec_attested FROM employee_qualifications WHERE employee_id = :id ORDER BY year DESC', { id }),
    select('SELECT id, employer, title, starts_on, ends_on FROM employee_experiences WHERE employee_id = :id ORDER BY starts_on DESC', { id }),
    select('SELECT id, contract_type, starts_on, ends_on, status, version, DATEDIFF(ends_on, CURDATE()) AS days_left FROM contracts WHERE employee_id = :id ORDER BY starts_on DESC', { id }),
    select(`SELECT b.leave_type_id, l.code, l.name, b.year, b.entitled_days, b.used_days, b.entitled_days - b.used_days AS available
      FROM leave_balances b JOIN leave_types l ON l.id = b.leave_type_id WHERE b.employee_id = :id AND b.year = YEAR(CURDATE()) ORDER BY l.name`, { id }),
    select(`SELECT r.id, l.name AS leave_type, r.from_date, r.to_date, r.days, r.reason, r.status, r.review_note FROM leave_requests r
      JOIN leave_types l ON l.id = r.leave_type_id WHERE r.employee_id = :id ORDER BY r.from_date DESC LIMIT 12`, { id }),
    select(`SELECT attendance_date, status, check_in, check_out FROM staff_attendance WHERE employee_id = :id
      AND attendance_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01') ORDER BY attendance_date`, { id }),
    term ? select(`SELECT s.id, s.code, o.term_id, t.code AS term_code, t.name AS term_name, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credit_hours,
        s.enrolled_count, s.max_seats, IF(s.instructor_employee_id = :id, 'instructor', 'co-instructor') AS role,
        (SELECT GROUP_CONCAT(CONCAT(ELT(ts.day_of_week,'Mon','Tue','Wed','Thu','Fri','Sat','Sun'),' ',TIME_FORMAT(ts.start_time,'%H:%i')) ORDER BY ts.day_of_week, ts.start_time SEPARATOR ', ')
          FROM timetable_slots ts WHERE ts.class_section_id = s.id) AS schedule
      FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
      JOIN terms t ON t.id = o.term_id
      WHERE t.ends_on >= CURDATE() AND t.status NOT IN ('closed','cancelled') AND s.status <> 'cancelled' AND (s.instructor_employee_id = :id OR s.co_instructor_employee_id = :id)
      ORDER BY t.starts_on, c.code`, { id }) : [],
    select(`SELECT bs.id, bs.code, b.code AS batch_code, p.code AS program_code FROM batch_sections bs JOIN batches b ON b.id = bs.batch_id
      JOIN programs p ON p.id = b.program_id WHERE bs.advisor_employee_id = :id`, { id }),
    select('SELECT id, code, name FROM departments WHERE hod_employee_id = :id AND deleted_at IS NULL', { id }),
    select('SELECT id, code, name FROM faculties WHERE dean_employee_id = :id AND deleted_at IS NULL', { id }),
    select(`SELECT es.id, sc.code, sc.name, sc.component_type, sc.calculation, es.amount, es.starts_on, es.ends_on FROM employee_salary_structures es
      JOIN salary_components sc ON sc.id = es.component_id WHERE es.employee_id = :id AND (es.ends_on IS NULL OR es.ends_on >= CURDATE()) ORDER BY sc.component_type, sc.id`, { id }),
    select(`SELECT p.id, p.payslip_no, r.month, p.gross, p.deductions, p.tax, p.net, p.status FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id
      WHERE p.employee_id = :id ORDER BY r.month DESC LIMIT 12`, { id }),
    select(`SELECT t.task_code, t.title, t.status FROM onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id WHERE c.employee_id = :id ORDER BY t.sort_order`, { id }),
    select(`SELECT a.action, a.entity_type, a.created_at, u.full_name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE (a.entity_type = 'employee' AND a.entity_id = :key) ORDER BY a.created_at DESC LIMIT 20`, { key: String(id) }),
    term ? teachingLoad(id, term.id) : null,
  ]);
  // HR14 on the profile: load per current or upcoming term that has sections; the current term always shows (as 0) when none do.
  const termIds = [...new Set(sections.map((section) => section.termId))];
  const terms = await Promise.all(termIds.map(async (termId) => {
    const first = sections.find((section) => section.termId === termId);
    return { term: { id: termId, code: first.termCode, name: first.termName }, sections: sections.filter((section) => section.termId === termId), load: await teachingLoad(id, termId) };
  }));
  if (!terms.length && term) terms.push({ term, sections: [], load });
  const gateOpen = GATE_TASKS.every((code) => onboarding.find((task) => task.taskCode === code)?.status === 'completed');
  return {
    ...employee, qualifications, experiences, contracts, leaveBalances, leaveRequests, attendance, salary, payslips, onboarding, activity,
    teaching: { terms, advising, term: terms[0]?.term ?? null, load: terms[0]?.load ?? null },
    headOf, deanOf, activationReady: employee.status === 'onboarding' && !employee.userId && gateOpen,
  };
}

/** HR4 — the portal account opens only after the joining gate. */
export async function activateEmployee(id, actor) {
  const tasks = await select(`SELECT t.task_code, t.title, t.status FROM onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id
    WHERE c.employee_id = :id AND t.task_code IN (:codes)`, { id, codes: GATE_TASKS });
  const missing = GATE_TASKS.filter((code) => tasks.find((task) => task.taskCode === code)?.status !== 'completed');
  if (missing.length) {
    const names = missing.map((code) => ONBOARDING_TASKS.find(([c]) => c === code)[1].toLowerCase());
    throw conflict(`Complete the joining checklist first: ${names.join(', ')}.`);
  }
  return createPortalAccount(id, actor);
}

/** HR15 — appoint the head of a department or the dean of a faculty. */
export async function appointHead(id, input, actor) {
  const employee = await selectOne("SELECT e.id, e.full_name, e.department_id, e.is_faculty, e.status, d.faculty_id FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = :id", { id });
  if (!employee) throw notFound('Employee not found');
  if (!employee.isFaculty || !['active', 'on_leave'].includes(employee.status)) throw conflict('Only an active faculty member can be appointed head or dean.');
  const title = (input.title ?? '').trim() || null;
  if (input.kind === 'hod') {
    if (Number(input.departmentId) !== Number(employee.departmentId)) throw conflict('A head of department must belong to that department.');
    const before = await selectOne('SELECT hod_name, hod_employee_id FROM departments WHERE id = :departmentId', input);
    await exec('UPDATE departments SET hod_employee_id = :id, hod_name = :name, version = version + 1 WHERE id = :departmentId', { id, name: employee.fullName, departmentId: input.departmentId });
    await audit({ userId: actor.userId, action: 'appoint_hod', entityType: 'department', entityId: input.departmentId, before, after: { hodEmployeeId: id, hodName: employee.fullName }, context: actor.context });
  } else {
    if (Number(input.facultyId) !== Number(employee.facultyId)) throw conflict('A dean must belong to a department in that faculty.');
    const before = await selectOne('SELECT dean_name, dean_employee_id FROM faculties WHERE id = :facultyId', input);
    await exec('UPDATE faculties SET dean_employee_id = :id, dean_name = :name, dean_title = COALESCE(:title, dean_title), version = version + 1 WHERE id = :facultyId',
      { id, name: employee.fullName, title, facultyId: input.facultyId });
    await audit({ userId: actor.userId, action: 'appoint_dean', entityType: 'faculty', entityId: input.facultyId, before, after: { deanEmployeeId: id, deanName: employee.fullName }, context: actor.context });
  }
  await audit({ userId: actor.userId, action: input.kind === 'hod' ? 'appointed_hod' : 'appointed_dean', entityType: 'employee', entityId: id, after: input, context: actor.context });
  return getEmployee(id);
}

export async function saveDesignation(input, actor, id = null) {
  if (id) {
    const before = await selectOne('SELECT id FROM designations WHERE id = :id', { id });
    if (!before) throw notFound('Designation not found');
    await exec('UPDATE designations SET title = :title, category = :category, bps_grade = :bpsGrade, min_qualification = :minQualification, status = :status WHERE id = :id',
      { ...input, id, bpsGrade: input.bpsGrade ?? null, minQualification: input.minQualification ?? null, status: input.status ?? 'active' });
  } else {
    const clash = await selectOne('SELECT id FROM designations WHERE code = :code', input);
    if (clash) throw conflict('A designation with this code already exists.');
    id = await insert("INSERT INTO designations (code, title, category, bps_grade, min_qualification, status) VALUES (:code, :title, :category, :bpsGrade, :minQualification, 'active')",
      { ...input, bpsGrade: input.bpsGrade ?? null, minQualification: input.minQualification ?? null });
  }
  if (input.category === 'teaching' && input.maxCreditHours) {
    await insert('INSERT INTO teaching_load_rules (designation_id, max_credit_hours) VALUES (:id, :max) ON DUPLICATE KEY UPDATE max_credit_hours = VALUES(max_credit_hours)', { id, max: input.maxCreditHours });
  } else {
    await exec('DELETE FROM teaching_load_rules WHERE designation_id = :id', { id });
  }
  await audit({ userId: actor.userId, action: 'save', entityType: 'designation', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT g.*, r.max_credit_hours FROM designations g LEFT JOIN teaching_load_rules r ON r.designation_id = g.id WHERE g.id = :id', { id });
}

/** A-701 — headline numbers, breakdowns and alerts. */
export async function hrDashboard() {
  const [counts, today, onLeave, vacancies, payroll, byDepartment, cadre, contracts, pendingLeave, onboarding, joiners] = await Promise.all([
    selectOne(`SELECT COUNT(*) AS headcount, COALESCE(SUM(is_faculty = 1), 0) AS faculty, COALESCE(SUM(is_faculty = 0), 0) AS staff,
      COALESCE(SUM(status = 'onboarding'), 0) AS onboarding FROM employees WHERE status IN ('onboarding','active','on_leave','suspended')`),
    selectOne(`SELECT COALESCE(SUM(status = 'present'), 0) AS present, COALESCE(SUM(status = 'late'), 0) AS late, COALESCE(SUM(status = 'absent'), 0) AS absent,
      COALESCE(SUM(status = 'on_leave'), 0) AS on_leave, COUNT(*) AS marked FROM staff_attendance WHERE attendance_date = CURDATE()`),
    selectOne("SELECT COUNT(DISTINCT employee_id) AS total FROM leave_requests WHERE status = 'approved' AND CURDATE() BETWEEN from_date AND to_date"),
    selectOne("SELECT COUNT(*) AS total, COALESCE(SUM(positions), 0) AS positions FROM vacancies WHERE status = 'published' AND closes_on >= CURDATE()"),
    selectOne("SELECT month, status, net_total, employee_count FROM payroll_runs ORDER BY month DESC LIMIT 1"),
    select(`SELECT d.code, d.name, COUNT(e.id) AS total, COALESCE(SUM(e.is_faculty = 1), 0) AS faculty FROM departments d
      LEFT JOIN employees e ON e.department_id = d.id AND e.status IN ('onboarding','active','on_leave','suspended')
      WHERE d.deleted_at IS NULL GROUP BY d.id, d.code, d.name ORDER BY total DESC, d.name`),
    select(`SELECT g.title, g.bps_grade, COUNT(e.id) AS total FROM designations g JOIN employees e ON e.designation_id = g.id
      AND e.status IN ('onboarding','active','on_leave','suspended') WHERE g.category = 'teaching' GROUP BY g.id, g.title, g.bps_grade ORDER BY total DESC`),
    select(`SELECT c.id, c.employee_id, e.full_name, c.contract_type, c.ends_on, DATEDIFF(c.ends_on, CURDATE()) AS days_left FROM contracts c
      JOIN employees e ON e.id = c.employee_id WHERE c.status = 'active' AND c.ends_on IS NOT NULL AND c.ends_on <= DATE_ADD(CURDATE(), INTERVAL 60 DAY) ORDER BY c.ends_on`),
    selectOne("SELECT COUNT(*) AS total FROM leave_requests WHERE status = 'submitted'"),
    select(`SELECT e.id, e.full_name, DATEDIFF(CURDATE(), e.joining_date) AS days, SUM(t.status = 'pending') AS open_items FROM employees e
      JOIN onboarding_checklists c ON c.employee_id = e.id JOIN onboarding_tasks t ON t.checklist_id = c.id
      WHERE c.status = 'in_progress' GROUP BY e.id, e.full_name, e.joining_date HAVING open_items > 0 AND days > 7 ORDER BY days DESC`),
    select(`SELECT e.id, e.full_name, e.joining_date, g.title AS designation_title, d.name AS department_name FROM employees e
      JOIN designations g ON g.id = e.designation_id JOIN departments d ON d.id = e.department_id
      WHERE e.joining_date > CURDATE() OR e.status = 'onboarding' ORDER BY e.joining_date LIMIT 6`),
  ]);
  return { ...counts, today, onLeaveToday: Number(onLeave.total), vacancies, payroll, byDepartment, cadre, alerts: { contracts, pendingLeave: Number(pendingLeave.total), onboarding }, joiners };
}

/** A-706 — checklist cards with the day counter and the activation gate. */
export async function onboardingBoard() {
  const rows = await select(`SELECT c.id AS checklist_id, c.status, e.id AS employee_id, e.employee_no, e.full_name, e.joining_date, e.user_id, e.status AS employee_status,
      d.name AS department_name, g.title AS designation_title, DATEDIFF(CURDATE(), e.joining_date) AS day,
      COUNT(t.id) AS task_count, COALESCE(SUM(t.status IN ('completed','skipped')), 0) AS done_count,
      COALESCE(SUM(t.task_code IN (:gate) AND t.status <> 'completed'), 0) AS gate_open_items
    FROM onboarding_checklists c JOIN employees e ON e.id = c.employee_id JOIN departments d ON d.id = e.department_id
    JOIN designations g ON g.id = e.designation_id LEFT JOIN onboarding_tasks t ON t.checklist_id = c.id
    GROUP BY c.id, e.id, d.name, g.title ORDER BY c.status = 'completed', e.joining_date DESC`, { gate: GATE_TASKS });
  return rows.map((row) => ({ ...row, gate: GATE_TASKS, activationReady: Number(row.gateOpenItems) === 0 && !row.userId && row.employeeStatus === 'onboarding' }));
}
