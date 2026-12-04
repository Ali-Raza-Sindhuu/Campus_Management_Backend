import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, str, uint } from '../migrationHelpers.js';

type IndexRow = { name: string };

async function addIndexIfMissing(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  if (!(await queryInterface.tableExists('admission_document_types'))) {
    await queryInterface.createTable('admission_document_types', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: str(80, false),
      name: str(150, false),
      allowed_mime_types: { type: DataTypes.JSON, allowNull: false },
      maximum_size_bytes: uint(false),
      is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_document_types', ['code'], 'uq_admission_document_type_code', true);
  await addIndexIfMissing(queryInterface, 'admission_document_types', ['is_active'], 'idx_admission_document_type_active');

  await sequelize.query(
    `INSERT IGNORE INTO admission_document_types
       (code, name, allowed_mime_types, maximum_size_bytes, is_active, created_at, updated_at)
     VALUES
       ('PHOTOGRAPH','Photograph','["image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('SIGNATURE','Signature','["image/jpeg","image/png"]',1048576,1,NOW(),NOW()),
       ('IDENTITY','Identity Document','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('CNIC','CNIC','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('GUARDIAN_CNIC','Guardian CNIC','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('MATRIC_CERTIFICATE','Matric Certificate','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('MATRIC_TRANSCRIPT','Matric Transcript','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('INTERMEDIATE_CERTIFICATE','Intermediate Certificate','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('INTERMEDIATE_TRANSCRIPT','Intermediate Transcript','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('PREVIOUS_DEGREE','Previous Degree','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW()),
       ('ADDITIONAL','Additional Document','["application/pdf","image/jpeg","image/png"]',5242880,1,NOW(),NOW())`,
    { type: QueryTypes.INSERT },
  );

  if (!(await queryInterface.tableExists('admission_document_checklist_items'))) {
    await queryInterface.createTable('admission_document_checklist_items', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cycle_id: fk('admission_sessions', false, 'CASCADE'),
      program_admission_session_id: fk('program_admission_sessions', true, 'CASCADE'),
      document_type_id: fk('admission_document_types', false, 'RESTRICT'),
      is_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      allowed_mime_types: { type: DataTypes.JSON, allowNull: true },
      maximum_size_bytes: uint(true),
      condition: { type: DataTypes.JSON, allowNull: true },
      instructions: DataTypes.TEXT,
      display_order: uint(false),
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_document_checklist_items', ['cycle_id', 'program_admission_session_id', 'display_order'], 'idx_admission_document_checklist');

  await addColumns(queryInterface, 'application_documents', {
    checklist_item_id: fk('admission_document_checklist_items', true, 'SET NULL'),
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    reviewer_id: fk('users', true, 'SET NULL'),
    assigned_at: { type: DataTypes.DATE, allowNull: true },
    reason_code: str(80),
    scan_status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDING' },
    scanned_at: { type: DataTypes.DATE, allowNull: true },
  });
  await addIndexIfMissing(queryInterface, 'application_documents', ['application_id', 'checklist_item_id', 'is_active'], 'idx_admission_document_active');
  await addIndexIfMissing(queryInterface, 'application_documents', ['reviewer_id', 'verification_status'], 'idx_admission_document_reviewer');

  if (!(await queryInterface.tableExists('admission_application_document_versions'))) {
    await queryInterface.createTable('admission_application_document_versions', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      document_id: fk('application_documents', false, 'CASCADE'),
      application_id: fk('admission_applications', false, 'CASCADE'),
      checklist_item_id: fk('admission_document_checklist_items', true, 'SET NULL'),
      version: uint(false),
      file_path: str(500, false),
      original_filename: str(255, false),
      mime_type: str(100, false),
      file_size: uint(false),
      uploaded_by: fk('users', true, 'SET NULL'),
      uploaded_at: { type: DataTypes.DATE, allowNull: false },
      status: str(40, false),
      reason_code: str(80),
      scan_status: str(20, false),
      reviewed_by: fk('users', true, 'SET NULL'),
      reviewed_at: { type: DataTypes.DATE, allowNull: true },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_application_document_versions', ['document_id', 'version'], 'idx_admission_document_version');

  const permissions = [
    ...['view', 'review'].map((action) => [`admission.document.${action}`, `Admission document ${action}`] as const),
    ['assign', 'Admission scrutiny assign'],
  ] as const;
  for (const [code, name] of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
       FROM roles role
       JOIN system_permissions permission ON permission.code = :code
       WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('admission_application_document_versions').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'checklist_item_id').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'version').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'is_active').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'reviewer_id').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'assigned_at').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'reason_code').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'scan_status').catch(() => undefined);
  await queryInterface.removeColumn('application_documents', 'scanned_at').catch(() => undefined);
  await queryInterface.dropTable('admission_document_checklist_items').catch(() => undefined);
  await queryInterface.dropTable('admission_document_types').catch(() => undefined);
}
