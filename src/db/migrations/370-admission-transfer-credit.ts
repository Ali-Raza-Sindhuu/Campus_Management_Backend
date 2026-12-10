import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, json, str, text, uint } from '../migrationHelpers.js';

async function addForeignKeyIfMissing(
  queryInterface: QueryInterface,
  table: string,
  column: string,
  constraintName: string,
): Promise<void> {
  const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(table) as unknown as Array<{ columnName: string }>;
  if (foreignKeys.some((foreignKey) => foreignKey.columnName === column)) return;

  await queryInterface.addConstraint(table, {
    fields: [column],
    type: 'foreign key',
    name: constraintName,
    references: { table: 'users', field: 'id' },
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await addColumns(queryInterface, 'admission_sessions', {
    reapplication_policy: {
      type: DataTypes.ENUM('ALLOW', 'DENY', 'PRIOR_REJECTED_ONLY'),
      allowNull: false,
      defaultValue: 'ALLOW',
    },
    max_applications_per_applicant: uint(true),
  });

  await addColumns(queryInterface, 'admission_credit_transfer_requests', {
    transcript_document_ids: json(true),
    evaluation_stage: {
      type: DataTypes.ENUM('PRELIMINARY', 'FULL'),
      allowNull: false,
      defaultValue: 'PRELIMINARY',
    },
    evaluated_by: fk('users', true, 'SET NULL'),
    evaluated_at: { type: DataTypes.DATE, allowNull: true },
    approved_by: fk('users', true, 'SET NULL'),
    approved_at: { type: DataTypes.DATE, allowNull: true },
  });

  await addColumns(queryInterface, 'admission_credit_transfer_lines', {
    external_course_description: text(true),
    completed_at: { type: DataTypes.DATEONLY, allowNull: true },
    mapping_type: {
      type: DataTypes.ENUM('ACADEMIC_COURSE', 'ELECTIVE_CREDIT', 'NOT_ACCEPTED'),
      allowNull: false,
      defaultValue: 'ELECTIVE_CREDIT',
    },
    requirement_type: {
      type: DataTypes.ENUM('CORE', 'ELECTIVE', 'GENERAL_EDUCATION', 'OTHER'),
      allowNull: true,
    },
    elective_group_id: fk('curriculum_elective_groups', true, 'SET NULL'),
    proposed_credits: uint(true),
    evaluation_stage: {
      type: DataTypes.ENUM('PRELIMINARY', 'FULL'),
      allowNull: false,
      defaultValue: 'PRELIMINARY',
    },
    evaluated_by: fk('users', true, 'SET NULL'),
    // Add these two user references explicitly below so MySQL does not derive
    // identifiers longer than its 64-character limit.
    reevaluation_requested_by: uint(true),
    reevaluation_requested_at: { type: DataTypes.DATE, allowNull: true },
    reevaluation_reason: text(true),
    reevaluation_decided_by: uint(true),
    reevaluation_decided_at: { type: DataTypes.DATE, allowNull: true },
    reevaluation_decision_note: text(true),
  });
  await addForeignKeyIfMissing(
    queryInterface,
    'admission_credit_transfer_lines',
    'reevaluation_requested_by',
    'fk_transfer_line_reeval_requested_by',
  );
  await addForeignKeyIfMissing(
    queryInterface,
    'admission_credit_transfer_lines',
    'reevaluation_decided_by',
    'fk_transfer_line_reeval_decided_by',
  );
  await sequelize.query(
    `UPDATE admission_credit_transfer_lines
        SET mapping_type=CASE WHEN mapped_course_id IS NULL THEN 'ELECTIVE_CREDIT' ELSE 'ACADEMIC_COURSE' END`,
  );
  await queryInterface.addIndex('admission_credit_transfer_lines', ['request_id', 'status'], {
    name: 'idx_transfer_line_request_status',
  });

  await createTable(queryInterface, 'admission_transfer_credit_policies', {
    id: idColumn,
    program_id: { ...fk('programs', false, 'CASCADE'), unique: true },
    maximum_transfer_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 100 },
    minimum_grade: str(10, false, 'C'),
    maximum_course_age_years: uint(true),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await createTable(queryInterface, 'academic_transfer_credits', {
    id: idColumn,
    student_user_id: fk('users', false, 'CASCADE'),
    student_admission_record_id: fk('student_admission_records', false, 'CASCADE'),
    source_request_id: fk('admission_credit_transfer_requests', false, 'RESTRICT'),
    source_line_id: { ...fk('admission_credit_transfer_lines', false, 'RESTRICT'), unique: true },
    course_id: fk('courses', true, 'SET NULL'),
    credits: { type: DataTypes.DECIMAL(7, 2), allowNull: false },
    requirement_type: {
      type: DataTypes.ENUM('CORE', 'ELECTIVE', 'GENERAL_EDUCATION', 'OTHER'),
      allowNull: false,
    },
    elective_group_id: fk('curriculum_elective_groups', true, 'SET NULL'),
    external_course_code: str(40),
    external_course_name: str(180, false),
    external_grade: str(10),
    status: { type: DataTypes.ENUM('GRANTED', 'REVOKED'), allowNull: false, defaultValue: 'GRANTED' },
    granted_by: fk('users', true, 'SET NULL'),
    granted_at: { type: DataTypes.DATE, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['student_user_id', 'status'], name: 'idx_academic_transfer_student_status' },
    { fields: ['student_admission_record_id', 'status'], name: 'idx_academic_transfer_record_status' },
  ]);

  const permissions = [
    ['admission.transfer_credit.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.transfer_credit.evaluate', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.transfer_credit.approve', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.transfer_credit.reevaluate', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.transfer_credit.policy.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.reapplication_policy.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
  ] as const;
  for (const [code, roles] of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,NULL,NOW(),NOW())',
      { replacements: { code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at)
       SELECT role.id,permission.id,NOW(),NOW()
         FROM roles role JOIN system_permissions permission ON permission.code=:code
        WHERE role.name IN (:roles)`,
      { replacements: { code, roles: [...roles] } },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['academic_transfer_credits', 'admission_transfer_credit_policies']);
  await dropColumns(queryInterface, 'admission_credit_transfer_lines', [
    'reevaluation_decision_note',
    'reevaluation_decided_at',
    'reevaluation_decided_by',
    'reevaluation_reason',
    'reevaluation_requested_at',
    'reevaluation_requested_by',
    'evaluated_by',
    'evaluation_stage',
    'proposed_credits',
    'elective_group_id',
    'requirement_type',
    'mapping_type',
    'completed_at',
    'external_course_description',
  ]);
  await dropColumns(queryInterface, 'admission_credit_transfer_requests', [
    'approved_at',
    'approved_by',
    'evaluated_at',
    'evaluated_by',
    'evaluation_stage',
    'transcript_document_ids',
  ]);
  await dropColumns(queryInterface, 'admission_sessions', ['max_applications_per_applicant', 'reapplication_policy']);
}
