import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/auth.service.js';
import { createPayrollJournal } from '../finance/index.js';

/** Pay sub-part of HR — BPS placement, monthly runs, docs/13 §11.0 rules HR11–HR13. */

const conflict = (message, code = 'VALIDATION_FAILED') => new AppError(409, code, message);
const money = (value) => Math.round(Number(value) * 100) / 100;
export const VARIANCE_FLAG = 0.10;

/**
 * Standard package applied from a BPS placement (A-710b "Apply BPS package"):
 * basic from the scale, house rent 45 % and medical 10 % of basic, fixed conveyance, provident fund 8.33 % of basic for
 * permanent and tenure-track staff, EOBI employee share (1 % of the 40,000 minimum wage).
 */
export const PACKAGE = [
  { code: 'BASIC', amount: (basic) => basic },
  { code: 'HRA', amount: () => 45 },
  { code: 'MEDICAL', amount: () => 10 },
  { code: 'CONVEYANCE', amount: () => 5000 },
  { code: 'PF', amount: () => 8.33, only: ['permanent', 'tenure_track'] },
  { code: 'EOBI', amount: () => 400 },
];

export async function payrollSetup() {
  const [components, scales, employees, taxSlabs, structures, loans] = await Promise.all([
    select(`SELECT c.id, c.code, c.name, c.component_type, c.calculation, c.taxable, c.default_amount, c.base_component_id, b.code AS base_code, c.status
      FROM salary_components c LEFT JOIN salary_components b ON b.id = c.base_component_id ORDER BY c.component_type, c.id`),
    select(`SELECT s.id, s.code, s.name, s.min_salary, s.annual_increment, s.max_salary, s.effective_from, s.status,
      (SELECT COUNT(*) FROM employees e WHERE e.pay_scale_id = s.id AND e.status IN ('onboarding','active','on_leave')) AS employees FROM pay_scales s ORDER BY s.min_salary`),
    select(`SELECT e.id, e.employee_no, e.full_name, e.employment_type, e.status, e.pay_scale_id, e.pay_stage, ps.code AS pay_scale_code,
        ps.min_salary + ps.annual_increment * COALESCE(e.pay_stage, 0) AS basic_pay,
        (SELECT COUNT(*) FROM employee_salary_structures s WHERE s.employee_id = e.id AND (s.ends_on IS NULL OR s.ends_on >= CURDATE())) AS components
      FROM employees e LEFT JOIN pay_scales ps ON ps.id = e.pay_scale_id WHERE e.status IN ('onboarding','active','on_leave','suspended') ORDER BY e.full_name`),
    select('SELECT id, fiscal_year, min_amount, max_amount, fixed_amount, rate FROM tax_slabs ORDER BY fiscal_year DESC, min_amount'),
    select(`SELECT s.id, s.employee_id, s.component_id, s.amount, s.starts_on, s.ends_on, e.employee_no, e.full_name, c.code AS component_code, c.name AS component_name, c.calculation
      FROM employee_salary_structures s JOIN employees e ON e.id = s.employee_id JOIN salary_components c ON c.id = s.component_id
      WHERE s.ends_on IS NULL OR s.ends_on >= CURDATE() ORDER BY e.full_name, c.component_type, c.id`),
    select(`SELECT l.id, l.loan_no, l.employee_id, l.principal, l.remaining_balance, l.monthly_installment, l.starts_on, l.status, e.employee_no, e.full_name
      FROM employee_loans l JOIN employees e ON e.id = l.employee_id ORDER BY l.status, e.full_name`),
  ]);
  return { components, scales, employees, taxSlabs, structures, loans };
}

