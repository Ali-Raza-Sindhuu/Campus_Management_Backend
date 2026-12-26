import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { hashPassword, publicId } from '../../modules/identity/crypto.js';
import { createEmployee, ONBOARDING_TASKS } from '../../modules/hr/people.service.js';
import { applyPayPackage, calculatePayrollRun, createPayrollRun, postPayrollRun } from '../../modules/hr/payroll.service.js';
import { workingDates } from '../../modules/hr/time.service.js';

/**
 * Development demo data for HR v3 (docs/13 §11.0). Reference data follows the research in that section:
 * BPS-2026 scales (Finance Division OM 21 Jul 2026), salaried tax slabs TY2027, the standard pay package,
 * cadre teaching loads. People match the heads and deans already named in Academic, so HR15 links them.
 * Finance stand-ins (fiscal year 2026-27 and the two payroll accounts) let payroll post while Finance is unfinished.
 * Runs once: it skips when HR employees already exist.
 */
export const productionSafe = false;

const rows = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const exec = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements });

const DESIGNATIONS = {
  PROF: ['BPS-21', 'PhD with 15 years of post-PhD experience (HEC)', 9],
  ASSOC_PROF: ['BPS-20', 'PhD with 10 years of experience (HEC)', 9],
  ASST_PROF: ['BPS-19', 'PhD in the relevant field (HEC)', 12],
  LECTURER: ['BPS-18', 'MS/MPhil (18 years) in the relevant field', 15],
  LAB_ENGINEER: ['BPS-17', 'BE/BS (16 years) in the relevant field', 15],
  OFFICER: ['BPS-17', 'Master’s degree (16 years)', null],
  ASSISTANT: ['BPS-16', 'Bachelor’s degree (14 years)', null],
};
const SCALES = [
  ['BPS-16', 'Basic Pay Scale 16', 33720, 2720, 115320],
  ['BPS-17', 'Basic Pay Scale 17', 54140, 4110, 136340],
  ['BPS-18', 'Basic Pay Scale 18', 68330, 5120, 170730],
  ['BPS-19', 'Basic Pay Scale 19', 105510, 5450, 214510],
  ['BPS-20', 'Basic Pay Scale 20', 123090, 8040, 235650],
  ['BPS-21', 'Basic Pay Scale 21', 136680, 8920, 261560],
];
// TY2027 salaried slabs; fixed amounts follow from the published rates (PKR 1,424,000 at PKR 7,000,000).
const SLABS = [[0, 600000, 0, 0], [600000, 1200000, 0, 0.01], [1200000, 2200000, 6000, 0.11], [2200000, 3200000, 116000, 0.20],
  [3200000, 4100000, 316000, 0.25], [4100000, 5600000, 541000, 0.29], [5600000, 7000000, 976000, 0.32], [7000000, null, 1424000, 0.35]];
const COMPONENTS = [
  ['BASIC', 'Basic pay', 'allowance', 'fixed', 1, null], ['HRA', 'House rent allowance (45 % of basic)', 'allowance', 'percent', 1, 'BASIC'],
  ['MEDICAL', 'Medical allowance (10 % of basic, exempt)', 'allowance', 'percent', 0, 'BASIC'], ['CONVEYANCE', 'Conveyance allowance', 'allowance', 'fixed', 1, null],
  ['PF', 'Provident fund (8.33 % of basic)', 'deduction', 'percent', 0, 'BASIC'], ['EOBI', 'EOBI employee share', 'deduction', 'fixed', 0, null],
];

