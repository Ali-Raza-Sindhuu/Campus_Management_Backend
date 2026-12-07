import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, fk, idColumn, timestamps, uint, text, json, enumOf } from '../migrationHelpers.js';

const permissions = ['sis.clearance.view', 'sis.clearance.clear', 'sis.graduation.approve'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'sis_clearance_templates', {
    id: idColumn,
    program_id: fk('programs', true, 'SET NULL'),
    purpose: enumOf(['GRADUATION', 'WITHDRAWAL']),
    name: { type: DataTypes.STRING(160), allowNull: false },
    items: json(false),
    status: enumOf(['DRAFT', 'ACTIVE', 'ARCHIVED'], false, 'DRAFT'),
    version: uint(false, 1),
    created_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [
    { fields: ['program_id', 'purpose', 'status'], name: 'idx_sis_clearance_template_program' },
  ]);
  await createTable(queryInterface, 'sis_clearance_instances', {
    id: idColumn,
    student_user_id: fk('users'),
    template_id: fk('sis_clearance_templates'),
    purpose: enumOf(['GRADUATION', 'WITHDRAWAL']),
    status: enumOf(['PENDING', 'CLEARED', 'BLOCKED'], false, 'PENDING'),
    created_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [
    { fields: ['student_user_id', 'purpose'], name: 'uq_sis_clearance_student_purpose', unique: true },
    { fields: ['student_user_id', 'status'], name: 'idx_sis_clearance_instance_status' },
  ]);
  await createTable(queryInterface, 'sis_clearance_items', {
    id: idColumn,
    instance_id: fk('sis_clearance_instances', false, 'CASCADE'),
    office: { type: DataTypes.STRING(50), allowNull: false },
    owner_role: { type: DataTypes.STRING(80), allowNull: false },
    automatic: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: enumOf(['PENDING', 'CLEARED', 'BLOCKED'], false, 'PENDING'),
    reason: text(true),
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    cleared_by: fk('users', true, 'SET NULL'),
    cleared_at: { type: DataTypes.DATE, allowNull: true },
    ...timestamps,
  }, [
    { fields: ['instance_id', 'office'], name: 'uq_sis_clearance_instance_office', unique: true },
    { fields: ['office', 'status'], name: 'idx_sis_clearance_item_office_status' },
  ]);
  await createTable(queryInterface, 'sis_degree_classification_rules', {
    id: idColumn,
    min_cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: false },
    max_cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
    classification: { type: DataTypes.STRING(80), allowNull: false },
    status: enumOf(['DRAFT', 'ACTIVE', 'ARCHIVED'], false, 'DRAFT'),
    version: uint(false, 1),
    created_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['status', 'min_cgpa'], name: 'idx_sis_degree_classification_status' }]);
  await addColumns(queryInterface, 'graduation_applications', {
    term_id: fk('semesters', true, 'SET NULL'),
    classification: { type: DataTypes.STRING(80), allowNull: true },
    graduation_date: { type: DataTypes.DATEONLY, allowNull: true },
    final_transcript_id: fk('student_transcripts', true, 'SET NULL'),
    deactivation_at: { type: DataTypes.DATE, allowNull: true },
    deactivated_at: { type: DataTypes.DATE, allowNull: true },
  });
  for (const code of permissions) {
    await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,:description,NOW(),NOW())', { replacements: { code, description: `Student Lifecycle permission ${code}` } });
  }
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('SUPER_ADMIN','ADMIN') AND p.code IN ('sis.clearance.view','sis.clearance.clear','sis.graduation.approve')");
}

export async function down(): Promise<void> { /* forward-only */ }
