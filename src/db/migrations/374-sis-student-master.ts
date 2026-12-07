import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns } from '../migrationHelpers.js';

const permissions = ['sis.student.view', 'sis.student.create', 'sis.student.update', 'sis.student.delete', 'sis.student.view_sensitive', 'sis.student.export'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'student_profiles', {
    personal_phone: { type: DataTypes.STRING(30), allowNull: true },
    personal_email: { type: DataTypes.STRING(190), allowNull: true },
    current_address: { type: DataTypes.TEXT, allowNull: true },
    photo_storage_key: { type: DataTypes.STRING(255), allowNull: true },
    standing: { type: DataTypes.STRING(40), allowNull: true },
    created_from: { type: DataTypes.ENUM('ADMISSION', 'IMPORT', 'MANUAL'), allowNull: false, defaultValue: 'ADMISSION' },
    notes: { type: DataTypes.TEXT, allowNull: true },
    archived_at: { type: DataTypes.DATE, allowNull: true },
    archived_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
  });
  await queryInterface.addIndex('student_profiles', ['date_of_birth', 'last_name'], { name: 'idx_student_profiles_dob_name' });
  await queryInterface.addIndex('student_profiles', ['personal_phone'], { name: 'idx_student_profiles_personal_phone' });
  await queryInterface.addIndex('student_profiles', ['personal_email'], { name: 'idx_student_profiles_personal_email' });
  await queryInterface.addIndex('student_profiles', ['archived_at'], { name: 'idx_student_profiles_archived_at' });

  await queryInterface.createTable('sis_student_creation_keys', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    idempotency_key: { type: DataTypes.STRING(190), allowNull: false, unique: true },
    student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT' },
    created_from: { type: DataTypes.ENUM('ADMISSION', 'IMPORT', 'MANUAL'), allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_student_creation_keys', ['student_user_id'], { name: 'idx_sis_creation_keys_student' });

  await queryInterface.createTable('sis_duplicate_flags', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT' },
    candidate_student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT' },
    reason: { type: DataTypes.STRING(255), allowNull: false },
    status: { type: DataTypes.ENUM('BLOCKED', 'MERGED', 'RESOLVED'), allowNull: false, defaultValue: 'BLOCKED' },
    decided_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_duplicate_flags', ['student_user_id', 'status'], { name: 'idx_sis_duplicate_flags_student_status' });
  await queryInterface.addIndex('sis_duplicate_flags', ['candidate_student_user_id', 'status'], { name: 'idx_sis_duplicate_flags_candidate_status' });

  const now = new Date();
  for (const code of permissions) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, :description, :now, :now)',
      { replacements: { code, name: code, description: `Student Records permission ${code}`, now }, type: QueryTypes.INSERT },
    );
  }
  await queryInterface.sequelize.query(
    `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
     SELECT r.id, p.id, :now, :now FROM roles r CROSS JOIN system_permissions p
     WHERE r.name IN ('SUPER_ADMIN', 'ADMIN') AND p.code IN (:permissions)`,
    { replacements: { now, permissions }, type: QueryTypes.INSERT },
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('sis_duplicate_flags');
  await queryInterface.dropTable('sis_student_creation_keys');
  await queryInterface.removeIndex('student_profiles', 'idx_student_profiles_dob_name');
  await queryInterface.removeIndex('student_profiles', 'idx_student_profiles_personal_phone');
  await queryInterface.removeIndex('student_profiles', 'idx_student_profiles_personal_email');
  await queryInterface.removeIndex('student_profiles', 'idx_student_profiles_archived_at');
  await dropColumns(queryInterface, 'student_profiles', ['personal_phone', 'personal_email', 'current_address', 'photo_storage_key', 'standing', 'created_from', 'notes', 'archived_at', 'archived_by']);
}
