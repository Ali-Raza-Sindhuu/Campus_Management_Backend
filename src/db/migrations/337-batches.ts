import { QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  await addColumns(queryInterface, 'programme_cohorts', {
    specialization_id: fk('academic_specializations', true, 'RESTRICT'),
    default_advisor_employee_id: fk('hr_employees', true, 'SET NULL'),
  });
  await sequelize.query(
    'UPDATE programme_cohorts SET entry_semester_number = COALESCE(entry_semester_number, 1)',
    { type: QueryTypes.UPDATE },
  );

  const indexes = await queryInterface.showIndex('programme_cohorts');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_cohort_program_specialization')) {
    await queryInterface.addIndex('programme_cohorts', ['program_id', 'specialization_id', 'status'], {
      name: 'idx_cohort_program_specialization',
    });
  }
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'uq_cohort_program_name')) {
    await queryInterface.addIndex('programme_cohorts', ['program_id', 'name'], {
      name: 'uq_cohort_program_name',
      unique: true,
    });
  }

  for (const [code, name] of [
    ['academic.batch.view', 'View academic batches'],
    ['academic.batch.create', 'Create academic batches'],
    ['academic.batch.update', 'Update academic batches'],
    ['academic.batch.delete', 'Delete academic batches'],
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
