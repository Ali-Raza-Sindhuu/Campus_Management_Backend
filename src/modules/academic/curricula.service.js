import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/*
 * A-207 Curricula / A-208 Curriculum builder — the versioned scheme of studies of a programme (docs/13 §4.1, rules C1–C14).
 *
 * Credit arithmetic (C4): a course that sits in an elective group is an OPTION, not a requirement. The plan's credits are
 *   Σ credits of courses outside any group  +  Σ group.minCredits
 * so listing six electives "choose 2 (6 cr)" adds 6 credit hours, not 18.
 *
 * Lifecycle (C9): draft → submitted → approved → active → retired; submitted → draft (returned with a note);
 * approved → retired. The approver must not be the person who submitted (maker–checker, docs/01 §1.1 rule 7).
 */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.');
const inUse = (message) => new AppError(409, 'IN_USE', message);
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);

export const CURRICULUM_SORTS = { code: 'c.code', program: 'p.name', name: 'c.name', batchYear: 'c.effective_from_batch_year', credits: 'c.total_credit_hours', status: 'c.status' };
const where = (clauses) => clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

/** C9 — allowed moves; the API names the action, the table names the target status. */
export const CURRICULUM_ACTIONS = {
  submit: { from: ['draft'], to: 'submitted' },
  return: { from: ['submitted'], to: 'draft' },
  approve: { from: ['submitted'], to: 'approved' },
  activate: { from: ['approved'], to: 'active' },
  retire: { from: ['approved', 'active'], to: 'retired' },
};
const NEXT_ACTIONS = Object.fromEntries(['draft', 'submitted', 'approved', 'active', 'retired']
  .map((status) => [status, Object.entries(CURRICULUM_ACTIONS).filter(([, rule]) => rule.from.includes(status)).map(([action]) => action)]));

/**
 * Advisory HEC Undergraduate Education Policy 2023 framework for 4-year (HEC level 16) programmes: minimum credit
 * hours per bucket. Shown as warnings — schemes approved before the policy, or with an HEC-approved national
 * curriculum, may differ.
 */
export const UG_FRAMEWORK = [
  { key: 'gen_ed', label: 'General education', min: 30 },
  { key: 'major', label: 'Major (core + major electives)', min: 72 },
  { key: 'interdisciplinary', label: 'Interdisciplinary', min: 12 },
  { key: 'internship', label: 'Internship', min: 3 },
  { key: 'capstone', label: 'Capstone project', min: 3 },
];

async function maxCreditsPerTerm() {
  const row = await selectOne("SELECT value FROM academic_policies WHERE code = 'MAX_CREDITS_PER_TERM'");
  const value = Number(json(row?.value));
  return Number.isFinite(value) && value > 0 ? value : 21;
}

