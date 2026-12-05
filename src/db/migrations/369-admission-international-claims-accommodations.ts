import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, json, str, text } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await addColumns(queryInterface, 'international_applicant_details', {
    nationality_category: {
      type: DataTypes.ENUM('FOREIGN_NATIONAL', 'OVERSEAS_PAKISTANI', 'DUAL_NATIONAL', 'OTHER'),
      allowNull: false,
      defaultValue: 'FOREIGN_NATIONAL',
    },
    previous_instruction_language: str(80),
    international_fee_category_code: str(40),
  });
  await addColumns(queryInterface, 'exam_seats', {
    accommodation_flags: json(true),
  });

  await createTable(queryInterface, 'admission_international_fee_categories', {
    id: idColumn,
    code: { ...str(40, false), unique: true },
    name: str(120, false),
    finance_fee_group: {
      type: DataTypes.ENUM('DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'),
      allowNull: false,
      defaultValue: 'INTERNATIONAL',
    },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await sequelize.query(
    `INSERT IGNORE INTO admission_international_fee_categories
       (code,name,finance_fee_group,is_active,created_at,updated_at)
     VALUES ('STANDARD_INTERNATIONAL','Standard international','INTERNATIONAL',1,NOW(),NOW())`,
  );

  await createTable(queryInterface, 'admission_international_country_rules', {
    id: idColumn,
    country_code: { type: DataTypes.CHAR(2), allowNull: false, unique: true },
    equivalence_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    equivalence_body: { type: DataTypes.ENUM('NONE', 'IBCC', 'HEC'), allowNull: false, defaultValue: 'NONE' },
    fee_category_code: str(40),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await createTable(queryInterface, 'admission_english_exemption_rules', {
    id: idColumn,
    country_code: { type: DataTypes.CHAR(2), allowNull: true },
    instruction_language: str(80),
    note: str(500),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['country_code', 'instruction_language'], name: 'uq_admission_english_exemption_scope', unique: true },
    { fields: ['is_active', 'country_code'], name: 'idx_admission_english_exemption_country' },
  ]);

  await createTable(queryInterface, 'admission_english_proficiency_records', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    test_type: { type: DataTypes.ENUM('IELTS', 'TOEFL', 'DET', 'PTE', 'SAT_EBRW', 'MOI_LETTER'), allowNull: false },
    score: { type: DataTypes.DECIMAL(5, 1), allowNull: true },
    test_date: { type: DataTypes.DATEONLY, allowNull: true },
    expires_at: { type: DataTypes.DATEONLY, allowNull: true },
    instruction_language: str(80),
    document_id: fk('application_documents', true, 'SET NULL'),
    status: { type: DataTypes.ENUM('SUBMITTED', 'VERIFIED', 'REJECTED'), allowNull: false, defaultValue: 'SUBMITTED' },
    reviewer_id: fk('users', true, 'SET NULL'),
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    review_note: text(),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['application_id', 'status', 'expires_at'], name: 'idx_admission_english_record_application' },
  ]);

  await createTable(queryInterface, 'admission_foreign_certificate_evaluations', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    academic_record_id: fk('academic_records', true, 'SET NULL'),
    issuing_authority: str(180, false),
    certificate_number: str(80, false),
    certificate_document_id: fk('application_documents', true, 'SET NULL'),
    equivalence_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    equivalence_document_id: fk('application_documents', true, 'SET NULL'),
    status: { type: DataTypes.ENUM('PENDING', 'VERIFIED', 'REJECTED'), allowNull: false, defaultValue: 'PENDING' },
    reviewer_id: fk('users', true, 'SET NULL'),
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    review_note: text(),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['application_id', 'status'], name: 'idx_admission_certificate_application' },
    { fields: ['application_id', 'certificate_number'], name: 'uq_admission_certificate_number', unique: true },
  ]);

  await createTable(queryInterface, 'admission_quota_claims', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    quota_type_id: fk('admission_quota_types', false, 'RESTRICT'),
    verification_method: { type: DataTypes.ENUM('SIS_STUDENT', 'HR_EMPLOYEE', 'SUPPORTING_DOCUMENT'), allowNull: false },
    reference_roll_number: str(60),
    employee_number: str(40),
    supporting_document_id: fk('application_documents', true, 'SET NULL'),
    status: { type: DataTypes.ENUM('PENDING', 'VERIFIED', 'REJECTED'), allowNull: false, defaultValue: 'PENDING' },
    verification_note: text(),
    verified_by: fk('users', true, 'SET NULL'),
    verified_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['application_id', 'quota_type_id'], name: 'uq_admission_quota_claim_application_type', unique: true },
    { fields: ['application_id', 'status'], name: 'idx_admission_quota_claim_application' },
  ]);

  await createTable(queryInterface, 'admission_accommodation_requests', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    accommodation_type: { type: DataTypes.ENUM('EXTRA_TIME', 'ACCESSIBLE_SEATING', 'OTHER'), allowNull: false },
    details: text(),
    status: { type: DataTypes.ENUM('REQUESTED', 'APPROVED', 'REJECTED'), allowNull: false, defaultValue: 'REQUESTED' },
    review_note: text(),
    reviewed_by: fk('users', true, 'SET NULL'),
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    created_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['application_id', 'status'], name: 'idx_admission_accommodation_application' },
  ]);

  const permissions = [
    'admission.international.view',
    'admission.international.update',
    'admission.international.configure',
    'admission.international.verify',
    'admission.claim.view',
    'admission.claim.verify',
    'admission.accommodation.view',
    'admission.accommodation.update',
  ];
  for (const code of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,NULL,NOW(),NOW())',
      { replacements: { code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at)
       SELECT role.id,permission.id,NOW(),NOW()
         FROM roles role JOIN system_permissions permission ON permission.code=:code
        WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'admission_accommodation_requests',
    'admission_quota_claims',
    'admission_foreign_certificate_evaluations',
    'admission_english_proficiency_records',
    'admission_english_exemption_rules',
    'admission_international_country_rules',
    'admission_international_fee_categories',
  ]);
  await dropColumns(queryInterface, 'international_applicant_details', [
    'international_fee_category_code',
    'previous_instruction_language',
    'nationality_category',
  ]);
  await dropColumns(queryInterface, 'exam_seats', ['accommodation_flags']);
}
