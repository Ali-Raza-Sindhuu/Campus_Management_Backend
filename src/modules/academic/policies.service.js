import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
export const POLICY_CODES = ['PROBATION_CGPA','DISMISSAL_CGPA','MAX_CREDITS_PER_TERM','MIN_CREDITS_PER_TERM','MIN_ATTENDANCE_PERCENT','REPEAT_RULES'];
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);

/**
 * Rules G1–G6 (docs/13 §4.1): a scheme's bands tile 0–100 % without overlaps, top to bottom; grade points fall as the
 * marks fall; passing bands sit above failing ones; the lowest band is a failing 0.00. A mark belongs to the highest
 * band whose minimum it reaches (exams.service), so a gap of under one mark between integer bands (84 → 85) is
 * intentional: 84.5 % is an A-.
 */
export function checkBands(bands) {
  const fail = (index, message) => invalid(index === null ? 'bands' : `bands.${index}`, message);
  const letters = bands.map((band) => band.letter.toUpperCase());
  const twice = letters.findIndex((letter, index) => letters.indexOf(letter) !== index);
  if (twice >= 0) throw fail(twice, `${letters[twice]} is listed twice`);
  const order = bands.map((band, index) => ({ ...band, index })).sort((a, b) => b.minPercent - a.minPercent);
  order.forEach((band) => { if (band.minPercent > band.maxPercent) throw fail(band.index, `${band.letter}: minimum is above maximum`); });
  if (order[0].maxPercent !== 100) throw fail(order[0].index, `The top band (${order[0].letter}) must reach 100 %`);
  const last = order[order.length - 1];
  if (last.minPercent !== 0) throw fail(last.index, `The lowest band (${last.letter}) must start at 0 %`);
  for (let i = 1; i < order.length; i++) {
    const higher = order[i - 1];
    const lower = order[i];
    if (lower.maxPercent >= higher.minPercent) throw fail(lower.index, `${lower.letter} (${lower.minPercent}–${lower.maxPercent}) overlaps ${higher.letter}`);
    if (higher.minPercent - lower.maxPercent > 1) throw fail(lower.index, `Marks between ${lower.maxPercent} and ${higher.minPercent} % have no grade`);
    if (lower.gradePoint >= higher.gradePoint) throw fail(lower.index, `${lower.letter} must carry fewer grade points than ${higher.letter}`);
    if (lower.isPassing && !higher.isPassing) throw fail(lower.index, `${lower.letter} passes but the higher ${higher.letter} fails`);
  }
  if (!order.some((band) => band.isPassing)) throw fail(null, 'At least one band must be a pass');
  if (last.isPassing || last.gradePoint !== 0) throw fail(last.index, `The lowest band (${last.letter}) must be a fail with 0.00 grade points`);
}

/** Bands are frozen once any class section graded with this scheme has results (G5): change them in a new scheme. */
async function assertBandsEditable(id) {
  const used = await selectOne(`SELECT COUNT(*) AS total FROM section_results sr JOIN class_sections cs ON cs.id = sr.class_section_id
    WHERE cs.grading_scheme_id = :id`, { id }, ['total']);
  if (used.total) throw blocked(`Results have been graded with this scheme (${plural(used.total, 'section')}). Create a new scheme for different bands.`);
}

const sameBands = (a, b) => JSON.stringify(a.map((x) => [x.letter, Number(x.minPercent), Number(x.maxPercent), Number(x.gradePoint), Boolean(x.isPassing)]))
  === JSON.stringify(b.map((x) => [x.letter, Number(x.minPercent), Number(x.maxPercent), Number(x.gradePoint), Boolean(x.isPassing)]));