export async function savePayScale(input, actor, id = null) {
  if (input.maxSalary < input.minSalary) throw new AppError(422, 'VALIDATION_FAILED', 'Maximum must be at least the minimum.', [{ path: 'maxSalary', message: 'Maximum must be at least the minimum.' }]);
  if (id) {
    await sequelize.query('UPDATE pay_scales SET name = :name, min_salary = :minSalary, annual_increment = :annualIncrement, max_salary = :maxSalary, effective_from = :effectiveFrom WHERE id = :id',
      { replacements: { ...input, id }, type: QueryTypes.UPDATE });
  } else {
    if (await selectOne('SELECT id FROM pay_scales WHERE code = :code', input)) throw conflict('A pay scale with this code already exists.');
    [id] = await sequelize.query("INSERT INTO pay_scales (code, name, min_salary, annual_increment, max_salary, effective_from, status) VALUES (:code, :name, :minSalary, :annualIncrement, :maxSalary, :effectiveFrom, 'active')",
      { replacements: input, type: QueryTypes.INSERT });
  }
  await audit({ userId: actor.userId, action: 'save', entityType: 'pay_scale', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT * FROM pay_scales WHERE id = :id', { id });
}

/** Places an employee on a scale/stage and replaces their open structure with the standard package from `startsOn`. */
export async function applyPayPackage(employeeId, input, actor) {
  const [employee, scale] = await Promise.all([
    selectOne('SELECT id, employment_type, status FROM employees WHERE id = :employeeId', { employeeId }),
    selectOne("SELECT id, code, min_salary, annual_increment, max_salary FROM pay_scales WHERE id = :payScaleId AND status = 'active'", input),
  ]);
  if (!employee) throw notFound('Employee not found');
  if (!scale) throw new AppError(422, 'VALIDATION_FAILED', 'Choose an active pay scale.', [{ path: 'payScaleId', message: 'Choose an active pay scale.' }]);
  const basic = money(Number(scale.minSalary) + Number(scale.annualIncrement) * Number(input.payStage));
  if (basic > Number(scale.maxSalary)) throw conflict(`Stage ${input.payStage} passes the ${scale.code} maximum of ${Number(scale.maxSalary).toLocaleString('en-PK')}.`);
  const components = await select("SELECT id, code FROM salary_components WHERE status = 'active' AND code IN (:codes)", { codes: PACKAGE.map((p) => p.code) });
  const byCode = new Map(components.map((c) => [c.code, c.id]));
  const missing = PACKAGE.filter((p) => !byCode.has(p.code)).map((p) => p.code);
  if (missing.length) throw conflict(`Set up these salary components first: ${missing.join(', ')}.`);
  const standard = [...byCode.values()]; // extra parts given to this person stay as they are (HR21)
  await sequelize.transaction(async (transaction) => {
    await sequelize.query('UPDATE employees SET pay_scale_id = :payScaleId, pay_stage = :payStage, version = version + 1 WHERE id = :employeeId',
      { replacements: { ...input, employeeId }, transaction, type: QueryTypes.UPDATE });
    await sequelize.query('DELETE FROM employee_salary_structures WHERE employee_id = :employeeId AND component_id IN (:standard) AND starts_on >= :startsOn', { replacements: { employeeId, standard, startsOn: input.startsOn }, transaction, type: QueryTypes.DELETE });
    await sequelize.query('UPDATE employee_salary_structures SET ends_on = DATE_SUB(:startsOn, INTERVAL 1 DAY) WHERE employee_id = :employeeId AND component_id IN (:standard) AND (ends_on IS NULL OR ends_on >= :startsOn)',
      { replacements: { employeeId, standard, startsOn: input.startsOn }, transaction, type: QueryTypes.UPDATE });
    for (const part of PACKAGE) {
      if (part.only && !part.only.includes(employee.employmentType)) continue;
      await sequelize.query('INSERT INTO employee_salary_structures (employee_id, component_id, amount, starts_on) VALUES (:employeeId, :componentId, :amount, :startsOn)',
        { replacements: { employeeId, componentId: byCode.get(part.code), amount: part.amount(basic), startsOn: input.startsOn }, transaction, type: QueryTypes.INSERT });
    }
  });
  await audit({ userId: actor.userId, action: 'apply_pay_package', entityType: 'employee', entityId: employeeId, after: { ...input, basic }, context: actor.context });
  return { employeeId, basic };
}

export async function listPayrollRuns() {
  return select(`SELECT r.id, r.month, r.fiscal_year, r.status, r.employee_count, r.gross_total, r.deductions_total, r.tax_total, r.net_total,
      r.calculated_at, r.approved_at, r.posted_at, r.version, c.full_name AS calculated_by_name, a.full_name AS approved_by_name
    FROM payroll_runs r LEFT JOIN users c ON c.id = r.calculated_by LEFT JOIN users a ON a.id = r.approved_by ORDER BY r.month DESC`);
}

/** Pakistani fiscal year for a payroll month: July–June. */
export const fiscalYearOf = (month) => {
  const [year, mm] = month.split('-').map(Number);
  return mm >= 7 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
};

export async function createPayrollRun(input, actor) {
  if (await selectOne('SELECT id FROM payroll_runs WHERE month = :month', input)) throw conflict(`A payroll run for ${input.month} already exists.`);
  const fiscalYear = input.fiscalYear ?? fiscalYearOf(input.month);
  const [id] = await sequelize.query("INSERT INTO payroll_runs (month, fiscal_year, status) VALUES (:month, :fiscalYear, 'draft')", { replacements: { month: input.month, fiscalYear }, type: QueryTypes.INSERT });
  await audit({ userId: actor.userId, action: 'create', entityType: 'payroll_run', entityId: id, after: { month: input.month, fiscalYear }, context: actor.context });
  return getPayrollRun(id);
}

export async function getPayrollRun(id) {
  const run = await selectOne(`SELECT r.*, c.full_name AS calculated_by_name, a.full_name AS approved_by_name FROM payroll_runs r
    LEFT JOIN users c ON c.id = r.calculated_by LEFT JOIN users a ON a.id = r.approved_by WHERE r.id = :id`, { id });
  if (!run) throw notFound('Payroll run not found');
  const [payslips, lines, journal] = await Promise.all([
    select(`SELECT p.id, p.payslip_no, p.employee_id, p.paid_days, p.absent_days, p.gross, p.deductions, p.tax, p.net, p.previous_net, p.status,
        e.employee_no, e.full_name, d.name AS department_name, g.title AS designation_title
      FROM payslips p JOIN employees e ON e.id = p.employee_id JOIN departments d ON d.id = e.department_id JOIN designations g ON g.id = e.designation_id
      WHERE p.payroll_run_id = :id ORDER BY e.full_name`, { id }),
    select('SELECT l.payslip_id, l.line_code, l.description, l.line_type, l.amount FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id WHERE p.payroll_run_id = :id ORDER BY l.payslip_id, l.id', { id }),
    selectOne("SELECT id, entry_no, status FROM journal_entries WHERE source_type = 'payroll_run' AND source_id = :id", { id }),
  ]);
  const bySlip = new Map();
  for (const line of lines) bySlip.set(line.payslipId, [...(bySlip.get(line.payslipId) ?? []), line]);
  for (const slip of payslips) {
    slip.lines = bySlip.get(slip.id) ?? [];
    const previous = slip.previousNet === null ? null : Number(slip.previousNet);
    slip.variance = previous ? (Number(slip.net) - previous) / previous : null;
    slip.flagged = slip.variance !== null && Math.abs(slip.variance) > VARIANCE_FLAG;
  }
  return { ...run, payslips, journal, flagged: payslips.filter((slip) => slip.flagged).length };
}

/** HR11 — proration for joiners, absence deduction from the register, tax by slab, loan recovery. Recalculation allowed until approval. */
export async function calculatePayrollRun(id, actor) {
  const run = await selectOne('SELECT * FROM payroll_runs WHERE id = :id', { id });
  if (!run) throw notFound('Payroll run not found');
  if (!['draft', 'calculated'].includes(run.status)) throw conflict('An approved or posted payroll run cannot be recalculated.');
  const monthStart = `${run.month}-01`;
  const [y, m] = run.month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthEnd = `${run.month}-${String(daysInMonth).padStart(2, '0')}`;
  const previousMonth = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const employees = await select(`SELECT e.id, e.employee_no, e.joining_date FROM employees e WHERE e.status IN ('active','on_leave') AND e.joining_date <= :monthEnd ORDER BY e.employee_no`, { monthEnd });
  if (!employees.length) throw conflict('No active employees are eligible for this payroll month.');
  await sequelize.transaction(async (transaction) => {
    const q = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, transaction, type });
    await q('DELETE FROM payslips WHERE payroll_run_id = :id', { id }, QueryTypes.DELETE);
    await q('DELETE FROM loan_installments WHERE payroll_run_id = :id', { id }, QueryTypes.DELETE);
    const totals = { gross: 0, deductions: 0, tax: 0, net: 0, count: 0 };
    for (const employee of employees) {
      const structures = await q(`SELECT es.amount, sc.id AS component_id, sc.code, sc.name, sc.component_type, sc.calculation, sc.taxable, sc.base_component_id
        FROM employee_salary_structures es JOIN salary_components sc ON sc.id = es.component_id
        WHERE es.employee_id = :employeeId AND es.starts_on <= :monthEnd AND (es.ends_on IS NULL OR es.ends_on >= :monthStart) AND sc.status = 'active'
        ORDER BY sc.calculation = 'percent', sc.code <> 'BASIC', sc.id`, { employeeId: employee.id, monthStart, monthEnd });
      if (!structures.length) continue;
      const joined = String(employee.joiningDate).slice(0, 10);
      const employedDays = joined > monthStart ? daysInMonth - Number(joined.slice(8, 10)) + 1 : daysInMonth;
      const factor = employedDays / daysInMonth;
      const [{ absent }] = await q("SELECT COUNT(*) AS absent FROM staff_attendance WHERE employee_id = :employeeId AND status = 'absent' AND attendance_date BETWEEN :monthStart AND :monthEnd",
        { employeeId: employee.id, monthStart, monthEnd });
      const amounts = new Map();
      const lines = [];
      let annualTaxable = 0;
      for (const row of structures) {
        const base = (row.base_component_id ? amounts.get(Number(row.base_component_id)) : amounts.get('BASIC')) ?? { full: 0, paid: 0 };
        const full = row.calculation === 'percent' ? base.full * Number(row.amount) / 100 : Number(row.amount);
        const earning = row.component_type === 'allowance';
        const amount = money(row.calculation === 'percent' ? base.paid * Number(row.amount) / 100 : earning ? full * factor : full);
        amounts.set(Number(row.component_id), { full, paid: amount });
        if (row.code === 'BASIC') amounts.set('BASIC', { full, paid: amount });
        if (earning && row.taxable) annualTaxable += full * 12;
        lines.push({ code: row.code, name: row.name, type: earning ? 'earning' : 'deduction', amount });
      }
      let gross = lines.filter((l) => l.type === 'earning').reduce((n, l) => n + l.amount, 0);
      const absentDays = Number(absent);
      if (absentDays > 0) lines.push({ code: 'ABSENCE', name: `Unpaid absence (${absentDays} day${absentDays === 1 ? '' : 's'})`, type: 'deduction', amount: money(gross / employedDays * absentDays) });
      const [slab] = await q('SELECT min_amount, fixed_amount, rate FROM tax_slabs WHERE fiscal_year = :fiscalYear AND min_amount <= :annual AND (max_amount IS NULL OR max_amount >= :annual) ORDER BY min_amount DESC LIMIT 1',
        { fiscalYear: run.fiscalYear, annual: annualTaxable });
      const tax = slab ? money((Number(slab.fixed_amount) + Math.max(0, annualTaxable - Number(slab.min_amount)) * Number(slab.rate)) / 12 * factor) : 0;
      if (tax > 0) lines.push({ code: 'TAX', name: 'Income tax (salaried slab)', type: 'tax', amount: tax });
      const loans = await q("SELECT id, loan_no, remaining_balance, monthly_installment FROM employee_loans WHERE employee_id = :employeeId AND status = 'active' AND starts_on <= :monthEnd",
        { employeeId: employee.id, monthEnd });
      const installments = [];
      for (const loan of loans) {
        const amount = money(Math.min(Number(loan.remaining_balance), Number(loan.monthly_installment)));
        if (amount > 0) { installments.push({ loanId: loan.id, amount }); lines.push({ code: 'LOAN', name: `Loan recovery ${loan.loan_no}`, type: 'deduction', amount }); }
      }
      gross = money(gross);
      const deductions = money(lines.filter((l) => l.type === 'deduction').reduce((n, l) => n + l.amount, 0));
      const net = money(gross - deductions - tax);
      if (net < 0) throw conflict(`Deductions exceed gross pay for employee ${employee.employeeNo}.`);
      const [prev] = await q(`SELECT p.net FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id WHERE p.employee_id = :employeeId AND r.month = :previousMonth`, { employeeId: employee.id, previousMonth });
      const [payslipId] = await q(`INSERT INTO payslips (payroll_run_id, employee_id, paid_days, absent_days, payslip_no, gross, deductions, tax, net, previous_net, status)
        VALUES (:id, :employeeId, :paidDays, :absentDays, :payslipNo, :gross, :deductions, :tax, :net, :previousNet, 'draft')`, {
        id, employeeId: employee.id, paidDays: employedDays - absentDays, absentDays, payslipNo: `PS-${run.month.replace('-', '')}-${employee.employeeNo}`,
        gross, deductions, tax, net, previousNet: prev?.net ?? null,
      }, QueryTypes.INSERT);
      for (const line of lines) await q('INSERT INTO payslip_lines (payslip_id, line_code, description, line_type, amount) VALUES (:payslipId, :code, :name, :type, :amount)', { payslipId, ...line }, QueryTypes.INSERT);
      for (const item of installments) await q('INSERT INTO loan_installments (loan_id, payroll_run_id, amount) VALUES (:loanId, :id, :amount)', { ...item, id }, QueryTypes.INSERT);
      Object.assign(totals, { gross: totals.gross + gross, deductions: totals.deductions + deductions, tax: totals.tax + tax, net: totals.net + net, count: totals.count + 1 });
    }
    if (!totals.count) throw conflict('No eligible employee has a salary structure for this month. Apply a pay package first.');
    await q(`UPDATE payroll_runs SET status = 'calculated', employee_count = :count, gross_total = :gross, deductions_total = :deductions, tax_total = :tax, net_total = :net,
      calculated_at = NOW(3), calculated_by = :userId, version = version + 1 WHERE id = :id`, { ...totals, userId: actor.userId, id }, QueryTypes.UPDATE);
  });
  await audit({ userId: actor.userId, action: 'calculate', entityType: 'payroll_run', entityId: id, after: { status: 'calculated' }, context: actor.context });
  return getPayrollRun(id);
}