//  name, father, gender, dept, designation, type, joined, stage, head (dept|faculty code)
const PEOPLE = [
  ['Prof. Dr. Saima Qureshi', 'Abdul Qayyum Qureshi', 'female', 'CS', 'PROF', 'permanent', '2009-09-01', 9, 'dean:FEC'],
  ['Prof. Dr. Imran Hafeez', 'Hafeez Ullah', 'male', 'BA', 'PROF', 'permanent', '2011-02-14', 8, 'dean:FBM'],
  ['Prof. Dr. Ayesha Siddiqui', 'Siddiq Ahmed', 'female', 'MATH', 'PROF', 'permanent', '2010-09-01', 9, 'dean:FSC'],
  ['Prof. Dr. Kamran Abbasi', 'Ghulam Abbas', 'male', 'ENG', 'PROF', 'permanent', '2012-09-01', 7, 'dean:FSSH'],
  ['Prof. Dr. Nadia Rehman', 'Abdul Rehman', 'female', 'PH', 'PROF', 'permanent', '2013-01-07', 6, 'dean:FHS'],
  ['Dr. Muhammad Asif', 'Muhammad Akram', 'male', 'CRL-001', 'ASSOC_PROF', 'permanent', '2015-09-01', 6, 'dean:FOL'],
  ['Dr. Usman Tariq', 'Tariq Mehmood', 'male', 'CS', 'ASSOC_PROF', 'permanent', '2014-09-01', 8, 'hod:CS'],
  ['Dr. Hina Javed', 'Javed Iqbal', 'female', 'SE', 'ASSOC_PROF', 'permanent', '2016-02-01', 6, 'hod:SE'],
  ['Dr. Faisal Mehmood', 'Mehmood Ahmad', 'male', 'EE', 'ASSOC_PROF', 'permanent', '2015-02-02', 7, 'hod:EE'],
  ['Dr. Ayesha Malik', 'Malik Riaz', 'female', 'DS', 'ASST_PROF', 'tenure_track', '2019-09-02', 5, 'hod:DS'],
  ['Dr. Sana Malik', 'Malik Aslam', 'female', 'BA', 'ASSOC_PROF', 'permanent', '2016-09-01', 5, 'hod:BA'],
  ['Dr. Ahmed Raza', 'Raza Hussain', 'male', 'AF', 'ASSOC_PROF', 'permanent', '2017-02-01', 4, 'hod:AF'],
  ['Dr. Zainab Ali', 'Ali Ahmed', 'female', 'MATH', 'ASSOC_PROF', 'permanent', '2016-09-01', 5, 'hod:MATH'],
  ['Dr. Bilal Ahmad', 'Ahmad Din', 'male', 'PHY', 'ASST_PROF', 'tenure_track', '2020-09-01', 4, 'hod:PHY'],
  ['Dr. Maryam Khan', 'Khan Muhammad', 'female', 'ENG', 'ASST_PROF', 'tenure_track', '2019-02-04', 5, 'hod:ENG'],
  ['Dr. Omar Farooq', 'Farooq Ahmed', 'male', 'PSY', 'ASST_PROF', 'tenure_track', '2021-02-01', 3, 'hod:PSY'],
  ['Dr. Rabia Aslam', 'Muhammad Aslam', 'female', 'PH', 'ASST_PROF', 'tenure_track', '2020-02-03', 4, 'hod:PH'],
  ['Dr. Muhammad Usman', 'Ghulam Rasool', 'male', 'CRL-001', 'ASST_PROF', 'tenure_track', '2021-09-01', 3, 'hod:CRL-001'],
  ['Ali Hassan', 'Hassan Raza', 'male', 'CS', 'LECTURER', 'permanent', '2022-09-01', 3, null],
  ['Mehwish Iqbal', 'Iqbal Hussain', 'female', 'CS', 'LECTURER', 'contract', '2024-02-01', 1, null],
  ['Hamza Sheikh', 'Sheikh Naveed', 'male', 'SE', 'LECTURER', 'permanent', '2023-09-04', 2, null],
  ['Sadia Noor', 'Noor Muhammad', 'female', 'ENG', 'LECTURER', 'visiting', '2026-09-01', 0, null],
  ['Kashif Mehmood', 'Mehmood Akhtar', 'male', 'MATH', 'LECTURER', 'permanent', '2021-09-01', 4, null],
  ['Engr. Waqas Ahmed', 'Ahmed Nawaz', 'male', 'EE', 'LAB_ENGINEER', 'contract', '2023-02-01', 2, null],
  ['Nadia Hussain', 'Hussain Bakhsh', 'female', 'HRO', 'OFFICER', 'permanent', '2018-07-02', 6, 'role:HR_MANAGER'],
  ['Tariq Mahmood', 'Mahmood Khan', 'male', 'REG', 'OFFICER', 'permanent', '2017-03-01', 7, null],
  ['Saba Khalid', 'Khalid Pervaiz', 'female', 'ACC', 'ASSISTANT', 'permanent', '2019-08-01', 5, null],
  ['Imran Yousaf', 'Muhammad Yousaf', 'male', 'REG', 'ASSISTANT', 'contract', '2022-01-03', 3, null],
];
const DEGREE = { PROF: ['PhD', 'University of Manchester'], ASSOC_PROF: ['PhD', 'LUMS'], ASST_PROF: ['PhD', 'NUST'], LECTURER: ['MS', 'FAST-NU'], LAB_ENGINEER: ['BSc Electrical Engineering', 'UET Lahore'], OFFICER: ['MBA', 'University of the Punjab'], ASSISTANT: ['BCom', 'Hailey College of Commerce'] };
const slug = (name) => name.replace(/^(Prof\. )?(Dr\. )?(Engr\. )?/, '').toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');

