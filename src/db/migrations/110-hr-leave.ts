import type { QueryInterface } from 'sequelize';
import { actor, bool, createTable, date, dateTime, dec, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const GENDER_RESTRICTIONS = ['ANY', 'FEMALE', 'MALE'] as const;
  const ENTRY_TYPES = ['ACCRUAL', 'USAGE', 'ADJUSTMENT', 'CARRY_FORWARD', 'EXPIRY', 'ENCASHMENT', 'REVERSAL'] as const;
  const REQUEST_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'RECALLED'] as const;

  await createTable(
    queryInterface,
    'hr_leave_types',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(120, false),
      is_paid: bool(true),
      requires_document: bool(false),
      gender_restriction: enumOf(GENDER_RESTRICTIONS, false, 'ANY'),
      allows_half_day: bool(true),
      max_consecutive_days: uint(true),
      counts_weekends: bool(false),
      is_active: bool(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_leave_policies',
    {
      id: idColumn,
      leave_type_id: fk('hr_leave_types', false, 'CASCADE'),
      employee_category: str(40, true),
      employment_type: str(40, true),
      entitlement_days: dec(5, 2, false),
      accrual_method: enumOf(['ANNUAL_GRANT', 'MONTHLY', 'NONE'], false, 'ANNUAL_GRANT'),
      accrual_per_period: dec(5, 2, true),
      carry_forward_max: dec(5, 2, true),
      carry_forward_expiry_months: uint(true),
      encashable: bool(false),
      encashment_max_days: dec(5, 2, true),
      min_notice_days: uint(true),
      probation_allowed: bool(false),
      approval_steps: json(), // e.g. ["MANAGER", "HR"]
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
    'hr_leave_ledger',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      leave_type_id: fk('hr_leave_types', false, 'CASCADE'),
      entry_type: enumOf(ENTRY_TYPES),
      days: dec(6, 2, false), // signed
      period_year: uint(false),
      effective_date: date(false),
      reference_type: str(60, true),
      reference_id: uint(true),
      notes: text(true),
      created_by: actor(),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'leave_type_id'], name: 'idx_hr_leave_ledger_emp_type' }]
  );

  await createTable(
    queryInterface,
    'hr_leave_requests',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      leave_type_id: fk('hr_leave_types', false, 'RESTRICT'),
      start_date: date(false),
      end_date: date(false),
      half_day_part: enumOf(['NONE', 'FIRST_HALF', 'SECOND_HALF'], false, 'NONE'),
      days: dec(5, 2, false),
      reason: text(false),
      document_id: fk('hr_employee_documents', true, 'SET NULL'),
      status: enumOf(REQUEST_STATUSES, false, 'DRAFT'),
      current_step: uint(false, 1),
      substitute_employee_id: fk('hr_employees', true, 'SET NULL'),
      teaching_conflict: json(),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_leave_req_emp_status' }]
  );

  await createTable(
    queryInterface,
    'hr_leave_approvals',
    {
      id: idColumn,
      request_id: fk('hr_leave_requests', false, 'CASCADE'),
      step: uint(false, 1),
      approver_user_id: fk('users', false, 'CASCADE'),
      decision: enumOf(['APPROVED', 'REJECTED']),
      notes: text(true),
      decided_at: dateTime(false),
      ...timestamps,
    },
    [{ fields: ['request_id', 'step'], name: 'idx_hr_leave_appr_req_step' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_leave_approvals',
    'hr_leave_requests',
    'hr_leave_ledger',
    'hr_leave_policies',
    'hr_leave_types',
  ]);
}
