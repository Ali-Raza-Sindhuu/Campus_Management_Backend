import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { assertOk, evaluate, loadStudent } from './rules.service.js';
import { changeMode, closeEnrollment } from './enrollment.service.js';
import { openWindow } from './windows.service.js';
import { exec, fail, insertRow, invalid, notFound, one, rows, studentByUser, transaction } from './shared.js';

/** Change requests — docs/13 RG11 (add / drop / swap in the add-drop window) and RG12 (withdraw, W). */

const REQUEST_SELECT = `SELECT r.id, r.student_id, s.registration_no, s.full_name, b.code AS batch_code, r.term_id, t.code AS term_code, r.action, r.reason, r.status, r.advisor_status, r.advisor_note,
    r.class_section_id, c1.code AS course_code, c1.title AS course_title, cs1.code AS section_code,
    r.to_class_section_id, c2.code AS to_course_code, cs2.code AS to_section_code,
    r.review_note, r.reviewed_at, ru.username AS reviewed_by_username, r.created_at
  FROM add_drop_requests r JOIN students s ON s.id = r.student_id JOIN batches b ON b.id = s.batch_id JOIN terms t ON t.id = r.term_id
  JOIN class_sections cs1 ON cs1.id = r.class_section_id JOIN course_offerings o1 ON o1.id = cs1.course_offering_id JOIN courses c1 ON c1.id = o1.course_id
  LEFT JOIN class_sections cs2 ON cs2.id = r.to_class_section_id LEFT JOIN course_offerings o2 ON o2.id = cs2.course_offering_id LEFT JOIN courses c2 ON c2.id = o2.course_id
  LEFT JOIN users ru ON ru.id = r.reviewed_by`;

export async function createRequest(userId, input) {
  const studentId = await studentByUser(userId);
  const student = await loadStudent(studentId, input.termId);
  const registered = await one("SELECT id FROM student_enrollments WHERE student_id = :studentId AND class_section_id = :sectionId AND term_id = :termId AND status = 'registered'",
    { studentId, sectionId: input.classSectionId, termId: input.termId });
  if (input.action === 'withdraw') {
    if (!registered) throw invalid('classSectionId', 'Choose a course you are registered in.');
    const { mode, withdrawUntil } = await changeMode(input.termId);
    if (mode === 'closed') throw fail(423, 'WITHDRAW_CLOSED', `The withdrawal deadline (${withdrawUntil}) has passed.`);
    if (mode === 'drop') throw fail(409, 'INVALID_STATE', 'Add/drop is still open: ask for a drop instead of a withdrawal.');
  } else {
    if (!await openWindow(input.termId, ['add_drop'], student)) throw fail(423, 'WINDOW_CLOSED', 'The add/drop window is closed.');
    if (['drop', 'swap'].includes(input.action) && !registered) throw invalid('classSectionId', 'Choose a course you are registered in.');
    if (input.action !== 'drop') {
      const target = input.action === 'swap' ? input.toClassSectionId : input.classSectionId;
      const result = await evaluate({ studentId, termId: input.termId, sectionIds: [target], excludeSectionIds: input.action === 'swap' ? [input.classSectionId] : [] });
      assertOk(result);
    }
  }
  if (await one("SELECT id FROM add_drop_requests WHERE student_id = :studentId AND class_section_id = :sectionId AND status = 'pending'", { studentId, sectionId: input.classSectionId })) {
    throw fail(409, 'DUPLICATE_REQUEST', 'You already have a pending request for this course.');
  }
  const id = await insertRow('add_drop_requests', { studentId, termId: input.termId, action: input.action, classSectionId: input.classSectionId, toClassSectionId: input.toClassSectionId ?? null, reason: input.reason, status: 'pending', advisorStatus: 'pending' });
  return { id, status: 'pending' };
}