/** Per-policy value shapes and the cross rules between them (P1–P4). */
function checkPolicies(values) {
  const num = (code, min, max, integer = false) => {
    if (values[code] === undefined) return;
    const value = values[code];
    if (typeof value !== 'number' || Number.isNaN(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw invalid(code, `Use a${integer ? ' whole' : ''} number from ${min} to ${max}`);
    }
  };
  num('PROBATION_CGPA', 0, 4);
  num('DISMISSAL_CGPA', 0, 4);
  num('MAX_CREDITS_PER_TERM', 1, 30, true);
  num('MIN_CREDITS_PER_TERM', 0, 30, true);
  num('MIN_ATTENDANCE_PERCENT', 0, 100);
  if (values.DISMISSAL_CGPA !== undefined && values.PROBATION_CGPA !== undefined && values.DISMISSAL_CGPA >= values.PROBATION_CGPA) {
    throw invalid('DISMISSAL_CGPA', 'Dismissal CGPA must be below probation CGPA');
  }
  if (values.MIN_CREDITS_PER_TERM !== undefined && values.MAX_CREDITS_PER_TERM !== undefined && values.MIN_CREDITS_PER_TERM > values.MAX_CREDITS_PER_TERM) {
    throw invalid('MIN_CREDITS_PER_TERM', 'Minimum credits cannot exceed the maximum');
  }
  const repeat = values.REPEAT_RULES;
  if (repeat !== undefined) {
    if (!repeat || typeof repeat !== 'object' || Array.isArray(repeat)) throw invalid('REPEAT_RULES', 'Repeat rules are a set of fields');
    if (!Number.isInteger(repeat.maxAttempts) || repeat.maxAttempts < 1 || repeat.maxAttempts > 5) throw invalid('REPEAT_RULES.maxAttempts', 'Attempts per course: 1 to 5');
    if (typeof repeat.repeatBelowGrade !== 'string' || !repeat.repeatBelowGrade.trim()) throw invalid('REPEAT_RULES.repeatBelowGrade', 'Choose a grade');
    if (!['best', 'latest'].includes(repeat.gradeCounted)) throw invalid('REPEAT_RULES.gradeCounted', 'Choose best or latest');
  }
}
export async function listGradingSchemes() {
  const schemes = await select('SELECT id, code, name, is_default, version FROM grading_schemes ORDER BY is_default DESC, name');
  for (const scheme of schemes) scheme.bands = await select('SELECT id, letter, min_percent, max_percent, grade_point, is_passing FROM grading_scheme_bands WHERE grading_scheme_id = :id ORDER BY min_percent DESC', { id: scheme.id }, ['minPercent','maxPercent','gradePoint']);
  return schemes;
}
export async function createGradingScheme(input, actor) {
  checkBands(input.bands);
  if (await selectOne('SELECT id FROM grading_schemes WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', `Scheme ${input.code} already exists`, [{ path: 'code', message: 'Code already used' }]);
  const anyDefault = await selectOne('SELECT id FROM grading_schemes WHERE is_default = 1');
  if (!anyDefault) input = { ...input, isDefault: true };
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
  checkBands(bands);
  if (before.isDefault && !changes.isDefault) throw invalid('isDefault', 'One scheme must stay the default. Make another scheme the default instead.');
  const current = await select('SELECT letter, min_percent, max_percent, grade_point, is_passing FROM grading_scheme_bands WHERE grading_scheme_id = :id ORDER BY min_percent DESC', { id }, ['minPercent', 'maxPercent', 'gradePoint']);
  const sorted = [...bands].sort((a, b) => b.minPercent - a.minPercent);
  if (!sameBands(current, sorted)) await assertBandsEditable(id);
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
  const merged = Object.fromEntries((await listPolicies()).map((row) => [row.code, row.value]));
  for (const item of items) merged[item.code] = item.value;
  checkPolicies(merged);
  for (const item of items) {
    const before = await selectOne('SELECT id, code, value, effective_from FROM academic_policies WHERE code = :code', { code: item.code });
    await sequelize.query(`INSERT INTO academic_policies (code, value, effective_from) VALUES (:code, :value, :effectiveFrom)
      ON DUPLICATE KEY UPDATE value = VALUES(value), effective_from = VALUES(effective_from)`, { replacements: { ...item, value: JSON.stringify(item.value), effectiveFrom: item.effectiveFrom }, type: QueryTypes.INSERT });
    await audit({ userId: actor.userId, action: before ? 'update' : 'create', entityType: 'academic_policy', entityId: before?.id ?? item.code, before, after: item, context: actor.context });
  }
  return listPolicies();
}
