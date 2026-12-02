import { QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const indexes = await queryInterface.showIndex('course_offerings');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_course_offering_status_term')) {
    await queryInterface.addIndex('course_offerings', ['status', 'semester_id'], {
      name: 'idx_course_offering_status_term',
    });
  }

  for (const [code, name] of [
    ['academic.offering.view', 'View course offerings'],
    ['academic.offering.create', 'Create course offerings'],
    ['academic.offering.update', 'Update course offerings'],
    ['academic.offering.delete', 'Delete course offerings'],
  ] as const) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