export async function run(sequelize) {
  const [{ total }] = await rows(sequelize, "SELECT COUNT(*) AS total FROM employees WHERE employee_no LIKE 'EMP-%'");
  if (Number(total) > 0) return;
  const [admin] = await rows(sequelize, "SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code = 'SUPER_ADMIN' ORDER BY u.id LIMIT 1");
  const actor = { userId: admin?.id ?? null, context: {} };

  // Reference data — designations, scales, components, tax slabs.
  for (const [code, [bps, minQualification, load]] of Object.entries(DESIGNATIONS)) {
    await exec(sequelize, 'UPDATE designations SET bps_grade = :bps, min_qualification = :minQualification WHERE code = :code', { code, bps, minQualification });
    if (load) await exec(sequelize, 'INSERT INTO teaching_load_rules (designation_id, max_credit_hours) SELECT id, :load FROM designations WHERE code = :code ON DUPLICATE KEY UPDATE max_credit_hours = VALUES(max_credit_hours)', { code, load });
  }
  for (const [code, name, min, increment, max] of SCALES) {
    await exec(sequelize, `INSERT INTO pay_scales (code, name, min_salary, annual_increment, max_salary, effective_from, status) VALUES (:code, :name, :min, :increment, :max, '2026-07-01', 'active')
      ON DUPLICATE KEY UPDATE min_salary = VALUES(min_salary), annual_increment = VALUES(annual_increment), max_salary = VALUES(max_salary)`, { code, name, min, increment, max });
  }
  for (const [code, name, type, calculation, taxable, base] of COMPONENTS) {
    const [existing] = await rows(sequelize, 'SELECT id FROM salary_components WHERE code = :code', { code });
    if (existing) continue;
    const [baseRow] = base ? await rows(sequelize, 'SELECT id FROM salary_components WHERE code = :base', { base }) : [];
    await exec(sequelize, "INSERT INTO salary_components (code, name, component_type, calculation, taxable, default_amount, base_component_id, status) VALUES (:code, :name, :type, :calculation, :taxable, 0, :baseId, 'active')",
      { code, name, type, calculation, taxable, baseId: baseRow?.id ?? null });
  }
  const [{ slabs }] = await rows(sequelize, "SELECT COUNT(*) AS slabs FROM tax_slabs WHERE fiscal_year = '2026-2027'");
  if (!Number(slabs)) for (const [min, max, fixed, rate] of SLABS) await exec(sequelize, "INSERT INTO tax_slabs (fiscal_year, min_amount, max_amount, fixed_amount, rate) VALUES ('2026-2027', :min, :max, :fixed, :rate)", { min, max, fixed, rate });
  await exec(sequelize, "UPDATE leave_types SET annual_days = 15 WHERE code = 'CASUAL'");
  await exec(sequelize, "UPDATE leave_types SET annual_days = 10 WHERE code = 'SICK'");
  await exec(sequelize, "UPDATE leave_types SET annual_days = 30, carry_forward = 1 WHERE code = 'EARNED'");
  await exec(sequelize, "INSERT IGNORE INTO leave_types (code, name, annual_days, carry_forward) VALUES ('MATERNITY', 'Maternity Leave', 90, 0)");

  // Administrative offices (hidden from the public site) so staff have a home unit.
  await exec(sequelize, `INSERT IGNORE INTO faculties (code, name, is_public, sort_order, status) VALUES ('ADM', 'University Administration', 0, 99, 'active')`);
  const [adm] = await rows(sequelize, "SELECT id FROM faculties WHERE code = 'ADM'");
  for (const [code, name] of [['HRO', 'Human Resources Office'], ['REG', 'Registrar Office'], ['ACC', 'Accounts Office']]) {
    await exec(sequelize, "INSERT IGNORE INTO departments (code, name, faculty_id, is_public, status) VALUES (:code, :name, :facultyId, 0, 'active')", { code, name, facultyId: adm.id });
  }

  // Law faculty used by two seeded staff (made by hand in the Academics rehearsal on older databases; created here on a new install).
  await exec(sequelize, `INSERT IGNORE INTO faculties (code, name, is_public, sort_order, status) VALUES ('FOL', 'Faculty of Law', 0, 90, 'active')`);
  const [law] = await rows(sequelize, "SELECT id FROM faculties WHERE code = 'FOL'");
  await exec(sequelize, "INSERT IGNORE INTO departments (code, name, faculty_id, is_public, status) VALUES ('CRL-001', 'Department of Criminal Law', :facultyId, 0, 'active')", { facultyId: law.id });
  const [fec] = await rows(sequelize, "SELECT id FROM faculties WHERE code = 'FEC'");
  if (fec) await exec(sequelize, "INSERT IGNORE INTO departments (code, name, faculty_id, is_public, status) VALUES ('DS', 'Department of Data Science', :facultyId, 1, 'active')", { facultyId: fec.id });

  // Finance stand-ins for payroll posting.
  await exec(sequelize, "INSERT IGNORE INTO fiscal_years (code, starts_on, ends_on, status) VALUES ('FY2026-27', '2026-07-01', '2027-06-30', 'open')");
  const [fy] = await rows(sequelize, "SELECT id FROM fiscal_years WHERE code = 'FY2026-27'");
  for (let m = 0; m < 12; m += 1) {
    const start = new Date(Date.UTC(2026, 6 + m, 1)); const end = new Date(Date.UTC(2026, 7 + m, 0));
    const code = `FY27-${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
    const [exists] = await rows(sequelize, 'SELECT id FROM fiscal_periods WHERE fiscal_year_id = :fy AND code = :code', { fy: fy.id, code });
    if (!exists) await exec(sequelize, "INSERT INTO fiscal_periods (fiscal_year_id, code, starts_on, ends_on, status) VALUES (:fy, :code, :start, :end, 'open')", { fy: fy.id, code, start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) });
  }
  // Payroll accounts 5110 / 2110 come from the standard chart of accounts (migration 0044).

  // People.
  const departments = new Map((await rows(sequelize, 'SELECT id, code, faculty_id FROM departments WHERE deleted_at IS NULL')).map((d) => [d.code, d]));
  const faculties = new Map((await rows(sequelize, 'SELECT id, code FROM faculties')).map((f) => [f.code, f.id]));
  const designations = new Map((await rows(sequelize, 'SELECT id, code FROM designations')).map((d) => [d.code, d.id]));
  const scales = new Map((await rows(sequelize, 'SELECT id, code FROM pay_scales')).map((s) => [s.code, s.id]));
  const staffPassword = await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026');
  const ids = new Map();
  for (const [index, [fullName, fatherName, gender, dept, designation, employmentType, joiningDate, stage, head]] of PEOPLE.entries()) {
    const [degree, institution] = DEGREE[designation];
    const created = await createEmployee({
      fullName, fatherName, gender, cnic: `35202-${String(4100000 + index * 7919).padStart(7, '0')}-${gender === 'female' ? 2 * (index % 4 + 1) : 2 * (index % 4) + 1}`,
      dob: `${1965 + (index * 3) % 30}-${String(index % 12 + 1).padStart(2, '0')}-${String(index % 27 + 1).padStart(2, '0')}`,
      maritalStatus: index % 5 === 0 ? 'single' : 'married', phone: `+92 300 ${String(1200000 + index * 3571).slice(0, 7)}`,
      personalEmail: `${slug(fullName)}@northbridge.edu.pk`, address: `House ${index + 12}, Street ${index % 9 + 3}, Johar Town, Lahore`,
      departmentId: departments.get(dept).id, designationId: designations.get(designation), employmentType, joiningDate,
      bankName: ['HBL', 'Meezan Bank', 'UBL', 'MCB'][index % 4], bankIban: `PK${String(36 + index).padStart(2, '0')}${['HABB', 'MEZN', 'UNIL', 'MUCB'][index % 4]}${String(10000000000000 + index * 7777771).slice(0, 16).padStart(16, '0')}`,
      qualifications: [{ degree, institution, year: Number(joiningDate.slice(0, 4)) - 2, result: degree === 'PhD' ? 'Awarded' : '3.6 CGPA', hecAttested: true }],
      experiences: index % 3 === 0 ? [{ employer: 'University of Engineering & Technology', title: 'Visiting faculty', startsOn: `${Number(joiningDate.slice(0, 4)) - 3}-09-01`, endsOn: `${Number(joiningDate.slice(0, 4)) - 1}-06-30` }] : [],
    }, actor);
    ids.set(fullName, created.id);
    const [userId] = await sequelize.query(`INSERT INTO users (public_id, username, email, password_hash, full_name, phone, status, must_change_password) VALUES (:publicId, :username, :email, :hash, :name, NULL, 'active', :mustChange)`, {
      replacements: { publicId: publicId(), username: created.employeeNo.toLowerCase(), email: `${slug(fullName)}@northbridge.edu.pk`, hash: head === 'role:HR_MANAGER' ? staffPassword : await hashPassword(publicId()), name: fullName, mustChange: head === 'role:HR_MANAGER' ? 0 : 1 },
      type: QueryTypes.INSERT,
    });
    await exec(sequelize, "UPDATE employees SET user_id = :userId, status = 'active' WHERE id = :id", { userId, id: created.id });
    await exec(sequelize, "UPDATE onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id SET t.status = 'completed', t.completed_at = :joined WHERE c.employee_id = :id", { id: created.id, joined: `${joiningDate} 10:00:00` });
    await exec(sequelize, "UPDATE onboarding_checklists SET status = 'completed', completed_at = :joined WHERE employee_id = :id", { id: created.id, joined: `${joiningDate} 17:00:00` });
    if (head === 'role:HR_MANAGER') await exec(sequelize, "INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :userId, id, 'global', 0 FROM roles WHERE code = 'HR_MANAGER'", { userId });
    if (head?.startsWith('hod:')) await exec(sequelize, 'UPDATE departments SET hod_employee_id = :id WHERE code = :code', { id: created.id, code: head.slice(4) });
    if (head?.startsWith('dean:')) await exec(sequelize, 'UPDATE faculties SET dean_employee_id = :id WHERE id = :facultyId', { id: created.id, facultyId: faculties.get(head.slice(5)) });
    const bps = DESIGNATIONS[designation][0];
    await applyPayPackage(created.id, { payScaleId: scales.get(bps), payStage: stage, startsOn: '2026-07-01' }, actor);
    const fixedTerm = ['contract', 'visiting'].includes(employmentType);
    const endsOn = employmentType === 'visiting' ? '2027-01-31' : fullName === 'Mehwish Iqbal' ? '2027-01-31' : fixedTerm ? '2027-06-30' : null;
    await exec(sequelize, "INSERT INTO contracts (employee_id, contract_type, starts_on, ends_on, status) VALUES (:id, :type, :startsOn, :endsOn, 'active')",
      { id: created.id, type: employmentType === 'visiting' ? 'visiting' : fixedTerm ? 'fixed_term' : 'permanent', startsOn: employmentType === 'visiting' ? '2026-09-01' : fixedTerm ? '2026-07-01' : joiningDate, endsOn });
  }
  await exec(sequelize, "INSERT IGNORE INTO leave_balances (employee_id, leave_type_id, year, entitled_days, used_days) SELECT e.id, l.id, 2027, l.annual_days, 0 FROM employees e CROSS JOIN leave_types l WHERE e.employee_no LIKE 'EMP-%' AND l.status = 'active'");

  // Academic links: instructors (within cadre load), batch advisors.
  const teach = [['CS-101', 'Ali Hassan'], ['CS-102', 'Mehwish Iqbal'], ['GE-102', 'Sadia Noor'], ['MATH-101', 'Kashif Mehmood'],
    ['SE-BSSE11', 'Hamza Sheikh'], ['SE-BSSE12', 'Hamza Sheikh'], ['SE-BSSE13', 'Hamza Sheikh'], ['SE-BSSE14', 'Dr. Hina Javed']];
  for (const [course, person] of teach) {
    await exec(sequelize, `UPDATE class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
      SET s.instructor_employee_id = :id WHERE c.code = :course AND s.instructor_employee_id IS NULL`, { id: ids.get(person), course });
  }
  const gened = await rows(sequelize, "SELECT s.id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id WHERE c.code = 'GE-101' ORDER BY s.id");
  for (const [i, row] of gened.entries()) await exec(sequelize, 'UPDATE class_sections SET instructor_employee_id = :id WHERE id = :sid', { id: ids.get(i === 0 ? 'Dr. Maryam Khan' : 'Sadia Noor'), sid: row.id });
  const batchSections = await rows(sequelize, 'SELECT id FROM batch_sections ORDER BY id');
  for (const [i, row] of batchSections.entries()) await exec(sequelize, 'UPDATE batch_sections SET advisor_employee_id = :id WHERE id = :sid', { id: ids.get(['Ali Hassan', 'Dr. Usman Tariq', 'Mehwish Iqbal'][i % 3]), sid: row.id });

  // Attendance 1–18 Dec 2026 and leave.
  const leaveType = new Map((await rows(sequelize, 'SELECT id, code FROM leave_types')).map((t) => [t.code, t.id]));
  const leaves = [
    ['Kashif Mehmood', 'CASUAL', '2026-12-08', '2026-12-10', 'Family wedding in Faisalabad', 'approved'],
    ['Saba Khalid', 'SICK', '2026-12-14', '2026-12-15', 'Fever, medical certificate attached', 'approved'],
    ['Hamza Sheikh', 'CASUAL', '2027-02-15', '2027-02-17', 'Sister’s wedding (Mehndi and Baraat)', 'submitted'],
    ['Dr. Usman Tariq', 'EARNED', '2027-03-01', '2027-03-12', 'Conference visit and annual leave', 'submitted'],
    ['Mehwish Iqbal', 'CASUAL', '2026-12-28', '2026-12-29', 'Personal work', 'submitted'],
  ];
  for (const [person, code, from, to, reason, status] of leaves) {
    const days = (await workingDates(from, to)).length;
    await exec(sequelize, `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, days, reason, status, reviewed_by, reviewed_at)
      VALUES (:id, :typeId, :from, :to, :days, :reason, :status, :reviewer, :reviewedAt)`,
    { id: ids.get(person), typeId: leaveType.get(code), from, to, days, reason, status, reviewer: status === 'approved' ? admin?.id ?? null : null, reviewedAt: status === 'approved' ? `${from} 09:00:00` : null });
    if (status === 'approved') await exec(sequelize, 'UPDATE leave_balances SET used_days = used_days + :days WHERE employee_id = :id AND leave_type_id = :typeId AND year = :year', { days, id: ids.get(person), typeId: leaveType.get(code), year: Number(from.slice(0, 4)) });
  }
  const december = await workingDates('2026-12-01', '2026-12-18');
  for (const [index, [fullName]] of PEOPLE.entries()) {
    for (const [d, date] of december.entries()) {
      const onLeave = leaves.some(([p, , from, to, , status]) => p === fullName && status === 'approved' && date >= from && date <= to);
      let status = onLeave ? 'on_leave' : 'present';
      if (!onLeave && (index + d) % 17 === 0) status = 'late';
      if (!onLeave && fullName === 'Imran Yousaf' && date === '2026-12-11') status = 'absent';
      await exec(sequelize, "INSERT INTO staff_attendance (employee_id, attendance_date, check_in, check_out, source, status, recorded_by) VALUES (:id, :date, :checkIn, :checkOut, 'biometric', :status, NULL)", {
        id: ids.get(fullName), date, status, checkIn: status === 'present' ? `08:${String(40 + (index + d) % 20).padStart(2, '0')}:00` : status === 'late' ? '09:32:00' : null, checkOut: ['present', 'late'].includes(status) ? '16:05:00' : null,
      });
    }
  }

  // Payroll history: October and November 2026, approved by the HR manager and posted.
  await exec(sequelize, "INSERT INTO employee_loans (employee_id, loan_no, principal, remaining_balance, monthly_installment, starts_on, status) VALUES (:id, 'LN-2026-0007', 120000, 120000, 10000, '2026-10-01', 'active')", { id: ids.get('Saba Khalid') });
  const [hrUser] = await rows(sequelize, 'SELECT user_id FROM employees WHERE id = :id', { id: ids.get('Nadia Hussain') });
  for (const month of ['2026-10', '2026-11']) {
    const run = await createPayrollRun({ month }, actor);
    await calculatePayrollRun(run.id, actor);
    await exec(sequelize, "UPDATE payroll_runs SET status = 'approved', approved_by = :hr, approved_at = :at, version = version + 1 WHERE id = :id", { hr: hrUser.user_id, at: `${month}-27 15:00:00`, id: run.id });
    await exec(sequelize, "UPDATE payslips SET status = 'approved' WHERE payroll_run_id = :id", { id: run.id });
    await exec(sequelize, `UPDATE employee_loans l JOIN loan_installments i ON i.loan_id = l.id SET l.remaining_balance = GREATEST(0, l.remaining_balance - i.amount) WHERE i.payroll_run_id = :id`, { id: run.id });
    await postPayrollRun(run.id, actor);
  }

  // Recruitment pipeline on "Lecturer — Software Engineering" and fresh applicants on the CS post.
  const candidates = [
    [2, 'Areeba Shafique', 'areeba.shafique@gmail.com', '35201-5512340-8', 'MS Software Engineering (NUST)', 4, 'offered', { interview: '2026-12-09 10:00:00', score: 8.4, salary: 165000, joining: '2027-01-04' }],
    [2, 'Fahad Rasheed', 'fahad.rasheed@outlook.com', '35202-6623451-1', 'MS Computer Science (LUMS)', 3, 'selected', { interview: '2026-12-09 11:00:00', score: 7.6 }],
    [2, 'Hira Batool', 'hira.batool@yahoo.com', '34101-7734562-4', 'MS Software Engineering (COMSATS)', 2, 'interview', { interview: '2026-12-23 10:00:00' }],
    [2, 'Zeeshan Akram', 'zeeshan.akram@gmail.com', '35202-8845673-3', 'MS Information Technology (PUCIT)', 5, 'shortlisted', {}],
    [2, 'Nimra Saleem', 'nimra.saleem@gmail.com', '35200-9956784-6', 'MS Computer Science (UET)', 1, 'applied', {}],
    [2, 'Adeel Butt', 'adeel.butt@gmail.com', '35202-1067895-5', 'BS Computer Science (GCU)', 0, 'rejected', { reason: 'Does not meet the 18-year qualification requirement' }],
    [1, 'Dr. Kiran Shahzad', 'kiran.shahzad@gmail.com', '35202-2178906-2', 'PhD Computer Science (UTM Malaysia)', 6, 'applied', {}],
    [1, 'Dr. Owais Qureshi', 'owais.qureshi@gmail.com', '35202-3289017-7', 'PhD Artificial Intelligence (KAIST)', 4, 'shortlisted', {}],
  ];
  for (const [index, [vacancyId, fullName, email, cnic, qualification, years, stage, extra]] of candidates.entries()) {
    const [candidateId] = await sequelize.query('INSERT INTO candidates (full_name, email, phone, cnic, highest_qualification, experience_years) VALUES (:fullName, :email, :phone, :cnic, :qualification, :years)',
      { replacements: { fullName, email, phone: `+92 321 ${4400000 + index * 1313}`, cnic, qualification, years }, type: QueryTypes.INSERT });
    await exec(sequelize, `INSERT INTO candidate_applications (reference_no, vacancy_id, candidate_id, cover_letter, stage, interview_at, panel_score, offered_salary, offered_joining_date, rejection_reason)
      VALUES (:ref, :vacancyId, :candidateId, :cover, :stage, :interview, :score, :salary, :joining, :reason)`, {
      ref: `NBU-JOB-2026-${String(410020 + index * 37).padStart(6, '0')}`, vacancyId, candidateId, cover: 'I would like to contribute to teaching and research at Northbridge University.',
      stage, interview: extra.interview ?? null, score: extra.score ?? null, salary: extra.salary ?? null, joining: extra.joining ?? null, reason: extra.reason ?? null,
    });
  }

  // Development: appraisal cycle, training, one separation in clearance.
  await exec(sequelize, "INSERT INTO appraisal_cycles (code, name, year, starts_on, ends_on, status) VALUES ('APR-2026', 'Annual performance evaluation 2026', 2026, '2026-12-01', '2027-01-31', 'open')");
  const [cycle] = await rows(sequelize, "SELECT id FROM appraisal_cycles WHERE code = 'APR-2026'");
  const score = (t, r, s, c) => JSON.stringify([{ criterion: 'Teaching', rating: t }, { criterion: 'Research', rating: r }, { criterion: 'Service', rating: s }, { criterion: 'Conduct', rating: c }]);
  for (const [person, reviewer, scores, total, status] of [['Ali Hassan', 'Dr. Usman Tariq', score(4, 3, 4, 5), 4, 'approved'], ['Mehwish Iqbal', 'Dr. Usman Tariq', score(4, 2, 3, 4), 3.25, 'submitted'], ['Hamza Sheikh', 'Dr. Hina Javed', score(5, 3, 4, 5), 4.25, 'submitted']]) {
    await exec(sequelize, "INSERT INTO appraisals (cycle_id, employee_id, reviewer_employee_id, scores, total_rating, comments, status) VALUES (:cycle, :employee, :reviewer, :scores, :total, :comments, :status)",
      { cycle: cycle.id, employee: ids.get(person), reviewer: ids.get(reviewer), scores, total, comments: 'Consistent classroom delivery; encourage one journal submission next year.', status });
  }
  await exec(sequelize, "INSERT INTO training_programs (code, name, provider, description, starts_on, ends_on, capacity, budget, status) VALUES ('NFDP-2027', 'National Faculty Development Programme', 'NAHE, HEC', 'Four-week programme on teaching, assessment and research for newly inducted faculty.', '2027-01-18', '2027-02-12', 6, 300000, 'open'), ('OBE-2026', 'Outcome-based education workshop', 'QEC Northbridge', 'Two-day workshop on CLO/PLO mapping for programme accreditation.', '2026-11-12', '2026-11-13', 25, 80000, 'completed')");
  const [nfdp] = await rows(sequelize, "SELECT id FROM training_programs WHERE code = 'NFDP-2027'");
  for (const [person, status] of [['Mehwish Iqbal', 'approved'], ['Hamza Sheikh', 'nominated'], ['Sadia Noor', 'nominated']]) {
    await exec(sequelize, 'INSERT INTO training_nominations (program_id, employee_id, nominated_by, status) VALUES (:program, :employee, :by, :status)', { program: nfdp.id, employee: ids.get(person), by: admin?.id ?? null, status });
  }
  const [separationId] = await sequelize.query(`INSERT INTO separations (employee_id, separation_type, requested_on, last_working_day, reason, status, initiated_by, approved_by, approved_at)
    VALUES (:id, 'resigned', '2026-12-01', '2026-12-31', 'Moving to Islamabad for family reasons; resignation letter dated 1 Dec 2026.', 'clearing', :by, :by, '2026-12-03 11:00:00')`,
  { replacements: { id: ids.get('Imran Yousaf'), by: admin?.id ?? null }, type: QueryTypes.INSERT });
  for (const [code, name, status] of [['ACADEMIC', 'Academic handover', 'cleared'], ['FINANCE', 'Finance & loans', 'pending'], ['IT', 'IT and access', 'pending'], ['LIBRARY', 'Library no-demand', 'cleared'], ['HR', 'HR records and assets', 'pending']]) {
    await exec(sequelize, 'INSERT INTO separation_clearances (separation_id, office_code, office_name, status, cleared_by, cleared_at) VALUES (:separationId, :code, :name, :status, :by, :at)',
      { separationId, code, name, status, by: status === 'cleared' ? admin?.id ?? null : null, at: status === 'cleared' ? '2026-12-10 12:00:00' : null });
  }
  void ONBOARDING_TASKS;
}
