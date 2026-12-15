import { QueryTypes } from 'sequelize';

/**
 * Development demo data — prerequisite chains for the course catalogue (docs/02 `course_prerequisites`).
 * Rows sharing a `ruleGroup` are alternatives (any one satisfies the group); different groups are all required.
 * Skipped once any prerequisite exists, so edits made in the admin catalogue are never overwritten.
 */
export const productionSafe = false;

// [course, prerequisite, minimum grade, rule group]
const NAMED = [
  ['CS-111', 'CS-101', 'D', 1],
  ['CS-201', 'CS-111', 'C', 1],
  ['CS-202', 'CS-112', null, 1],
  ['CS-211', 'CS-201', null, 1],
  ['CS-212', 'CS-201', null, 1], ['CS-212', 'CS-202', null, 2],
  ['CS-213', 'CS-201', 'C', 1], ['CS-213', 'MATH-111', null, 2],
  ['CS-301', 'CS-212', null, 1],
  ['CS-302', 'MATH-111', null, 1],
  ['CS-303', 'CS-213', null, 1], ['CS-303', 'MATH-202', null, 2],
  ['CS-304', 'CS-211', null, 1],
  ['CS-311', 'CS-302', null, 1],
  ['CS-312', 'CS-301', null, 1],
  ['CS-313', 'CS-303', null, 1], ['CS-313', 'MATH-201', null, 2],
  ['CS-314', 'CS-212', null, 1],
  ['CS-401', 'CS-211', null, 1], ['CS-401', 'SE-211', null, 2],
  ['CS-402', 'CS-301', null, 1], ['CS-402', 'CS-314', null, 1],
  ['CS-403', 'SE-211', null, 1],
  ['CS-411', 'CS-401', 'D', 1],
  ['CS-412', 'CS-313', 'C', 1],
  ['CS-413', 'GE-104', null, 1],
  ['SE-211', 'CS-111', null, 1],
  ['MATH-201', 'MATH-101', null, 1],
  ['MATH-202', 'MATH-101', null, 1],
  ['GE-104', 'GE-101', null, 1],
];

const sql = (sequelize, query, replacements = {}) => sequelize.query(query, { replacements, type: QueryTypes.SELECT });

export async function run(sequelize) {
  const [{ total }] = await sql(sequelize, 'SELECT COUNT(*) AS total FROM course_prerequisites');
  if (Number(total) > 0) return;
  const courses = await sql(sequelize, 'SELECT id, code, course_type FROM courses WHERE deleted_at IS NULL');
  const byCode = new Map(courses.map((course) => [course.code, course]));
  const rows = [];
  const add = (code, prerequisite, minGrade, ruleGroup) => {
    const course = byCode.get(code);
    const required = byCode.get(prerequisite);
    if (course && required && course.id !== required.id) rows.push([course.id, required.id, minGrade, ruleGroup]);
  };
  for (const [code, prerequisite, minGrade, ruleGroup] of NAMED) add(code, prerequisite, minGrade, ruleGroup);

  // Programme-specific courses are coded <DEPT>-<PROGRAMME><semester><slot> (e.g. CS-BSAI21).
  // Slots 1–2 (foundations, methods) continue last semester's slot; slot 3 (studio) builds on last semester's methods;
  // the final project / thesis needs the previous semester's foundations.
  for (const course of courses) {
    const match = /^(.+[A-Z])(\d)(\d)$/.exec(course.code);
    if (!match) continue;
    const [, prefix, semesterText, slotText] = match;
    const semester = Number(semesterText);
    const slot = Number(slotText);
    if (semester < 2) continue;
    if (course.course_type === 'project' || course.course_type === 'thesis') add(course.code, `${prefix}${semester - 1}1`, 'C', 1);
    else if (slot === 1 || slot === 2) add(course.code, `${prefix}${semester - 1}${slot}`, null, 1);
    else if (slot === 3) add(course.code, `${prefix}${semester - 1}2`, null, 1);
  }

  for (const [courseId, prerequisiteCourseId, minGrade, ruleGroup] of rows) {
    await sequelize.query(
      'INSERT IGNORE INTO course_prerequisites (course_id, prerequisite_course_id, min_grade, rule_group) VALUES (?, ?, ?, ?)',
      { replacements: [courseId, prerequisiteCourseId, minGrade, ruleGroup], type: QueryTypes.INSERT },
    );
  }
}
