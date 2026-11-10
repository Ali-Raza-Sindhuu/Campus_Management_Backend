import type { QueryInterface } from 'sequelize';
import { addColumns, createTable, date, dateTime, dropColumns, dropTables, enumOf, fk, idColumn, json, str, timestamps, uint, actor } from '../migrationHelpers.js';

/**
 * Student ID creation and the admission-to-student bridge:
 *  - student_id_formats / student_id_sequences / student_id_registry: configurable, collision-safe,
 *    never-reused student numbers
 *  - student_admission_records: one row per admitted student tying the new student to programme,
 *    curriculum version, cohort, entry term, quota, fee assessment and scholarship awards
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'student_id_formats', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(150, false), template: str(160, false),
    sequence_scope: enumOf(['GLOBAL', 'YEAR', 'SESSION', 'PROGRAM_SESSION', 'PROGRAM_YEAR'], false, 'PROGRAM_SESSION'), sequence_start: uint(false, 1), applies_to_award_levels: json(),
    effective_from: date(false), effective_until: date(), status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'), created_by: actor(), ...timestamps,
  });
  await createTable(queryInterface, 'student_id_sequences', {
    id: idColumn, format_id: fk('student_id_formats', false, 'CASCADE'), scope_key: str(120, false), last_value: uint(false, 0), ...timestamps,
  }, [{ fields: ['format_id', 'scope_key'], name: 'uq_student_id_sequence_scope', unique: true }]);
  await createTable(queryInterface, 'student_id_registry', {
    id: idColumn, student_number: { ...str(60, false), unique: true }, format_id: fk('student_id_formats', true, 'SET NULL'), scope_key: str(120), sequence_value: uint(true),
    user_id: fk('users', true, 'SET NULL'), application_id: { ...fk('admission_applications', true, 'SET NULL'), unique: true }, program_id: fk('programs', true, 'SET NULL'),
    status: enumOf(['ASSIGNED', 'VOID'], false, 'ASSIGNED'), void_reason: str(500), issued_by: actor(), issued_at: dateTime(false), ...timestamps,
  });
  await createTable(queryInterface, 'student_admission_records', {
    id: idColumn, student_user_id: fk('users'), application_id: { ...fk('admission_applications'), unique: true }, enrollment_id: fk('admission_enrollments', true, 'SET NULL'), student_number: str(60, false),
    program_id: fk('programs'), department_id: fk('departments', true, 'SET NULL'), degree_id: fk('degrees', true, 'SET NULL'), curriculum_version_id: fk('curriculum_versions', true, 'SET NULL'), cohort_id: fk('programme_cohorts', true, 'SET NULL'),
    admission_session_id: fk('admission_sessions'), entry_semester_id: fk('semesters', true, 'SET NULL'), entry_semester_number: uint(false, 1), applicant_type: str(30, false), admission_category: str(40, false), quota_code: str(40),
    fee_assessment_id: fk('admission_fee_assessments', true, 'SET NULL'), scholarship_award_ids: json(), admission_date: date(false), status: enumOf(['ADMITTED', 'ACTIVE', 'WITHDRAWN', 'DEFERRED'], false, 'ADMITTED'), ...timestamps,
  }, [{ fields: ['student_user_id'], name: 'idx_student_admission_user' }, { fields: ['program_id', 'cohort_id'], name: 'idx_student_admission_program_cohort' }]);
  await addColumns(queryInterface, 'admission_enrollments', { cohort_id: fk('programme_cohorts', true, 'SET NULL'), student_number: str(60) });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'admission_enrollments', ['student_number', 'cohort_id']);
  await dropTables(queryInterface, ['student_admission_records', 'student_id_registry', 'student_id_sequences', 'student_id_formats']);
  void dateTime; void timestamps;
}
