import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/*
 * A-203 Programmes, A-204 Programme form, A-205 Programme detail
 * (docs/13 §4, docs/02 M04).
 */

const duplicate = (message) => new AppError(409, 'DUPLICATE', message, [{ path: 'code', message }]);
const inUse = (message) => new AppError(409, 'IN_USE', message);
const versionConflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload to see the latest version.');
const invalidField = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);

const PROGRAM_COLUMNS = {
  code: 'code', name: 'name', shortName: 'short_name', departmentId: 'department_id', degreeLevelId: 'degree_level_id',
  durationYears: 'duration_years', totalSemesters: 'total_semesters', totalCreditHours: 'total_credit_hours',
  minCgpaGraduation: 'min_cgpa_graduation', mode: 'mode', summary: 'summary', description: 'description',
  careerProspects: 'career_prospects', heroImageUrl: 'hero_image_url', isFeatured: 'is_featured', isPublic: 'is_public',
};

export const PROGRAM_SORTS = {
  code: 'p.code', name: 'p.name', department: 'd.name', level: 'dl.sort_order',
  duration: 'p.duration_years', credits: 'p.total_credit_hours', updated: 'p.updated_at',
};

const dbValue = (value) => {
  if (typeof value === 'boolean') return Number(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  return value;
};
const pick = (object, keys) => Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));

async function assertCodeFree(code, exceptId) {
  const row = await selectOne('SELECT id, deleted_at FROM programs WHERE code = :code' + (exceptId ? ' AND id <> :exceptId' : ''), { code, exceptId });
  if (row) throw duplicate(row.deletedAt ? `Code ${code} belonged to a deleted record and cannot be reused` : `Code ${code} is already used`);
}

/** A new or moved programme must sit under an existing, active department (docs/13 §4.0 structure rules R3). */
async function assertDepartment(departmentId) {
  if (departmentId === undefined) return;
  const department = await selectOne(`SELECT d.code, d.status, f.code AS faculty_code, f.status AS faculty_status
    FROM departments d JOIN faculties f ON f.id = d.faculty_id WHERE d.id = :departmentId AND d.deleted_at IS NULL`, { departmentId });
  if (!department) throw invalidField('departmentId', 'Choose an existing department');
  if (department.status !== 'active') throw invalidField('departmentId', `${department.code} is inactive. Activate it first or choose another department.`);
  if (department.facultyStatus !== 'active') throw invalidField('departmentId', `${department.code} belongs to ${department.facultyCode}, which is inactive.`);
}

async function assertDegreeLevel(degreeLevelId) {
  if (degreeLevelId === undefined) return null;
  const level = await selectOne('SELECT id, code, min_years, max_years, min_credit_hours FROM degree_levels WHERE id = :degreeLevelId', { degreeLevelId });
  if (!level) throw invalidField('degreeLevelId', 'Choose a degree level');
  return level;
}

/** Highest average load a programme may plan per semester (HEC: 15–18 regular, up to 21 with overload). */
export const MAX_CREDITS_PER_SEMESTER = 21;

/**
 * Structure rules R4–R6: the programme's length and credit load must fit its degree level, and the plan must be
 * teachable (semesters cover the duration; average load per semester within MAX_CREDITS_PER_SEMESTER).
 */
async function assertFitsLevel({ degreeLevelId, durationYears, totalSemesters, totalCreditHours }) {
  const level = await assertDegreeLevel(degreeLevelId);
  const years = Number(durationYears);
  if (years < level.minYears || years > level.maxYears) {
    throw invalidField('durationYears', `${level.code} programmes run ${level.minYears}–${level.maxYears} years.`);
  }
  if (totalCreditHours < level.minCreditHours) {
    throw invalidField('totalCreditHours', `${level.code} needs at least ${level.minCreditHours} credit hours.`);
  }
  if (totalSemesters < Math.ceil(years)) {
    throw invalidField('totalSemesters', `${years} years needs at least ${Math.ceil(years)} semesters (usually ${Math.round(years * 2)}).`);
  }
  if (totalSemesters > Math.ceil(years * 3)) {
    throw invalidField('totalSemesters', `${totalSemesters} semesters is more than three per year for a ${years}-year programme.`);
  }
  const perSemester = totalCreditHours / totalSemesters;
  if (perSemester > MAX_CREDITS_PER_SEMESTER) {
    throw invalidField('totalCreditHours', `${totalCreditHours} credit hours over ${totalSemesters} semesters is ${perSemester.toFixed(1)} per semester; the limit is ${MAX_CREDITS_PER_SEMESTER}.`);
  }
}

