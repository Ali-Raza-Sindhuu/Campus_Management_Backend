import type { QueryInterface } from 'sequelize';
import { actor, addColumns, bool, createTable, date, dateTime, dropColumns, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const APPOINTMENT_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'ENDED', 'CANCELLED'] as const;

  // Add enforcement_mode to hr_positions
  await addColumns(queryInterface, 'hr_positions', {
    enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  });

  await createTable(
    queryInterface,
    'hr_appointments',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      position_id: fk('hr_positions', true, 'SET NULL'),
      designation_id: fk('hr_designations', false, 'RESTRICT'),
      department_id: fk('departments', true, 'SET NULL'),
      academic_unit_id: fk('academic_units', true, 'SET NULL'),
      office_id: fk('org_offices', true, 'SET NULL'),
      grade_id: fk('hr_grades', true, 'SET NULL'),
      employment_type: enumOf(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
      start_date: date(false),
      end_date: date(true),
      probation_end_date: date(true),
      status: enumOf(APPOINTMENT_STATUSES, false, 'DRAFT'),
      reporting_manager_employee_id: fk('hr_employees', true, 'SET NULL'),
      working_pattern: enumOf(['FULL_TIME', 'PART_TIME', 'HOURLY'], false, 'FULL_TIME'),
      weekly_hours: uint(true),
      is_primary: bool(true),
      created_by: actor(),
      approved_by: actor(),
      approved_at: dateTime(true),
      eligibility_result: json(),
      override_id: fk('hr_eligibility_overrides', true, 'SET NULL'),
      ...timestamps,
    },
    [
      { fields: ['employee_id', 'status'], name: 'idx_hr_apt_emp_status' },
      { fields: ['position_id'], name: 'idx_hr_apt_position' },
    ]
  );

  await createTable(
    queryInterface,
    'hr_contracts',
    {
      id: idColumn,
      appointment_id: fk('hr_appointments', false, 'CASCADE'),
      contract_number: { ...str(80, false), unique: true },
      start_date: date(false),
      end_date: date(false),
      renewal_of_contract_id: fk('hr_contracts', true, 'SET NULL'),
      status: enumOf(['DRAFT', 'ACTIVE', 'EXPIRED', 'TERMINATED'], false, 'DRAFT'),
      terms: json(),
      signed_at: dateTime(true),
      letter_id: uint(true), // FK to hr_letters added below
      ...timestamps,
    },
    [{ fields: ['appointment_id'], name: 'idx_hr_contract_apt' }]
  );

  await createTable(
    queryInterface,
    'hr_probations',
    {
      id: idColumn,
      appointment_id: fk('hr_appointments', false, 'CASCADE'),
      start_date: date(false),
      end_date: date(false),
      status: enumOf(['RUNNING', 'CONFIRMED', 'EXTENDED', 'FAILED'], false, 'RUNNING'),
      extended_until: date(true),
      decided_by: actor(),
      decided_at: dateTime(true),
      notes: text(true),
      ...timestamps,
    },
    [{ fields: ['appointment_id'], name: 'idx_hr_probation_apt' }]
  );

  await createTable(
    queryInterface,
    'hr_rank_history',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      rank: str(60, false),
      effective_from: date(false),
      effective_until: date(true),
      promotion_id: uint(true),
      source: str(80, false, 'INITIAL'),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_rank_hist_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_promotions',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      from_rank: str(60, false),
      to_rank: str(60, false),
      status: enumOf(['DRAFT', 'REQUESTED', 'ELIGIBILITY_FAILED', 'UNDER_REVIEW', 'RECOMMENDED', 'APPROVED', 'REJECTED', 'EFFECTIVE', 'CANCELLED'], false, 'DRAFT'),
      requested_by: actor(),
      effective_date: date(false),
      eligibility_result: json(),
      override_id: fk('hr_eligibility_overrides', true, 'SET NULL'),
      committee_notes: text(true),
      decided_by: actor(),
      decided_at: dateTime(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_promo_emp_status' }]
  );

  await createTable(
    queryInterface,
    'hr_transfers',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      from_department_id: fk('departments', true, 'SET NULL'),
      to_department_id: fk('departments', true, 'SET NULL'),
      from_unit_id: fk('academic_units', true, 'SET NULL'),
      to_unit_id: fk('academic_units', true, 'SET NULL'),
      from_office_id: fk('org_offices', true, 'SET NULL'),
      to_office_id: fk('org_offices', true, 'SET NULL'),
      effective_date: date(false),
      status: enumOf(['REQUESTED', 'APPROVED', 'EFFECTIVE', 'REJECTED'], false, 'REQUESTED'),
      reason: text(true),
      approved_by: actor(),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_transfer_emp' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_transfers',
    'hr_promotions',
    'hr_rank_history',
    'hr_probations',
    'hr_contracts',
    'hr_appointments',
  ]);
  await dropColumns(queryInterface, 'hr_positions', ['enforcement_mode']);
}
