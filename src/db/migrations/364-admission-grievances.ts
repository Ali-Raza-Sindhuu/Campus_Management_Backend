import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, dropTables, fk, idColumn, json, str, text, timestamps, uint } from '../migrationHelpers.js';

async function addIndexIfMissing(
  queryInterface: QueryInterface,
  table: string,
  fields: string[],
  name: string,
  unique: boolean,
): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as Array<{ name: string }>;
  if (!indexes.some((index) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'admission_grievance_types', {
    id: idColumn,
    code: { ...str(40, false), unique: true },
    name: str(150, false),
    sla_hours: uint(false, 72),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    ...timestamps,
  });
  await queryInterface.sequelize.query(
    `INSERT IGNORE INTO admission_grievance_types (code,name,sla_hours,is_active,created_at,updated_at) VALUES
      ('MERIT_CALCULATION','Merit calculation',72,1,NOW(),NOW()),
      ('DOCUMENT_REJECTION','Document rejection',48,1,NOW(),NOW()),
      ('TEST_MARKS_RECHECK','Test marks recheck',72,1,NOW(),NOW()),
      ('INTERVIEW','Interview',72,1,NOW(),NOW()),
      ('FEE_OR_REFUND','Fee or refund',48,1,NOW(),NOW()),
      ('OTHER','Other',96,1,NOW(),NOW())`,
  );

  await createTable(queryInterface, 'admission_grievances', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    applicant_id: fk('admission_applicants', true, 'SET NULL'),
    type: {
      type: DataTypes.ENUM('MERIT_CALCULATION', 'DOCUMENT_REJECTION', 'TEST_MARKS_RECHECK', 'INTERVIEW', 'FEE_OR_REFUND', 'OTHER'),
      allowNull: false,
    },
    description: text(false),
    attachments: json(),
    status: {
      type: DataTypes.ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED', 'ESCALATED'),
      allowNull: false,
      defaultValue: 'OPEN',
    },
    assigned_to: fk('users', true, 'SET NULL'),
    sla_due_at: { type: DataTypes.DATE, allowNull: false },
    escalated_at: { type: DataTypes.DATE, allowNull: true },
    decision_note: text(),
    resolved_at: { type: DataTypes.DATE, allowNull: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });
  await addIndexIfMissing(queryInterface, 'admission_grievances', ['status', 'sla_due_at'], 'idx_admission_grievance_status_sla', false);
  await addIndexIfMissing(queryInterface, 'admission_grievances', ['application_id', 'type', 'status'], 'idx_admission_grievance_application', false);

  await createTable(queryInterface, 'admission_grievance_comments', {
    id: idColumn,
    grievance_id: fk('admission_grievances', false, 'CASCADE'),
    author_id: fk('users', true, 'SET NULL'),
    comment: text(false),
    is_internal: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    ...timestamps,
  });
  await addIndexIfMissing(queryInterface, 'admission_grievance_comments', ['grievance_id', 'created_at'], 'idx_admission_grievance_comment', false);

  await createTable(queryInterface, 'admission_grievance_followups', {
    id: idColumn,
    grievance_id: fk('admission_grievances', false, 'CASCADE'),
    action_type: str(60, false),
    reference_type: str(60, false),
    reference_id: uint(true),
    status: {
      type: DataTypes.ENUM('CREATED', 'FAILED'),
      allowNull: false,
      defaultValue: 'CREATED',
    },
    result: json(),
    created_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });
  await addIndexIfMissing(queryInterface, 'admission_grievance_followups', ['grievance_id', 'action_type'], 'idx_admission_grievance_followup', false);

  for (const code of [
    'admission.grievance.view',
    'admission.grievance.create',
    'admission.grievance.update',
    'admission.grievance.assign',
    'admission.grievance.decide',
  ]) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name: code } },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role JOIN system_permissions permission ON permission.code = :code
        WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['admission_grievance_followups', 'admission_grievance_comments', 'admission_grievances', 'admission_grievance_types']);
}
