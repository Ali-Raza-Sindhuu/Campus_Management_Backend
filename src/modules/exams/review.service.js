import { can } from '../identity/index.js';
import { fail, one, rows } from './shared.js';

/**
 * First approval of a result or grade change — docs/13 §14.0 RS8. The HOD of the course's department decides; the Dean only when no HOD can.
 * `requesterId` is the person who submitted the result or asked for the change.
 */
export async function reviewRights(access, code, { sectionId, departmentId, requesterId }, userId) {
  const none = { mayApprove: false, mayReturn: false, reason: null };
  const everywhere = can(access, code);
  const department = Number(departmentId);
  if (!everywhere && !access.scopes[code]?.includes(department)) return none;
  const teachers = await rows(`SELECT e.user_id FROM class_sections s JOIN employees e ON e.id IN (s.instructor_employee_id, s.co_instructor_employee_id) WHERE s.id = :sectionId AND e.user_id IS NOT NULL`, { sectionId });
  const involved = new Set([requesterId, ...teachers.map((row) => row.userId)].filter(Boolean).map(Number));
  const own = involved.has(Number(userId));
  const ownReason = own ? 'You submitted this or teach the section, so someone else must approve it (RS8).' : null;
  if (everywhere || access.heads.includes(department)) return { mayApprove: !own, mayReturn: true, reason: ownReason };
  const heads = await rows(`SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id AND r.code = 'HOD' AND r.status = 'active' JOIN users u ON u.id = ur.user_id AND u.status = 'active'
    WHERE ur.scope_type = 'department' AND ur.scope_id = :department AND (ur.valid_from IS NULL OR ur.valid_from <= CURDATE()) AND (ur.valid_to IS NULL OR ur.valid_to >= CURDATE())`, { department });
  if (heads.some((row) => !involved.has(Number(row.userId)))) return { ...none, reason: 'The Head of Department approves this first. The Dean decides only when no HOD can (RS8).' };
  return { mayApprove: !own, mayReturn: !own, reason: ownReason };
}

const sectionOf = (sectionId) => one(`SELECT s.id AS section_id, o.department_id, sr.submitted_by AS requester_id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id
  LEFT JOIN section_results sr ON sr.class_section_id = s.id WHERE s.id = :sectionId`, { sectionId });
const changeOf = (id) => one(`SELECT s.id AS section_id, o.department_id, g.requested_by AS requester_id FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id
  JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections s ON s.id = e.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE g.id = :id`, { id });

export const resultRights = async (access, sectionId, userId) => {
  const section = await sectionOf(sectionId);
  return section ? reviewRights(access, 'exams.section-results.approve', section, userId) : null;
};
export const gradeChangeRights = async (access, id, userId) => {
  const change = await changeOf(id);
  return change ? reviewRights(access, 'exams.grade-changes.approve', change, userId) : null;
};

const refuse = (rights) => fail(403, rights.reason?.startsWith('You ') ? 'SELF_APPROVAL' : 'FORBIDDEN', rights.reason ?? 'You do not have permission to do this.');

/** Before "approve" or "return" of a section result. A missing record is left to the service, which answers 404. */
export async function assertResultReview(access, sectionId, action, userId) {
  if (action === 'return' && can(access, 'exams.section-results.controller-approve')) return;
  const rights = await resultRights(access, sectionId, userId);
  if (rights && !(action === 'return' ? rights.mayReturn : rights.mayApprove)) throw refuse(rights);
}
export async function assertGradeChangeReview(access, id, decision, userId) {
  if (decision === 'reject' && can(access, 'exams.grade-changes.controller-approve')) return;
  const rights = await gradeChangeRights(access, id, userId);
  if (rights && !(decision === 'reject' ? rights.mayReturn : rights.mayApprove)) throw refuse(rights);
}
