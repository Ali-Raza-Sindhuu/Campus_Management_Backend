import { DataTypes, type QueryInterface } from 'sequelize';

const timestamps = {
  created_at: { type: DataTypes.DATE, allowNull: false },
  updated_at: { type: DataTypes.DATE, allowNull: false },
};

export async function up(queryInterface: QueryInterface): Promise<void> {
  const createAccountTable = async (tableName: string, numberColumn: string, statusDefault: string) => {
    if (await queryInterface.tableExists(tableName)) return;
    await queryInterface.createTable(tableName, {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
      [numberColumn]: { type: DataTypes.STRING(40), allowNull: true, unique: true },
      account_status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: statusDefault },
      ...timestamps,
    });
    await queryInterface.addIndex(tableName, ['account_status']);
  };

  await createAccountTable('students_user', 'student_number', 'ACTIVE');
  await createAccountTable('teachers_user', 'employee_number', 'ACTIVE');
  await createAccountTable('administration_user', 'staff_number', 'ACTIVE');

  if (!(await queryInterface.tableExists('system_permissions'))) {
    await queryInterface.createTable('system_permissions', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: { type: DataTypes.STRING(100), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(150), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      ...timestamps,
    });
  }
  if (!(await queryInterface.tableExists('role_permissions'))) {
    await queryInterface.createTable('role_permissions', {
      role_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'roles', key: 'id' }, onDelete: 'CASCADE' },
      permission_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'system_permissions', key: 'id' }, onDelete: 'CASCADE' },
      ...timestamps,
    }, { uniqueKeys: { role_permission_unique: { fields: ['role_id', 'permission_id'] } } });
  }
  if (!(await queryInterface.tableExists('user_role_assignments'))) {
    await queryInterface.createTable('user_role_assignments', {
      user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
      role_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'roles', key: 'id' }, onDelete: 'CASCADE' },
      assigned_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
      assigned_at: { type: DataTypes.DATE, allowNull: false },
      ...timestamps,
    }, { uniqueKeys: { user_role_unique: { fields: ['user_id', 'role_id'] } } });
  }
  if (!(await queryInterface.tableExists('audit_logs'))) {
    await queryInterface.createTable('audit_logs', {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      actor_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
      action: { type: DataTypes.STRING(100), allowNull: false },
      entity_type: { type: DataTypes.STRING(100), allowNull: false },
      entity_id: { type: DataTypes.STRING(64), allowNull: true },
      metadata: { type: DataTypes.JSON, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('audit_logs', ['entity_type', 'entity_id']);
    await queryInterface.addIndex('audit_logs', ['actor_user_id']);
  }

  await queryInterface.sequelize.query(`
    INSERT IGNORE INTO students_user (user_id, account_status, created_at, updated_at)
    SELECT u.id, IF(u.is_active = 1, 'ACTIVE', 'INACTIVE'), u.created_at, u.updated_at
    FROM users u INNER JOIN roles r ON r.id = u.role_id WHERE r.name = 'STUDENT'
  `);
  await queryInterface.sequelize.query(`
    INSERT IGNORE INTO administration_user (user_id, account_status, created_at, updated_at)
    SELECT u.id, IF(u.is_active = 1, 'ACTIVE', 'INACTIVE'), u.created_at, u.updated_at
    FROM users u INNER JOIN roles r ON r.id = u.role_id WHERE r.name IN ('SUPER_ADMIN', 'ADMIN')
  `);
  await queryInterface.sequelize.query(`
    INSERT IGNORE INTO user_role_assignments (user_id, role_id, assigned_at, created_at, updated_at)
    SELECT u.id, u.role_id, u.created_at, u.created_at, u.updated_at FROM users u
  `);
}
