import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, text } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  await addColumns(queryInterface, 'academic_registration_windows', {
    notes: text(),
  });
  await queryInterface.changeColumn('academic_registration_windows', 'min_credit_hours', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await queryInterface.changeColumn('academic_registration_windows', 'max_credit_hours', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });

  await queryInterface.changeColumn('academic_registration_windows', 'status', {
    type: DataTypes.ENUM('DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED'),
    allowNull: false,
    defaultValue: 'DRAFT',
  });

  const indexes = await queryInterface.showIndex('academic_registration_windows');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_registration_window_scope_time')) {
    await queryInterface.addIndex(
      'academic_registration_windows',
      ['term_id', 'program_id', 'batch_id', 'status', 'opens_at', 'closes_at'],
      { name: 'idx_registration_window_scope_time' },
    );
  }

  for (const [code, name] of [
    ['academic.registration_window.view', 'View registration windows'],
    ['academic.registration_window.create', 'Create registration windows'],
    ['academic.registration_window.update', 'Update registration windows'],
    ['academic.registration_window.delete', 'Delete registration windows'],
  ] as const) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN','ADMIN','ACADEMIC_MANAGER','ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
