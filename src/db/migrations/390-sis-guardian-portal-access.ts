import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

const permissions = ['sis.guardian_access.view', 'sis.guardian_access.invite', 'sis.guardian_access.update', 'sis.guardian_access.revoke'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.addColumn('sis_guardians', 'password_hash', { type: DataTypes.STRING(255), allowNull: true });
  await queryInterface.addColumn('sis_guardians', 'portal_status', { type: DataTypes.ENUM('INVITED', 'ACTIVE', 'REVOKED'), allowNull: false, defaultValue: 'INVITED' });
  await queryInterface.addColumn('sis_guardians', 'verified_at', { type: DataTypes.DATE, allowNull: true });
  await queryInterface.createTable('sis_guardian_portal_access', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    guardian_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'sis_guardians', key: 'id' }, onDelete: 'CASCADE' },
    student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
    status: { type: DataTypes.ENUM('INVITED', 'ACTIVE', 'REVOKED'), allowNull: false, defaultValue: 'INVITED' },
    permissions: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    invitation_hash: { type: DataTypes.STRING(128), allowNull: true },
    invitation_expires_at: { type: DataTypes.DATE, allowNull: true },
    invited_by_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
    consent_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    consented_at: { type: DataTypes.DATE, allowNull: true },
    consented_by_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
    revoked_at: { type: DataTypes.DATE, allowNull: true },
    revoked_by_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
    created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addConstraint('sis_guardian_portal_access', { fields: ['guardian_id', 'student_user_id'], type: 'unique', name: 'uq_sis_guardian_portal_access_link' });
  await queryInterface.addIndex('sis_guardian_portal_access', ['guardian_id', 'status'], { name: 'idx_sis_guardian_portal_guardian_status' });
  await queryInterface.addIndex('sis_guardian_portal_access', ['student_user_id', 'status'], { name: 'idx_sis_guardian_portal_student_status' });
  await queryInterface.createTable('sis_guardian_verification_codes', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, guardian_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'sis_guardians', key: 'id' }, onDelete: 'CASCADE' },
    code_hash: { type: DataTypes.STRING(128), allowNull: false }, channel: { type: DataTypes.ENUM('PHONE', 'EMAIL'), allowNull: false }, expires_at: { type: DataTypes.DATE, allowNull: false }, attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 }, consumed_at: { type: DataTypes.DATE, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_guardian_verification_codes', ['guardian_id', 'expires_at'], { name: 'idx_sis_guardian_codes_expiry' });
  await queryInterface.createTable('sis_guardian_portal_sessions', {
    id: { type: DataTypes.STRING(128), primaryKey: true }, guardian_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'sis_guardians', key: 'id' }, onDelete: 'CASCADE' }, expires_at: { type: DataTypes.DATE, allowNull: false }, created_at: { type: DataTypes.DATE, allowNull: false }, last_used_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_guardian_portal_sessions', ['guardian_id', 'expires_at'], { name: 'idx_sis_guardian_sessions_expiry' });
  await queryInterface.createTable('sis_guardian_consent_records', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, access_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'sis_guardian_portal_access', key: 'id' }, onDelete: 'CASCADE' }, student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' }, guardian_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'sis_guardians', key: 'id' }, onDelete: 'CASCADE' }, purpose: { type: DataTypes.STRING(120), allowNull: false }, text_version: { type: DataTypes.STRING(60), allowNull: false }, channel: { type: DataTypes.STRING(40), allowNull: false }, consented_by_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' }, consented_at: { type: DataTypes.DATE, allowNull: false }, revoked_at: { type: DataTypes.DATE, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_guardian_consent_records', ['access_id', 'revoked_at'], { name: 'idx_sis_guardian_consent_active' });
  const now = new Date();
  for (const code of permissions) await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,:description,:now,:now)', { replacements: { code, description: `Guardian portal permission ${code}`, now }, type: QueryTypes.INSERT });
  await queryInterface.sequelize.query('INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN (\'SUPER_ADMIN\',\'ADMIN\') AND p.code IN (:permissions)', { replacements: { permissions }, type: QueryTypes.INSERT });
}

export async function down(queryInterface: QueryInterface): Promise<void> { await queryInterface.dropTable('sis_guardian_consent_records'); await queryInterface.dropTable('sis_guardian_portal_sessions'); await queryInterface.dropTable('sis_guardian_verification_codes'); await queryInterface.dropTable('sis_guardian_portal_access'); await queryInterface.removeColumn('sis_guardians', 'verified_at'); await queryInterface.removeColumn('sis_guardians', 'portal_status'); await queryInterface.removeColumn('sis_guardians', 'password_hash'); }
