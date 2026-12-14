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

async function assertDepartment(departmentId) {
  if (departmentId === undefined) return;
  if (!await selectOne('SELECT id FROM departments WHERE id = :departmentId AND deleted_at IS NULL', { departmentId })) throw invalidField('departmentId', 'Choose an existing department');
}

async function assertDegreeLevel(degreeLevelId) {
  if (degreeLevelId === undefined) return;
  if (!await selectOne('SELECT id FROM degree_levels WHERE id = :degreeLevelId', { degreeLevelId })) throw invalidField('degreeLevelId', 'Choose a degree level');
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
  return { ...program, curricula, batches };
}

/* ------------------------------ Create (A-204) ---------------------------- */

export async function createProgram(input, actor) {
  await assertCodeFree(input.code);
  await assertDepartment(input.departmentId);
  await assertDegreeLevel(input.degreeLevelId);
  const row = Object.fromEntries(Object.keys(PROGRAM_COLUMNS).filter((key) => input[key] !== undefined).map((key) => [key, dbValue(input[key])]));
  const id = await insertRow('programs', { ...row, status: input.status ?? 'draft' });
  if (input.plos?.length) await syncPlos(id, input.plos);
  await audit({ userId: actor.userId, action: 'create', entityType: 'program', entityId: id, after: input, context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Update (A-204) ---------------------------- */

export async function updateProgram(id, { version, plos, ...changes }, actor) {
  const before = await getProgram(id);
  if (changes.code && changes.code !== before.code) await assertCodeFree(changes.code, id);
  await assertDepartment(changes.departmentId);
  await assertDegreeLevel(changes.degreeLevelId);
  const fieldKeys = Object.keys(changes).filter((key) => key in PROGRAM_COLUMNS);
  if (fieldKeys.length) await updateVersioned(id, version, changes);
  else if (!plos) throw versionConflict();
  if (plos) await syncPlos(id, plos);
  const auditKeys = fieldKeys.filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(changes[key] ?? null));
  if (auditKeys.length || plos) await audit({ userId: actor.userId, action: 'update', entityType: 'program', entityId: id, before: pick(before, auditKeys), after: pick(changes, auditKeys), context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Status ------------------------------------ */

export async function setProgramStatus(id, status, actor) {
  const row = await selectOne('SELECT id, status FROM programs WHERE id = :id AND deleted_at IS NULL', { id });
  if (!row) throw notFound();
  if (row.status === status) return getProgram(id);
  await sequelize.query('UPDATE programs SET status = :status, version = version + 1 WHERE id = :id', { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: status === 'active' ? 'activate' : (status === 'suspended' ? 'suspend' : 'deactivate'), entityType: 'program', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
  return getProgram(id);
}

/* ------------------------------ Delete ------------------------------------ */

export async function deleteProgram(id, actor) {
  const program = await getProgram(id);
  const blockers = [[program.curriculaCount, 'curriculum'], [program.batchCount, 'batch']]
    .filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}${count === 1 ? '' : label === 'curriculum' ? 'a' : 'es'}`);
  if (blockers.length) throw inUse(`Cannot delete: ${program.code} still has ${blockers.join(', ')}. Remove them first, or suspend the programme.`);
  await sequelize.query('DELETE FROM program_learning_outcomes WHERE program_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await sequelize.query('UPDATE programs SET deleted_at = NOW(3), version = version + 1 WHERE id = :id AND deleted_at IS NULL', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'program', entityId: id, before: pick(program, ['code', 'name', 'status']), context: actor.context });
}

/* ------------------------------ PLOs -------------------------------------- */

async function syncPlos(programId, plos) {
  await sequelize.query('DELETE FROM program_learning_outcomes WHERE program_id = :programId', { replacements: { programId }, type: QueryTypes.BULKDELETE });
  for (let i = 0; i < plos.length; i++) {
    await insertRow('program_learning_outcomes', { programId, code: plos[i].code, statement: plos[i].statement, sortOrder: i });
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