/** PLO codes are unique within a programme (case-insensitive); statements may not repeat either. */
function assertPlos(plos) {
  if (!plos) return;
  const seen = new Set();
  plos.forEach((plo, index) => {
    const key = plo.code.toUpperCase();
    if (seen.has(key)) throw invalidField(`plos.${index}.code`, `${key} is listed twice`);
    seen.add(key);
  });
}

async function updateVersioned(id, version, changes) {
  const keys = Object.keys(changes).filter((key) => key in PROGRAM_COLUMNS);
  const sets = [...keys.map((key) => `\`${PROGRAM_COLUMNS[key]}\` = :${key}`), 'version = version + 1'];
  const replacements = { ...Object.fromEntries(keys.map((key) => [key, dbValue(changes[key])])), id, version };
  const affected = await sequelize.query(`UPDATE programs SET ${sets.join(', ')} WHERE id = :id AND version = :version AND deleted_at IS NULL`,
    { replacements, type: QueryTypes.BULKUPDATE });
  if (!affected) {
    const exists = await selectOne('SELECT id FROM programs WHERE id = :id AND deleted_at IS NULL', { id });
    throw exists ? versionConflict() : notFound();
  }
}

const programCounts = `
  (SELECT COUNT(*) FROM curricula c WHERE c.program_id = p.id) AS curricula_count,
  (SELECT COUNT(*) FROM batches b WHERE b.program_id = p.id) AS batch_count`;
const countKeys = ['curriculaCount', 'batchCount'];

const admissionOpenSub = `EXISTS (SELECT 1 FROM admission_cycle_programs acp JOIN admission_cycles ac ON ac.id = acp.cycle_id
  WHERE acp.program_id = p.id AND acp.status = 'open' AND ac.status = 'open' AND NOW() BETWEEN ac.opens_at AND ac.closes_at)`;

const where = (clauses) => (clauses.length ? `WHERE ${clauses.join(' AND ')}` : '');

/* ------------------------------ List (A-203) ------------------------------ */

export async function listPrograms({ search, filters, orderBy, limit, offset }) {
  const clauses = ['p.deleted_at IS NULL'];
  if (search) clauses.push('(p.code LIKE :search OR p.name LIKE :search OR p.short_name LIKE :search)');
  if (filters.status) clauses.push('p.status = :status');
  if (filters.faculty) clauses.push('f.code = :faculty');
  if (filters.department) clauses.push('d.code = :department');
  if (filters.level) clauses.push('dl.code = :level');
  if (filters.mode) clauses.push('p.mode = :mode');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT p.id, p.code, p.name, p.short_name, p.duration_years, p.total_semesters, p.total_credit_hours,
      p.mode, p.is_public, p.status, p.version, p.updated_at,
      d.id AS department_id, d.code AS department_code, d.name AS department_name,
      f.code AS faculty_code, f.name AS faculty_name,
      dl.code AS level_code, dl.name AS level_name,
      ${admissionOpenSub} AS admission_open,
      (SELECT cur.code FROM curricula cur WHERE cur.program_id = p.id AND cur.status = 'active'
        ORDER BY cur.effective_from_batch_year DESC LIMIT 1) AS active_curriculum,
      ${programCounts}
    FROM programs p
    JOIN departments d ON d.id = p.department_id
    JOIN faculties f ON f.id = d.faculty_id
    JOIN degree_levels dl ON dl.id = p.degree_level_id
    ${where(clauses)} ORDER BY ${orderBy}, p.id LIMIT :limit OFFSET :offset`, replacements, [...countKeys, 'admissionOpen']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM programs p
    JOIN departments d ON d.id = p.department_id JOIN faculties f ON f.id = d.faculty_id JOIN degree_levels dl ON dl.id = p.degree_level_id
    ${where(clauses)}`, replacements, ['total']);
  return { rows: rows.map((r) => ({ ...r, admissionOpen: Boolean(r.admissionOpen) })), count: total };
}

