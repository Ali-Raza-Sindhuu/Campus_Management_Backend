import type { QueryInterface } from 'sequelize';
import { actor, bool, createTable, date, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const ATTENDANCE_STATUSES = [
    'PRESENT',
    'ABSENT',
    'LATE',
    'HALF_DAY',
    'ON_LEAVE',
    'HOLIDAY',
    'WEEKLY_OFF',
  ] as const;

  await createTable(
    queryInterface,
    'hr_holidays',
    {
      id: idColumn,
      holiday_date: date(false),
      name: str(150, false),
      holiday_type: enumOf(['PUBLIC', 'UNIVERSITY', 'RELIGIOUS'], false, 'PUBLIC'),
      applies_to: enumOf(['ALL', 'FACULTY', 'STAFF'], false, 'ALL'),
      ...timestamps,
    },
    [{ fields: ['holiday_date'], name: 'idx_hr_holiday_date' }]
  );

  await createTable(
    queryInterface,
    'hr_shifts',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(120, false),
      start_time: str(10, false), // e.g. "09:00"
      end_time: str(10, false),   // e.g. "17:00"
      grace_minutes: uint(false, 15),
      late_after_minutes: uint(false, 30),
      half_day_after_minutes: uint(false, 120),
      weekly_off: json(), // e.g. [6, 7]
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_employee_shifts',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      shift_id: fk('hr_shifts', false, 'CASCADE'),
      effective_from: date(false),
      effective_until: date(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'effective_from'], name: 'idx_hr_emp_shift_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_attendance',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      attendance_date: date(false),
      check_in: str(10, true),
      check_out: str(10, true),
      status: enumOf(ATTENDANCE_STATUSES, false, 'PRESENT'),
      source: enumOf(['MANUAL', 'IMPORT'], false, 'MANUAL'),
      worked_minutes: uint(false, 0),
      late_minutes: uint(false, 0),
      leave_request_id: fk('hr_leave_requests', true, 'SET NULL'),
      remarks: str(255, true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'attendance_date'], name: 'uq_hr_att_emp_date', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_attendance_imports',
    {
      id: idColumn,
      file_name: str(255, false),
      total_rows: uint(false, 0),
      accepted_rows: uint(false, 0),
      rejected_rows: uint(false, 0),
      rejected: json(),
      status: enumOf(['COMPLETED', 'FAILED'], false, 'COMPLETED'),
      imported_by: actor(),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_attendance_regularizations',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      attendance_date: date(false),
      requested_check_in: str(10, true),
      requested_check_out: str(10, true),
      reason: text(false),
      status: enumOf(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'),
      decided_by: actor(),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'attendance_date'], name: 'idx_hr_att_reg_emp_date' }]
  );

  await createTable(
    queryInterface,
    'hr_teaching_attendance',
    {
      id: idColumn,
      section_instructor_id: fk('section_instructors', false, 'CASCADE'),
      session_date: date(false),
      held: bool(true),
      makeup_for_date: date(true),
      duration_minutes: uint(false, 90),
      recorded_by: actor(),
      notes: text(true),
      ...timestamps,
    },
    [{ fields: ['section_instructor_id', 'session_date'], name: 'uq_hr_teach_att_inst_date', unique: true }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_teaching_attendance',
    'hr_attendance_regularizations',
    'hr_attendance_imports',
    'hr_attendance',
    'hr_employee_shifts',
    'hr_shifts',
    'hr_holidays',
  ]);
}
