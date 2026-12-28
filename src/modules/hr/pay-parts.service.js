import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { plural } from '../../shared/lib/plural.js';
import { audit } from '../identity/index.js';
import { PACKAGE } from './payroll.service.js';

/** Parts of a salary besides the BPS package — docs/13 §11.0 HR21: the list of parts, and who gets an extra one. */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const refuse = (message) => new AppError(409, 'INVALID_STATE', message);
const isStandard = (code) => PACKAGE.some((part) => part.code === code);
const update = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.UPDATE });
const NOW = '(s.ends_on IS NULL OR s.ends_on >= CURDATE())';

const mustPart = async (id) => {
  const part = await selectOne(`SELECT c.id, c.code, c.name, c.component_type, c.calculation, c.taxable, c.default_amount, c.status,
      (SELECT COUNT(DISTINCT s.employee_id) FROM employee_salary_structures s WHERE s.component_id = c.id AND ${NOW}) AS employees FROM salary_components c WHERE c.id = :id`, { id }, ['employees']);
  if (!part) throw notFound('Salary part');
  return part;
};
const checkAmount = (path, calculation, amount) => { if (calculation === 'percent' && Number(amount) > 100) throw invalid(path, 'A percentage goes up to 100.'); };

export async function createSalaryPart(input, actor) {
  const code = input.code.toUpperCase();
  if (await selectOne('SELECT id FROM salary_components WHERE code = :code', { code })) throw invalid('code', `${code} already exists.`);
  checkAmount('defaultAmount', input.calculation, input.defaultAmount);
  const basic = input.calculation === 'percent' ? await selectOne("SELECT id FROM salary_components WHERE code = 'BASIC'") : null;
  const id = await insertRow('salary_components', { ...input, code, taxable: Number(input.taxable), baseComponentId: basic?.id ?? null, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'salary_component', entityId: id, after: { ...input, code }, context: actor.context });
  return mustPart(id);
}

/** The code and the way it is counted stay, because payslips already use them. */
export async function updateSalaryPart(id, input, actor) {
  const before = await mustPart(id);
  checkAmount('defaultAmount', before.calculation, input.defaultAmount);
  if (input.status === 'inactive' && isStandard(before.code)) throw refuse(`${before.code} belongs to the standard pay package, so it stays in use.`);
  if (input.status === 'inactive' && before.employees) throw refuse(`${plural(before.employees, 'employee')} still ${before.employees === 1 ? 'gets' : 'get'} this part. End it for them first.`);
  await update('UPDATE salary_components SET name = :name, taxable = :taxable, default_amount = :defaultAmount, status = :status WHERE id = :id', { ...input, taxable: Number(input.taxable), id });
  await audit({ userId: actor.userId, action: 'update', entityType: 'salary_component', entityId: id, before, after: input, context: actor.context });
  return mustPart(id);
}

export async function giveSalaryPart(input, actor) {
  const [employee, part] = await Promise.all([
    selectOne("SELECT id FROM employees WHERE id = :id AND status IN ('onboarding','active','on_leave','suspended')", { id: input.employeeId }),
    selectOne("SELECT id, code, name, calculation FROM salary_components WHERE id = :id AND status = 'active'", { id: input.componentId }),
  ]);
  if (!employee) throw invalid('employeeId', 'Choose an employee who works here.');
  if (!part) throw invalid('componentId', 'Choose a part that is in use.');
  if (part.code === 'BASIC') throw invalid('componentId', 'Basic pay comes from the pay scale. Use "Apply package".');
  if (!(Number(input.amount) > 0)) throw invalid('amount', 'Enter an amount above 0.');
  checkAmount('amount', part.calculation, input.amount);
  if (input.endsOn && input.endsOn < input.startsOn) throw invalid('endsOn', 'It cannot end before it starts.');
  const same = await selectOne(`SELECT starts_on, ends_on FROM employee_salary_structures WHERE employee_id = :employeeId AND component_id = :componentId
    AND starts_on <= COALESCE(:endsOn, '9999-12-31') AND COALESCE(ends_on, '9999-12-31') >= :startsOn LIMIT 1`, { ...input, endsOn: input.endsOn ?? null });
  if (same) throw invalid('componentId', `This employee already gets "${part.name}" in that time. End it first.`);
  const id = await insertRow('employee_salary_structures', { employeeId: input.employeeId, componentId: input.componentId, amount: input.amount, startsOn: input.startsOn, endsOn: input.endsOn ?? null });
  await audit({ userId: actor.userId, action: 'assign', entityType: 'employee_salary_structure', entityId: id, after: input, context: actor.context });
  return listEmployeeParts(input.employeeId);
}

/** The last day of a part. A part that has not started yet is taken away. */
export async function endSalaryPart(id, endsOn, actor) {
  const row = await selectOne('SELECT s.id, s.employee_id, s.starts_on, s.ends_on, c.code FROM employee_salary_structures s JOIN salary_components c ON c.id = s.component_id WHERE s.id = :id', { id });
  if (!row) throw notFound('Salary part');
  if (row.code === 'BASIC') throw refuse('Basic pay ends with a new pay package or a separation.');
  if (row.endsOn && String(row.endsOn).slice(0, 10) < endsOn) throw invalid('endsOn', `It already ends on ${String(row.endsOn).slice(0, 10)}.`);
  if (String(row.startsOn).slice(0, 10) > endsOn) await sequelize.query('DELETE FROM employee_salary_structures WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE });
  else await update('UPDATE employee_salary_structures SET ends_on = :endsOn WHERE id = :id', { id, endsOn });
  await audit({ userId: actor.userId, action: 'end', entityType: 'employee_salary_structure', entityId: id, before: row, after: { endsOn }, context: actor.context });
  return listEmployeeParts(row.employeeId);
}

export const listEmployeeParts = (employeeId) => select(`SELECT s.id, s.component_id, s.amount, s.starts_on, s.ends_on, c.code, c.name, c.component_type, c.calculation FROM employee_salary_structures s
  JOIN salary_components c ON c.id = s.component_id WHERE s.employee_id = :employeeId AND ${NOW} ORDER BY c.component_type, c.code <> 'BASIC', c.id`, { employeeId });
