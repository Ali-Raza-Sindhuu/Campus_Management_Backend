import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, json, str, text, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await addColumns(queryInterface, 'admission_sessions', {
    deferral_request_deadline: { type: DataTypes.DATEONLY, allowNull: true },
    maximum_deferral_months: uint(false, 12),
    maximum_deferrals: uint(false, 1),
  });
  await addColumns(queryInterface, 'admission_offers', {
    condition_status: {
      type: DataTypes.ENUM('NONE', 'CONDITIONAL', 'CONFIRMED', 'REVOKED'),
      allowNull: false,
      defaultValue: 'NONE',
    },
  });
  await addColumns(queryInterface, 'admission_conditions', {
    offer_id: fk('admission_offers', true, 'SET NULL'),
    verifier_id: fk('users', true, 'SET NULL'),
  });
  await queryInterface.changeColumn('admission_conditions', 'condition_type', {
    type: DataTypes.ENUM('RESULT_PENDING', 'EQUIVALENCE_CERTIFICATE', 'ENGLISH_PROFICIENCY', 'VISA', 'HEC_NOC', 'EMBASSY_NOC', 'MEDICAL_CLEARANCE', 'GUARDIAN_UNDERTAKING', 'SIGNED_UNDERTAKING', 'DOCUMENT_ORIGINALS', 'OTHER', 'RECONFIRMATION'),
    allowNull: false,
  });
  await addColumns(queryInterface, 'admission_deferrals', {
    target_offer_id: fk('admission_offers', true, 'SET NULL'),
    reconfirm_by: { type: DataTypes.DATE, allowNull: true },
  });
  await queryInterface.changeColumn('admission_deferrals', 'status', {
    type: DataTypes.ENUM('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'EXPIRED'),
    allowNull: false,
    defaultValue: 'REQUESTED',
  });
  await queryInterface.changeColumn('admission_seat_events', 'event_type', {
    type: DataTypes.ENUM('OFFERED', 'CONFIRMED', 'RELEASED', 'PROMOTED', 'CONVERTED_TO_OPEN_MERIT', 'DEFERRED_OUT', 'DEFERRED_IN'),
    allowNull: false,
  });
  await queryInterface.changeColumn('admission_seat_allocations', 'release_reason', {
    type: DataTypes.ENUM('DECLINED', 'EXPIRED', 'WITHDRAWN', 'REJECTED', 'CANCELLED', 'REPLACED', 'OTHER', 'DEFERRED'),
    allowNull: true,
  });

  await createTable(queryInterface, 'admission_committee_rubrics', {
    id: idColumn,
    program_admission_session_id: { ...fk('program_admission_sessions', false, 'CASCADE'), unique: true },
    criteria: json(false),
    is_holistic_review: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await createTable(queryInterface, 'admission_committee_reviews', {
    id: idColumn,
    application_id: fk('admission_applications', false, 'CASCADE'),
    program_admission_session_id: fk('program_admission_sessions', false, 'CASCADE'),
    rubric_id: fk('admission_committee_rubrics', false, 'RESTRICT'),
    status: { type: DataTypes.ENUM('IN_REVIEW', 'CONSOLIDATED', 'DECIDED'), allowNull: false, defaultValue: 'IN_REVIEW' },
    consolidated_score: { type: DataTypes.DECIMAL(6, 3), allowNull: true },
    consolidated_at: { type: DataTypes.DATE, allowNull: true },
    decision: { type: DataTypes.ENUM('ACCEPT', 'REJECT', 'DEFER'), allowNull: true },
    decision_note: text(true),
    decided_by: fk('users', true, 'SET NULL'),
    decided_at: { type: DataTypes.DATE, allowNull: true },
    supervisor_employee_id: fk('hr_employees', true, 'SET NULL'),
    created_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['application_id', 'program_admission_session_id'], unique: true, name: 'uq_admission_committee_application_offering' },
    { fields: ['program_admission_session_id', 'status'], name: 'idx_admission_committee_offering_status' },
  ]);
  await createTable(queryInterface, 'admission_committee_reviewers', {
    id: idColumn,
    review_id: fk('admission_committee_reviews', false, 'CASCADE'),
    employee_id: fk('hr_employees', false, 'RESTRICT'),
    status: { type: DataTypes.ENUM('ASSIGNED', 'CONFLICTED', 'SCORED'), allowNull: false, defaultValue: 'ASSIGNED' },
    conflict_note: text(true),
    scores: json(true),
    total_score: { type: DataTypes.DECIMAL(6, 3), allowNull: true },
    comments: text(true),
    scored_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['review_id', 'employee_id'], unique: true, name: 'uq_admission_committee_reviewer' }]);
  await createTable(queryInterface, 'admission_referee_invitations', {
    id: idColumn,
    review_id: fk('admission_committee_reviews', false, 'CASCADE'),
    referee_name: str(150, false),
    email: str(190, false),
    relationship: str(120, true),
    token_hash: { ...str(64, false), unique: true },
    expires_at: { type: DataTypes.DATE, allowNull: false },
    submitted_at: { type: DataTypes.DATE, allowNull: true },
    letter: text(true),
    status: { type: DataTypes.ENUM('PENDING', 'SUBMITTED', 'EXPIRED'), allowNull: false, defaultValue: 'PENDING' },
    created_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['review_id', 'status'], name: 'idx_admission_referee_review_status' }]);
  await createTable(queryInterface, 'admission_supervisor_profiles', {
    id: idColumn,
    employee_id: { ...fk('hr_employees', false, 'CASCADE'), unique: true },
    eligible: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    maximum_supervisions: uint(false, 0),
    program_ids: json(true),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  const permissions = [
    ['admission.conditional_offer.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.conditional_offer.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.conditional_offer.verify', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.conditional_offer.lapse', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.deferral.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.deferral.request', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.deferral.decide', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.deferral.policy.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.committee_review.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.committee_review.assign', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.committee_review.conflict', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.committee_review.score', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.committee_review.decide', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.referee.invite', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.supervisor.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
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
  const { sequelize } = queryInterface;
  await dropTables(queryInterface, [
    'admission_supervisor_profiles',
    'admission_referee_invitations',
    'admission_committee_reviewers',
    'admission_committee_reviews',
    'admission_committee_rubrics',
  ]);
  await sequelize.query("UPDATE admission_seat_events SET event_type=CASE event_type WHEN 'DEFERRED_OUT' THEN 'RELEASED' WHEN 'DEFERRED_IN' THEN 'OFFERED' ELSE event_type END WHERE event_type IN ('DEFERRED_OUT','DEFERRED_IN')");
  await sequelize.query("UPDATE admission_seat_allocations SET release_reason='OTHER' WHERE release_reason='DEFERRED'");
  await sequelize.query("UPDATE admission_deferrals SET status='CANCELLED' WHERE status='EXPIRED'");
  await sequelize.query("UPDATE admission_conditions SET condition_type='OTHER' WHERE condition_type='RECONFIRMATION'");
  await queryInterface.changeColumn('admission_seat_events', 'event_type', {
    type: DataTypes.ENUM('OFFERED', 'CONFIRMED', 'RELEASED', 'PROMOTED', 'CONVERTED_TO_OPEN_MERIT'),
    allowNull: false,
  });
  await queryInterface.changeColumn('admission_seat_allocations', 'release_reason', {
    type: DataTypes.ENUM('DECLINED', 'EXPIRED', 'WITHDRAWN', 'REJECTED', 'CANCELLED', 'REPLACED', 'OTHER'),
    allowNull: true,
  });
  await queryInterface.changeColumn('admission_deferrals', 'status', {
    type: DataTypes.ENUM('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'),
    allowNull: false,
    defaultValue: 'REQUESTED',
  });
  await queryInterface.changeColumn('admission_conditions', 'condition_type', {
    type: DataTypes.ENUM('RESULT_PENDING', 'EQUIVALENCE_CERTIFICATE', 'ENGLISH_PROFICIENCY', 'VISA', 'HEC_NOC', 'EMBASSY_NOC', 'MEDICAL_CLEARANCE', 'GUARDIAN_UNDERTAKING', 'SIGNED_UNDERTAKING', 'DOCUMENT_ORIGINALS', 'OTHER'),
    allowNull: false,
  });
  await dropColumns(queryInterface, 'admission_deferrals', ['reconfirm_by', 'target_offer_id']);
  await dropColumns(queryInterface, 'admission_conditions', ['verifier_id', 'offer_id']);
  await dropColumns(queryInterface, 'admission_offers', ['condition_status']);
  await dropColumns(queryInterface, 'admission_sessions', ['maximum_deferrals', 'maximum_deferral_months', 'deferral_request_deadline']);
}
