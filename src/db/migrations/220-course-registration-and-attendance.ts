import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, enumOf, fk, idColumn, str, timestamps, uint } from '../migrationHelpers.js';

async function addIndexIfMissing(
  queryInterface: QueryInterface,
  table: string,
  fields: string[],
  options: { name: string; unique?: boolean },
): Promise<void> {
  const indexes = (await queryInterface.showIndex(table)) as Array<{ name?: string }>;
  if (!indexes.some((idx) => idx.name === options.name)) {
    await queryInterface.addIndex(table, fields, options);
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  // 1. Registration settings (singleton config with optimistic version lock)
  await createTable(queryInterface, 'registration_settings', {
    id: idColumn,
    advisor_approval_required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    waitlist_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    max_repeat_attempts: uint(false, 3),
    drop_refund_after_deadline: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    per_credit_fee_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    version: uint(false, 0),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });

  // 2. Dedicated registration waitlist table
  await createTable(
    queryInterface,
    'registration_waitlist',
    {
      id: idColumn,
      student_user_id: fk('users'),
      semester_id: fk('semesters'),
      course_offering_id: fk('course_offerings'),
      section_id: fk('course_offering_sections'),
      position: uint(false),
      status: enumOf(['WAITING', 'PROMOTED', 'EXPIRED', 'CANCELLED'], false, 'WAITING'),
      promoted_registration_id: fk('student_course_registrations', true, 'SET NULL'),
      promoted_at: { type: DataTypes.DATE, allowNull: true },
      ...timestamps,
    },
    [
      { fields: ['student_user_id', 'course_offering_id'], name: 'uq_reg_waitlist_student_offering', unique: true },
      { fields: ['section_id', 'status', 'position'], name: 'idx_reg_waitlist_section_status_pos' },
    ],
  );

  // 3. Registration state transition history
  await createTable(
    queryInterface,
    'student_registration_history',
    {
      id: idColumn,
      registration_id: fk('student_course_registrations'),
      from_status: str(30, true),
      to_status: str(30, false),
      reason: { type: DataTypes.TEXT, allowNull: true },
      actor_id: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
    },
    [{ fields: ['registration_id', 'created_at'], name: 'idx_reg_history_reg_created' }],
  );

  // 4. Extend student_course_registrations for advisor approval, withdrawal timestamp, version, and unique offering/semester
  await addColumns(queryInterface, 'student_course_registrations', {
    advisor_approval_status: enumOf(['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'], false, 'NOT_REQUIRED'),
    advisor_approved_by: fk('users', true, 'SET NULL'),
    advisor_approved_at: { type: DataTypes.DATE, allowNull: true },
    advisor_notes: { type: DataTypes.TEXT, allowNull: true },
    withdrawn_at: { type: DataTypes.DATE, allowNull: true },
    version: uint(false, 0),
  });
  await addIndexIfMissing(
    queryInterface,
    'student_course_registrations',
    ['student_user_id', 'course_offering_id', 'semester_id'],
    { name: 'uq_reg_student_offering_semester', unique: true },
  );

  // 5. Attendance sessions foundation (Day 5 fills student_attendance_records)
  await createTable(
    queryInterface,
    'student_attendance_sessions',
    {
      id: idColumn,
      semester_id: fk('semesters'),
      section_id: fk('course_offering_sections'),
      timetable_slot_id: fk('academic_timetable_slots'),
      session_date: { type: DataTypes.DATEONLY, allowNull: false },
      start_time: { type: DataTypes.TIME, allowNull: false },
      end_time: { type: DataTypes.TIME, allowNull: false },
      class_type: enumOf(['LECTURE', 'LAB', 'TUTORIAL'], false, 'LECTURE'),
      room_id: fk('academic_rooms', true, 'SET NULL'),
      employee_id: fk('hr_employees', true, 'SET NULL'),
      status: enumOf(['SCHEDULED', 'COMPLETED', 'CANCELLED'], false, 'SCHEDULED'),
      ...timestamps,
    },
    [
      { fields: ['section_id', 'session_date', 'timetable_slot_id'], name: 'uq_att_session_sec_date_slot', unique: true },
      { fields: ['semester_id', 'session_date'], name: 'idx_att_session_sem_date' },
    ],
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'student_attendance_sessions',
    'student_registration_history',
    'registration_waitlist',
    'registration_settings',
  ]);
  await queryInterface.removeIndex('student_course_registrations', 'uq_reg_student_offering_semester').catch(() => undefined);
  await dropColumns(queryInterface, 'student_course_registrations', [
    'advisor_approval_status',
    'advisor_approved_by',
    'advisor_approved_at',
    'advisor_notes',
    'withdrawn_at',
    'version',
  ]);
}
