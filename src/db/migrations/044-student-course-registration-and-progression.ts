import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, dropTables, enumOf, fk, idColumn, str, text, timestamps, uint, bool, dateTime, actor } from '../migrationHelpers.js';

/**
 * Student course registrations, waitlisting, attempts, and semester progression.
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'student_course_registrations', {
    id: idColumn,
    student_user_id: fk('users', false, 'CASCADE'),
    student_admission_record_id: fk('student_admission_records', true, 'SET NULL'),
    semester_id: fk('semesters', false, 'CASCADE'),
    course_offering_id: fk('course_offerings', false, 'CASCADE'),
    section_id: fk('course_offering_sections', false, 'CASCADE'),
    course_id: fk('courses', false, 'CASCADE'),
    status: enumOf(['REGISTERED', 'WAITLISTED', 'DROPPED', 'WITHDRAWN', 'COMPLETED', 'FAILED'], false, 'REGISTERED'),
    registration_type: enumOf(['REGULAR', 'REPEAT', 'REMEDIAL', 'AUDIT'], false, 'REGULAR'),
    credits: uint(false, 3),
    waitlist_position: uint(true),
    grade: str(10),
    grade_points: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
    is_passing: bool(false),
    attempt_number: uint(false, 1),
    override_approved: bool(false),
    override_reason: text(),
    override_by: actor(),
    registered_at: dateTime(false),
    dropped_at: dateTime(),
    created_by: actor(),
    updated_by: actor(),
    ...timestamps,
  }, [
    { fields: ['student_user_id', 'semester_id', 'course_id', 'attempt_number'], name: 'uq_student_course_semester_attempt', unique: true },
    { fields: ['section_id', 'status'], name: 'idx_reg_section_status' },
    { fields: ['student_user_id', 'semester_id'], name: 'idx_reg_student_semester' },
    { fields: ['student_user_id', 'course_id'], name: 'idx_reg_student_course' },
    { fields: ['course_offering_id', 'status'], name: 'idx_reg_offering_status' },
  ]);

  await createTable(queryInterface, 'student_semester_progressions', {
    id: idColumn,
    student_user_id: fk('users', false, 'CASCADE'),
    student_admission_record_id: fk('student_admission_records', true, 'SET NULL'),
    semester_id: fk('semesters', false, 'CASCADE'),
    semester_number: uint(false, 1),
    credits_attempted: uint(false, 0),
    credits_earned: uint(false, 0),
    gpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
    cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
    status: enumOf(['ELIGIBLE', 'PROBATION', 'SUSPENDED', 'PROGRESSED', 'COMPLETED'], false, 'ELIGIBLE'),
    remarks: text(),
    evaluated_at: dateTime(),
    evaluated_by: actor(),
    ...timestamps,
  }, [
    { fields: ['student_user_id', 'semester_id'], name: 'uq_student_semester_progression', unique: true },
    { fields: ['student_user_id', 'status'], name: 'idx_progression_student_status' },
  ]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['student_semester_progressions', 'student_course_registrations']);
}
