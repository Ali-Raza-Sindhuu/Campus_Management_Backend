import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

const permissions = ['sis.allocation.view', 'sis.allocation.create', 'sis.allocation.update', 'sis.allocation.delete', 'sis.allocation.preview', 'sis.allocation.commit', 'sis.allocation.move'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  const indexes = await queryInterface.showIndex('programme_cohort_sections') as Array<{ name?: string }>;
  const columns = await queryInterface.describeTable('programme_cohort_sections');
  if (!columns.gender_restriction) await queryInterface.addColumn('programme_cohort_sections', 'gender_restriction', { type: DataTypes.ENUM('MALE', 'FEMALE', 'OTHER'), allowNull: true });
  if (!columns.program_restriction_id) await queryInterface.addColumn('programme_cohort_sections', 'program_restriction_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  if (!indexes.some((index: { name?: string }) => index.name === 'idx_sis_batch_sections_status')) await queryInterface.addIndex('programme_cohort_sections', ['cohort_id', 'status', 'section_code'], { name: 'idx_sis_batch_sections_status' });
  for (const code of permissions) {
    await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,:description,NOW(),NOW())', { replacements: { code, description: `Enrollment Setup permission ${code}` }, type: QueryTypes.INSERT });
  }
  await queryInterface.sequelize.query(`INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('SUPER_ADMIN','ADMIN') AND p.code IN (:permissions)`, { replacements: { permissions }, type: QueryTypes.INSERT });
}
export async function down(): Promise<void> { /* forward-only */ }
