import { plural } from '../../shared/lib/plural.js';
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
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);
/** Curricula past draft are approved records: their courses' credit hours and status are frozen (rules K3, K4). */
const LOCKED_SCHEMES = "('submitted','approved','active','retired')";

async function assertRelated(input, courseId) {
  if (input.departmentId) {
    const department = await selectOne('SELECT code, status FROM departments WHERE id = :id AND deleted_at IS NULL', { id: input.departmentId });
    if (!department) throw invalid('departmentId', 'Choose an existing department');
    if (department.status !== 'active') throw invalid('departmentId', `${department.code} is inactive. Choose an active department.`);
  }
  const prerequisiteIds = (input.prerequisites ?? []).map((item) => item.courseId);
  const ids = [...prerequisiteIds, ...(input.equivalents ?? [])];
  if (courseId && ids.includes(Number(courseId))) throw invalid('prerequisites', 'A course cannot reference itself');
  if (new Set(prerequisiteIds).size !== prerequisiteIds.length) throw invalid('prerequisites', 'Each prerequisite may be listed once');
  if (ids.length) {
    const found = await select('SELECT id FROM courses WHERE id IN (:ids) AND deleted_at IS NULL', { ids: [...new Set(ids)] });
    if (found.length !== new Set(ids).size) throw invalid('prerequisites', 'Choose existing courses');
  }
  if (courseId && prerequisiteIds.length) await assertNoCycle(Number(courseId), prerequisiteIds);
  const grades = (input.prerequisites ?? []).map((item) => item.minGrade).filter(Boolean);
  if (grades.length) {
    const letters = (await select('SELECT b.letter FROM grading_scheme_bands b JOIN grading_schemes s ON s.id = b.grading_scheme_id WHERE s.is_default = 1')).map((row) => row.letter);
    const bad = grades.find((grade) => letters.length && !letters.includes(grade.toUpperCase()));
    if (bad) throw invalid('prerequisites', `Minimum grade ${bad} is not a letter of the default grading scheme (${letters.join(', ')}).`);
  }
  const clos = input.clos ?? [];
  const codes = clos.map((clo) => clo.code.toUpperCase());
  const twice = codes.find((code, index) => codes.indexOf(code) !== index);
  if (twice) throw invalid(`clos.${codes.lastIndexOf(twice)}.code`, `${twice} is listed twice`);
  const ploIds = [...new Set(clos.flatMap((clo) => clo.mappedPlos ?? []))];
  if (ploIds.length) {
    const foundPlos = await select('SELECT id FROM program_learning_outcomes WHERE id IN (:ids)', { ids: ploIds });
    if (foundPlos.length !== ploIds.length) throw invalid('clos', 'Choose existing programme learning outcomes');
  }
}

/** Rule K2: prerequisites form a chain, never a loop (A needs B needs … needs A). Walks the graph upward from each new prerequisite. */
async function assertNoCycle(courseId, prerequisiteIds) {
  const edges = await select('SELECT course_id, prerequisite_course_id FROM course_prerequisites WHERE course_id <> :courseId', { courseId });
  const needs = new Map();
  for (const edge of edges) needs.set(edge.courseId, [...(needs.get(edge.courseId) ?? []), edge.prerequisiteCourseId]);
  const seen = new Set();
  const stack = [...prerequisiteIds];
  while (stack.length) {
    const next = stack.pop();
    if (next === courseId) {
      const codes = await select('SELECT code FROM courses WHERE id IN (:ids)', { ids: prerequisiteIds });
      throw invalid('prerequisites', `This makes a loop: one of ${codes.map((row) => row.code).join(', ')} already depends on this course.`);
    }
    if (seen.has(next)) continue;
    seen.add(next);
    stack.push(...(needs.get(next) ?? []));
  }
}

/**
 * CLOs are saved in place (matched by id, else by code) so assessment components that measure a CLO and the
 * CLO → PLO mappings keep pointing at the same row (rule K5). A CLO used by an assessment cannot be removed.
 */
