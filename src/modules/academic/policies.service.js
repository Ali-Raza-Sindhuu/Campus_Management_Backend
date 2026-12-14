import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
export const POLICY_CODES = ['PROBATION_CGPA','DISMISSAL_CGPA','MAX_CREDITS_PER_TERM','MIN_CREDITS_PER_TERM','MIN_ATTENDANCE_PERCENT','REPEAT_RULES'];
export async function listGradingSchemes() {
  const schemes = await select('SELECT id, code, name, is_default, version FROM grading_schemes ORDER BY is_default DESC, name');
  for (const scheme of schemes) scheme.bands = await select('SELECT id, letter, min_percent, max_percent, grade_point, is_passing FROM grading_scheme_bands WHERE grading_scheme_id = :id ORDER BY min_percent DESC', { id: scheme.id }, ['minPercent','maxPercent','gradePoint']);
  return schemes;
}
export async function createGradingScheme(input, actor) {
  if (input.bands.some((band) => band.minPercent > band.maxPercent)) throw invalid('bands', 'Each band minimum must be at or below its maximum.');
  const id = await insertRow('grading_schemes', { code: input.code, name: input.name, isDefault: input.isDefault });
  await saveBands(id, input.bands);
  if (input.isDefault) await sequelize.query('UPDATE grading_schemes SET is_default = (id = :id)', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'create', entityType: 'grading_scheme', entityId: id, after: input, context: actor.context });
  return (await listGradingSchemes()).find((item) => item.id === id);
}
async function saveBands(id, bands, transaction) {
  await sequelize.query('DELETE FROM grading_scheme_bands WHERE grading_scheme_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
  for (const band of bands) await insertRow('grading_scheme_bands', { gradingSchemeId: id, ...band }, transaction);
}
export async function updateGradingScheme(id, { version, bands, ...changes }, actor) {
  const before = await selectOne('SELECT id, code, name, is_default, version FROM grading_schemes WHERE id = :id', { id });
  if (!before) throw notFound('Grading scheme not found');
  if (bands.some((band) => band.minPercent > band.maxPercent)) throw invalid('bands', 'Each band minimum must be at or below its maximum.');
  const tx = await sequelize.transaction();
  try {
    const affected = await sequelize.query('UPDATE grading_schemes SET name = :name, is_default = :isDefault, version = version + 1 WHERE id = :id AND version = :version', { replacements: { id, version, name: changes.name, isDefault: Number(changes.isDefault) }, type: QueryTypes.BULKUPDATE, transaction: tx });
    if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this grading scheme. Reload and try again.');
    if (changes.isDefault) await sequelize.query('UPDATE grading_schemes SET is_default = (id = :id)', { replacements: { id }, type: QueryTypes.BULKUPDATE, transaction: tx });
    await saveBands(id, bands, tx);
    await tx.commit();
  } catch (error) { await tx.rollback(); throw error; }
  await audit({ userId: actor.userId, action: 'update', entityType: 'grading_scheme', entityId: id, before, after: { ...changes, bands }, context: actor.context });
  return (await listGradingSchemes()).find((item) => item.id === id);
}
export async function listPolicies() {
  const rows = await select('SELECT id, code, value, effective_from FROM academic_policies ORDER BY code');
  return rows.map((row) => ({ ...row, value: json(row.value) }));
}
export async function savePolicies(items, actor) {
  for (const item of items) {
    const before = await selectOne('SELECT id, code, value, effective_from FROM academic_policies WHERE code = :code', { code: item.code });
    await sequelize.query(`INSERT INTO academic_policies (code, value, effective_from) VALUES (:code, :value, :effectiveFrom)
      ON DUPLICATE KEY UPDATE value = VALUES(value), effective_from = VALUES(effective_from)`, { replacements: { ...item, value: JSON.stringify(item.value), effectiveFrom: item.effectiveFrom }, type: QueryTypes.INSERT });
    await audit({ userId: actor.userId, action: before ? 'update' : 'create', entityType: 'academic_policy', entityId: before?.id ?? item.code, before, after: item, context: actor.context });
  }
  return listPolicies();
}
