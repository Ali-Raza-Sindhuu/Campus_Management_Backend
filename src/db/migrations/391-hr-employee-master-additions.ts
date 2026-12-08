import { QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, bool, createTable, fk, idColumn, json, str, text, timestamps } from '../hrMigrationHelpers.js';

const permissions = ['hr.employee.view', 'hr.employee.create', 'hr.employee.update', 'hr.employee.delete', 'hr.employee.view_sensitive', 'hr.org_unit.view', 'hr.org_unit.create', 'hr.org_unit.update', 'hr.org_unit.delete', 'hr.designation.view', 'hr.designation.create', 'hr.designation.update', 'hr.designation.delete', 'hr.document.view', 'hr.document.create', 'hr.document.update', 'hr.document.verify', 'hr.document.view_sensitive'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_employee_types', {
    id: idColumn, code: { ...str(60, false), unique: true }, name: str(150, false), category: str(40, false), is_active: bool(true), ...timestamps,
  }, [{ fields: ['is_active', 'category'], name: 'idx_hr_employee_type_active_category' }]);
  await queryInterface.sequelize.query("INSERT IGNORE INTO hr_employee_types (code,name,category,is_active,created_at,updated_at) VALUES ('PERMANENT_FACULTY','Permanent faculty','FACULTY',1,NOW(),NOW()),('VISITING_FACULTY','Visiting faculty','FACULTY',1,NOW(),NOW()),('ADMIN_STAFF','Admin staff','ADMINISTRATIVE',1,NOW(),NOW()),('SUPPORT_STAFF','Support staff','SUPPORT',1,NOW(),NOW()),('CONTRACT','Contract','TECHNICAL',1,NOW(),NOW())", { type: QueryTypes.INSERT });
  await addColumns(queryInterface, 'hr_employees', {
    employee_type_id: fk('hr_employee_types', true, 'SET NULL'), designation_id: fk('hr_designations', true, 'SET NULL'), org_unit_id: fk('org_offices', true, 'SET NULL'),
    can_teach: bool(false), can_advise: bool(false), can_supervise: bool(false), can_serve_on_committees: bool(false), subject_areas: json(), notes: text(),
  });
  await queryInterface.addIndex('hr_employees', ['employee_type_id', 'status'], { name: 'idx_hr_emp_type_status' });
  await queryInterface.addIndex('hr_employees', ['designation_id', 'status'], { name: 'idx_hr_emp_designation_status' });
  await queryInterface.addIndex('hr_employees', ['can_teach', 'can_advise', 'can_supervise', 'status'], { name: 'idx_hr_emp_capabilities' });
  await queryInterface.addColumn('hr_dependants', 'linked_student_user_id', { ...fk('users', true, 'SET NULL') });
  await queryInterface.addIndex('hr_dependants', ['linked_student_user_id'], { name: 'idx_hr_dependant_student' });
  await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES ' + permissions.map((code) => `(:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')}_description,NOW(),NOW())`).join(','), { replacements: Object.fromEntries(permissions.flatMap((code) => { const key = code.replaceAll('.', '_'); return [[key, code], [`${key}_description`, `HR master permission ${code}`]]; })), type: QueryTypes.INSERT });
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('ADMIN','SUPER_ADMIN') AND p.code IN (:permissions)", { replacements: { permissions }, type: QueryTypes.INSERT });
}

export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; }
