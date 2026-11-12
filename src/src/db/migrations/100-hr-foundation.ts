import { QueryTypes, type QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';
import { actor, addColumns, bool, createTable, createdOnly, date, dateTime, dec, dropColumns, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

/**
 * HR foundation: settings, organisation (offices, grades, designations, establishment), employee number formats and
 * registry, a sensitive-access log, and the password-change columns on users.
 */
export const HR_CATEGORIES = ['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT'] as const;
export const ACADEMIC_RANKS = ['LECTURER', 'ASSISTANT_PROFESSOR', 'ASSOCIATE_PROFESSOR', 'PROFESSOR', 'INSTRUCTOR', 'LAB_ENGINEER', 'RESEARCH_ASSOCIATE', 'TEACHING_ASSISTANT', 'VISITING_FACULTY', 'ADJUNCT_FACULTY'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_settings', {
    id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, allow_self_approval: bool(false), document_expiry_warning_days: uint(false, 30), contract_expiry_warning_days: uint(false, 60), probation_warning_days: uint(false, 30),
    retirement_age: uint(true), default_notice_period_days: uint(true), standard_weekly_hours: uint(true), visiting_faculty_fte_weight: dec(4, 2, true), staff_password_min_length: uint(false, 10), updated_by: actor(), ...timestamps,
  });
  await createTable(queryInterface, 'org_offices', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(180, false), parent_office_id: fk('org_offices', true, 'SET NULL'), office_type: enumOf(['ADMINISTRATIVE', 'SERVICE', 'RESEARCH_CENTRE', 'OTHER'], false, 'ADMINISTRATIVE'), head_user_id: actor(), is_active: bool(true), ...timestamps,
  });
  await createTable(queryInterface, 'hr_grades', { id: idColumn, code: { ...str(40, false), unique: true }, name: str(120, false), category: enumOf(HR_CATEGORIES), level_order: uint(false, 1), is_active: bool(true), ...timestamps });
  await createTable(queryInterface, 'hr_designations', {
    id: idColumn, code: { ...str(40, false), unique: true }, title: str(150, false), category: enumOf(HR_CATEGORIES), academic_rank: enumOf(ACADEMIC_RANKS, true), default_grade_id: fk('hr_grades', true, 'SET NULL'), is_teaching: bool(false), is_active: bool(true), ...timestamps,
  }, [{ fields: ['category', 'is_active'], name: 'idx_designation_category' }]);
  await createTable(queryInterface, 'hr_positions', {
    id: idColumn, code: { ...str(40, false), unique: true }, designation_id: fk('hr_designations'), department_id: fk('departments', true, 'SET NULL'), academic_unit_id: fk('academic_units', true, 'SET NULL'), office_id: fk('org_offices', true, 'SET NULL'), grade_id: fk('hr_grades', true, 'SET NULL'),
    sanctioned_headcount: uint(false, 1), status: enumOf(['PLANNED', 'APPROVED', 'FROZEN', 'ABOLISHED'], false, 'APPROVED'), reports_to_position_id: fk('hr_positions', true, 'SET NULL'), effective_from: date(false), effective_until: date(), notes: text(), created_by: actor(), ...timestamps,
  }, [{ fields: ['department_id', 'status'], name: 'idx_position_department' }, { fields: ['academic_unit_id', 'status'], name: 'idx_position_unit' }, { fields: ['office_id', 'status'], name: 'idx_position_office' }]);
  await createTable(queryInterface, 'hr_employee_number_formats', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(150, false), template: str(160, false), sequence_scope: enumOf(['GLOBAL', 'YEAR', 'CATEGORY', 'CATEGORY_YEAR'], false, 'YEAR'), sequence_start: uint(false, 1), applies_to_categories: json(),
    effective_from: date(false), effective_until: date(), status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'), created_by: actor(), ...timestamps,
  });
  await createTable(queryInterface, 'hr_employee_number_sequences', { id: idColumn, format_id: fk('hr_employee_number_formats', false, 'CASCADE'), scope_key: str(120, false), last_value: uint(false, 0), ...timestamps }, [{ fields: ['format_id', 'scope_key'], name: 'uq_hr_number_sequence_scope', unique: true }]);
  await createTable(queryInterface, 'hr_employee_number_registry', {
    id: idColumn, employee_number: { ...str(60, false), unique: true }, format_id: fk('hr_employee_number_formats', true, 'SET NULL'), scope_key: str(120), sequence_value: uint(true), employee_id: uint(true),
    status: enumOf(['ASSIGNED', 'VOID'], false, 'ASSIGNED'), void_reason: str(500), issued_by: actor(), issued_at: dateTime(false), ...timestamps,
  }, [{ fields: ['employee_id'], name: 'idx_hr_number_registry_employee' }]);
  await createTable(queryInterface, 'hr_sensitive_access_log', {
    id: idColumn, actor_user_id: fk('users', false, 'CASCADE'), resource_type: str(60, false), resource_id: str(64), field_group: enumOf(['SALARY', 'BANK', 'IDENTITY', 'MEDICAL', 'DISCIPLINARY'], false, 'IDENTITY'), action: str(60, false), ip: str(64), ...createdOnly,
  }, [{ fields: ['actor_user_id', 'created_at'], name: 'idx_hr_access_actor' }, { fields: ['resource_type', 'resource_id'], name: 'idx_hr_access_resource' }]);
  await addColumns(queryInterface, 'users', { must_change_password: bool(false), password_changed_at: dateTime() });
  const now = new Date();
  await queryInterface.sequelize.query('INSERT IGNORE INTO hr_settings (id, allow_self_approval, document_expiry_warning_days, contract_expiry_warning_days, probation_warning_days, staff_password_min_length, created_at, updated_at) VALUES (1, 0, 30, 60, 30, 10, :now, :now)', { replacements: { now }, type: QueryTypes.INSERT });
  const [format] = await queryInterface.sequelize.query<{ id: number }>("SELECT id FROM hr_employee_number_formats WHERE code = 'EMP-DEFAULT'", { type: QueryTypes.SELECT });
  if (!format) await queryInterface.bulkInsert('hr_employee_number_formats', [{ code: 'EMP-DEFAULT', name: 'Default employee number', template: 'EMP-{YYYY}-{SEQ:4}', sequence_scope: 'YEAR', sequence_start: 1, effective_from: '2023-01-01', status: 'PUBLISHED', created_at: now, updated_at: now }]);
  void text;
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_sensitive_access_log', 'hr_employee_number_registry', 'hr_employee_number_sequences', 'hr_employee_number_formats', 'hr_positions', 'hr_designations', 'hr_grades', 'org_offices', 'hr_settings']);
  await dropColumns(queryInterface, 'users', ['password_changed_at', 'must_change_password']);
}