/* ------------------------------ Single (A-204/A-205) ---------------------- */

export async function getProgram(id) {
  const program = await selectOne(`SELECT p.id, p.code, p.name, p.short_name, p.duration_years, p.total_semesters, p.total_credit_hours,
      p.min_cgpa_graduation, p.mode, p.summary, p.description, p.career_prospects, p.hero_image_url, p.is_featured, p.is_public,
      p.status, p.version, p.created_at, p.updated_at,
      d.id AS department_id, d.code AS department_code, d.name AS department_name,
      f.code AS faculty_code, f.name AS faculty_name,
      dl.id AS degree_level_id, dl.code AS level_code, dl.name AS level_name,
      ${admissionOpenSub} AS admission_open,
      ${programCounts}
    FROM programs p
    JOIN departments d ON d.id = p.department_id
    JOIN faculties f ON f.id = d.faculty_id
    JOIN degree_levels dl ON dl.id = p.degree_level_id
    WHERE p.id = :id AND p.deleted_at IS NULL`, { id }, [...countKeys, 'admissionOpen', 'minCgpaGraduation', 'durationYears']);
  if (!program) throw notFound('Programme not found');
  program.admissionOpen = Boolean(program.admissionOpen);
  program.careerProspects = json(program.careerProspects, []);
  program.plos = await select('SELECT id, code, statement, sort_order FROM program_learning_outcomes WHERE program_id = :id ORDER BY sort_order', { id });
  return program;
}

/** Programme detail with related data for the detail page tabs (A-205). */
export async function getProgramDetail(id) {
  const program = await getProgram(id);
  const [curricula, batches] = await Promise.all([
    select(`SELECT c.id, c.code, c.name, c.effective_from_batch_year, c.total_credit_hours, c.status,
        (SELECT COUNT(*) FROM curriculum_courses cc WHERE cc.curriculum_id = c.id) AS course_count
      FROM curricula c WHERE c.program_id = :id ORDER BY c.effective_from_batch_year DESC`, { id }, ['courseCount']),
    select(`SELECT b.id, b.code, b.name, b.status, t.code AS intake_term, c.code AS curriculum_code,
        (SELECT COUNT(*) FROM batch_sections bs WHERE bs.batch_id = b.id) AS section_count
      FROM batches b LEFT JOIN terms t ON t.id = b.intake_term_id LEFT JOIN curricula c ON c.id = b.curriculum_id
      WHERE b.program_id = :id ORDER BY b.code DESC`, { id }, ['sectionCount']),
  ]);
  return { ...program, curricula, batches, readiness: await programReadiness(id), nextStatuses: PROGRAM_TRANSITIONS[program.status] ?? [] };
}

/* ------------------------------ Create (A-204) ---------------------------- */

