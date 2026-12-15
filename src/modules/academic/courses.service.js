import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const duplicate = (message) => new AppError(409, 'DUPLICATE', message, [{ path: 'code', message }]);
const inUse = (message) => new AppError(409, 'IN_USE', message);
const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload to see the latest version.');
const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const COLUMNS = { code: 'code', title: 'title', departmentId: 'department_id', creditHoursTheory: 'credit_hours_theory', creditHoursLab: 'credit_hours_lab', contactHours: 'contact_hours', courseType: 'course_type', level: 'level', description: 'description' };
export const COURSE_SORTS = { code: 'c.code', title: 'c.title', department: 'd.name', credits: 'credit_hours', type: 'c.course_type', status: 'c.status', updated: 'c.updated_at' };
const pick = (obj, keys) => Object.fromEntries(keys.filter((key) => key in obj).map((key) => [key, obj[key]]));
const where = (clauses) => clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

async function assertCodeFree(code, exceptId) {
  const row = await selectOne(`SELECT id, deleted_at FROM courses WHERE code = :code ${exceptId ? 'AND id <> :exceptId' : ''}`, { code, exceptId });
  if (row) throw duplicate(row.deletedAt ? `Code ${code} belonged to a deleted course and cannot be reused` : `Code ${code} is already used`);
}
async function assertRelated(input, courseId) {
  if (input.departmentId && !await selectOne('SELECT id FROM departments WHERE id = :id AND deleted_at IS NULL', { id: input.departmentId })) throw invalid('departmentId', 'Choose an existing department');
  const ids = [...(input.prerequisites ?? []).map((item) => item.courseId), ...(input.equivalents ?? [])];
  if (ids.includes(Number(courseId))) throw invalid('prerequisites', 'A course cannot reference itself');
  if (ids.length) {
    const found = await select('SELECT id FROM courses WHERE id IN (:ids) AND deleted_at IS NULL', { ids: [...new Set(ids)] });
    if (found.length !== new Set(ids).size) throw invalid('prerequisites', 'Choose existing courses');
  }
  const ploIds = [...new Set((input.clos ?? []).flatMap((clo) => clo.mappedPlos ?? []))];
  if (ploIds.length) {
    const foundPlos = await select('SELECT id FROM program_learning_outcomes WHERE id IN (:ids)', { ids: ploIds });
    if (foundPlos.length !== ploIds.length) throw invalid('clos', 'Choose existing programme learning outcomes');
  }
}
async function syncRelations(id, input) {
  if (input.clos) {
    await sequelize.query('DELETE FROM course_learning_outcomes WHERE course_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
    for (const clo of input.clos) {
      const cloId = await insertRow('course_learning_outcomes', { courseId: id, code: clo.code, statement: clo.statement, bloomLevel: clo.bloomLevel || null });
      for (const ploId of clo.mappedPlos ?? []) await insertRow('clo_plo_mappings', { cloId, ploId });
    }
  }
  if (input.prerequisites) {
    await sequelize.query('DELETE FROM course_prerequisites WHERE course_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
    for (const item of input.prerequisites) await insertRow('course_prerequisites', { courseId: id, prerequisiteCourseId: item.courseId, minGrade: item.minGrade || null, ruleGroup: item.ruleGroup });
  }
  if (input.equivalents) {
    await sequelize.query('DELETE FROM course_equivalencies WHERE course_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
    for (const equivalentCourseId of input.equivalents) await insertRow('course_equivalencies', { courseId: id, equivalentCourseId });
  }
}

async function baseCourse(id) {
  const row = await selectOne(`SELECT c.id, c.code, c.title, c.department_id, c.credit_hours_theory, c.credit_hours_lab, c.contact_hours, c.course_type, c.level, c.description, c.status, c.version, c.created_at, c.updated_at,
    d.code AS department_code, d.name AS department_name,
    (SELECT COUNT(*) FROM curriculum_courses cc WHERE cc.course_id = c.id) AS curriculum_count
    FROM courses c JOIN departments d ON d.id = c.department_id WHERE c.id = :id AND c.deleted_at IS NULL`, { id }, ['creditHoursTheory','creditHoursLab','contactHours','curriculumCount']);
  if (!row) throw notFound('Course not found');
  return row;
}
export async function listCourses({ search, filters, orderBy, limit, offset }) {
  const clauses = ['c.deleted_at IS NULL'];
  if (search) clauses.push('(c.code LIKE :search OR c.title LIKE :search OR d.name LIKE :search)');
  if (filters.status) clauses.push('c.status = :status');
  if (filters.department) clauses.push('d.code = :department');
  if (filters.type) clauses.push('c.course_type = :type');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT c.id, c.code, c.title, c.credit_hours_theory, c.credit_hours_lab, c.contact_hours, c.course_type, c.level, c.status, c.version,
    d.code AS department_code, d.name AS department_name,
    (SELECT COUNT(*) FROM curriculum_courses cc WHERE cc.course_id = c.id) AS curriculum_count,
    (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours
    FROM courses c JOIN departments d ON d.id = c.department_id ${where(clauses)} ORDER BY ${orderBy}, c.id LIMIT :limit OFFSET :offset`, replacements, ['creditHoursTheory','creditHoursLab','contactHours','curriculumCount','creditHours']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM courses c JOIN departments d ON d.id = c.department_id ${where(clauses)}`, replacements, ['total']);
  for (const row of rows) row.prerequisites = await select(`SELECT cp.prerequisite_course_id AS id, p.code, p.title, cp.min_grade, cp.rule_group FROM course_prerequisites cp JOIN courses p ON p.id = cp.prerequisite_course_id WHERE cp.course_id = :id ORDER BY cp.rule_group, p.code`, { id: row.id });
  return { rows, count: total };
}
export async function getCourse(id) {
  const course = await baseCourse(id);
  const [clos, prerequisites, equivalents] = await Promise.all([
    select('SELECT clo.id, clo.code, clo.statement, clo.bloom_level FROM course_learning_outcomes clo WHERE clo.course_id = :id ORDER BY clo.id', { id }),
    select('SELECT cp.prerequisite_course_id AS course_id, c.code, c.title, cp.min_grade, cp.rule_group FROM course_prerequisites cp JOIN courses c ON c.id = cp.prerequisite_course_id WHERE cp.course_id = :id ORDER BY cp.rule_group, c.code', { id }),
    select('SELECT ce.equivalent_course_id AS id, c.code, c.title FROM course_equivalencies ce JOIN courses c ON c.id = ce.equivalent_course_id WHERE ce.course_id = :id ORDER BY c.code', { id }),
  ]);
  // CLO → PLO mappings in one query (no JSON_ARRAYAGG: the supported MariaDB 10.4 lacks it).
  const mappings = clos.length ? await select(`SELECT m.clo_id, plo.id, plo.code, plo.statement, p.code AS program_code
    FROM clo_plo_mappings m JOIN program_learning_outcomes plo ON plo.id = m.plo_id JOIN programs p ON p.id = plo.program_id
    WHERE m.clo_id IN (:ids) ORDER BY p.code, plo.code`, { ids: clos.map((clo) => clo.id) }) : [];
  for (const clo of clos) clo.mappedPlos = mappings.filter((row) => row.cloId === clo.id).map(({ cloId, ...plo }) => plo);
  return { ...course, clos, prerequisites, equivalents };
}
export async function createCourse(input, actor) {
  await assertCodeFree(input.code);
  await assertRelated(input);
  const values = Object.fromEntries(Object.keys(COLUMNS).filter((key) => input[key] !== undefined).map((key) => [key, input[key]]));
  const id = await insertRow('courses', { ...values, status: input.status ?? 'active' });
  await syncRelations(id, input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'course', entityId: id, after: input, context: actor.context });
  return getCourse(id);
}
export async function updateCourse(id, { version, clos, prerequisites, equivalents, ...changes }, actor) {
  const before = await getCourse(id);
  if (changes.code && changes.code !== before.code) await assertCodeFree(changes.code, id);
  await assertRelated({ ...changes, clos, prerequisites, equivalents }, id);
  const keys = Object.keys(changes).filter((key) => key in COLUMNS);
  if (keys.length) {
    const replacements = { ...Object.fromEntries(keys.map((key) => [key, changes[key]])), id, version };
    const affected = await sequelize.query(`UPDATE courses SET ${keys.map((key) => `\`${COLUMNS[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version AND deleted_at IS NULL`, { replacements, type: QueryTypes.BULKUPDATE });
    if (!affected) { if (!await selectOne('SELECT id FROM courses WHERE id = :id AND deleted_at IS NULL', { id })) throw notFound(); throw conflict(); }
  } else if (![clos, prerequisites, equivalents].some(Boolean)) throw conflict();
  await syncRelations(id, { clos, prerequisites, equivalents });
  await audit({ userId: actor.userId, action: 'update', entityType: 'course', entityId: id, before: pick(before, [...keys, 'clos', 'prerequisites', 'equivalents']), after: pick({ ...changes, clos, prerequisites, equivalents }, [...keys, 'clos', 'prerequisites', 'equivalents']), context: actor.context });
  return getCourse(id);
}
export async function setCourseStatus(id, status, actor) {
  const row = await selectOne('SELECT id, status FROM courses WHERE id = :id AND deleted_at IS NULL', { id });
  if (!row) throw notFound();
  if (row.status !== status) {
    await sequelize.query('UPDATE courses SET status = :status, version = version + 1 WHERE id = :id', { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
    await audit({ userId: actor.userId, action: status === 'active' ? 'activate' : 'deactivate', entityType: 'course', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
  }
  return getCourse(id);
}
export async function deleteCourse(id, actor) {
  const course = await getCourse(id);
  if (course.curriculumCount) throw inUse(`Cannot delete ${course.code}: it is used in ${course.curriculumCount} curriculum record(s).`);
  await sequelize.query('UPDATE courses SET deleted_at = NOW(3), version = version + 1 WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'course', entityId: id, before: pick(course, ['code','title','status']), context: actor.context });
}
export const courseLookup = (search) => select(`SELECT id, code, CONCAT(code, ' · ', title) AS label, (credit_hours_theory + credit_hours_lab) AS credit_hours FROM courses WHERE deleted_at IS NULL AND status = 'active' AND (:search IS NULL OR code LIKE :term OR title LIKE :term) ORDER BY code LIMIT 50`, { search: search || null, term: `%${search || ''}%` }, ['creditHours']);
export const ploLookup = (search) => select(`SELECT plo.id, CONCAT(p.code, ' · ', plo.code, ' — ', plo.statement) AS label, plo.code, p.code AS program_code
  FROM program_learning_outcomes plo JOIN programs p ON p.id = plo.program_id
  WHERE (:search IS NULL OR p.code LIKE :term OR plo.code LIKE :term OR plo.statement LIKE :term)
  ORDER BY p.code, plo.sort_order LIMIT 50`, { search: search || null, term: `%${search || ''}%` });

/**
 * Prerequisite map for one department (or one programme's courses): every course as a node and every
 * `course_prerequisites` row as an edge prerequisite → course. Prerequisites owned by other departments
 * (e.g. MATH-111 for CS-213) are included and flagged `external`, so chains are never cut off.
 */
export async function prerequisiteMap({ department, search }) {
  const own = await select(`SELECT c.id, c.code, c.title, c.course_type, c.status, (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours, d.code AS department_code
    FROM courses c JOIN departments d ON d.id = c.department_id
    WHERE c.deleted_at IS NULL AND (:department IS NULL OR d.code = :department)
      AND (:search IS NULL OR c.code LIKE :pattern OR c.title LIKE :pattern)
    ORDER BY c.code LIMIT 400`, { department: department ?? null, search: search ?? null, pattern: `%${search ?? ''}%` }, ['creditHours']);
  if (!own.length) return { nodes: [], edges: [] };
  const ids = own.map((course) => course.id);
  const edges = await select(`SELECT cp.prerequisite_course_id AS from_id, cp.course_id AS to_id, cp.min_grade, cp.rule_group
    FROM course_prerequisites cp WHERE cp.course_id IN (:ids) OR cp.prerequisite_course_id IN (:ids)`, { ids });
  const known = new Set(ids);
  const missing = [...new Set(edges.flatMap((edge) => [edge.fromId, edge.toId]).filter((id) => !known.has(id)))];
  const external = missing.length ? await select(`SELECT c.id, c.code, c.title, c.course_type, c.status, (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours, d.code AS department_code
    FROM courses c JOIN departments d ON d.id = c.department_id WHERE c.id IN (:missing) AND c.deleted_at IS NULL`, { missing }, ['creditHours']) : [];
  const nodes = [...own.map((course) => ({ ...course, external: false })), ...external.map((course) => ({ ...course, external: true }))];
  const present = new Set(nodes.map((node) => node.id));
  return { nodes, edges: edges.filter((edge) => present.has(edge.fromId) && present.has(edge.toId)) };
}
