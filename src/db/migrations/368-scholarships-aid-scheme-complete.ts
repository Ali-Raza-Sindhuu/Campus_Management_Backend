import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, str, text, uint, money, bool, json } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await createTable(queryInterface, 'scholarship_scheme_types', {
    id: idColumn,
    code: str(40, false),
    name: str(120, false),
    is_active: bool(true),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['code'], name: 'uq_scholarship_scheme_type_code', unique: true }]);

  await addColumns(queryInterface, 'scholarship_schemes', {
    version_number: uint(false, 1),
    parent_scheme_id: fk('scholarship_schemes', true, 'SET NULL'),
    type_code: str(40, true),
    priority: uint(false, 100),
    total_budget: money(true),
    budget_used: money(true, 0),
    awards_cap: uint(true),
    awards_used: uint(false, 0),
    single_merit_per_student: bool(true),
    renewal_rules: json(true),
    forfeiture_rules: json(true),
  });

  const schemeIndexes = await queryInterface.showIndex('scholarship_schemes') as Array<{ name: string; unique: boolean; fields: Array<{ attribute: string }> }>;
  for (const index of schemeIndexes) {
    if (index.unique && index.fields.length === 1 && index.fields[0]?.attribute === 'code') {
      await queryInterface.removeIndex('scholarship_schemes', index.name).catch(() => undefined);
    }
  }
  await queryInterface.addIndex('scholarship_schemes', ['code', 'version_number'], {
    name: 'uq_scholarship_scheme_code_version',
    unique: true,
  }).catch(() => undefined);

  await sequelize.query(
    `INSERT IGNORE INTO scholarship_scheme_types
       (code,name,is_active,created_at,updated_at)
     VALUES
       ('MERIT','Merit',1,NOW(),NOW()),
       ('NEED_BASED','Need Based',1,NOW(),NOW()),
       ('SPORTS','Sports',1,NOW(),NOW()),
       ('EMPLOYEE_WARD','Employee Ward',1,NOW(),NOW()),
       ('ALUMNI_CHILD','Alumni Child',1,NOW(),NOW()),
       ('SIBLING','Sibling',1,NOW(),NOW()),
       ('DONOR_FUNDED','Donor Funded',1,NOW(),NOW()),
       ('OTHER','Other',1,NOW(),NOW())`,
  );

  await sequelize.query('UPDATE scholarship_schemes SET version_number=1 WHERE version_number IS NULL');
  await sequelize.query("UPDATE scholarship_schemes SET type_code='MERIT' WHERE type_code IS NULL AND category IN ('MERIT','MERIT_BASED')");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='NEED_BASED' WHERE type_code IS NULL AND category='NEED_BASED'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='SPORTS' WHERE type_code IS NULL AND category='SPORTS'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='EMPLOYEE_WARD' WHERE type_code IS NULL AND category='EMPLOYEE_WARD'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='ALUMNI_CHILD' WHERE type_code IS NULL AND category='ALUMNI'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='SIBLING' WHERE type_code IS NULL AND category='KINSHIP'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='DONOR_FUNDED' WHERE type_code IS NULL AND category='EXTERNAL'");
  await sequelize.query("UPDATE scholarship_schemes SET type_code='OTHER' WHERE type_code IS NULL");

  await addColumns(queryInterface, 'scholarship_applications', {
    appeal_status: str(30, true),
    appeal_reason: text(true),
    appeal_document_ids: json(true),
    appeal_decision_note: text(true),
    appealed_at: { type: DataTypes.DATE, allowNull: true },
    appeal_decided_at: { type: DataTypes.DATE, allowNull: true },
    appeal_decided_by: fk('users', true, 'SET NULL'),
  });

  await addColumns(queryInterface, 'scholarship_awards', {
    proposal_key: str(160, true),
    award_term_semester_id: uint(true),
    letter_number: str(80, true),
    letter_version: uint(false, 1),
  });
  await queryInterface.addIndex('scholarship_awards', ['proposal_key'], {
    name: 'uq_scholarship_award_proposal_key',
    unique: true,
  }).catch(() => undefined);

  await createTable(queryInterface, 'scholarship_renewal_runs', {
    id: idColumn,
    term_semester_id: uint(false),
    status: str(20, false, 'DRAFT'),
    dry_run: bool(false),
    run_key: str(160, false),
    started_by: fk('users', true, 'SET NULL'),
    started_at: { type: DataTypes.DATE, allowNull: false },
    completed_at: { type: DataTypes.DATE, allowNull: true },
    summary: json(true),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['term_semester_id', 'run_key'], name: 'uq_scholarship_renewal_term_key', unique: true }]);

  await createTable(queryInterface, 'scholarship_renewal_results', {
    id: idColumn,
    run_id: fk('scholarship_renewal_runs', false, 'CASCADE'),
    award_id: fk('scholarship_awards', false, 'CASCADE'),
    student_user_id: fk('users', false, 'CASCADE'),
    outcome: str(20, false),
    cgpa: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    credit_hours_earned: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    reasons: json(true),
    override_reason: text(true),
    overridden_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['run_id', 'award_id'], name: 'uq_scholarship_renewal_run_award', unique: true },
  ]);

  await createTable(queryInterface, 'scholarship_reinstatement_requests', {
    id: idColumn,
    award_id: fk('scholarship_awards', false, 'CASCADE'),
    student_user_id: fk('users', false, 'CASCADE'),
    reason: text(false),
    supporting_document_ids: json(true),
    status: str(20, false, 'REQUESTED'),
    reviewed_by: fk('users', true, 'SET NULL'),
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    decision_note: text(true),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['award_id', 'status'], name: 'idx_scholarship_reinstatement_award_status' }]);

  await createTable(queryInterface, 'scholarship_award_letters', {
    id: idColumn,
    award_id: fk('scholarship_awards', false, 'CASCADE'),
    letter_number: str(80, false),
    version: uint(false, 1),
    template_version: str(40, false, 'MINIMAL_V1'),
    pdf_path: str(500, true),
    letter_data: json(true),
    issued_by: fk('users', true, 'SET NULL'),
    issued_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['letter_number', 'version'], name: 'uq_scholarship_award_letter_version', unique: true }]);

  await createTable(queryInterface, 'scholarship_sis_handover', {
    id: idColumn,
    award_id: fk('scholarship_awards', false, 'CASCADE'),
    application_id: fk('admission_applications', false, 'CASCADE'),
    student_user_id: fk('users', false, 'CASCADE'),
    sis_scholarship_record_id: uint(true),
    status: str(20, false, 'PENDING'),
    handed_over_at: { type: DataTypes.DATE, allowNull: true },
    error_message: text(true),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['award_id'], name: 'uq_scholarship_sis_handover_award', unique: true }]);

  for (const code of [
    'admission.scholarship_scheme.view',
    'admission.scholarship_scheme.create',
    'admission.scholarship_scheme.update',
    'admission.scholarship_scheme.version',
    'admission.scholarship_application.view',
    'admission.scholarship_application.review',
    'admission.scholarship_application.decide',
    'admission.scholarship_application.appeal_decide',
    'admission.scholarship_award.view',
    'admission.scholarship_award.propose',
    'admission.scholarship_award.commit',
    'admission.scholarship_award.revoke',
    'admission.scholarship_renewal.view',
    'admission.scholarship_renewal.run',
    'admission.scholarship_renewal.override',
    'admission.scholarship_report.view',
  ]) {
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
    'scholarship_sis_handover',
    'scholarship_award_letters',
    'scholarship_reinstatement_requests',
    'scholarship_renewal_results',
    'scholarship_renewal_runs',
  ]);
  await dropColumns(queryInterface, 'scholarship_awards', ['letter_version', 'letter_number', 'award_term_semester_id', 'proposal_key']);
  await dropColumns(queryInterface, 'scholarship_applications', ['appeal_decided_by', 'appeal_decided_at', 'appeal_decision_note', 'appealed_at', 'appeal_document_ids', 'appeal_reason', 'appeal_status']);
  await dropColumns(queryInterface, 'scholarship_schemes', ['forfeiture_rules', 'renewal_rules', 'single_merit_per_student', 'awards_used', 'awards_cap', 'budget_used', 'total_budget', 'priority', 'type_code', 'parent_scheme_id', 'version_number']);
  await dropTables(queryInterface, ['scholarship_scheme_types']);
}
