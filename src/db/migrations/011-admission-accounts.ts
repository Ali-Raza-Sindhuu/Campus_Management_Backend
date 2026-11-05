import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('admission_accounts'))) {
    await queryInterface.createTable('admission_accounts', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
      name: { type: DataTypes.STRING(150), allowNull: false },
      email: { type: DataTypes.STRING(190), allowNull: false, unique: true },
      phone: { type: DataTypes.STRING(30), allowNull: true },
      password_hash: { type: DataTypes.STRING(255), allowNull: false },
      account_status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'ACTIVE' },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  if (!(await queryInterface.tableExists('admission_auth_sessions'))) {
    await queryInterface.createTable('admission_auth_sessions', {
      id: { type: DataTypes.STRING(64), primaryKey: true },
      admission_account_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_accounts', key: 'id' }, onDelete: 'CASCADE' },
      expires_at: { type: DataTypes.DATE, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('admission_auth_sessions', ['admission_account_id']);
    await queryInterface.addIndex('admission_auth_sessions', ['expires_at']);
  }
  // Preserve access for accounts created by the previous admission flow. New
  // applicants use admission_accounts only; this copy is a one-time bridge.
  await queryInterface.sequelize.query(`
    INSERT IGNORE INTO admission_accounts (user_id, name, email, phone, password_hash, account_status, created_at, updated_at)
    SELECT u.id, u.name, u.email, u.phone, u.password_hash,
      IF(u.is_active = 1, 'ACTIVE', 'INACTIVE'), u.created_at, u.updated_at
    FROM users u INNER JOIN roles r ON r.id = u.role_id
    WHERE r.name = 'STUDENT' AND u.email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM admission_accounts aa WHERE aa.user_id = u.id)
  `);
}