async function syncClos(id, clos) {
  const existing = await select(`SELECT o.id, o.code, (SELECT COUNT(*) FROM assessment_components a WHERE a.clo_id = o.id) AS used
    FROM course_learning_outcomes o WHERE o.course_id = :id`, { id }, ['used']);
  const byId = new Map(existing.map((row) => [row.id, row]));
  const byCode = new Map(existing.map((row) => [row.code.toUpperCase(), row]));
  const kept = new Set();
  const plan = clos.map((clo) => {
    const match = (clo.id && byId.get(clo.id)) || (!clo.id && byCode.get(clo.code.toUpperCase())) || null;
    if (match && !kept.has(match.id)) { kept.add(match.id); return { ...clo, id: match.id }; }
    return { ...clo, id: null };
  });
  const removed = existing.filter((row) => !kept.has(row.id));
  const used = removed.filter((row) => row.used > 0);
  if (used.length) throw inUse(`${used.map((row) => row.code).join(', ')} ${used.length === 1 ? 'is' : 'are'} measured by assessments and cannot be removed.`);
  const run = (sql, replacements, type = QueryTypes.BULKUPDATE) => sequelize.query(sql, { replacements, type });
  if (removed.length) await run('DELETE FROM course_learning_outcomes WHERE id IN (:ids)', { ids: removed.map((row) => row.id) }, QueryTypes.BULKDELETE);
  for (const clo of plan.filter((item) => item.id)) await run("UPDATE course_learning_outcomes SET code = CONCAT('~', id) WHERE id = :id", { id: clo.id });
  for (const clo of plan) {
    const values = { code: clo.code.toUpperCase(), statement: clo.statement, bloomLevel: clo.bloomLevel || null };
    let cloId = clo.id;
    if (cloId) await run('UPDATE course_learning_outcomes SET code = :code, statement = :statement, bloom_level = :bloomLevel WHERE id = :id', { ...values, id: cloId });
    else cloId = await insertRow('course_learning_outcomes', { courseId: id, ...values });
    await run('DELETE FROM clo_plo_mappings WHERE clo_id = :cloId', { cloId }, QueryTypes.BULKDELETE);
    for (const ploId of [...new Set(clo.mappedPlos ?? [])]) await insertRow('clo_plo_mappings', { cloId, ploId });
  }
}

async function syncRelations(id, input) {
  if (input.clos) await syncClos(id, input.clos);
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
  if (changes.departmentId === before.departmentId) delete changes.departmentId;
  await assertRelated({ ...changes, clos, prerequisites, equivalents }, id);
  const creditChange = ['creditHoursTheory', 'creditHoursLab'].some((key) => changes[key] !== undefined && Number(changes[key]) !== Number(before[key]));
  if (creditChange) {
    const locked = await select(`SELECT DISTINCT cu.code FROM curriculum_courses cc JOIN curricula cu ON cu.id = cc.curriculum_id
      WHERE cc.course_id = :id AND cu.status IN ${LOCKED_SCHEMES} ORDER BY cu.code`, { id });
    if (locked.length) throw invalid('creditHoursTheory', `Credit hours are fixed: ${plural(before.code, 'is in approved scheme')} ${locked.map((row) => row.code).join(', ')}. Create a new course code for a changed course.`);
  }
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
  if (row.status !== status && status === 'inactive') {
    const live = await select(`SELECT DISTINCT cu.code FROM curriculum_courses cc JOIN curricula cu ON cu.id = cc.curriculum_id
      WHERE cc.course_id = :id AND cu.status IN ('submitted','approved','active') ORDER BY cu.code`, { id });
    if (live.length) throw blocked(`Still taught under ${live.map((item) => item.code).join(', ')}. Retire those schemes, or replace the course in a new version, before deactivating it.`);
  }
  if (row.status !== status) {
    await sequelize.query('UPDATE courses SET status = :status, version = version + 1 WHERE id = :id', { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
    await audit({ userId: actor.userId, action: status === 'active' ? 'activate' : 'deactivate', entityType: 'course', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
  }
  return getCourse(id);
}
export async function deleteCourse(id, actor) {
  const course = await getCourse(id);
  if (course.curriculumCount) throw inUse(`Cannot delete ${course.code}: it is used in ${plural(course.curriculumCount, 'curriculum record')}.`);
  const usage = await selectOne(`SELECT (SELECT COUNT(*) FROM course_offerings o WHERE o.course_id = :id) AS offerings,
      (SELECT COUNT(*) FROM course_prerequisites p WHERE p.prerequisite_course_id = :id) AS dependants`, { id }, ['offerings', 'dependants']);
  if (usage.offerings) throw inUse(`Cannot delete ${course.code}: it has been offered in ${plural(usage.offerings, 'term')}. Deactivate it instead.`);
  if (usage.dependants) throw inUse(`Cannot delete ${course.code}: ${plural(usage.dependants, 'course')} list it as a prerequisite.`);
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
