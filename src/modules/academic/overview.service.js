import { select, selectOne } from '../../shared/db/query.js';

/**
 * A-200 Academics overview — docs/13 §4. Live numbers for the registrar's yearly loop (docs/13 §1.1):
 * structure → curriculum → term planning → scheduling. Scheduling tables arrive with A-224…A-227.
 */
export async function getAcademicOverview() {
  const totals = await selectOne(`SELECT
      (SELECT COUNT(*) FROM faculties WHERE status = 'active' AND deleted_at IS NULL) AS faculties,
      (SELECT COUNT(*) FROM departments WHERE status = 'active' AND deleted_at IS NULL) AS departments,
      (SELECT COUNT(*) FROM programs WHERE status = 'active' AND deleted_at IS NULL) AS programs,
      (SELECT COUNT(*) FROM programs WHERE status <> 'active' AND deleted_at IS NULL) AS programs_inactive,
      (SELECT COUNT(*) FROM courses WHERE status = 'active' AND deleted_at IS NULL) AS courses,
      (SELECT COALESCE(SUM(credit_hours_theory + credit_hours_lab), 0) FROM courses WHERE status = 'active' AND deleted_at IS NULL) AS course_credit_hours,
      (SELECT COUNT(*) FROM curricula WHERE status = 'active') AS curricula_active,
      (SELECT COUNT(*) FROM curricula WHERE status <> 'active') AS curricula_other,
      (SELECT COUNT(*) FROM program_learning_outcomes) AS learning_outcomes`, {},
  ['faculties', 'departments', 'programs', 'programsInactive', 'courses', 'courseCreditHours', 'curriculaActive', 'curriculaOther', 'learningOutcomes']);

  const programsWithoutCurriculum = await select(`SELECT p.code, p.name FROM programs p
    WHERE p.status = 'active' AND p.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM curricula c WHERE c.program_id = p.id AND c.status = 'active')
    ORDER BY p.code`);

  const faculties = await select(`SELECT f.code, f.name, f.dean_name,
      COUNT(DISTINCT d.id) AS departments, COUNT(DISTINCT p.id) AS programs, COUNT(DISTINCT c.id) AS courses
    FROM faculties f
    LEFT JOIN departments d ON d.faculty_id = f.id AND d.status = 'active' AND d.deleted_at IS NULL
    LEFT JOIN programs p ON p.department_id = d.id AND p.status = 'active' AND p.deleted_at IS NULL
    LEFT JOIN courses c ON c.department_id = d.id AND c.status = 'active' AND c.deleted_at IS NULL
    WHERE f.status = 'active' AND f.deleted_at IS NULL
    GROUP BY f.id ORDER BY f.sort_order, f.name`, {}, ['departments', 'programs', 'courses']);

  const programsByLevel = await select(`SELECT l.code, l.name, COUNT(p.id) AS programs FROM degree_levels l
    LEFT JOIN programs p ON p.degree_level_id = l.id AND p.status = 'active' AND p.deleted_at IS NULL
    GROUP BY l.id HAVING programs > 0 ORDER BY l.sort_order`, {}, ['programs']);

  const coursesByType = await select(`SELECT course_type, COUNT(*) AS total FROM courses
    WHERE status = 'active' AND deleted_at IS NULL GROUP BY course_type ORDER BY total DESC`, {}, ['total']);

  const terms = await select(`SELECT t.id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.status, y.code AS year_code
    FROM terms t JOIN academic_years y ON y.id = t.academic_year_id
    WHERE t.ends_on >= CURDATE() ORDER BY t.starts_on LIMIT 3`);

  const upcomingDates = await select(`SELECT e.title, e.category, e.starts_on, e.ends_on, t.code AS term_code FROM calendar_events e
    LEFT JOIN terms t ON t.id = e.term_id WHERE COALESCE(e.ends_on, e.starts_on) >= CURDATE() ORDER BY e.starts_on LIMIT 6`);

  return { totals, programsWithoutCurriculum, faculties, programsByLevel, coursesByType, terms, upcomingDates };
}
