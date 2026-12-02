import { QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  for (const [code, name] of [
    ['academic.timetable.view', 'View academic timetables'],
    ['academic.timetable.create', 'Create academic timetable slots'],
    ['academic.timetable.update', 'Update academic timetable slots'],
    ['academic.timetable.validate', 'Validate academic timetable drafts'],
    ['academic.timetable.publish', 'Publish academic timetable slots'],
    ['academic.timetable.cancel', 'Cancel academic timetable slots'],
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
