import type { QueryInterface } from 'sequelize';
import { actor, addColumns, bool, createTable, date, dateTime, dropColumns, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_requisitions', {
    grade_id: fk('hr_grades', true, 'SET NULL'),
    academic_rank: str(60, true),
    required_qualification: text(true),
    required_experience: text(true),
    required_skills: text(true),
    vacancy_requirements: text(true),
    job_responsibilities: text(true),
    preferred_joining_date: date(true),
    application_closing_date: date(true),
    remarks: text(true),
    submitted_at: dateTime(true),
    submitted_by: actor(),
    rejection_reason: text(true),
    return_reason: text(true),
    cancellation_reason: text(true),
    staffing_warnings: json(true),
  });

  await queryInterface.changeColumn(
    'hr_requisitions',
    'status',
    enumOf(['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED'], false, 'DRAFT')
  );

  await createTable(
    queryInterface,
    'hr_requisition_approval_chains',
    {
      id: idColumn,
      scope_type: enumOf(['UNIVERSITY', 'DEPARTMENT', 'ACADEMIC_UNIT', 'DESIGNATION'], false, 'UNIVERSITY'),
      scope_id: uint(true),
      stage_no: uint(false, 1),
      role_name: str(60, false),
      is_active: bool(true),
      ...timestamps,
    },
    [
      { fields: ['scope_type', 'scope_id', 'stage_no'], name: 'uq_hr_req_approval_chain', unique: true },
      { fields: ['is_active'], name: 'idx_hr_req_approval_active' },
    ]
  );

  await createTable(
    queryInterface,
    'hr_requisition_approval_decisions',
    {
      id: idColumn,
      requisition_id: fk('hr_requisitions', false, 'CASCADE'),
      stage_no: uint(false, 1),
      role_name: str(60, false),
      approver_id: actor(),
      decision: enumOf(['APPROVED', 'REJECTED', 'RETURNED'], false),
      remarks: text(true),
      decided_at: dateTime(false),
      ...timestamps,
    },
    [
      { fields: ['requisition_id', 'stage_no'], name: 'uq_hr_req_decision_stage', unique: true },
      { fields: ['approver_id'], name: 'idx_hr_req_decision_approver' },
    ]
  );

  await addColumns(queryInterface, 'hr_requisitions', {
    current_approval_stage: uint(true),
  });

  const now = new Date();
  await queryInterface.bulkInsert('hr_requisition_approval_chains', [
    { scope_type: 'UNIVERSITY', scope_id: null, stage_no: 1, role_name: 'DEPARTMENT_HEAD', is_active: true, created_at: now, updated_at: now },
    { scope_type: 'UNIVERSITY', scope_id: null, stage_no: 2, role_name: 'DEAN', is_active: true, created_at: now, updated_at: now },
    { scope_type: 'UNIVERSITY', scope_id: null, stage_no: 3, role_name: 'HR_MANAGER', is_active: true, created_at: now, updated_at: now },
  ]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_requisition_approval_decisions', 'hr_requisition_approval_chains']);
  await queryInterface.changeColumn(
    'hr_requisitions',
    'status',
    enumOf(['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED'], false, 'DRAFT')
  );
  await dropColumns(queryInterface, 'hr_requisitions', [
    'current_approval_stage',
    'grade_id',
    'academic_rank',
    'required_qualification',
    'required_experience',
    'required_skills',
    'vacancy_requirements',
    'job_responsibilities',
    'preferred_joining_date',
    'application_closing_date',
    'remarks',
    'submitted_at',
    'submitted_by',
    'rejection_reason',
    'return_reason',
    'cancellation_reason',
    'staffing_warnings',
  ]);
}

