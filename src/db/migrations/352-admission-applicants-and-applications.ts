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

  await addColumns(queryInterface, 'admission_sessions', {
    application_number_format: { type: DataTypes.STRING(100), allowNull: false, defaultValue: 'ADM-{year}-{sequence}' },
    max_program_preferences: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 5 },
    require_application_fee_on_submit: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  });

  if (!(await queryInterface.tableExists('admission_applicants'))) {
    await queryInterface.createTable('admission_applicants', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      admission_account_id: fk('admission_accounts', true, 'SET NULL'),
      name: str(150, false),
      email: str(190, false),
      phone: str(30),
      national_id_number: str(30, false),
      date_of_birth: { type: DataTypes.DATEONLY, allowNull: true },
      gender: str(30),
      nationality: str(80),
      address: DataTypes.TEXT,
      guardian_name: str(150),
      guardian_phone: str(30),
      guardian_details: DataTypes.JSON,
      is_merged: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      merged_into_applicant_id: fk('admission_applicants', true, 'SET NULL'),
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_applicants', ['email'], 'uq_admission_applicant_email', true);
  await addIndexIfMissing(queryInterface, 'admission_applicants', ['national_id_number'], 'uq_admission_applicant_national_id', true);
  await addIndexIfMissing(queryInterface, 'admission_applicants', ['phone'], 'idx_admission_applicant_phone');
  await addIndexIfMissing(queryInterface, 'admission_applicants', ['name'], 'idx_admission_applicant_name');

  await addColumns(queryInterface, 'admission_applications', {
    applicant_id: fk('admission_applicants', true, 'SET NULL'),
    declaration_accepted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    declaration_accepted_at: { type: DataTypes.DATE, allowNull: true },
    completeness_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    extra_marks: { type: DataTypes.JSON, allowNull: true },
    quota_claim: { type: DataTypes.JSON, allowNull: true },
    eligibility_snapshots: { type: DataTypes.JSON, allowNull: true },
  });

  await queryInterface.changeColumn('admission_applications', 'application_status', {
    type: DataTypes.STRING(40),
    allowNull: false,
    defaultValue: 'DRAFT',
  });
  await addIndexIfMissing(queryInterface, 'admission_applications', ['applicant_id'], 'idx_admission_application_applicant');
  await addIndexIfMissing(queryInterface, 'admission_applications', ['admission_session_id', 'application_status'], 'idx_admission_application_cycle_status');
  await addIndexIfMissing(queryInterface, 'admission_applications', ['admission_session_id', 'submitted_at'], 'idx_admission_application_cycle_submitted');

  await sequelize.query(
    `INSERT INTO admission_applicants
       (admission_account_id, name, email, phone, national_id_number, date_of_birth, gender, nationality,
        address, guardian_name, guardian_phone, guardian_details, is_merged, merged_into_applicant_id,
        created_by, updated_by, created_at, updated_at)
     SELECT account.id,
            account.name,
            account.email,
            account.phone,
            CONCAT('LEGACY-', account.id),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.dateOfBirth')),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.gender')),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.nationality')),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.address')),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_guardian, '$.name')),
            JSON_UNQUOTE(JSON_EXTRACT(application.applicant_guardian, '$.phone')),
            application.applicant_guardian,
            0, NULL, application.created_by, application.updated_by, application.created_at, application.updated_at
       FROM admission_applications application
       JOIN admission_accounts account ON account.id = application.admission_account_id
       LEFT JOIN admission_applicants applicant ON applicant.admission_account_id = account.id
     WHERE applicant.id IS NULL
     GROUP BY account.id`,
    { type: QueryTypes.INSERT },
  );
  await sequelize.query(
    `UPDATE admission_applications application
     JOIN admission_applicants applicant ON applicant.admission_account_id = application.admission_account_id
     SET application.applicant_id = applicant.id
     WHERE application.applicant_id IS NULL`,
    { type: QueryTypes.UPDATE },
  );

  if (!(await queryInterface.tableExists('admission_application_preferences'))) {
    await queryInterface.createTable('admission_application_preferences', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      application_id: fk('admission_applications', false, 'CASCADE'),
      program_admission_session_id: fk('program_admission_sessions', false, 'RESTRICT'),
      preference_rank: uint(false),
      eligibility_snapshot: DataTypes.JSON,
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_application_preferences', ['application_id', 'preference_rank'], 'uq_admission_application_preference_rank', true);
  await addIndexIfMissing(queryInterface, 'admission_application_preferences', ['application_id', 'program_admission_session_id'], 'uq_admission_application_preference_offering', true);
  await addIndexIfMissing(queryInterface, 'admission_application_preferences', ['program_admission_session_id'], 'idx_admission_application_preference_offering');

  await sequelize.query(
    `INSERT IGNORE INTO admission_application_preferences
       (application_id, program_admission_session_id, preference_rank, eligibility_snapshot, created_at, updated_at)
     SELECT id, program_admission_session_id, 1, '{}', created_at, updated_at
     FROM admission_applications
     WHERE program_admission_session_id IS NOT NULL`,
    { type: QueryTypes.INSERT },
  );

  if (!(await queryInterface.tableExists('admission_application_sequences'))) {
    await queryInterface.createTable('admission_application_sequences', {
      cycle_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
      last_value: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  if (!(await queryInterface.tableExists('admission_application_events'))) {
    await queryInterface.createTable('admission_application_events', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      application_id: fk('admission_applications', false, 'CASCADE'),
      event_type: str(80, false),
      actor_id: fk('users', true, 'SET NULL'),
      note: DataTypes.TEXT,
      reason_code: str(80),
      metadata: DataTypes.JSON,
      occurred_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_application_events', ['application_id', 'occurred_at'], 'idx_admission_application_event_timeline');

  if (!(await queryInterface.tableExists('admission_applicant_merges'))) {
    await queryInterface.createTable('admission_applicant_merges', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      kept_applicant_id: fk('admission_applicants', false, 'RESTRICT'),
      merged_applicant_id: fk('admission_applicants', false, 'RESTRICT'),
      application_count_moved: uint(false),
      merged_by: fk('users', true, 'SET NULL'),
      merged_at: { type: DataTypes.DATE, allowNull: false },
      note: DataTypes.TEXT,
    });
  }

  const permissions = [
    ...['view', 'update', 'view_sensitive'].map((action) => [`admission.applicant.${action}`, `Admission applicant ${action}`] as const),
    ...['view', 'update', 'review', 'verify', 'reject', 'reopen', 'export', 'submit', 'resubmit', 'withdraw'].map((action) => [`admission.application.${action}`, `Admission application ${action}`] as const),
  ];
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
  await queryInterface.dropTable('admission_applicant_merges').catch(() => undefined);
  await queryInterface.dropTable('admission_application_events').catch(() => undefined);
  await queryInterface.dropTable('admission_application_sequences').catch(() => undefined);
  await queryInterface.dropTable('admission_application_preferences').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'applicant_id').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'declaration_accepted').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'declaration_accepted_at').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'completeness_percent').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'extra_marks').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'quota_claim').catch(() => undefined);
  await queryInterface.removeColumn('admission_applications', 'eligibility_snapshots').catch(() => undefined);
  await queryInterface.dropTable('admission_applicants').catch(() => undefined);
  await queryInterface.removeColumn('admission_sessions', 'application_number_format').catch(() => undefined);
  await queryInterface.removeColumn('admission_sessions', 'max_program_preferences').catch(() => undefined);
  await queryInterface.removeColumn('admission_sessions', 'require_application_fee_on_submit').catch(() => undefined);
}
