import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/**
 * Degree levels (docs/02 `degree_levels`): BS, MS, PhD… — the HEC level, duration window and minimum credit hours
 * every programme of that level must respect. Guarded by the `academic.programs.*` permissions (docs/03).
 */
const duplicate = (message) => new AppError(409, 'DUPLICATE', message, [{ path: 'code', message }]);
const inUse = (message) => new AppError(409, 'IN_USE', message);
const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const FIELDS = ['code', 'name', 'hecLevel', 'minYears', 'maxYears', 'minCreditHours', 'sortOrder'];

const LIST_SQL = `SELECT dl.id, dl.code, dl.name, dl.hec_level, dl.min_years, dl.max_years, dl.min_credit_hours, dl.sort_order,
    COUNT(p.id) AS program_count,
    SUM(p.status = 'active') AS active_program_count,
    (SELECT COUNT(*) FROM students s JOIN programs sp ON sp.id = s.program_id WHERE sp.degree_level_id = dl.id AND sp.deleted_at IS NULL AND s.status IN ('active', 'on_leave', 'probation')) AS student_count
  FROM degree_levels dl
  LEFT JOIN programs p ON p.degree_level_id = dl.id AND p.deleted_at IS NULL`;

const numbers = ['programCount', 'activeProgramCount', 'studentCount'];

export async function listDegreeLevels() {
  const levels = await select(`${LIST_SQL} GROUP BY dl.id ORDER BY dl.sort_order, dl.code`, {}, numbers);
  const programs = await select(`SELECT p.id, p.code, p.name, p.degree_level_id, p.status, p.total_credit_hours, p.duration_years, d.code AS department_code
    FROM programs p JOIN departments d ON d.id = p.department_id WHERE p.deleted_at IS NULL ORDER BY p.code`);
  return levels.map((level) => ({ ...level, programs: programs.filter((program) => program.degreeLevelId === level.id) }));
}

export async function getDegreeLevel(id) {
  const level = await selectOne(`${LIST_SQL} WHERE dl.id = :id GROUP BY dl.id`, { id }, numbers);
  if (!level) throw notFound('Degree level not found');
  return level;
}

function check(input) {
  if (input.minYears !== undefined && input.maxYears !== undefined && input.maxYears < input.minYears) throw invalid('maxYears', 'Maximum years cannot be less than minimum years');
}

/** Programmes already at this level must still fit a changed duration window or credit minimum. */
async function assertProgramsFit(id, input) {
  const clash = await selectOne(`SELECT code, duration_years, total_credit_hours FROM programs WHERE degree_level_id = :id AND deleted_at IS NULL
    AND (duration_years < :minYears OR duration_years > :maxYears OR total_credit_hours < :minCreditHours) ORDER BY code LIMIT 1`, { id, ...input });
  if (clash) throw invalid('minYears', `${clash.code} (${clash.durationYears} years, ${clash.totalCreditHours} credit hours) would no longer fit this level.`);
}

export async function createDegreeLevel(input, actor) {
  check(input);
  if (await selectOne('SELECT id FROM degree_levels WHERE code = :code', { code: input.code })) throw duplicate(`Degree level ${input.code} already exists`);
  const sortOrder = input.sortOrder ?? Number((await selectOne('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM degree_levels')).next);
  const id = await insertRow('degree_levels', { ...input, sortOrder });
  await audit({ userId: actor.userId, action: 'create', entityType: 'degree_level', entityId: id, after: input, context: actor.context });
  return getDegreeLevel(id);
}

export async function updateDegreeLevel(id, input, actor) {
  const before = await getDegreeLevel(id);
  const next = { ...before, ...input };
  check(next);
  if (input.code && input.code !== before.code && await selectOne('SELECT id FROM degree_levels WHERE code = :code AND id <> :id', { code: input.code, id })) throw duplicate(`Degree level ${input.code} already exists`);
  await assertProgramsFit(id, { minYears: next.minYears, maxYears: next.maxYears, minCreditHours: next.minCreditHours });
  const columns = { code: 'code', name: 'name', hecLevel: 'hec_level', minYears: 'min_years', maxYears: 'max_years', minCreditHours: 'min_credit_hours', sortOrder: 'sort_order' };
  const keys = FIELDS.filter((key) => input[key] !== undefined);
  if (keys.length) {
    await sequelize.query(`UPDATE degree_levels SET ${keys.map((key) => `${columns[key]} = :${key}`).join(', ')}, updated_at = NOW(3) WHERE id = :id`, { replacements: { ...input, id }, type: QueryTypes.BULKUPDATE });
  }
  await audit({ userId: actor.userId, action: 'update', entityType: 'degree_level', entityId: id, before: Object.fromEntries(keys.map((key) => [key, before[key]])), after: Object.fromEntries(keys.map((key) => [key, input[key]])), context: actor.context });
  return getDegreeLevel(id);
}

export async function deleteDegreeLevel(id, actor) {
  const level = await getDegreeLevel(id);
  if (level.programCount) throw inUse(`Cannot delete ${level.code}: ${plural(level.programCount, 'programme')} use this level.`);
  await sequelize.query('DELETE FROM degree_levels WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'degree_level', entityId: id, before: { code: level.code, name: level.name }, context: actor.context });
}
