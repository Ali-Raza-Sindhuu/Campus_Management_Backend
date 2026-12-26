import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { hashPassword, publicId } from '../../modules/identity/crypto.js';
import { recomputeStudent } from '../../modules/exams/exams.service.js';

/**
 * Exams rehearsal data (docs/13 §9.0 EX1–EX15) for FA26, the term in `exams` status.
 *   • Every active FA26 section with students gets a locked assessment scheme on the HEC pattern:
 *     quizzes 10 %, assignments 10 %, midterm 25 %, project 15 %, final 40 %.
 *   • In-term marks (quizzes, assignments, midterm, project) are entered and published; the final is left for the teacher.
 *   • One senior gets a Finance hold that blocks exams, so the barred list (EX2) has both kinds of reason.
 *   • GPA of every student with results is recomputed by the Exams rule (best attempt, EX9).
 * Demo staff: `controller.exams` (Exam Controller) and the HOD role for the heads of CS and MATH and the Dean role for Prof. Dr. Saima Qureshi (docs/13 RS1), so the approval chain
 * teacher → HOD → Controller has three different people (EX7).
 * Deterministic and skipped when FA26 already has assessment schemes.
 */
export const productionSafe = false;

const COMPONENTS = [
  { name: 'Quizzes', type: 'quiz', total: 10, weight: 10, publish: true },
  { name: 'Assignments', type: 'assignment', total: 10, weight: 10, publish: true },
  { name: 'Midterm exam', type: 'midterm', total: 30, weight: 25, publish: true },
  { name: 'Project', type: 'project', total: 20, weight: 15, publish: true },
  { name: 'Final exam', type: 'final', total: 50, weight: 40, publish: false },
];

function random(seed) { // mulberry32
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export async function run(sequelize) {
  const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  const exec = (sql, replacements = {}) => sequelize.query(sql, { replacements });
  const insert = async (sql, replacements) => (await sequelize.query(sql, { replacements, type: QueryTypes.INSERT }))[0];

  // Demo approvers (created even when the rest is skipped).
  const [controller] = await rows("SELECT id FROM users WHERE username = 'controller.exams'");
  if (!controller) {
    const userId = await insert(`INSERT INTO users (public_id, username, email, password_hash, full_name, status, must_change_password) VALUES (:publicId, 'controller.exams', 'controller.exams@northbridge.edu.pk', :hash, 'Tariq Mahmood', 'active', 0)`,
      { publicId: publicId(), hash: await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026') });
    await exec("INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :userId, id, 'global', 0 FROM roles WHERE code = 'EXAM_CONTROLLER'", { userId });
  }
  await exec(`INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT e.user_id, r.id, 'department', d.id FROM departments d JOIN employees e ON e.id = d.hod_employee_id JOIN roles r ON r.code = 'HOD'
    WHERE d.code IN ('CS', 'MATH') AND e.user_id IS NOT NULL`);
  await exec(`INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT e.user_id, r.id, 'faculty', f.id FROM faculties f JOIN employees e ON e.id = f.dean_employee_id JOIN roles r ON r.code = 'DEAN'
    WHERE f.code = 'FEC' AND e.user_id IS NOT NULL`);

  const [term] = await rows("SELECT id FROM terms WHERE code = 'FA26'");
  if (!term) return { skipped: 'FA26 missing' };
  const [done] = await rows('SELECT COUNT(*) AS n FROM assessment_schemes a JOIN class_sections cs ON cs.id = a.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId', { termId: term.id });
  if (Number(done.n) > 0) return { skipped: 'FA26 assessments exist' };

  const next = random(2026);
  const sections = await rows(`SELECT cs.id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId AND cs.status = 'active'
    AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.class_section_id = cs.id AND e.status = 'registered') ORDER BY cs.id`, { termId: term.id });
  let marks = 0;
  for (const section of sections) {
    const schemeId = await insert("INSERT INTO assessment_schemes (class_section_id, status) VALUES (:id, 'locked')", { id: section.id });
    const roster = await rows("SELECT e.id, s.cgpa FROM student_enrollments e JOIN students s ON s.id = e.student_id WHERE e.class_section_id = :id AND e.status = 'registered' ORDER BY e.id", { id: section.id });
    for (const [index, component] of COMPONENTS.entries()) {
      const componentId = await insert(`INSERT INTO assessment_components (scheme_id, name, component_type, total_marks, weight_percent, is_published, sort_order)
        VALUES (:schemeId, :name, :type, :total, :weight, :published, :index)`, { schemeId, name: component.name, type: component.type, total: component.total, weight: component.weight, published: Number(component.publish), index });
      if (!component.publish) continue;
      for (const student of roster) {
        const cgpa = Number(student.cgpa) || 2.8; // first-semester students have no CGPA yet
        const percent = Math.max(20, Math.min(98, 38 + cgpa * 13 + (next() - 0.5) * 18));
        await exec('INSERT INTO assessment_marks (component_id, student_enrollment_id, obtained_marks, is_absent) VALUES (:componentId, :enrollmentId, :marks, 0)',
          { componentId, enrollmentId: student.id, marks: Math.round((component.total * percent) / 100 * 2) / 2 });
        marks += 1;
      }
    }
  }

  // EX2: an overdue fee bars one senior from the finals.
  const [defaulter] = await rows(`SELECT s.id FROM students s JOIN batches b ON b.id = s.batch_id WHERE b.code = 'BSCS-FA25'
    AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = s.id AND e.term_id = :termId AND e.status = 'registered') ORDER BY s.registration_no DESC LIMIT 1`, { termId: term.id });
  if (defaulter) {
    await exec(`INSERT INTO student_holds (student_id, hold_type, blocks, reason, placed_at)
      SELECT :id, 'FINANCE', JSON_ARRAY('registration', 'exams', 'results', 'transcript'), 'Second instalment of FA26 fee overdue (PKR 62,500)', NOW(3)
      FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM student_holds WHERE student_id = :id AND hold_type = 'FINANCE' AND released_at IS NULL)`, { id: defaulter.id });
  }

  const students = await rows('SELECT DISTINCT e.student_id FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id');
  for (const { student_id: studentId } of students) await sequelize.transaction((t) => recomputeStudent(studentId, t));
  return { sections: sections.length, marks, recomputed: students.length };
}
