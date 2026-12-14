import { json, select, selectOne } from '../../shared/db/query.js';

const PROGRAM_COLUMNS = `p.code, p.name, p.short_name, p.duration_years, p.total_semesters, p.total_credit_hours, p.mode, p.summary,
  p.hero_image_url, p.is_featured, d.code AS department_code, d.name AS department_name, f.code AS faculty_code, f.name AS faculty_name,
  dl.code AS level_code, dl.name AS level_name,
  EXISTS (SELECT 1 FROM admission_cycle_programs acp JOIN admission_cycles ac ON ac.id = acp.cycle_id
          WHERE acp.program_id = p.id AND acp.status = 'open' AND ac.status = 'open' AND NOW() BETWEEN ac.opens_at AND ac.closes_at) AS is_admission_open`;

const PROGRAM_FROM = `FROM programs p
  JOIN departments d ON d.id = p.department_id
  JOIN faculties f ON f.id = d.faculty_id
  JOIN degree_levels dl ON dl.id = p.degree_level_id
  WHERE p.is_public = 1 AND p.status = 'active' AND p.deleted_at IS NULL`;

const shapeProgram = (row) => ({
  ...row,
  isAdmissionOpen: Boolean(row.isAdmissionOpen),
  durationYears: Number(row.durationYears),
});

export async function listFaculties() {
  return select(`SELECT f.code, f.name, f.dean_name, f.dean_title, f.summary, f.hero_image_url,
      (SELECT COUNT(*) FROM departments d WHERE d.faculty_id = f.id AND d.is_public = 1 AND d.deleted_at IS NULL) AS department_count,
      (SELECT COUNT(*) FROM programs p JOIN departments d ON d.id = p.department_id
        WHERE d.faculty_id = f.id AND p.is_public = 1 AND p.status = 'active' AND p.deleted_at IS NULL) AS program_count
    FROM faculties f WHERE f.is_public = 1 AND f.status = 'active' AND f.deleted_at IS NULL ORDER BY f.sort_order, f.name`, {}, ['departmentCount', 'programCount']);
}

export async function getFaculty(code) {
  const faculty = await selectOne(`SELECT id, code, name, dean_name, dean_title, summary, description, hero_image_url
    FROM faculties WHERE code = :code AND is_public = 1 AND status = 'active' AND deleted_at IS NULL`, { code });
  if (!faculty) return null;
  const departments = await listDepartments({ faculty: code });
  const programs = await listPrograms({ faculty: code });
  const { id, ...rest } = faculty;
  return { ...rest, departments, programs };
}

export async function listDepartments({ faculty } = {}) {
  return select(`SELECT d.code, d.name, d.summary, d.hod_name, d.hero_image_url, f.code AS faculty_code, f.name AS faculty_name,
      (SELECT COUNT(*) FROM programs p WHERE p.department_id = d.id AND p.is_public = 1 AND p.status = 'active' AND p.deleted_at IS NULL) AS program_count
    FROM departments d JOIN faculties f ON f.id = d.faculty_id
    WHERE d.is_public = 1 AND d.status = 'active' AND d.deleted_at IS NULL ${faculty ? 'AND f.code = :faculty' : ''}
    ORDER BY f.sort_order, d.name`, { faculty }, ['programCount']);
}

export async function getDepartment(code) {
  const department = await selectOne(`SELECT d.id, d.code, d.name, d.summary, d.description, d.hod_name, d.email, d.phone, d.hero_image_url,
      f.code AS faculty_code, f.name AS faculty_name
    FROM departments d JOIN faculties f ON f.id = d.faculty_id
    WHERE d.code = :code AND d.is_public = 1 AND d.status = 'active' AND d.deleted_at IS NULL`, { code });
  if (!department) return null;
  const programs = await listPrograms({ department: code });
  const facilities = await select(`SELECT r.code, COALESCE(r.name, r.code) AS name, r.room_type, r.capacity, b.name AS building_name
    FROM rooms r JOIN buildings b ON b.id = r.building_id
    WHERE r.owner_department_id = :id AND r.room_type IN ('lab', 'computer_lab') AND r.status = 'active' AND r.deleted_at IS NULL
    ORDER BY r.code`, { id: department.id }, ['capacity']);
  const { id, ...rest } = department;
  return { ...rest, programs, facilities };
}

