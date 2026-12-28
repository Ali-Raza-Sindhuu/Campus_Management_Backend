import { audit, inScope } from '../identity/index.js';
import { applyTermStanding } from '../students/index.js';
import { bandsFor, recomputeStudent } from './results.service.js';
import { exec, fail, insertRow, invalid, json, notFound, one, regulations, rows, transaction } from './shared.js';

/** Grade changes after publishing — docs/13 §9.0 EX12: teacher or office asks, HOD then Controller approve, GPA is recomputed. */

const round2 = (value) => Math.round(Number(value) * 100) / 100;

export const listGradeChanges = (status, scope = null) => rows(`SELECT g.id, g.student_course_result_id, g.old_grade, g.new_grade, g.reason, g.status, g.version, g.approvals, g.created_at, g.requested_by,
    ru.full_name AS requested_by_name, s.registration_no, s.full_name, c.code AS course_code, c.title AS course_title, t.code AS term_code, sr.published_at
  FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id JOIN student_enrollments e ON e.id = r.student_enrollment_id
  JOIN students s ON s.id = e.student_id JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  JOIN terms t ON t.id = e.term_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id LEFT JOIN users ru ON ru.id = g.requested_by
  WHERE (:status IS NULL OR g.status = :status) AND ${inScope(scope, 'o.department_id')} ORDER BY FIELD(g.status, 'pending', 'hod_approved', 'approved', 'rejected'), g.id DESC`, { status: status ?? null });

/** Published results for the grade-change picker. */
export const resultsLookup = (search) => rows(`SELECT r.id, r.letter_grade, r.total_percent, r.remark, cs.id AS class_section_id, s.registration_no, s.full_name, c.code AS course_code, c.title AS course_title, t.code AS term_code, sr.published_at
  FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN students s ON s.id = e.student_id JOIN class_sections cs ON cs.id = e.class_section_id
  JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = e.term_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id
  WHERE r.remark IS NULL OR r.remark <> 'W' HAVING :search IS NULL OR registration_no LIKE :pattern OR full_name LIKE :pattern OR course_code LIKE :pattern
  ORDER BY t.starts_on DESC, s.registration_no LIMIT 50`, { search: search || null, pattern: `%${search ?? ''}%` });

export async function createGradeChange(input, actor) {
  const result = await one(`SELECT r.id, r.letter_grade, r.remark, sr.status AS section_status, sr.published_at, cs.id AS section_id FROM student_course_results r
    JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id WHERE r.id = :id`, { id: input.studentCourseResultId });
  if (!result) throw notFound('Published result');
  if (result.remark === 'W') throw fail(409, 'INVALID_STATE', 'A withdrawal (W) has no grade to change.');
  if (result.letterGrade === input.newGrade) throw invalid('newGrade', 'Choose a different grade.');
  const bands = await bandsFor(result.sectionId);
  if (!bands.some((band) => band.letter === input.newGrade)) throw invalid('newGrade', `Choose a grade of the section's scheme (${bands.map((band) => band.letter).join(', ')}).`);
  if (result.sectionStatus === 'locked') throw fail(409, 'INVALID_STATE', 'This result is locked with its term, so its grades can no longer change (EX12).');
  const rules = await regulations();
  if (result.publishedAt) {
    const days = Math.floor((Date.now() - new Date(result.publishedAt).getTime()) / 86_400_000);
    if (days > Number(rules.gradeChangeDays)) throw fail(409, 'INVALID_STATE', `Grade changes close ${rules.gradeChangeDays} days after the result is published (this one ${days} days ago, EX12).`);
  }
  const pending = await one("SELECT id FROM grade_change_requests WHERE student_course_result_id = :id AND status IN ('pending', 'hod_approved')", { id: result.id });
  if (pending) throw fail(409, 'INVALID_STATE', 'A grade change for this result is already in progress.');
  const id = await insertRow('grade_change_requests', { studentCourseResultId: result.id, oldGrade: result.letterGrade, newGrade: input.newGrade, reason: input.reason, requestedBy: actor.userId, status: 'pending', approvals: {} });
  await audit({ userId: actor.userId, action: 'create', entityType: 'grade_change_request', entityId: id, after: input, context: actor.context });
  return { id };
}

export async function reviewGradeChange(id, decision, note, version, actor) {
  const request = await one(`SELECT g.*, r.student_enrollment_id, cs.id AS section_id, e.student_id, e.term_id FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id
    JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id WHERE g.id = :id`, { id });
  if (!request) throw notFound('Grade change request');
  const allowed = { approve: ['pending'], controller_approve: ['hod_approved'], reject: ['pending', 'hod_approved'] };
  if (!allowed[decision]?.includes(request.status)) throw fail(409, 'INVALID_STATE', 'This grade change has already moved on. Reload and try again.');
  if (Number(request.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This grade change was updated. Reload and try again.');
  if (decision !== 'reject' && Number(request.requestedBy) === Number(actor.userId)) throw fail(403, 'SELF_APPROVAL', 'You asked for this change, so someone else must approve it (EX12).');
  await transaction(async (t) => {
    const locked = await one('SELECT status, version, approvals FROM grade_change_requests WHERE id = :id FOR UPDATE', { id }, t);
    if (locked.status !== request.status || Number(locked.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This grade change was reviewed by someone else.');
    if (decision === 'controller_approve') {
      const band = (await bandsFor(request.sectionId, t)).find((item) => item.letter === request.newGrade);
      const result = await one('SELECT credit_hours FROM student_course_results WHERE id = :id', { id: request.studentCourseResultId }, t);
      await exec("UPDATE student_course_results SET letter_grade = :letter, grade_point = :gradePoint, quality_points = :quality, is_passed = :passed, result_status = 'changed', remark = NULL WHERE id = :id",
        { letter: band.letter, gradePoint: band.gradePoint, quality: round2(Number(band.gradePoint) * Number(result.creditHours)), passed: Number(band.isPassing), id: request.studentCourseResultId }, t);
      const summary = (await recomputeStudent(request.studentId, t)).find((row) => row.termId === Number(request.termId));
      if (summary) await applyTermStanding(request.studentId, request.termId, summary, t);
    }
    const approvals = json(locked.approvals, {}) ?? {};
    approvals[decision] = { userId: actor.userId, at: new Date().toISOString(), note: note ?? null };
    await exec('UPDATE grade_change_requests SET status = :status, approvals = :approvals, version = version + 1 WHERE id = :id',
      { status: { approve: 'hod_approved', controller_approve: 'approved', reject: 'rejected' }[decision], approvals: JSON.stringify(approvals), id }, t);
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'grade_change_request', entityId: id, before: { status: request.status }, after: { decision, note }, context: actor.context });
  return one('SELECT * FROM grade_change_requests WHERE id = :id', { id });
}