export const listRequests = ({ status, termId }) => rows(`${REQUEST_SELECT} WHERE 1 = 1 ${status ? 'AND r.status = :status' : ''} ${termId ? 'AND r.term_id = :termId' : ''} ORDER BY r.status = 'pending' DESC, r.created_at DESC`, { status, termId });
export const myRequests = async (userId) => rows(`${REQUEST_SELECT} WHERE r.student_id = :studentId ORDER BY r.created_at DESC`, { studentId: await studentByUser(userId) });

/** Approval re-runs the rules on the new section (RG11); a withdrawal re-checks the deadline (RG12). */
export async function reviewRequest(id, decision, note, actor) {
  const request = await one('SELECT * FROM add_drop_requests WHERE id = :id', { id });
  if (!request) throw notFound('Change request');
  if (request.status !== 'pending') throw fail(409, 'INVALID_STATE', 'This request has already been decided.');
  if (decision === 'reject' && !note) throw invalid('note', 'Give the student a reason.');
  await transaction(async (t) => {
    const locked = await one('SELECT status FROM add_drop_requests WHERE id = :id FOR UPDATE', { id }, t);
    if (locked.status !== 'pending') throw fail(409, 'INVALID_STATE', 'This request has already been decided.');
    if (decision === 'approve') {
      const enrollment = await one("SELECT id FROM student_enrollments WHERE student_id = :studentId AND class_section_id = :sectionId AND term_id = :termId AND status = 'registered'",
        { studentId: request.studentId, sectionId: request.classSectionId, termId: request.termId }, t);
      if (request.action !== 'add' && !enrollment) throw fail(409, 'INVALID_STATE', 'The course is no longer registered.');
      if (request.action === 'withdraw') await closeEnrollment(enrollment.id, 'withdraw', request.reason, actor, t);
      if (request.action === 'drop' || request.action === 'swap') {
        await exec("UPDATE student_enrollments SET status = 'dropped', status_reason = :reason, status_changed_at = NOW() WHERE id = :id", { id: enrollment.id, reason: `Change request #${id}` }, t);
        await exec('UPDATE class_sections SET enrolled_count = GREATEST(0, enrolled_count - 1) WHERE id = :sectionId', { sectionId: request.classSectionId }, t);
      }
      if (request.action === 'add' || request.action === 'swap') {
        const target = request.action === 'swap' ? request.toClassSectionId : request.classSectionId;
        const result = await evaluate({ studentId: request.studentId, termId: request.termId, sectionIds: [target], transaction: t, lock: true });
        assertOk(result);
        const section = result.sections[0];
        const seat = await exec('UPDATE class_sections SET enrolled_count = enrolled_count + 1 WHERE id = :id AND enrolled_count < max_seats', { id: target }, t);
        if (!seat) throw fail(409, 'CAPACITY_EXCEEDED', `${section.courseCode}: no seats left.`);
        const existing = await one('SELECT id FROM student_enrollments WHERE student_id = :studentId AND class_section_id = :sectionId FOR UPDATE', { studentId: request.studentId, sectionId: target }, t);
        if (existing) await exec("UPDATE student_enrollments SET status = 'registered', enrollment_type = :type, registered_at = NOW(), provisional_prerequisite = :provisional, status_reason = NULL WHERE id = :id", { id: existing.id, type: section.type, provisional: section.provisional ? 1 : 0 }, t);
        else await insertRow('student_enrollments', { studentId: request.studentId, classSectionId: target, termId: request.termId, enrollmentType: section.type, status: 'registered', registeredAt: new Date(), provisionalPrerequisite: section.provisional ? 1 : 0 }, t);
      }
    }
    await exec("UPDATE add_drop_requests SET status = :status, reviewed_by = :userId, reviewed_at = NOW(), review_note = :note WHERE id = :id",
      { status: decision === 'approve' ? 'approved' : 'rejected', userId: actor.userId, note: note ?? null, id }, t);
    await notifyStudent(request.studentId, { category: 'registration', title: `Course change ${decision === 'approve' ? 'approved' : 'rejected'}`, body: note, link: '/student/registration' }, t);
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'add_drop_request', entityId: id, after: { decision, note }, context: actor.context });
  return { id, status: decision === 'approve' ? 'approved' : 'rejected' };
}
