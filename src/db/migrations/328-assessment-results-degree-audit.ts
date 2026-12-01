import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, enumOf, fk, idColumn, json, text, timestamps, uint } from '../migrationHelpers.js';

export async function up(q: QueryInterface): Promise<void> {
  await addColumns(q, 'grading_system_versions', { is_default: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false } });
  await q.sequelize.query("ALTER TABLE semesters MODIFY status ENUM('DRAFT','UPCOMING','ACTIVE','GRADING','COMPLETED','ARCHIVED') NOT NULL DEFAULT 'DRAFT'");
  await createTable(q, 'academic_result_records', {
    id: idColumn, registration_id: fk('student_course_registrations'), semester_id: fk('semesters'), student_user_id: fk('users'),
    total_marks: { type: DataTypes.DECIMAL(8, 2), allowNull: false }, letter_grade: { type: DataTypes.STRING(20), allowNull: false },
    grade_points: { type: DataTypes.DECIMAL(5, 2), allowNull: false }, is_passing: { type: DataTypes.BOOLEAN, allowNull: false },
    status: enumOf(['DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED']), submitted_at: { type: DataTypes.DATE, allowNull: true },
    approved_by: fk('users', true, 'SET NULL'), approved_at: { type: DataTypes.DATE, allowNull: true }, published_at: { type: DataTypes.DATE, allowNull: true },
    version: uint(false, 0), ...timestamps,
  }, [{ fields: ['registration_id'], name: 'uq_academic_result_registration', unique: true }, { fields: ['semester_id', 'status'], name: 'idx_academic_result_term_status' }]);
  await createTable(q, 'academic_result_amendments', {
    id: idColumn, result_id: fk('academic_result_records'), requested_by: fk('users'), reason: text(false), proposed_total_marks: { type: DataTypes.DECIMAL(8, 2), allowNull: false },
    status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED']), decided_by: fk('users', true, 'SET NULL'), decision_note: text(), decided_at: { type: DataTypes.DATE, allowNull: true },
    ...timestamps,
  }, [{ fields: ['result_id', 'status'], name: 'idx_result_amendment_status' }]);
  await createTable(q, 'academic_student_term_records', {
    id: idColumn, student_user_id: fk('users'), semester_id: fk('semesters'), term_gpa: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    credit_hours_attempted: uint(false, 0), credit_hours_earned: uint(false, 0), cgpa: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    academic_standing: enumOf(['GOOD', 'WARNING', 'PROBATION', 'DISMISSAL']), calculation_snapshot: json(false), calculated_at: { type: DataTypes.DATE, allowNull: false }, ...timestamps,
  }, [{ fields: ['student_user_id', 'semester_id'], name: 'uq_academic_student_term_record', unique: true }]);
}

export async function down(q: QueryInterface): Promise<void> {
  for (const table of ['academic_student_term_records', 'academic_result_amendments', 'academic_result_records']) if (await q.tableExists(table)) await q.dropTable(table);
}
