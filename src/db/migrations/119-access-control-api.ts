import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { ACCESS_CONTROL_PERMISSIONS, ADMIN_ACCESS_ROLES } from '../../constants/accessControl.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('system_permissions', 'code', {
    type: DataTypes.STRING(190),
    allowNull: false,
  });

  const now = new Date();
  for (const name of ADMIN_ACCESS_ROLES) {
    const [existing] = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM roles WHERE name = :name LIMIT 1',
      { replacements: { name }, type: QueryTypes.SELECT },
    );
    if (!existing) {
      await queryInterface.bulkInsert('roles', [{ name, created_at: now, updated_at: now }]);
    }
  }

  for (const permission of ACCESS_CONTROL_PERMISSIONS) {
    const [existing] = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM system_permissions WHERE code = :code LIMIT 1',
      { replacements: { code: permission.code }, type: QueryTypes.SELECT },
    );
    if (!existing) {
      await queryInterface.bulkInsert('system_permissions', [{
        code: permission.code,
        name: permission.name,
        description: null,
        created_at: now,
        updated_at: now,
      }]);
    }
  }

  const [adminRole] = await queryInterface.sequelize.query<{ id: number }>(
    "SELECT id FROM roles WHERE name = 'ADMIN' LIMIT 1",
    { type: QueryTypes.SELECT },
  );
  if (adminRole) {
    for (const permission of ACCESS_CONTROL_PERMISSIONS) {
      const [permissionRow] = await queryInterface.sequelize.query<{ id: number }>(
        'SELECT id FROM system_permissions WHERE code = :code LIMIT 1',
        { replacements: { code: permission.code }, type: QueryTypes.SELECT },
      );
      if (!permissionRow) continue;
      await queryInterface.sequelize.query(
        'INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) VALUES (:roleId, :permissionId, :now, :now)',
        { replacements: { roleId: adminRole.id, permissionId: permissionRow.id, now }, type: QueryTypes.INSERT },
      );
    }
  }
}
