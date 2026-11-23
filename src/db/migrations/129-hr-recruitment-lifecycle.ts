import type { QueryInterface } from 'sequelize';
import { DataTypes, QueryTypes } from 'sequelize';
import { addColumns, actor, dateTime, dropColumns, dropTables, enumOf, fk, str, text } from '../hrMigrationHelpers.js';

const CANDIDATE_STATUSES = [
  'APPLIED',
  'SCREENED_OUT',
  'ELIGIBLE',
  'SHORTLISTED',
  'INTERVIEWING',
  'SELECTED',
  'RESERVED',
  'OFFERED',
  'OFFER_ACCEPTED',
  'OFFER_DECLINED',
  'REJECTED',
  'WITHDRAWN',
  'ONBOARDING',
  'HIRED',
] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_candidates', {
    application_number: { ...str(60, true), unique: true },
    application_token_hash: { ...str(64, true), unique: true },
    privacy_consent_at: dateTime(true),
  });
  await queryInterface.sequelize.query(
    "UPDATE hr_candidates SET application_number = CONCAT('APP-', LPAD(id, 8, '0')) WHERE application_number IS NULL"
  );
  await queryInterface.changeColumn('hr_candidates', 'application_number', { ...str(60, false), unique: true });
  await queryInterface.changeColumn('hr_candidates', 'status', enumOf(CANDIDATE_STATUSES, false, 'APPLIED'));
  const duplicateApplications = await queryInterface.sequelize.query<{ requisition_id: number; email: string }>(
    `SELECT requisition_id, LOWER(email) AS email
     FROM hr_candidates
     GROUP BY requisition_id, LOWER(email)
     HAVING COUNT(*) > 1
     LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  if (duplicateApplications.length) {
    throw new Error('Cannot add duplicate-application protection: existing candidates share an email for the same requisition.');
  }
  await queryInterface.addIndex('hr_candidates', ['requisition_id', 'email'], {
    name: 'uq_hr_candidate_req_email',
    unique: true,
  });
  await queryInterface.addIndex('hr_candidates', ['status', 'created_at'], { name: 'idx_hr_candidate_status_created' });

  await addColumns(queryInterface, 'hr_candidate_documents', {
    verification_status: enumOf(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
    verification_remarks: text(true),
    verified_by: actor(),
    verified_at: dateTime(true),
  });

  await addColumns(queryInterface, 'hr_interview_rounds', {
    round_type: enumOf(['INTERVIEW', 'RESEARCH_SEMINAR', 'TEACHING_DEMONSTRATION'], false, 'INTERVIEW'),
    location: str(255, true),
    meeting_url: str(1000, true),
    cancellation_reason: text(true),
  });
  await queryInterface.changeColumn(
    'hr_interview_rounds',
    'status',
    enumOf(['SCHEDULED', 'COMPLETED', 'CANCELLED'], false, 'SCHEDULED'),
  );

  await addColumns(queryInterface, 'hr_offers', {
    approval_remarks: text(true),
    approved_by: actor(),
    approved_at: dateTime(true),
    offer_token_hash: { ...str(64, true), unique: true },
    issued_at: dateTime(true),
    decision_at: dateTime(true),
    decision_remarks: text(true),
  });
  await queryInterface.changeColumn(
    'hr_offers',
    'status',
    enumOf(['DRAFT', 'APPROVED', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'], false, 'DRAFT'),
  );

  await addColumns(queryInterface, 'hr_onboarding_tasks', {
    candidate_id: fk('hr_candidates', true, 'CASCADE'),
  });
  await queryInterface.changeColumn('hr_onboarding_tasks', 'employee_id', fk('hr_employees', true, 'CASCADE'));
  await queryInterface.addIndex('hr_onboarding_tasks', ['candidate_id', 'status'], { name: 'idx_hr_onboard_candidate_status' });

  await queryInterface.createTable('hr_candidate_stage_history', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    candidate_id: fk('hr_candidates', false, 'CASCADE'),
    from_status: enumOf(CANDIDATE_STATUSES, true),
    to_status: enumOf(CANDIDATE_STATUSES, false),
    actor_id: actor(),
    reason: text(true),
    created_at: dateTime(false),
  });
  await queryInterface.addIndex('hr_candidate_stage_history', ['candidate_id', 'created_at'], {
    name: 'idx_hr_candidate_stage_history',
  });

  await queryInterface.createTable('hr_candidate_selection_decisions', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    candidate_id: fk('hr_candidates', false, 'CASCADE'),
    decision: enumOf(['SELECTED', 'RESERVED', 'REJECTED'], false),
    board_members: { type: DataTypes.JSON, allowNull: false },
    rationale: text(false),
    decided_by: actor(),
    decided_at: dateTime(false),
    created_at: dateTime(false),
  });
  await queryInterface.addIndex('hr_candidate_selection_decisions', ['candidate_id'], {
    name: 'uq_hr_candidate_selection_decision',
    unique: true,
  });

  await queryInterface.createTable('hr_interview_round_events', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    round_id: fk('hr_interview_rounds', false, 'CASCADE'),
    event_type: enumOf(['SCHEDULED', 'RESCHEDULED', 'CANCELLED', 'COMPLETED'], false),
    previous_scheduled_at: dateTime(true),
    scheduled_at: dateTime(true),
    remarks: text(true),
    actor_id: actor(),
    created_at: dateTime(false),
  });
  await queryInterface.addIndex('hr_interview_round_events', ['round_id', 'created_at'], {
    name: 'idx_hr_interview_round_events',
  });

  await queryInterface.createTable('hr_candidate_notifications', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    candidate_id: fk('hr_candidates', false, 'CASCADE'),
    event_type: str(60, false),
    recipient_email: str(150, false),
    subject: str(255, false),
    message: text(false),
    delivery_status: enumOf(['QUEUED', 'SENT', 'FAILED', 'SKIPPED'], false, 'QUEUED'),
    sent_at: dateTime(true),
    created_at: dateTime(false),
  });
  await queryInterface.addIndex('hr_candidate_notifications', ['candidate_id', 'created_at'], {
    name: 'idx_hr_candidate_notifications',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const [unconvertibleTask] = await queryInterface.sequelize.query<{ id: number }>(
    'SELECT id FROM hr_onboarding_tasks WHERE employee_id IS NULL LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (unconvertibleTask) {
    throw new Error('Cannot roll back recruitment lifecycle while candidate onboarding tasks have no employee record.');
  }
  const [advancedCandidate] = await queryInterface.sequelize.query<{ id: number }>(
    "SELECT id FROM hr_candidates WHERE status IN ('ELIGIBLE','RESERVED','ONBOARDING') LIMIT 1",
    { type: QueryTypes.SELECT },
  );
  if (advancedCandidate) {
    throw new Error('Cannot roll back recruitment lifecycle while candidates use newly added lifecycle statuses.');
  }

  await dropTables(queryInterface, [
    'hr_candidate_notifications',
    'hr_interview_round_events',
    'hr_candidate_selection_decisions',
    'hr_candidate_stage_history',
  ]);
  for (const index of [
    'idx_hr_onboard_candidate_status',
    'uq_hr_candidate_req_email',
    'idx_hr_candidate_status_created',
  ]) {
    const table = index.includes('onboard') ? 'hr_onboarding_tasks' : 'hr_candidates';
    const indexes = await queryInterface.showIndex(table) as Array<{ name: string }>;
    if (indexes.some((item) => item.name === index)) await queryInterface.removeIndex(table, index);
  }
  await queryInterface.changeColumn('hr_offers', 'status', enumOf(['DRAFT', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'], false, 'DRAFT'));
  await queryInterface.changeColumn('hr_candidates', 'status', enumOf([
    'APPLIED', 'SCREENED_OUT', 'SHORTLISTED', 'INTERVIEWING', 'SELECTED', 'OFFERED',
    'OFFER_ACCEPTED', 'OFFER_DECLINED', 'REJECTED', 'WITHDRAWN', 'HIRED',
  ], false, 'APPLIED'));
  await dropColumns(queryInterface, 'hr_onboarding_tasks', ['candidate_id']);
  await queryInterface.changeColumn('hr_onboarding_tasks', 'employee_id', fk('hr_employees', false, 'CASCADE'));
  await dropColumns(queryInterface, 'hr_offers', [
    'approval_remarks', 'approved_by', 'approved_at', 'offer_token_hash', 'issued_at', 'decision_at', 'decision_remarks',
  ]);
  await dropColumns(queryInterface, 'hr_interview_rounds', [
    'round_type', 'location', 'meeting_url', 'cancellation_reason',
  ]);
  await dropColumns(queryInterface, 'hr_candidate_documents', [
    'verification_status', 'verification_remarks', 'verified_by', 'verified_at',
  ]);
  await dropColumns(queryInterface, 'hr_candidates', [
    'application_number', 'application_token_hash', 'privacy_consent_at',
  ]);
}
