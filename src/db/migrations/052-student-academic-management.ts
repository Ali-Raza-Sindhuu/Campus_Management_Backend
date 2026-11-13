import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, dropTables, enumOf, fk, idColumn, json, str, text, date, dateTime, uint, actor } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'student_attendance_sessions', {
    id: idColumn, offering_id: fk('course_offerings'), section_id: fk('course_offering_sections'), session_date: date(false), lecture_reference: str(120), status: enumOf(['OPEN', 'LOCKED'], false, 'OPEN'), instructor_user_id: actor(), created_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['section_id', 'session_date', 'lecture_reference'], name: 'uq_attendance_session_reference', unique: true }, { fields: ['offering_id', 'section_id', 'session_date'], name: 'idx_attendance_session_scope' }]);
  await createTable(queryInterface, 'student_attendance_records', {
    id: idColumn, session_id: fk('student_attendance_sessions'), student_user_id: fk('users'), registration_id: fk('student_course_registrations'), status: enumOf(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']), corrected_by: actor(), correction_reason: text(), created_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['session_id', 'student_user_id'], name: 'uq_attendance_student_session', unique: true }, { fields: ['student_user_id', 'status'], name: 'idx_attendance_student_status' }]);
  await createTable(queryInterface, 'student_examinations', {
    id: idColumn, semester_id: fk('semesters'), offering_id: fk('course_offerings'), section_id: fk('course_offering_sections'), type: str(40, false), title: str(180, false), maximum_marks: { type: DataTypes.DECIMAL(8, 2), allowNull: false }, weightage: { type: DataTypes.DECIMAL(5, 2), allowNull: false }, examination_date: date(), status: enumOf(['DRAFT', 'PUBLISHED', 'CLOSED'], false, 'DRAFT'), created_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['offering_id', 'type', 'title'], name: 'uq_examination_offering_scope', unique: true }, { fields: ['semester_id', 'examination_date'], name: 'idx_examination_schedule' }]);
  await createTable(queryInterface, 'student_marks', {
    id: idColumn, examination_id: fk('student_examinations'), registration_id: fk('student_course_registrations'), student_user_id: fk('users'), marks: { type: DataTypes.DECIMAL(8, 2), allowNull: false }, status: enumOf(['DRAFT', 'SUBMITTED', 'VERIFIED', 'PUBLISHED'], false, 'DRAFT'), grade: str(20), grade_points: { type: DataTypes.DECIMAL(5, 2), allowNull: true }, is_passing: { type: DataTypes.BOOLEAN, allowNull: true }, correction_reason: text(), updated_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['examination_id', 'registration_id'], name: 'uq_mark_examination_registration', unique: true }, { fields: ['student_user_id', 'status'], name: 'idx_mark_student_status' }]);
  await createTable(queryInterface, 'student_gpa_snapshots', {
    id: idColumn, student_user_id: fk('users'), semester_id: fk('semesters', true, 'SET NULL'), grading_system_version_id: fk('grading_system_versions'), gpa: { type: DataTypes.DECIMAL(4, 2), allowNull: false }, cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: false }, attempted_credits: uint(false, 0), earned_credits: uint(false, 0), calculation_snapshot: json(false), calculated_at: dateTime(false), calculated_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['student_user_id', 'semester_id', 'calculated_at'], name: 'idx_gpa_student_term' }]);
  await createTable(queryInterface, 'student_transcripts', {
    id: idColumn, student_user_id: fk('users'), status: enumOf(['UNOFFICIAL', 'OFFICIAL'], false, 'UNOFFICIAL'), snapshot: json(false), generated_by: actor(), issued_at: dateTime(false), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['student_user_id', 'status', 'issued_at'], name: 'idx_transcript_student_status' }]);
  await createTable(queryInterface, 'student_academic_audit', {
    id: idColumn, student_user_id: fk('users'), entity_type: str(60, false), entity_id: uint(false), action: str(60, false), reason: text(), before_value: json(), after_value: json(), actor_id: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['student_user_id', 'entity_type', 'entity_id'], name: 'idx_student_academic_audit_entity' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> { await dropTables(queryInterface, ['student_academic_audit', 'student_transcripts', 'student_gpa_snapshots', 'student_marks', 'student_examinations', 'student_attendance_records', 'student_attendance_sessions']); }