export async function listCurricula({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(c.code LIKE :search OR c.name LIKE :search OR p.code LIKE :search OR p.name LIKE :search)');
  if (filters.status) clauses.push('c.status = :status');
  if (filters.program) clauses.push('p.code = :program');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT c.id, c.code, c.name, c.effective_from_batch_year, c.total_credit_hours, c.status, c.version, c.approved_at,
    p.id AS program_id, p.code AS program_code, p.name AS program_name, p.total_credit_hours AS required_credit_hours,
    u.full_name AS approved_by_name,
    (SELECT COALESCE(SUM(co.credit_hours_theory + co.credit_hours_lab), 0) FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id
      WHERE cc.curriculum_id = c.id AND cc.elective_group_id IS NULL)
      + (SELECT COALESCE(SUM(g.min_credits), 0) FROM curriculum_elective_groups g WHERE g.curriculum_id = c.id) AS planned_credit_hours,
    (SELECT COUNT(*) FROM batches b WHERE b.curriculum_id = c.id) AS batch_count
    FROM curricula c JOIN programs p ON p.id = c.program_id LEFT JOIN users u ON u.id = c.approved_by
    ${where(clauses)} ORDER BY ${orderBy}, c.id LIMIT :limit OFFSET :offset`, replacements,
  ['totalCreditHours', 'requiredCreditHours', 'plannedCreditHours', 'effectiveFromBatchYear', 'batchCount']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM curricula c JOIN programs p ON p.id = c.program_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

/**
 * Every check the builder shows. `error` blocks Submit; `warning` is advice. Rules: C4 credits, C5 semester load,
 * C6 elective groups, C7 prerequisites (OR groups respected), C8 inactive courses, framework (advisory).
 */
function checkPlan(curriculum, courses, groups, prerequisites, maxLoad) {
  const checks = [];
  const add = (level, code, message, semester = null) => checks.push({ level, code, message, semester });
  const credit = (list) => list.reduce((sum, course) => sum + course.creditHours, 0);
  const required = courses.filter((course) => !course.electiveGroupId);
  const planned = credit(required) + groups.reduce((sum, group) => sum + group.minCredits, 0);

  if (planned !== curriculum.totalCreditHours) add('error', 'credits', `Plan counts ${planned} credit hours; the scheme needs exactly ${curriculum.totalCreditHours}.`);
  if (curriculum.totalCreditHours !== curriculum.requiredCreditHours) add('warning', 'program_credits', `The programme requires ${curriculum.requiredCreditHours} credit hours; this scheme is set to ${curriculum.totalCreditHours}.`);

  for (let number = 1; number <= curriculum.totalSemesters; number++) {
    const own = required.filter((course) => course.semesterNumber === number);
    const load = credit(own);
    if (!courses.some((course) => course.semesterNumber === number)) add('error', 'empty_semester', `Semester ${number} has no courses.`, number);
    else if (load > maxLoad) add('error', 'overload', `Semester ${number} carries ${load} required credit hours; the limit is ${maxLoad}.`, number);
  }

  groups.forEach((group) => {
    const options = courses.filter((course) => course.electiveGroupId === group.id);
    if (!options.length) add('error', 'group_empty', `Elective group "${group.name}" has no course options.`);
    else {
      if (credit(options) < group.minCredits) add('error', 'group_credits', `"${group.name}" offers ${credit(options)} credit hours of options but requires ${group.minCredits}.`);
      if (options.length < group.minCourses) add('error', 'group_courses', `"${group.name}" offers ${plural(options.length, 'course')} but requires ${group.minCourses}.`);
    }
    if (group.minCredits === 0 && group.minCourses === 0) add('warning', 'group_zero', `"${group.name}" requires nothing — set a minimum of credits or courses.`);
  });

  const placed = new Map(courses.map((course) => [course.courseId, course]));
  for (const course of courses) {
    const rules = prerequisites.filter((row) => row.courseId === course.courseId);
    const byGroup = new Map();
    for (const rule of rules) byGroup.set(rule.ruleGroup, [...(byGroup.get(rule.ruleGroup) ?? []), rule]);
    for (const alternatives of byGroup.values()) {
      const earlier = alternatives.some((rule) => placed.get(rule.prerequisiteCourseId)?.semesterNumber < course.semesterNumber);
      if (earlier) continue;
      const names = alternatives.map((rule) => rule.prerequisiteCode).join(' or ');
      const inPlan = alternatives.some((rule) => placed.has(rule.prerequisiteCourseId));
      add('error', inPlan ? 'prerequisite_order' : 'prerequisite_missing',
        inPlan ? `${course.code} (semester ${course.semesterNumber}) needs ${names} in an earlier semester.`
          : `${course.code} needs ${names}, which is not in this scheme.`, course.semesterNumber);
    }
  }

  const inactive = courses.filter((course) => course.courseStatus !== 'active');
  if (inactive.length) add('error', 'inactive_course', `Inactive ${inactive.length === 1 ? 'course' : 'courses'} in the plan: ${inactive.map((course) => course.code).join(', ')}.`);

  const framework = curriculum.hecLevel === 16 ? UG_FRAMEWORK.map((bucket) => {
    const credits = credit(required.filter((course) => {
      if (bucket.key === 'internship') return course.courseType === 'internship';
      if (bucket.key === 'capstone') return course.courseType === 'project' || course.courseType === 'thesis';
      if (bucket.key === 'major') return ['core', 'major_elective'].includes(course.courseCategory);
      return course.courseCategory === bucket.key;
    })) + (bucket.key === 'major' ? groups.reduce((sum, group) => sum + group.minCredits, 0) : 0);
    return { ...bucket, credits, met: credits >= bucket.min };
  }) : [];
  framework.filter((bucket) => !bucket.met).forEach((bucket) => add('warning', 'framework', `HEC UG framework: ${bucket.label} has ${bucket.credits} of the recommended ${bucket.min} credit hours.`));

  return { checks, planned, framework };
}

export async function getCurriculum(id) {
  const curriculum = await selectOne(`SELECT c.id, c.code, c.name, c.program_id, c.effective_from_batch_year, c.total_credit_hours, c.status, c.version,
    c.approved_by, c.approved_at, c.submitted_by, c.submitted_at, c.review_note, c.cloned_from_id, c.created_at, c.updated_at,
    p.code AS program_code, p.name AS program_name, p.status AS program_status, p.total_credit_hours AS required_credit_hours, p.total_semesters,
    dl.code AS level_code, dl.hec_level, dl.min_credit_hours AS level_min_credit_hours,
    u.full_name AS approved_by_name, s.full_name AS submitted_by_name, src.code AS cloned_from_code,
    (SELECT COUNT(*) FROM batches b WHERE b.curriculum_id = c.id) AS batch_count
    FROM curricula c JOIN programs p ON p.id = c.program_id JOIN degree_levels dl ON dl.id = p.degree_level_id
    LEFT JOIN users u ON u.id = c.approved_by LEFT JOIN users s ON s.id = c.submitted_by LEFT JOIN curricula src ON src.id = c.cloned_from_id
    WHERE c.id = :id`, { id }, ['effectiveFromBatchYear', 'totalCreditHours', 'requiredCreditHours', 'totalSemesters', 'hecLevel', 'levelMinCreditHours', 'batchCount']);
  if (!curriculum) throw notFound('Curriculum not found');
  const [courses, electiveGroups] = await Promise.all([
    select(`SELECT cc.id, cc.course_id, cc.semester_number, cc.course_category, cc.elective_group_id, cc.sort_order,
      co.code, co.title, co.credit_hours_theory, co.credit_hours_lab, co.course_type, co.status AS course_status,
      (co.credit_hours_theory + co.credit_hours_lab) AS credit_hours
      FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id WHERE cc.curriculum_id = :id ORDER BY cc.semester_number, cc.sort_order, co.code`,
    { id }, ['semesterNumber', 'sortOrder', 'creditHoursTheory', 'creditHoursLab', 'creditHours']),
    select('SELECT id, name, min_credits, min_courses FROM curriculum_elective_groups WHERE curriculum_id = :id ORDER BY id', { id }, ['minCredits', 'minCourses']),
  ]);
  const courseIds = courses.map((course) => course.courseId);
  const prerequisites = courseIds.length ? await select(`SELECT cp.course_id, cp.prerequisite_course_id, cp.rule_group, p.code AS prerequisite_code
    FROM course_prerequisites cp JOIN courses p ON p.id = cp.prerequisite_course_id WHERE cp.course_id IN (:courseIds)`, { courseIds }) : [];
  const maxLoad = await maxCreditsPerTerm();
  const { checks, planned, framework } = checkPlan(curriculum, courses, electiveGroups, prerequisites, maxLoad);
  const semesters = Array.from({ length: curriculum.totalSemesters }, (_value, index) => {
    const own = courses.filter((course) => course.semesterNumber === index + 1);
    return { number: index + 1, courses: own, creditHours: own.filter((course) => !course.electiveGroupId).reduce((sum, course) => sum + course.creditHours, 0) };
  });
  const errors = checks.filter((check) => check.level === 'error');
  return {
    ...curriculum, courses, semesters, electiveGroups, plannedCreditHours: planned, maxCreditsPerTerm: maxLoad,
    checks, framework, canSubmit: errors.length === 0, nextActions: NEXT_ACTIONS[curriculum.status] ?? [],
    // Kept for older callers (A-223 batch detail): the same facts as `checks`.
    validation: {
      totalCreditsMatch: planned === curriculum.totalCreditHours,
      requiredCreditsMatch: planned === curriculum.requiredCreditHours,
      duplicates: [],
      prerequisiteOrderErrors: checks.filter((check) => check.code.startsWith('prerequisite')).map((check) => check.message),
    },
  };
}

/** C2/C3: a scheme belongs to a live programme and carries at least the degree level's credit minimum. */
async function assertProgramFit(programId, totalCreditHours) {
  const program = await selectOne(`SELECT p.id, p.code, p.status, p.total_credit_hours, dl.code AS level_code, dl.min_credit_hours
    FROM programs p JOIN degree_levels dl ON dl.id = p.degree_level_id WHERE p.id = :programId AND p.deleted_at IS NULL`, { programId }, ['totalCreditHours', 'minCreditHours']);
  if (!program) throw invalid('programId', 'Choose an existing programme');
  if (program.status === 'discontinued') throw invalid('programId', `${program.code} is discontinued; it takes no new schemes of study.`);
  if (totalCreditHours !== undefined && totalCreditHours < program.minCreditHours) {
    throw invalid('totalCreditHours', `${program.levelCode} schemes need at least ${program.minCreditHours} credit hours.`);
  }
  return program;
}

export async function createCurriculum(input, actor) {
  const program = await assertProgramFit(input.programId, input.totalCreditHours);
  if (await selectOne('SELECT id FROM curricula WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', `Curriculum code ${input.code} is already used`, [{ path: 'code', message: 'Code already used' }]);
  const id = await insertRow('curricula', { ...input, totalCreditHours: input.totalCreditHours ?? program.totalCreditHours, status: 'draft' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'curriculum', entityId: id, after: input, context: actor.context });
  return getCurriculum(id);
}

export async function updateCurriculum(id, { version, ...changes }, actor) {
  const before = await getCurriculum(id);
  if (before.status !== 'draft') throw blocked('Only draft curricula can be edited. Clone it to make a new version.');
  if (changes.programId !== undefined && changes.programId !== before.programId && before.courses.length) {
    throw invalid('programId', 'Remove the planned courses before moving this scheme to another programme.');
  }
  await assertProgramFit(changes.programId ?? before.programId, changes.totalCreditHours ?? before.totalCreditHours);
  if (changes.code && changes.code !== before.code && await selectOne('SELECT id FROM curricula WHERE code = :code AND id <> :id', { code: changes.code, id })) {
    throw new AppError(409, 'DUPLICATE', `Curriculum code ${changes.code} is already used`, [{ path: 'code', message: 'Code already used' }]);
  }
  const keys = ['code', 'name', 'effectiveFromBatchYear', 'totalCreditHours', 'programId'].filter((key) => key in changes);
  if (!keys.length) throw conflict();
  const columns = { code: 'code', name: 'name', effectiveFromBatchYear: 'effective_from_batch_year', totalCreditHours: 'total_credit_hours', programId: 'program_id' };
  const affected = await sequelize.query(`UPDATE curricula SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version AND status = 'draft'`, { replacements: { ...changes, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: 'update', entityType: 'curriculum', entityId: id, before: Object.fromEntries(keys.map((key) => [key, before[key]])), after: changes, context: actor.context });
  return getCurriculum(id);
}

export async function saveCurriculumPlan(id, { version, courses, electiveGroups }, actor) {
  const curriculum = await getCurriculum(id);
  if (curriculum.status !== 'draft') throw blocked('Only draft curricula can be edited. Clone it to make a new version.');
  const ids = courses.map((item) => item.courseId);
  if (new Set(ids).size !== ids.length) throw invalid('courses', 'A course may only appear once in a curriculum.');
  if (courses.some((item) => item.semesterNumber > curriculum.totalSemesters)) throw invalid('courses', `This programme has ${curriculum.totalSemesters} semesters.`);
  if (courses.some((item) => item.electiveGroupIndex !== null && item.electiveGroupIndex !== undefined && item.electiveGroupIndex >= electiveGroups.length)) throw invalid('courses', 'An elective course references a missing group.');
  const names = electiveGroups.map((group) => group.name.toLowerCase());
  if (new Set(names).size !== names.length) throw invalid('electiveGroups', 'Elective group names must be different.');
  // New courses must be active; courses already in the saved plan may stay while they are reviewed (the checks flag them).
  const existing = new Set(curriculum.courses.map((course) => course.courseId));
  const added = [...new Set(ids)].filter((courseId) => !existing.has(courseId));
  const found = added.length ? await select("SELECT id FROM courses WHERE id IN (:added) AND deleted_at IS NULL AND status = 'active'", { added }) : [];
  if (found.length !== added.length) throw invalid('courses', 'Choose active catalogue courses.');
  const transaction = await sequelize.transaction();
  try {
    const affected = await sequelize.query("UPDATE curricula SET version = version + 1 WHERE id = :id AND version = :version AND status = 'draft'", { replacements: { id, version }, type: QueryTypes.BULKUPDATE, transaction });
    if (!affected) throw conflict();
    await sequelize.query('DELETE FROM curriculum_courses WHERE curriculum_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
    await sequelize.query('DELETE FROM curriculum_elective_groups WHERE curriculum_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
    const groups = [];
    for (const group of electiveGroups) groups.push(await insertRow('curriculum_elective_groups', { curriculumId: id, ...group }, transaction));
    for (let index = 0; index < courses.length; index++) {
      const item = courses[index];
      const groupId = item.electiveGroupIndex === null || item.electiveGroupIndex === undefined ? null : groups[item.electiveGroupIndex];
      await insertRow('curriculum_courses', { curriculumId: id, courseId: item.courseId, semesterNumber: item.semesterNumber,
        courseCategory: groupId && item.courseCategory === 'core' ? 'major_elective' : item.courseCategory, electiveGroupId: groupId, sortOrder: index }, transaction);
    }
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  await audit({ userId: actor.userId, action: 'update', entityType: 'curriculum', entityId: id, after: { courses: courses.length, electiveGroups: electiveGroups.length }, context: actor.context });
  return getCurriculum(id);
}

export async function transitionCurriculum(id, action, actor, { note } = {}) {
  const item = await getCurriculum(id);
  const rule = CURRICULUM_ACTIONS[action];
  if (!rule) throw notFound();
  if (!rule.from.includes(item.status)) throw blocked(`Cannot ${action} a ${item.status} curriculum.`);
  const sets = ['status = :to', 'version = version + 1'];
  if (action === 'submit') {
    const first = item.checks.find((check) => check.level === 'error');
    if (first) throw invalid('courses', first.message);
    sets.push('submitted_by = :userId', 'submitted_at = NOW(3)', 'review_note = NULL');
  }
  if (action === 'return') {
    if (!note?.trim()) throw invalid('note', 'Say what must change before it can be approved.');
    sets.push('review_note = :note', 'approved_by = NULL', 'approved_at = NULL');
  }
  if (action === 'approve') {
    if (item.submittedBy && item.submittedBy === actor.userId) throw blocked('You submitted this scheme, so someone else must approve it.');
    sets.push('approved_by = :userId', 'approved_at = NOW(3)');
  }
  if (action === 'activate') {
    if (item.programStatus === 'discontinued') throw blocked(`${item.programCode} is discontinued.`);
    const twin = await selectOne("SELECT code FROM curricula WHERE program_id = :programId AND effective_from_batch_year = :year AND status = 'active' AND id <> :id",
      { programId: item.programId, year: item.effectiveFromBatchYear, id });
    if (twin) throw blocked(`${twin.code} is already the active scheme for ${item.programCode} batches from ${item.effectiveFromBatchYear}. Retire it first.`);
  }
  const affected = await sequelize.query(`UPDATE curricula SET ${sets.join(', ')} WHERE id = :id AND version = :version`, {
    replacements: { id, version: item.version, to: rule.to, userId: actor.userId, note: note?.trim() ?? null }, type: QueryTypes.BULKUPDATE,
  });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: action === 'submit' || action === 'return' ? 'update' : action, entityType: 'curriculum', entityId: id,
    before: { status: item.status }, after: { status: rule.to, ...(note ? { note } : {}) }, context: actor.context });
  return getCurriculum(id);
}

export async function cloneCurriculum(id, input, actor) {
  const source = await getCurriculum(id);
  const created = await createCurriculum({ code: input.code, name: input.name, programId: source.programId, effectiveFromBatchYear: input.effectiveFromBatchYear, totalCreditHours: source.totalCreditHours }, actor);
  await sequelize.query('UPDATE curricula SET cloned_from_id = :source WHERE id = :id', { replacements: { source: id, id: created.id }, type: QueryTypes.BULKUPDATE });
  const plan = {
    version: created.version,
    electiveGroups: source.electiveGroups.map(({ name, minCredits, minCourses }) => ({ name, minCredits, minCourses })),
    courses: source.courses.filter((course) => course.courseStatus === 'active').map((course) => ({
      courseId: course.courseId, semesterNumber: course.semesterNumber, courseCategory: course.courseCategory,
      electiveGroupIndex: course.electiveGroupId ? source.electiveGroups.findIndex((group) => group.id === course.electiveGroupId) : null,
    })),
  };
  return saveCurriculumPlan(created.id, plan, actor);
}

/** What changed between two schemes of the same programme (A-208 "Compare"): added, removed and moved courses. */
export async function compareCurricula(id, otherId) {
  const [current, other] = await Promise.all([getCurriculum(id), getCurriculum(otherId)]);
  if (current.programId !== other.programId) throw invalid('otherId', 'Compare schemes of the same programme.');
  const mine = new Map(current.courses.map((course) => [course.courseId, course]));
  const theirs = new Map(other.courses.map((course) => [course.courseId, course]));
  const row = (course) => ({ code: course.code, title: course.title, creditHours: course.creditHours, semesterNumber: course.semesterNumber });
  return {
    base: { id: other.id, code: other.code, plannedCreditHours: other.plannedCreditHours },
    current: { id: current.id, code: current.code, plannedCreditHours: current.plannedCreditHours },
    added: current.courses.filter((course) => !theirs.has(course.courseId)).map(row),
    removed: other.courses.filter((course) => !mine.has(course.courseId)).map(row),
    moved: current.courses.filter((course) => theirs.has(course.courseId) && theirs.get(course.courseId).semesterNumber !== course.semesterNumber)
      .map((course) => ({ ...row(course), fromSemester: theirs.get(course.courseId).semesterNumber })),
  };
}

export async function deleteCurriculum(id, actor) {
  const row = await getCurriculum(id);
  if (row.status !== 'draft') throw blocked('Only draft curricula can be deleted.');
  if (row.batchCount) throw inUse('This curriculum is assigned to a batch.');
  if (await selectOne('SELECT id FROM curricula WHERE cloned_from_id = :id LIMIT 1', { id })) {
    await sequelize.query('UPDATE curricula SET cloned_from_id = NULL WHERE cloned_from_id = :id', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  }
  await sequelize.query('DELETE FROM curricula WHERE id = :id AND version = :version', { replacements: { id, version: row.version }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'curriculum', entityId: id, before: { code: row.code, name: row.name }, context: actor.context });
}

/** Other schemes of the same programme, for the Compare picker. */
export const siblingCurricula = (id) => select(`SELECT o.id, o.code, o.status, o.effective_from_batch_year FROM curricula o
  JOIN curricula c ON c.program_id = o.program_id WHERE c.id = :id AND o.id <> :id ORDER BY o.effective_from_batch_year DESC`, { id }, ['effectiveFromBatchYear']);

export const curriculumProgramLookup = () => select(`SELECT id, code, name, status, total_credit_hours, total_semesters FROM programs
  WHERE deleted_at IS NULL AND status <> 'discontinued' ORDER BY name`, {}, ['totalCreditHours', 'totalSemesters']);