/** HR12 — a second person approves. */
export async function approvePayrollRun(id, version, actor) {
  const run = await selectOne('SELECT id, status, version, calculated_by FROM payroll_runs WHERE id = :id', { id });
  if (!run) throw notFound('Payroll run not found');
  if (run.status !== 'calculated') throw conflict('Calculate the payroll before approval.');
  if (Number(run.calculatedBy) === Number(actor.userId)) throw conflict('The person who calculated this payroll cannot approve it. Ask another approver.', 'SEGREGATION_OF_DUTIES');
  await sequelize.transaction(async (transaction) => {
    const [, affected] = await sequelize.query("UPDATE payroll_runs SET status = 'approved', approved_by = :userId, approved_at = NOW(3), version = version + 1 WHERE id = :id AND version = :version AND status = 'calculated'",
      { replacements: { id, version, userId: actor.userId }, transaction, type: QueryTypes.UPDATE });
    if (!affected) throw conflict('This payroll run changed. Reload and try again.', 'VERSION_CONFLICT');
    await sequelize.query("UPDATE payslips SET status = 'approved' WHERE payroll_run_id = :id", { replacements: { id }, transaction, type: QueryTypes.UPDATE });
    await sequelize.query(`UPDATE employee_loans l JOIN loan_installments i ON i.loan_id = l.id
      SET l.status = IF(l.remaining_balance - i.amount <= 0, 'paid', 'active'), l.remaining_balance = GREATEST(0, l.remaining_balance - i.amount) WHERE i.payroll_run_id = :id`,
    { replacements: { id }, transaction, type: QueryTypes.UPDATE });
  });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'payroll_run', entityId: id, before: { status: 'calculated' }, after: { status: 'approved' }, context: actor.context });
  return getPayrollRun(id);
}

/** Approved runs post a draft journal to Finance (stand-in until Finance is signed off), then the run is `posted`. */
export async function postPayrollRun(id, actor) {
  const run = await selectOne('SELECT id, status FROM payroll_runs WHERE id = :id', { id });
  if (!run) throw notFound('Payroll run not found');
  if (run.status === 'posted') throw conflict('This payroll run is already posted.');
  const journal = await createPayrollJournal(id, actor);
  await sequelize.query("UPDATE payroll_runs SET status = 'posted', posted_at = NOW(3), version = version + 1 WHERE id = :id AND status = 'approved'", { replacements: { id }, type: QueryTypes.UPDATE });
  await sequelize.query("UPDATE payslips SET status = 'posted' WHERE payroll_run_id = :id", { replacements: { id }, type: QueryTypes.UPDATE });
  await audit({ userId: actor.userId, action: 'post', entityType: 'payroll_run', entityId: id, after: { journalId: journal.id }, context: actor.context });
  return getPayrollRun(id);
}
