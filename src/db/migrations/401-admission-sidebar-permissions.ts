import type { QueryInterface } from 'sequelize';

const permissionActions = ['view', 'create', 'update', 'delete'] as const;
const permissionPrefixes = [
  'admission.document_checklist',
  'admission.fee_setup',
  'admission.merit',
] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  for (const prefix of permissionPrefixes) {
    for (const action of permissionActions) {
      const code = `${prefix}.${action}`;
      const name = `Admission ${prefix.slice('admission.'.length).replaceAll('_', ' ')} ${action}`;
      await queryInterface.sequelize.query(
        'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
        { replacements: { code, name } },
      );
      await queryInterface.sequelize.query(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
         SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role
         JOIN system_permissions permission ON permission.code = :code
         WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
        { replacements: { code } },
      );
    }
  }
}

export async function down(): Promise<void> {
  // Permission rows are retained because they may have been assigned to custom roles.
}
