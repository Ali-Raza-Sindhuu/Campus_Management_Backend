import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns } from '../migrationHelpers.js';

const permissions = ['sis.document.view', 'sis.document.upload', 'sis.document.verify', 'sis.document.delete'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('student_documents', 'storage_key', { type: DataTypes.STRING(500), allowNull: false });
  await addColumns(queryInterface, 'student_documents', {
    status: { type: DataTypes.ENUM('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'NEEDS_ORIGINAL'), allowNull: false, defaultValue: 'PENDING' },
    original_sighted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    expiry_date: { type: DataTypes.DATEONLY, allowNull: true },
    verifier_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    source_application_document_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
  });
  await queryInterface.addIndex('student_documents', ['student_user_id', 'status'], { name: 'idx_student_documents_status' });
  await queryInterface.addIndex('student_documents', ['expiry_date'], { name: 'idx_student_documents_expiry' });
  await queryInterface.addIndex('student_documents', ['source_application_document_id'], { unique: true, name: 'uq_student_documents_admission_source' });
  await queryInterface.createTable('sis_student_document_versions', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    student_document_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'student_documents', key: 'id' }, onDelete: 'CASCADE' },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, storage_key: { type: DataTypes.STRING(500), allowNull: false }, original_name: { type: DataTypes.STRING(255), allowNull: false }, mime_type: { type: DataTypes.STRING(100), allowNull: false }, size_bytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, uploaded_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('sis_student_document_versions', ['student_document_id', 'version'], { unique: true, name: 'uq_sis_student_document_version' });
  const now = new Date();
  for (const code of permissions) await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :code, :description, :now, :now)', { replacements: { code, description: `Student Records permission ${code}`, now }, type: QueryTypes.INSERT });
  await queryInterface.sequelize.query(`INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) SELECT r.id, p.id, :now, :now FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('SUPER_ADMIN','ADMIN') AND p.code IN (:permissions)`, { replacements: { now, permissions }, type: QueryTypes.INSERT });
}

export async function down(queryInterface: QueryInterface): Promise<void> { await queryInterface.dropTable('sis_student_document_versions'); await queryInterface.removeIndex('student_documents', 'uq_student_documents_admission_source'); await queryInterface.removeIndex('student_documents', 'idx_student_documents_expiry'); await queryInterface.removeIndex('student_documents', 'idx_student_documents_status'); }
