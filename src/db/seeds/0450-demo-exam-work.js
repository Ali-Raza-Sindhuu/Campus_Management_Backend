import { bandsFor, publishComponent, saveComponentMarks, submitSectionResults, transitionSectionResult } from '../../modules/exams/results.service.js';
import { createGradeChange, reviewGradeChange } from '../../modules/exams/grade-changes.service.js';
import { assignInvigilator, seatAllPapers, transitionExamSession } from '../../modules/exams/schedule.service.js';
import { activateTerm } from '../../modules/students/lifecycle.service.js';
import { register } from '../../modules/registration/enrollment.service.js';
import { demoTools } from './demo.js';

/**
 * Exams and registration in daily use (docs/13 §6.0, §9.0): seats and invigilators for the finals, four courses graded by a project
 * with results on every step of the approval, grade changes, early registrations for the next term and change requests.
 */
export const productionSafe = false;

/** course code, name of the graded work, the step it has reached */
const PROJECT_COURSES = [['SE-BSSE33', 'Studio project', 'submitted'], ['SE-BSSE34', 'Seminar paper', 'hod_approved'], ['BSCS-ID2', 'Field report', 'controller_approved'], ['BSSE-ID6', 'Data project', 'published']];

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'exams');
  const { rows, one, exec, add, actor, part } = tools;
  const controller = await actor('controller.exams'); const registrar = await actor('registrar'); const dean = await actor('emp-2009-0001'); const hod = await actor('emp-2014-0001');
  const term = await one("SELECT id FROM terms WHERE status = 'exams' ORDER BY starts_on DESC LIMIT 1");
  const next = await one("SELECT id FROM terms WHERE starts_on > CURRENT_DATE AND status = 'planned' ORDER BY starts_on LIMIT 1");
  if (!term) { console.log('  exams: no term is in its exam weeks, so seats and results are left out'); return; }
  const sectionOf = (code, termId = term.id) => one(`SELECT cs.id, e.user_id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN employees e ON e.id = cs.instructor_employee_id
    WHERE o.term_id = :termId AND c.code = :code ORDER BY cs.id LIMIT 1`, { termId, code });

  await part('results on every step', 'section_results', async () => {
    for (const [code, name, target] of PROJECT_COURSES) {
      const section = await sectionOf(code); const id = Number(section.id); const teacher = { userId: Number(section.user_id), context: {} };
      for (const paper of await rows("SELECT id FROM exam_sessions WHERE class_section_id = :id AND exam_type = 'final' AND status <> 'cancelled'", { id })) await transitionExamSession(Number(paper.id), 'cancelled', controller);
      const work = await one("SELECT k.id, k.total_marks FROM assessment_components k JOIN assessment_schemes a ON a.id = k.scheme_id WHERE a.class_section_id = :id AND k.component_type = 'final'", { id });
      await exec("UPDATE assessment_components SET component_type = 'project', name = :name WHERE id = :id", { name, id: work.id });
      const roster = await rows("SELECT e.id, s.cgpa FROM student_enrollments e JOIN students s ON s.id = e.student_id WHERE e.class_section_id = :id AND e.status = 'registered' ORDER BY e.id", { id });
      await saveComponentMarks(Number(work.id), roster.map((row, index) => ({ studentEnrollmentId: Number(row.id), obtainedMarks: Math.round(Number(work.total_marks) * Math.min(0.96, 0.42 + Number(row.cgpa) * 0.12 + (index % 3) * 0.03)) })), teacher);
      await publishComponent(Number(work.id), teacher);
      await submitSectionResults(id, teacher);
      const first = teacher.userId === dean.userId ? hod : dean;
      const steps = { submitted: 0, hod_approved: 1, controller_approved: 2, published: 3 }[target];
      for (const [action, who] of [['approve', first], ['controller_approve', controller], ['publish', controller]].slice(0, steps)) await transitionSectionResult(id, action, null, who);
    }
    return PROJECT_COURSES.length;
  }, "status IN ('submitted', 'hod_approved', 'controller_approved')");

  await part('grade changes', 'grade_change_requests', async () => {
    const section = await sectionOf('BSSE-ID6'); const teacher = { userId: Number(section.user_id), context: {} };
    const bands = (await bandsFor(Number(section.id))).sort((a, b) => Number(b.gradePoint) - Number(a.gradePoint)).map((band) => band.letter);
    const results = await rows('SELECT r.id, r.letter_grade FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.class_section_id = :id AND r.is_passed = 1 ORDER BY r.total_percent', { id: section.id });
    const list = [['Two pages of the report were not counted.', []], ['The marks of the second presentation were added late.', ['approve']], ['Total added wrongly: 8 marks were missing.', ['approve', 'controller_approve']], ['The student asks for a better grade to keep a scholarship.', ['reject']]];
    let made = 0;
    for (const [index, [reason, steps]] of list.entries()) {
      const result = results[index]; const better = result && bands[Math.max(0, bands.indexOf(result.letter_grade) - 1)];
      if (!result || better === result.letter_grade) continue;
      const { id } = await createGradeChange({ studentCourseResultId: Number(result.id), newGrade: better, reason }, teacher);
      for (const [step, decision] of steps.entries()) await reviewGradeChange(id, decision, decision === 'reject' ? 'A grade follows the marks, not the scholarship.' : null, step + 1, decision === 'controller_approve' ? controller : dean);
      made += 1;
    }
    return made;
  });

  await part('early registrations', 'student_enrollments', async () => {
    if (!next) return 0;
    const students = (await rows("SELECT id FROM students WHERE registration_no IN ('NBU-FA24-000103', 'NBU-FA24-000105', 'NBU-FA24-000107') AND status = 'active' ORDER BY id")).map((row) => Number(row.id));
    await activateTerm({ termId: Number(next.id), studentIds: students }, registrar);
    const sectionIds = []; for (const code of ['CS-311', 'CS-312', 'CS-313', 'CS-314']) sectionIds.push(Number((await sectionOf(code, next.id)).id));
    for (const studentId of students) await register({ studentId, termId: Number(next.id), sectionIds, actor: registrar });
    return students.length;
  }, `term_id = ${Number(next?.id ?? 0)}`);

  await part('change requests', 'add_drop_requests', async () => {
    const student = async (no) => one('SELECT s.id, b.advisor_employee_id, e.user_id AS advisor FROM students s LEFT JOIN batch_sections b ON b.id = s.batch_section_id LEFT JOIN employees e ON e.id = b.advisor_employee_id WHERE s.registration_no = :no', { no: `NBU-${no}` });
    const request = async ({ no, termId, action, code, to, reason, advice, status, note, ago }) => {
      const row = await student(no); const decided = status !== 'pending';
      return add(`INSERT INTO add_drop_requests (student_id, term_id, action, class_section_id, to_class_section_id, reason, advisor_status, advisor_note, advisor_user_id, advisor_at, status, reviewed_by, reviewed_at, review_note, created_at)
        VALUES (:studentId, :termId, :action, :section, :toSection, :reason, :advice, :advisorNote, :advisor, ${advice === 'pending' ? 'NULL' : 'DATE_SUB(NOW(), INTERVAL :seen DAY)'}, :status, :reviewer, ${decided ? 'DATE_SUB(NOW(), INTERVAL :seen DAY)' : 'NULL'}, :note, DATE_SUB(NOW(), INTERVAL :ago DAY))`,
      { studentId: row.id, termId, action, section: (await sectionOf(code, termId)).id, toSection: to ? (await sectionOf(to, termId)).id : null, reason, advice, advisorNote: advice === 'recommended' ? 'Agreed in our meeting.' : null, advisor: advice === 'pending' ? null : row.advisor,
        status, reviewer: decided ? registrar.userId : null, note: note ?? null, ago, seen: Math.max(ago - 2, 0) });
    };
    const now = Number(term.id); const later = Number(next?.id ?? term.id);
    if (next) {
      await request({ no: 'FA24-000103', termId: later, action: 'drop', code: 'CS-314', reason: 'I start a part-time job in February and want a lighter load.', advice: 'recommended', status: 'pending', ago: 3 });
      await request({ no: 'FA24-000105', termId: later, action: 'swap', code: 'CS-314', to: 'BSCS-ID3', reason: 'Environmental Science fits my final project better.', advice: 'pending', status: 'pending', ago: 1 });
      await request({ no: 'FA24-000107', termId: later, action: 'add', code: 'BSCS-ID1', reason: 'I would like to study one more course this term.', advice: 'recommended', status: 'pending', ago: 2 });
    }
    await request({ no: 'FA24-000102', termId: now, action: 'swap', code: 'CS-303', to: 'CS-304', reason: 'My friends are in the other class.', advice: 'pending', status: 'rejected', note: 'You are already registered in both courses.', ago: 104 });
    // A withdrawal keeps the course on the record as W and frees the seat (RG12).
    const leaving = await student('FA25-000107'); const section = await sectionOf('MATH-202');
    await request({ no: 'FA25-000107', termId: now, action: 'withdraw', code: 'MATH-202', reason: 'I missed three weeks with dengue fever and cannot catch up.', advice: 'recommended', status: 'approved', note: 'Medical report seen.', ago: 52 });
    await exec("UPDATE student_enrollments SET status = 'withdrawn', status_reason = 'Withdrawal approved: medical', status_changed_at = DATE_SUB(NOW(), INTERVAL 50 DAY) WHERE student_id = :student AND class_section_id = :section AND status = 'registered'", { student: leaving.id, section: section.id });
    await exec("UPDATE class_sections SET enrolled_count = (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = class_sections.id AND e.status IN ('registered', 'completed')) WHERE id = :id", { id: section.id });
    return next ? 5 : 2;
  });

  // After the withdrawal above, so nobody who left a course gets a seat.
  await part('seats and invigilators', 'exam_seats', async () => {
    const { papers, failed } = await seatAllPapers(Number(term.id), 'final', controller);
    if (failed.length) console.log(`  exams: ${failed.map((row) => `${row.courseCode}: ${row.reason}`).join('; ')}`);
    const teachers = (await rows("SELECT user_id FROM employees WHERE is_faculty = 1 AND status = 'active' AND user_id IS NOT NULL ORDER BY id")).map((row) => Number(row.user_id));
    let turn = 0;
    for (const room of await rows("SELECT a.id FROM exam_room_allocations a JOIN exam_sessions x ON x.id = a.exam_session_id WHERE x.term_id = :id AND x.exam_type = 'final' ORDER BY x.starts_at, a.id", { id: term.id })) {
      for (const role of ['chief', 'invigilator']) {
        for (let tries = 0; tries < teachers.length; tries += 1) {
          const userId = teachers[turn % teachers.length]; turn += 1;
          try { await assignInvigilator(Number(room.id), userId, role, controller); break; } catch (error) { if (error.status !== 409) throw error; }
        }
      }
    }
    return papers;
  });
}