export async function listDegreeLevels() {
  return select('SELECT code, name, min_years, max_years FROM degree_levels ORDER BY sort_order');
}

/** Filters: faculty, department, level, mode (codes), search, admissionOpen, featured. */
export async function listPrograms(filters = {}) {
  const conditions = [];
  if (filters.faculty) conditions.push('f.code = :faculty');
  if (filters.department) conditions.push('d.code = :department');
  if (filters.level) conditions.push('dl.code = :level');
  if (filters.mode) conditions.push('p.mode = :mode');
  if (filters.featured) conditions.push('p.is_featured = 1');
  if (filters.search) conditions.push('(p.name LIKE :search OR p.code LIKE :search OR d.name LIKE :search)');
  const having = filters.admissionOpen ? 'HAVING is_admission_open = 1' : '';
  const rows = await select(`SELECT ${PROGRAM_COLUMNS} ${PROGRAM_FROM} ${conditions.map((condition) => `AND ${condition}`).join(' ')}
    ${having} ORDER BY dl.sort_order, p.name`, { ...filters, search: filters.search ? `%${filters.search}%` : undefined });
  return rows.map(shapeProgram);
}

export async function getProgram(code) {
  const program = await selectOne(`SELECT p.id, ${PROGRAM_COLUMNS}, p.description, p.career_prospects, p.min_cgpa_graduation ${PROGRAM_FROM} AND p.code = :code`, { code }, ['minCgpaGraduation']);
  if (!program) return null;
  const outcomes = await select('SELECT code, statement FROM program_learning_outcomes WHERE program_id = :id ORDER BY sort_order', { id: program.id });
  const curriculum = await selectOne(`SELECT id, code, name, total_credit_hours FROM curricula WHERE program_id = :id AND status = 'active'
    ORDER BY effective_from_batch_year DESC LIMIT 1`, { id: program.id });
  let semesters = [];
  if (curriculum) {
    const courses = await select(`SELECT cc.semester_number, cc.course_category, c.code, c.title, c.credit_hours_theory, c.credit_hours_lab
      FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id
      WHERE cc.curriculum_id = :id ORDER BY cc.semester_number, cc.sort_order`, { id: curriculum.id });
    const bySemester = new Map();
    for (const course of courses) {
      const list = bySemester.get(course.semesterNumber) ?? [];
      list.push({ code: course.code, title: course.title, category: course.courseCategory, creditHours: course.creditHoursTheory + course.creditHoursLab, labCreditHours: course.creditHoursLab });
      bySemester.set(course.semesterNumber, list);
    }
    semesters = [...bySemester.entries()].map(([number, list]) => ({ number, creditHours: list.reduce((sum, course) => sum + course.creditHours, 0), courses: list }));
  }
  const { id, careerProspects, ...rest } = shapeProgram(program);
  return {
    ...rest,
    careerProspects: json(careerProspects, []),
    outcomes,
    curriculum: curriculum ? { code: curriculum.code, name: curriculum.name, totalCreditHours: curriculum.totalCreditHours, semesters } : null,
    programId: id,
  };
}

export async function listCalendar({ term } = {}) {
  const terms = await select(`SELECT t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.status FROM terms t ORDER BY t.starts_on`);
  const events = await select(`SELECT e.title, e.category, e.starts_on, e.ends_on, e.description, t.code AS term_code
    FROM calendar_events e LEFT JOIN terms t ON t.id = e.term_id
    WHERE e.is_public = 1 ${term ? 'AND t.code = :term' : ''} ORDER BY e.starts_on`, { term });
  return { terms, events };
}

export async function getCatalogueStats() {
  return selectOne(`SELECT
    (SELECT COUNT(*) FROM faculties WHERE is_public = 1 AND status = 'active' AND deleted_at IS NULL) AS faculties,
    (SELECT COUNT(*) FROM departments WHERE is_public = 1 AND status = 'active' AND deleted_at IS NULL) AS departments,
    (SELECT COUNT(*) FROM programs WHERE is_public = 1 AND status = 'active' AND deleted_at IS NULL) AS programs`, {}, ['faculties', 'departments', 'programs']);
}
