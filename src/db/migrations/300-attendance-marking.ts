import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, enumOf, fk, idColumn, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'attendance_settings', {
    id: idColumn, threshold_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 75 },
    late_counts_as_present: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    late_fraction: { type: DataTypes.DECIMAL(4, 2), allowNull: false, defaultValue: 0.5 },
    marking_window_days: uint(false, 7), auto_lock_days: uint(false, 14), version: uint(false, 0), updated_by: fk('users', true, 'SET NULL'), ...timestamps,
  }, [{ fields: ['id'], name: 'uq_attendance_settings_singleton', unique: true }]);
  await addColumns(queryInterface, 'student_attendance_sessions', {
    version: uint(false, 0), submitted_by: fk('users', true, 'SET NULL'), submitted_at: { type: DataTypes.DATE, allowNull: true }, locked_at: { type: DataTypes.DATE, allowNull: true },
  });
  if (await queryInterface.tableExists('student_attendance_records')) {
    await addColumns(queryInterface, 'student_attendance_records', { version: uint(false, 0), marked_by: fk('users', true, 'SET NULL'), marked_at: { type: DataTypes.DATE, allowNull: true } });
    await queryInterface.sequelize.query("ALTER TABLE student_attendance_records MODIFY status ENUM('PRESENT','ABSENT','LATE','EXCUSED','LEAVE') NOT NULL DEFAULT 'ABSENT'");
  } else {
    await createTable(queryInterface, 'student_attendance_records', { id: idColumn, session_id: fk('student_attendance_sessions', false, 'CASCADE'), student_user_id: fk('users'), registration_id: fk('student_course_registrations'), status: enumOf(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED', 'LEAVE']), version: uint(false, 0), marked_by: fk('users', true, 'SET NULL'), marked_at: { type: DataTypes.DATE, allowNull: true }, ...timestamps }, [{ fields: ['session_id', 'student_user_id'], name: 'uq_attendance_record_session_student', unique: true }]);
  }
  await createTable(queryInterface, 'attendance_leave_requests', {
    id: idColumn, student_user_id: fk('users'), section_id: fk('course_offering_sections'), start_date: { type: DataTypes.DATEONLY, allowNull: false }, end_date: { type: DataTypes.DATEONLY, allowNull: false }, reason: { type: DataTypes.TEXT, allowNull: false }, document_path: { type: DataTypes.STRING(500), allowNull: true }, status: enumOf(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'), reviewed_by: fk('users', true, 'SET NULL'), reviewed_at: { type: DataTypes.DATE, allowNull: true }, ...timestamps,
  }, [{ fields: ['student_user_id', 'section_id', 'start_date', 'end_date'], name: 'idx_att_leave_student_section_dates' }]);
  await createTable(queryInterface, 'attendance_condonations', {
    id: idColumn, student_user_id: fk('users'), section_id: fk('course_offering_sections'), reason: { type: DataTypes.TEXT, allowNull: false }, status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED'], false, 'REQUESTED'), requested_by: fk('users'), approved_by: fk('users', true, 'SET NULL'), decided_at: { type: DataTypes.DATE, allowNull: true }, ...timestamps,
  });
  await createTable(queryInterface, 'attendance_override_audit', {
    id: idColumn, session_id: fk('student_attendance_sessions'), actor_id: fk('users'), reason: { type: DataTypes.TEXT, allowNull: false }, before_value: { type: DataTypes.JSON, allowNull: true }, after_value: { type: DataTypes.JSON, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false },
  });
}
export async function down(queryInterface: QueryInterface): Promise<void> { for (const table of ['attendance_override_audit', 'attendance_condonations', 'attendance_leave_requests', 'attendance_settings']) if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table); }
