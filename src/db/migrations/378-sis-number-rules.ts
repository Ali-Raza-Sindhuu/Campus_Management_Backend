import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

const permissions = ['sis.number_rule.view', 'sis.number_rule.create', 'sis.number_rule.update', 'sis.number_rule.delete', 'sis.number_rule.preview', 'sis.number_rule.reserve'];
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('student_id_formats', 'identifier_type', { type: DataTypes.ENUM('STUDENT_ID', 'ROLL_NUMBER', 'ID_CARD'), allowNull: false, defaultValue: 'STUDENT_ID' });
  await queryInterface.changeColumn('student_id_formats', 'sequence_scope', { type: DataTypes.ENUM('GLOBAL', 'YEAR', 'SESSION', 'PROGRAM_SESSION', 'PROGRAM_YEAR', 'BATCH', 'INTAKE_YEAR'), allowNull: false, defaultValue: 'PROGRAM_SESSION' });
  await queryInterface.addColumn('student_id_formats', 'version_number', { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 });
  await queryInterface.addColumn('student_id_formats', 'supersedes_format_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  await queryInterface.addColumn('student_id_formats', 'issued_count', { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 });
  await queryInterface.addColumn('student_id_formats', 'reset_policy', { type: DataTypes.ENUM('NEVER', 'YEARLY'), allowNull: false, defaultValue: 'NEVER' });
  await queryInterface.addIndex('student_id_formats', ['identifier_type', 'status', 'effective_from'], { name: 'idx_sis_number_formats_active' });
  await queryInterface.createTable('sis_reserved_numbers', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, kind: { type: DataTypes.ENUM('REGISTRATION_NUMBER', 'ROLL_NUMBER', 'ID_CARD_NUMBER'), allowNull: false }, number_value: { type: DataTypes.STRING(80), allowNull: false, unique: true }, reason: { type: DataTypes.STRING(500), allowNull: false }, reserved_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, status: { type: DataTypes.ENUM('RESERVED', 'RELEASED'), allowNull: false, defaultValue: 'RESERVED' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_reserved_numbers', ['kind', 'status'], { name: 'idx_sis_reserved_numbers_kind_status' });
  const now = new Date(); for (const code of permissions) await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,:description,:now,:now)', { replacements: { code, description: `Enrollment Setup permission ${code}`, now }, type: QueryTypes.INSERT });
  await queryInterface.sequelize.query(`INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,:now,:now FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('SUPER_ADMIN','ADMIN') AND p.code IN (:permissions)`, { replacements: { now, permissions }, type: QueryTypes.INSERT });
}
export async function down(queryInterface: QueryInterface): Promise<void> { await queryInterface.dropTable('sis_reserved_numbers'); await queryInterface.removeIndex('student_id_formats', 'idx_sis_number_formats_active'); }
