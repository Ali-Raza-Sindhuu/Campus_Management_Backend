import { AppError } from '../../shared/errors/AppError.js';
import { selectOne } from '../../shared/db/query.js';

/**
 * Role scope — docs/13 §14.0, rules RS1–RS10.
 * `request.scope` is null for university-wide access, or the ids of the departments the user may work in.
 * For a role given for one building (RS11) the ids are building ids; only the hostel codes can carry them.
 * It is set only on routes declared with `requirePermission(code, { scoped: true })`; every other route refuses a scoped role.
 */
const NOBODY = [0];

/** SQL condition for a department column. Department ids come from the database, never from the request. */
export const inScope = (scope, column) => (scope ? `${column} IN (${(scope.length ? scope : NOBODY).map(Number).join(', ')})` : '1 = 1');

export const covers = (scope, departmentId) => !scope || scope.includes(Number(departmentId));

/** RS7 — a record outside the scope looks like one that does not exist. */
export function assertInScope(scope, departmentId, label = 'Record') {
  if (!covers(scope, departmentId)) throw new AppError(404, 'NOT_FOUND', `${label} not found`);
}

/** RS6 — the department a record belongs to. */
const DEPARTMENT_OF = {
  Student: 'SELECT p.department_id FROM students s JOIN programs p ON p.id = s.program_id WHERE s.id = :id',
  Batch: 'SELECT p.department_id FROM batches b JOIN programs p ON p.id = b.program_id WHERE b.id = :id',
  Curriculum: 'SELECT p.department_id FROM curricula c JOIN programs p ON p.id = c.program_id WHERE c.id = :id',
  'Class section': 'SELECT o.department_id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.id = :id',
  'Grade change request': `SELECT o.department_id FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id JOIN student_enrollments e ON e.id = r.student_enrollment_id
    JOIN class_sections s ON s.id = e.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE g.id = :id`,
  'Leave request': 'SELECT e.department_id FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = :id',
};

/** Route guard, after `requirePermission(code, { scoped: true })`: the record named in the URL must be in the scope (RS7). */
export const recordInScope = (label, param = 'id') => async (request, _response, next) => {
  try {
    if (request.scope) assertInScope(request.scope, (await selectOne(DEPARTMENT_OF[label], { id: request.params[param] }))?.departmentId, label);
    next();
  } catch (error) {
    next(error);
  }
};
