import { QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, text } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;

  await addColumns(queryInterface, 'academic_years', {
    notes: text(),
  });
  await sequelize.query(
    'UPDATE academic_years SET notes = description WHERE notes IS NULL',
    { type: QueryTypes.UPDATE },
  );

  const indexes = await queryInterface.showIndex('academic_years');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'uq_academic_year_name_ci')) {
    await queryInterface.addIndex('academic_years', ['name'], {
      name: 'uq_academic_year_name_ci',
      unique: true,
    });
  }
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_academic_year_dates')) {
    await queryInterface.addIndex('academic_years', ['start_date', 'end_date'], {
      name: 'idx_academic_year_dates',
    });
  }

  for (const [code, name] of [
    ['academic.academic_year.view', 'View academic years'],
    ['academic.academic_year.create', 'Create academic years'],
    ['academic.academic_year.update', 'Update academic years'],
    ['academic.academic_year.delete', 'Delete academic years'],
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
