import { QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, bool, createTable, dateTime, enumOf, fk, idColumn, json, money, percent, str, timestamps, uint } from '../hrMigrationHelpers.js';

const permissions = ['hr.pay_scale.view', 'hr.pay_scale.create', 'hr.pay_scale.update', 'hr.pay_scale.delete', 'hr.salary.view', 'hr.salary.create', 'hr.salary.update', 'hr.salary.delete', 'hr.salary.view_sensitive', 'hr.salary.approve', 'hr.loan.view', 'hr.loan.create', 'hr.loan.update', 'hr.loan.delete', 'hr.loan.approve', 'hr.loan.apply', 'hr.loan.settle', 'hr.loan.cancel', 'hr.tax.view', 'hr.tax.create', 'hr.tax.update', 'hr.tax.delete', 'hr.tax.approve', 'hr.tax.preview'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_pay_scales', { id: idColumn, code: { ...str(40, false), unique: true }, name: str(150, false), grade: str(40, false), minimum_basic: money(false), maximum_basic: money(false), annual_increment_rule: json(false), status: enumOf(['DRAFT', 'ACTIVE', 'ARCHIVED'], false, 'DRAFT'), ...timestamps }, [{ fields: ['status', 'grade'], name: 'idx_hr_pay_scale_status_grade' }]);
  await createTable(queryInterface, 'hr_tax_slabs', { id: idColumn, tax_year: str(20, false), lower_bound: money(false), upper_bound: money(true), rate: percent(false), fixed_amount: money(false, 0), ...timestamps }, [{ fields: ['tax_year', 'lower_bound'], name: 'uq_hr_tax_slab_year_lower', unique: true }]);
  await createTable(queryInterface, 'hr_tax_exemptions', { id: idColumn, tax_year: str(20, false), code: str(50, false), name: str(150, false), amount: money(false), status: enumOf(['ACTIVE', 'INACTIVE'], false, 'ACTIVE'), ...timestamps }, [{ fields: ['tax_year', 'code'], name: 'uq_hr_tax_exemption', unique: true }]);
  await createTable(queryInterface, 'hr_loan_policies', { id: idColumn, loan_type: enumOf(['LOAN', 'ADVANCE']), max_multiple_basic: uint(false, 1), max_concurrent: uint(false, 1), max_installments: uint(false, 12), status: enumOf(['ACTIVE', 'INACTIVE'], false, 'ACTIVE'), ...timestamps });
  await addColumns(queryInterface, 'hr_salary_components', { pays_on_attendance: bool(false), employer_percent: percent(true), ceiling_amount: money(true), formula_variables: json() });
  await addColumns(queryInterface, 'hr_compensations', { pay_scale_id: fk('hr_pay_scales', true, 'SET NULL'), component_overrides: json(), increment_request_id: str(190) });
  await queryInterface.addIndex('hr_compensations', ['employee_id', 'effective_from', 'effective_until'], { name: 'idx_hr_compensation_overlap' });
  await addColumns(queryInterface, 'hr_loan_installments', { deducted_at: dateTime(), payroll_run_id: fk('hr_payroll_runs', true, 'SET NULL') });
  await queryInterface.addIndex('hr_loan_installments', ['loan_id', 'due_period'], { name: 'uq_hr_loan_due_period', unique: true }).catch(() => undefined);
  await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES ' + permissions.map((code) => `(:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')}_description,NOW(),NOW())`).join(','), { replacements: Object.fromEntries(permissions.flatMap((code) => { const key = code.replaceAll('.', '_'); return [[key, code], [`${key}_description`, `HR payroll setup permission ${code}`]]; })), type: QueryTypes.INSERT });
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('ADMIN','SUPER_ADMIN') AND p.code IN (:permissions)", { replacements: { permissions }, type: QueryTypes.INSERT });
}

export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; }
