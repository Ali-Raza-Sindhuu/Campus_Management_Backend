import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { ADMIN_ACCESS_ROLES } from '../../constants/accessControl.js';

const timestamps = {
  created_at: { type: DataTypes.DATE, allowNull: false },
  updated_at: { type: DataTypes.DATE, allowNull: false },
};

function displayName(code: string): string {
  return code.toLowerCase().split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('access_groups'))) {
    await queryInterface.createTable('access_groups', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: { type: DataTypes.STRING(60), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      is_system: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
      ...timestamps,
    });
  }

  if (!(await queryInterface.tableExists('access_group_members'))) {
    await queryInterface.createTable('access_group_members', {
      group_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'access_groups', key: 'id' }, onDelete: 'CASCADE' },
      user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
      assigned_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
      assigned_at: { type: DataTypes.DATE, allowNull: false },
      ...timestamps,
    }, { uniqueKeys: { access_group_member_unique: { fields: ['group_id', 'user_id'] } } });
    await queryInterface.addIndex('access_group_members', ['user_id']);
  }

  if (!(await queryInterface.tableExists('access_group_permissions'))) {
    await queryInterface.createTable('access_group_permissions', {
      group_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'access_groups', key: 'id' }, onDelete: 'CASCADE' },
      permission_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'system_permissions', key: 'id' }, onDelete: 'CASCADE' },
      ...timestamps,
    }, { uniqueKeys: { access_group_permission_unique: { fields: ['group_id', 'permission_id'] } } });
    await queryInterface.addIndex('access_group_permissions', ['permission_id']);
  }

  const now = new Date();
  for (const roleCode of ADMIN_ACCESS_ROLES) {
    const [role] = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM roles WHERE name = :roleCode LIMIT 1',
      { replacements: { roleCode }, type: QueryTypes.SELECT },
    );
    if (!role) continue;

    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO access_groups (code, name, is_system, created_at, updated_at) VALUES (:code, :name, 1, :now, :now)',
      { replacements: { code: `ROLE_${roleCode}`, name: displayName(roleCode), now }, type: QueryTypes.INSERT },
    );
    const [group] = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM access_groups WHERE code = :code LIMIT 1',
      { replacements: { code: `ROLE_${roleCode}` }, type: QueryTypes.SELECT },
    );
    if (!group) continue;

    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO access_group_members (group_id, user_id, assigned_at, created_at, updated_at)
       SELECT :groupId, u.id, :now, :now, :now FROM users u WHERE u.role_id = :roleId`,
      { replacements: { groupId: group.id, roleId: role.id, now }, type: QueryTypes.INSERT },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO access_group_permissions (group_id, permission_id, created_at, updated_at)
       SELECT :groupId, rp.permission_id, :now, :now
       FROM role_permissions rp
       JOIN system_permissions sp ON sp.id = rp.permission_id
       WHERE rp.role_id = :roleId AND sp.code LIKE 'admin.page:%'`,
      { replacements: { groupId: group.id, roleId: role.id, now }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const table of ['access_group_permissions', 'access_group_members', 'access_groups']) {
    if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
  }
}
