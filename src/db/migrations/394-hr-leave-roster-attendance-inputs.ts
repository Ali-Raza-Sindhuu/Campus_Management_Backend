import { QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, enumOf, fk, idColumn, json, str, timestamps, uint } from '../hrMigrationHelpers.js';

const permissions = ['hr.leave_policy.view', 'hr.leave_policy.create', 'hr.leave_policy.update', 'hr.leave_policy.delete', 'hr.leave.view', 'hr.leave.create', 'hr.leave.update', 'hr.leave.delete', 'hr.leave.approve', 'hr.leave.adjust', 'hr.leave.carry_forward', 'hr.shift.view', 'hr.shift.create', 'hr.shift.update', 'hr.shift.delete', 'hr.shift.assign', 'hr.attendance_input.view', 'hr.attendance_input.create', 'hr.attendance_input.import', 'hr.attendance_input.update'];
export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_leave_balances', { period_year: uint(true) });
  await addColumns(queryInterface, 'hr_employee_shifts', { department_id: uint(true) });
  await createTable(queryInterface, 'hr_attendance_import_rows', { id: idColumn, import_id: fk('hr_attendance_imports', false, 'CASCADE'), row_number: uint(false), employee_id: fk('hr_employees', true, 'SET NULL'), attendance_date: str(10), status: str(20), check_in: str(10), check_out: str(10), errors: json(), result_status: enumOf(['VALID', 'INVALID', 'IMPORTED'], false, 'VALID'), ...timestamps }, [{ fields: ['import_id', 'row_number'], name: 'uq_hr_att_import_row', unique: true }]);
  await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES ' + permissions.map((code) => `(:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')}_description,NOW(),NOW())`).join(','), { replacements: Object.fromEntries(permissions.flatMap((code) => { const key = code.replaceAll('.', '_'); return [[key, code], [`${key}_description`, `HR leave and attendance permission ${code}`]]; })), type: QueryTypes.INSERT });
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('ADMIN','SUPER_ADMIN') AND p.code IN (:permissions)", { replacements: { permissions }, type: QueryTypes.INSERT });
}
export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; }
