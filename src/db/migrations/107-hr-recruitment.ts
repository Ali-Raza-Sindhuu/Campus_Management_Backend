import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dateTime, dec, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const REQUISITION_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED'] as const;
  const CANDIDATE_STATUSES = [
    'APPLIED',
    'SCREENED_OUT',
    'SHORTLISTED',
    'INTERVIEWING',
    'SELECTED',
    'OFFERED',
    'OFFER_ACCEPTED',
    'OFFER_DECLINED',
    'REJECTED',
    'WITHDRAWN',
    'HIRED',
  ] as const;

  await createTable(
    queryInterface,
    'hr_staffing_norms',
    {
      id: idColumn,
      scope_type: enumOf(['UNIVERSITY', 'DEPARTMENT', 'PROGRAMME']),
      scope_id: uint(true),
      norm_type: enumOf(['STUDENT_FACULTY_RATIO', 'PHD_SHARE_MIN', 'VISITING_SHARE_MAX']),
      value: dec(5, 2, false),
      effective_from: date(false),
      effective_until: date(true),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
      source_note: text(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_requisitions',
    {
      id: idColumn,
      requisition_number: { ...str(80, false), unique: true },
      designation_id: fk('hr_designations', false, 'RESTRICT'),
      position_id: fk('hr_positions', true, 'SET NULL'),
      department_id: fk('departments', true, 'SET NULL'),
      academic_unit_id: fk('academic_units', true, 'SET NULL'),
      office_id: fk('org_offices', true, 'SET NULL'),
      requested_positions: uint(false, 1),
      employment_type: enumOf(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
      justification: text(false),
      required_rank: str(60, true),
      discipline_group: str(60, true),
      requested_by: actor(),
      status: enumOf(REQUISITION_STATUSES, false, 'DRAFT'),
      staffing_snapshot: json(),
      approved_by: actor(),
      approved_at: dateTime(true),
      closes_on: date(true),
      ...timestamps,
    },
    [{ fields: ['status'], name: 'idx_hr_req_status' }]
  );

  await createTable(
    queryInterface,
    'hr_candidates',
    {
      id: idColumn,
      requisition_id: fk('hr_requisitions', false, 'CASCADE'),
      first_name: str(80, false),
      last_name: str(80, false),
      cnic: str(13, true),
      email: str(150, false),
      phone: str(40, true),
      nationality: str(2, false, 'PK'),
      source: str(80, true),
      status: enumOf(CANDIDATE_STATUSES, false, 'APPLIED'),
      profile: json(), // qualifications, experience, publications
      eligibility_result: json(),
      hired_employee_id: fk('hr_employees', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['requisition_id', 'status'], name: 'idx_hr_candidate_req_status' }]
  );

  await createTable(
    queryInterface,
    'hr_candidate_documents',
    {
      id: idColumn,
      candidate_id: fk('hr_candidates', false, 'CASCADE'),
      document_type: str(60, false),
      file_path: str(255, false),
      original_name: str(255, false),
      mime_type: str(100, false),
      size_bytes: uint(false, 0),
      ...timestamps,
    },
    [{ fields: ['candidate_id'], name: 'idx_hr_cand_doc' }]
  );

  await createTable(
    queryInterface,
    'hr_interview_rounds',
    {
      id: idColumn,
      candidate_id: fk('hr_candidates', false, 'CASCADE'),
      round_no: uint(false, 1),
      scheduled_at: dateTime(false),
      mode: enumOf(['IN_PERSON', 'ONLINE', 'HYBRID'], false, 'IN_PERSON'),
      status: enumOf(['SCHEDULED', 'COMPLETED', 'CANCELLED'], false, 'SCHEDULED'),
      ...timestamps,
    },
    [{ fields: ['candidate_id', 'round_no'], name: 'idx_hr_int_round' }]
  );

  await createTable(
    queryInterface,
    'hr_interview_panelists',
    {
      id: idColumn,
      round_id: fk('hr_interview_rounds', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      ...timestamps,
    },
    [{ fields: ['round_id', 'employee_id'], name: 'uq_hr_int_panelist', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_interview_scores',
    {
      id: idColumn,
      round_id: fk('hr_interview_rounds', false, 'CASCADE'),
      panelist_employee_id: fk('hr_employees', false, 'CASCADE'),
      criteria: json(),
      total_score: dec(5, 2, false),
      recommendation: enumOf(['STRONG_HIRE', 'HIRE', 'RESERVE', 'REJECT']),
      notes: text(true),
      ...timestamps,
    },
    [{ fields: ['round_id', 'panelist_employee_id'], name: 'uq_hr_int_scores', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_offers',
    {
      id: idColumn,
      candidate_id: fk('hr_candidates', false, 'CASCADE'),
      designation_id: fk('hr_designations', false, 'RESTRICT'),
      grade_id: fk('hr_grades', true, 'SET NULL'),
      start_date: date(false),
      expires_on: date(false),
      proposed_salary: dec(14, 2, true),
      status: enumOf(['DRAFT', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'], false, 'DRAFT'),
      letter_id: fk('hr_letters', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['candidate_id', 'status'], name: 'idx_hr_offer_cand' }]
  );

  await createTable(
    queryInterface,
    'hr_onboarding_templates',
    {
      id: idColumn,
      code: { ...str(60, false), unique: true },
      name: str(150, false),
      items: json(), // array of tasks
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_onboarding_tasks',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      task: str(255, false),
      owner_role: str(60, false),
      due_date: date(true),
      status: enumOf(['PENDING', 'DONE', 'WAIVED'], false, 'PENDING'),
      completed_by: actor(),
      completed_at: dateTime(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_onboard_emp_status' }]
  );

  // Add FK constraint from hr_eligibility_overrides.candidate_id -> hr_candidates.id if not present
  if (await queryInterface.tableExists('hr_eligibility_overrides')) {
    const fks = (await queryInterface.getForeignKeyReferencesForTable('hr_eligibility_overrides')) as Array<{ columnName: string }>;
    if (!fks.some((f) => f.columnName === 'candidate_id')) {
      await queryInterface.addConstraint('hr_eligibility_overrides', {
        fields: ['candidate_id'],
        type: 'foreign key',
        name: 'fk_hr_override_candidate',
        references: { table: 'hr_candidates', field: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      });
    }
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_onboarding_tasks',
    'hr_onboarding_templates',
    'hr_offers',
    'hr_interview_scores',
    'hr_interview_panelists',
    'hr_interview_rounds',
    'hr_candidate_documents',
    'hr_candidates',
    'hr_requisitions',
    'hr_staffing_norms',
  ]);
}
