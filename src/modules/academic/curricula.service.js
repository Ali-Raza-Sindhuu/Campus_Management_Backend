import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.');
const inUse = (message) => new AppError(409, 'IN_USE', message);
export const CURRICULUM_SORTS = { code: 'c.code', program: 'p.name', name: 'c.name', batchYear: 'c.effective_from_batch_year', credits: 'c.total_credit_hours', status: 'c.status' };
const where = (clauses) => clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

export async function listCurricula({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(c.code LIKE :search OR c.name LIKE :search OR p.code LIKE :search OR p.name LIKE :search)');
  if (filters.status) clauses.push('c.status = :status');
  if (filters.program) clauses.push('p.code = :program');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT c.id, c.code, c.name, c.effective_from_batch_year, c.total_credit_hours, c.status, c.version, c.approved_at,
    p.id AS program_id, p.code AS program_code, p.name AS program_name, p.total_credit_hours AS required_credit_hours,
    u.full_name AS approved_by_name,
    (SELECT COALESCE(SUM(co.credit_hours_theory + co.credit_hours_lab),0) FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id WHERE cc.curriculum_id = c.id) AS planned_credit_hours
    FROM curricula c JOIN programs p ON p.id = c.program_id LEFT JOIN users u ON u.id = c.approved_by
    ${where(clauses)} ORDER BY ${orderBy}, c.id LIMIT :limit OFFSET :offset`, replacements, ['totalCreditHours','requiredCreditHours','plannedCreditHours','effectiveFromBatchYear']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM curricula c JOIN programs p ON p.id = c.program_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

export async function getCurriculum(id) {
  const curriculum = await selectOne(`SELECT c.id, c.code, c.name, c.program_id, c.effective_from_batch_year, c.total_credit_hours, c.status, c.version, c.approved_by, c.approved_at,
    p.code AS program_code, p.name AS program_name, p.total_credit_hours AS required_credit_hours, p.total_semesters,
    u.full_name AS approved_by_name
    FROM curricula c JOIN programs p ON p.id = c.program_id LEFT JOIN users u ON u.id = c.approved_by WHERE c.id = :id`, { id }, ['effectiveFromBatchYear','totalCreditHours','requiredCreditHours','totalSemesters']);
  if (!curriculum) throw notFound('Curriculum not found');
  const [courses, electiveGroups] = await Promise.all([
    select(`SELECT cc.id, cc.course_id, cc.semester_number, cc.course_category, cc.elective_group_id, cc.sort_order,
      co.code, co.title, co.credit_hours_theory, co.credit_hours_lab, (co.credit_hours_theory + co.credit_hours_lab) AS credit_hours
      FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id WHERE cc.curriculum_id = :id ORDER BY cc.semester_number, cc.sort_order, co.code`, { id }, ['semesterNumber','sortOrder','creditHoursTheory','creditHoursLab','creditHours']),
    select('SELECT id, name, min_credits, min_courses FROM curriculum_elective_groups WHERE curriculum_id = :id ORDER BY id', { id }, ['minCredits','minCourses']),
  ]);
  const semesters = Array.from({ length: curriculum.totalSemesters }, (_value, index) => ({ number: index + 1, courses: courses.filter((course) => course.semesterNumber === index + 1) }));
  const planned = courses.reduce((sum, course) => sum + course.creditHours, 0);
  const courseIds = courses.map((course) => course.courseId);
  const prerequisiteRows = courseIds.length ? await select(`SELECT cp.course_id, cp.prerequisite_course_id, current.semester_number AS course_semester, prerequisite.semester_number AS prerequisite_semester,
      target.code AS prerequisite_code, source.code AS course_code
    FROM course_prerequisites cp JOIN curriculum_courses current ON current.curriculum_id = :id AND current.course_id = cp.course_id
    JOIN curriculum_courses prerequisite ON prerequisite.curriculum_id = :id AND prerequisite.course_id = cp.prerequisite_course_id
    JOIN courses target ON target.id = cp.prerequisite_course_id JOIN courses source ON source.id = cp.course_id
    WHERE cp.course_id IN (:courseIds)`, { id, courseIds }) : [];
  const prerequisiteOrderErrors = prerequisiteRows.filter((row) => row.prerequisiteSemester >= row.courseSemester).map((row) => `${row.courseCode} requires ${row.prerequisiteCode} in an earlier semester`);
  return { ...curriculum, courses, semesters: semesters.map((semester) => ({ ...semester, creditHours: semester.courses.reduce((sum, course) => sum + course.creditHours, 0) })), electiveGroups,
    plannedCreditHours: planned,
    validation: { totalCreditsMatch: planned === curriculum.totalCreditHours, requiredCreditsMatch: planned === curriculum.requiredCreditHours,
      duplicates: courses.filter((course, index) => courses.findIndex((item) => item.courseId === course.courseId) !== index).map((course) => course.code),
      prerequisiteOrderErrors } };
}

export async function createCurriculum(input, actor) {
  const program = await selectOne('SELECT id FROM programs WHERE id = :id AND deleted_at IS NULL', { id: input.programId });
  if (!program) throw invalid('programId', 'Choose an existing programme');
  if (await selectOne('SELECT id FROM curricula WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', `Curriculum code ${input.code} is already used`, [{ path: 'code', message: 'Code already used' }]);
  const id = await insertRow('curricula', { ...input, status: 'draft' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'curriculum', entityId: id, after: input, context: actor.context });
  return getCurriculum(id);
}
export async function updateCurriculum(id, { version, ...changes }, actor) {
  const before = await getCurriculum(id);
  if (before.status !== 'draft') throw new AppError(409, 'INVALID_STATE', 'Only draft curricula can be edited.');
  const keys = ['code','name','effectiveFromBatchYear','totalCreditHours','programId'].filter((key) => key in changes);
  if (!keys.length) throw conflict();
  const columns = { code: 'code', name: 'name', effectiveFromBatchYear: 'effective_from_batch_year', totalCreditHours: 'total_credit_hours', programId: 'program_id' };
  const affected = await sequelize.query(`UPDATE curricula SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version AND status = 'draft'`, { replacements: { ...changes, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: 'update', entityType: 'curriculum', entityId: id, before, after: changes, context: actor.context });
  return getCurriculum(id);
}
export async function saveCurriculumPlan(id, { version, courses, electiveGroups }, actor) {
  const curriculum = await getCurriculum(id);
  if (curriculum.status !== 'draft') throw new AppError(409, 'INVALID_STATE', 'Only draft curricula can be edited.');
  const ids = courses.map((item) => item.courseId);
  if (new Set(ids).size !== ids.length) throw invalid('courses', 'A course may only appear once in a curriculum.');
  if (courses.some((item) => item.semesterNumber > curriculum.totalSemesters)) throw invalid('courses', 'Semester number exceeds the programme length.');
  if (courses.some((item) => item.electiveGroupIndex !== null && item.electiveGroupIndex !== undefined && item.electiveGroupIndex >= electiveGroups.length)) throw invalid('courses', 'An elective course references a missing group.');
  const found = ids.length ? await select('SELECT id FROM courses WHERE id IN (:ids) AND deleted_at IS NULL AND status = \'active\'', { ids }) : [];
  if (found.length !== new Set(ids).size) throw invalid('courses', 'Choose active catalogue courses.');
  const transaction = await sequelize.transaction();
  try {
    const affected = await sequelize.query('UPDATE curricula SET version = version + 1 WHERE id = :id AND version = :version AND status = \'draft\'', { replacements: { id, version }, type: QueryTypes.BULKUPDATE, transaction });
    if (!affected) throw conflict();
    await sequelize.query('DELETE FROM curriculum_courses WHERE curriculum_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
    await sequelize.query('DELETE FROM curriculum_elective_groups WHERE curriculum_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
    const groups = [];
    for (const group of electiveGroups) groups.push(await insertRow('curriculum_elective_groups', { curriculumId: id, ...group }, transaction));
    for (let index = 0; index < courses.length; index++) {
      const item = courses[index];
      await insertRow('curriculum_courses', { curriculumId: id, courseId: item.courseId, semesterNumber: item.semesterNumber, courseCategory: item.courseCategory,
        electiveGroupId: item.electiveGroupIndex === null ? null : groups[item.electiveGroupIndex], sortOrder: index }, transaction);
    }
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  await audit({ userId: actor.userId, action: 'update', entityType: 'curriculum', entityId: id, after: { courses, electiveGroups }, context: actor.context });
  return getCurriculum(id);
}
export async function transitionCurriculum(id, action, actor) {
  const item = await getCurriculum(id);
  const transitions = { submit: ['draft','submitted'], approve: ['submitted','approved'], activate: ['approved','active'], retire: ['active','retired'] };
  const [from, to] = transitions[action] ?? [];
  if (item.status !== from) throw new AppError(409, 'INVALID_STATE', `Cannot ${action} a ${item.status} curriculum.`);
  if (action === 'submit' && item.plannedCreditHours !== item.totalCreditHours) throw invalid('totalCreditHours', 'Planned course credits must match the curriculum credit total.');
  if (action === 'submit' && item.validation.prerequisiteOrderErrors.length) throw invalid('courses', item.validation.prerequisiteOrderErrors[0]);
  await sequelize.query(`UPDATE curricula SET status = :status, version = version + 1${action === 'approve' ? ', approved_by = :userId, approved_at = NOW(3)' : ''} WHERE id = :id AND version = :version`, {
    replacements: { id, version: item.version, status: to, userId: actor.userId }, type: QueryTypes.BULKUPDATE,
  });
  await audit({ userId: actor.userId, action: action === 'submit' ? 'update' : action, entityType: 'curriculum', entityId: id, before: { status: from }, after: { status: to }, context: actor.context });
  return getCurriculum(id);
}
export async function cloneCurriculum(id, input, actor) {
  const source = await getCurriculum(id);
  const created = await createCurriculum({ code: input.code, name: input.name, programId: source.programId, effectiveFromBatchYear: input.effectiveFromBatchYear, totalCreditHours: source.totalCreditHours }, actor);
  const plan = { version: created.version, electiveGroups: source.electiveGroups.map(({ name, minCredits, minCourses }) => ({ name, minCredits, minCourses })), courses: source.courses.map((course) => ({ courseId: course.courseId, semesterNumber: course.semesterNumber, courseCategory: course.courseCategory, electiveGroupIndex: course.electiveGroupId ? source.electiveGroups.findIndex((group) => group.id === course.electiveGroupId) : null })) };
  return saveCurriculumPlan(created.id, plan, actor);
}
export async function deleteCurriculum(id, actor) {
  const row = await getCurriculum(id);
  if (row.status !== 'draft') throw new AppError(409, 'INVALID_STATE', 'Only draft curricula can be deleted.');
  const usedByBatch = await selectOne('SELECT id FROM batches WHERE curriculum_id = :id LIMIT 1', { id });
  if (usedByBatch) throw inUse('This curriculum is assigned to a batch.');
  await sequelize.query('DELETE FROM curricula WHERE id = :id AND version = :version', { replacements: { id, version: row.version }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'curriculum', entityId: id, before: row, context: actor.context });
}
export const curriculumProgramLookup = () => select('SELECT id, code, name, total_credit_hours, total_semesters FROM programs WHERE deleted_at IS NULL ORDER BY name', {}, ['totalCreditHours','totalSemesters']);