export async function createProgram(input, actor) {
  await assertCodeFree(input.code);
  await assertDepartment(input.departmentId);
  await assertFitsLevel(input);
  assertPlos(input.plos);
  const row = Object.fromEntries(Object.keys(PROGRAM_COLUMNS).filter((key) => input[key] !== undefined).map((key) => [key, dbValue(input[key])]));
  // Every programme starts as a draft; it goes live only through POST …/activate, which checks readiness (rule R7).
  const id = await insertRow('programs', { ...row, status: 'draft' });
  if (input.plos?.length) await syncPlos(id, input.plos);
  await audit({ userId: actor.userId, action: 'create', entityType: 'program', entityId: id, after: input, context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Update (A-204) ---------------------------- */

export async function updateProgram(id, { version, plos, ...changes }, actor) {
  const before = await getProgram(id);
  if (changes.code && changes.code !== before.code) await assertCodeFree(changes.code, id);
  if (changes.departmentId !== undefined && changes.departmentId !== before.departmentId) await assertDepartment(changes.departmentId);
  const structureKeys = ['degreeLevelId', 'durationYears', 'totalSemesters', 'totalCreditHours'];
  if (structureKeys.some((key) => changes[key] !== undefined && Number(changes[key]) !== Number(before[key]))) {
    await assertFitsLevel({ ...pick(before, structureKeys), ...pick(changes, structureKeys) });
  }
  assertPlos(plos);
  if (plos && before.status === 'active' && plos.length === 0) throw invalidField('plos', 'An active programme needs at least one PLO.');
  const fieldKeys = Object.keys(changes).filter((key) => key in PROGRAM_COLUMNS);
  if (fieldKeys.length) await updateVersioned(id, version, changes);
  else if (!plos) throw versionConflict();
  if (plos) await syncPlos(id, plos);
  const auditKeys = fieldKeys.filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(changes[key] ?? null));
  if (auditKeys.length || plos) await audit({ userId: actor.userId, action: 'update', entityType: 'program', entityId: id, before: pick(before, auditKeys), after: pick(changes, auditKeys), context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Status ------------------------------------ */

/** Rule R7: allowed lifecycle moves. `discontinued` is final — a programme is never re-opened, a new one is created. */
export const PROGRAM_TRANSITIONS = {
  draft: ['active'],
  active: ['suspended', 'discontinued'],
  suspended: ['active', 'discontinued'],
  discontinued: [],
};
const STATUS_LABEL = { draft: 'draft', active: 'active', suspended: 'suspended', discontinued: 'discontinued' };
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);

/** What stops this programme from going live — shown on the detail page and enforced by activate. */
export async function programReadiness(id) {
  const row = await selectOne(`SELECT p.id, p.department_id, d.code AS department_code, d.status AS department_status,
      f.code AS faculty_code, f.status AS faculty_status,
      (SELECT COUNT(*) FROM program_learning_outcomes x WHERE x.program_id = p.id) AS plo_count
    FROM programs p JOIN departments d ON d.id = p.department_id JOIN faculties f ON f.id = d.faculty_id WHERE p.id = :id`, { id }, ['ploCount']);
  return [
    { key: 'faculty', label: `Faculty ${row.facultyCode} is active`, done: row.facultyStatus === 'active' },
    { key: 'department', label: `Department ${row.departmentCode} is active`, done: row.departmentStatus === 'active' },
    { key: 'plos', label: 'At least one programme learning outcome (PLO)', done: row.ploCount > 0 },
  ];
}

export async function setProgramStatus(id, status, actor) {
  const row = await selectOne('SELECT id, code, status FROM programs WHERE id = :id AND deleted_at IS NULL', { id });
  if (!row) throw notFound();
  if (row.status === status) return getProgram(id);
  if (!PROGRAM_TRANSITIONS[row.status]?.includes(status)) {
    throw blocked(row.status === 'discontinued'
      ? `${row.code} is discontinued and cannot change status. Create a new programme instead.`
      : `${row.code} is ${STATUS_LABEL[row.status]}; it cannot move to ${STATUS_LABEL[status]}.`);
  }
  if (status === 'active') {
    const missing = (await programReadiness(id)).filter((item) => !item.done).map((item) => item.label);
    if (missing.length) throw blocked(`${row.code} is not ready to go live: ${missing.join('; ')}.`);
  }
  if (status === 'discontinued') {
    const open = await selectOne(`SELECT ac.code FROM admission_cycle_programs acp JOIN admission_cycles ac ON ac.id = acp.cycle_id
      WHERE acp.program_id = :id AND ac.status IN ('draft', 'open') LIMIT 1`, { id });
    if (open) throw blocked(`${row.code} is offered in admission cycle ${open.code}. Close its seats there first, or suspend the programme.`);
  }
  await sequelize.query('UPDATE programs SET status = :status, version = version + 1 WHERE id = :id', { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: status === 'active' ? 'activate' : (status === 'suspended' ? 'suspend' : 'deactivate'), entityType: 'program', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Delete ------------------------------------ */

export async function deleteProgram(id, actor) {
  const program = await getProgram(id);
  if (program.status !== 'draft') throw blocked(`${program.code} has been live, so it stays on record. Suspend or discontinue it instead of deleting.`);
  const usage = await selectOne(`SELECT
      (SELECT COUNT(*) FROM students s WHERE s.program_id = :id) AS students,
      (SELECT COUNT(*) FROM admission_cycle_programs acp WHERE acp.program_id = :id) AS cycles,
      (SELECT COUNT(*) FROM fee_structures fs WHERE fs.program_id = :id) AS fees`, { id }, ['students', 'cycles', 'fees']);
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const blockers = [
    [program.curriculaCount, 'curriculum', 'curricula'], [program.batchCount, 'batch', 'batches'],
    [usage.students, 'student record', 'student records'], [usage.cycles, 'admission cycle', 'admission cycles'],
    [usage.fees, 'fee structure', 'fee structures'],
  ].filter(([count]) => count > 0).map(([count, one, many]) => plural(count, one, many));
  if (blockers.length) throw inUse(`Cannot delete: ${program.code} is used by ${blockers.join(', ')}. Remove them first.`);
  await sequelize.query('DELETE FROM program_learning_outcomes WHERE program_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await sequelize.query('UPDATE programs SET deleted_at = NOW(3), version = version + 1 WHERE id = :id AND deleted_at IS NULL', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'program', entityId: id, before: pick(program, ['code', 'name', 'status']), context: actor.context });
}

/* ------------------------------ PLOs -------------------------------------- */

/**
 * Saves the PLO list in place. Rows keep their id (matched by `id`, else by code), so the CLO → PLO mappings that
 * courses hold (clo_plo_mappings, ON DELETE CASCADE) survive an edit. Removing a PLO that a course outcome maps to
 * is refused with IN_USE instead of silently dropping those mappings.
 */
async function syncPlos(programId, plos) {
  const existing = await select(`SELECT o.id, o.code, (SELECT COUNT(*) FROM clo_plo_mappings m WHERE m.plo_id = o.id) AS mapped
    FROM program_learning_outcomes o WHERE o.program_id = :programId`, { programId }, ['mapped']);
  const byId = new Map(existing.map((row) => [row.id, row]));
  const byCode = new Map(existing.map((row) => [row.code.toUpperCase(), row]));
  const kept = new Set();
  const plan = plos.map((plo, index) => {
    const match = (plo.id && byId.get(plo.id)) || (!plo.id && byCode.get(plo.code.toUpperCase())) || null;
    if (match && !kept.has(match.id)) { kept.add(match.id); return { ...plo, id: match.id, index }; }
    return { ...plo, id: null, index };
  });
  const removed = existing.filter((row) => !kept.has(row.id));
  const mapped = removed.filter((row) => row.mapped > 0);
  if (mapped.length) {
    throw inUse(`${mapped.map((row) => row.code).join(', ')} ${mapped.length === 1 ? 'is' : 'are'} mapped to course outcomes (CLOs). Unmap ${mapped.length === 1 ? 'it' : 'them'} in the course catalogue first.`);
  }
  const run = (sql, replacements, type = QueryTypes.BULKUPDATE) => sequelize.query(sql, { replacements, type });
  if (removed.length) await run('DELETE FROM program_learning_outcomes WHERE id IN (:ids)', { ids: removed.map((row) => row.id) }, QueryTypes.BULKDELETE);
  // Two passes so swapping codes (PLO1 <-> PLO2) never trips the (program_id, code) unique key.
  for (const plo of plan.filter((item) => item.id)) await run("UPDATE program_learning_outcomes SET code = CONCAT('~', id) WHERE id = :id", { id: plo.id });
  for (const plo of plan) {
    const values = { code: plo.code.toUpperCase(), statement: plo.statement, sortOrder: plo.index };
    if (plo.id) await run('UPDATE program_learning_outcomes SET code = :code, statement = :statement, sort_order = :sortOrder WHERE id = :id', { ...values, id: plo.id });
    else await insertRow('program_learning_outcomes', { programId, ...values });
  }
}

/* ------------------------------ Activity ---------------------------------- */

export async function programActivity(id) {
  await getProgram(id);
  const rows = await select(`SELECT a.id, a.action, a.before, a.after, a.created_at, u.full_name AS actor
    FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.entity_type = 'program' AND a.entity_id = :id ORDER BY a.created_at DESC, a.id DESC LIMIT 50`, { id: String(id) });
  return rows.map((row) => ({ ...row, before: json(row.before), after: json(row.after) }));
}

/* ------------------------------ Lookups ----------------------------------- */

export const departmentLookup = () => select(`SELECT d.id, d.code, CONCAT(d.name, ' (', f.code, ')') AS label, d.status
  FROM departments d JOIN faculties f ON f.id = d.faculty_id WHERE d.deleted_at IS NULL ORDER BY f.sort_order, d.name`);

export const degreeLevelLookup = () => select('SELECT id, code, name AS label FROM degree_levels ORDER BY sort_order');
