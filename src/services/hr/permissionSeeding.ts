import { QueryTypes, type QueryInterface } from 'sequelize';
import { permissionName } from '../../constants/hrPermissions.js';

/** Idempotent permission and role-permission seeding used by every HR migration that introduces permission codes. */
export async function seedPermissions(queryInterface: QueryInterface, codes: readonly string[], roleMap: Record<string, readonly string[]>, descriptions: Record<string, string> = {}): Promise<void> {
  const sequelize = queryInterface.sequelize; const now = new Date();
  for (const code of codes) {
    const [existing] = await sequelize.query<{ id: number }>('SELECT id FROM system_permissions WHERE code = :code', { replacements: { code }, type: QueryTypes.SELECT });
    if (!existing) await queryInterface.bulkInsert('system_permissions', [{ code, name: permissionName(code), description: descriptions[code] ?? null, created_at: now, updated_at: now }]);
  }
  for (const [roleName, roleCodes] of Object.entries(roleMap)) {
    let [role] = await sequelize.query<{ id: number }>('SELECT id FROM roles WHERE name = :name', { replacements: { name: roleName }, type: QueryTypes.SELECT });
    if (!role) {
      if (['SUPER_ADMIN', 'ADMIN'].includes(roleName)) continue; // never create the administrator roles here
      if (roleName.length > 30) throw new Error(`Role name too long: ${roleName}`);
      await queryInterface.bulkInsert('roles', [{ name: roleName, created_at: now, updated_at: now }]);
      [role] = await sequelize.query<{ id: number }>('SELECT id FROM roles WHERE name = :name', { replacements: { name: roleName }, type: QueryTypes.SELECT });
    }
    for (const code of roleCodes) {
      const [permission] = await sequelize.query<{ id: number }>('SELECT id FROM system_permissions WHERE code = :code', { replacements: { code }, type: QueryTypes.SELECT });
      if (!permission) continue;
      await sequelize.query('INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) VALUES (:roleId, :permissionId, :now, :now)', { replacements: { roleId: role.id, permissionId: permission.id, now }, type: QueryTypes.INSERT });
    }
  }
}
