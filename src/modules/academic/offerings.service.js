import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
export const OFFERING_SORTS = { course: 'c.code', title: 'c.title', department: 'd.name', batch: 'b.code', status: 'o.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';
export async function listOfferings({ search, filters, orderBy, limit, offset }) {
  const clauses = ['o.term_id = :termId'];
  if (search) clauses.push('(c.code LIKE :search OR c.title LIKE :search OR b.code LIKE :search)');
  if (filters.status) clauses.push('o.status = :status');
  if (filters.department) clauses.push('d.code = :department');
  const replacements = { termId: filters.termId, search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT o.id, o.status, o.version, c.id AS course_id, c.code AS course_code, c.title AS course_title,
    d.code AS department_code, d.name AS department_name, b.id AS batch_id, b.code AS batch_code, b.name AS batch_name,
    (SELECT COUNT(*) FROM class_sections cs WHERE cs.course_offering_id = o.id) AS section_count,
    (SELECT COALESCE(SUM(cs.enrolled_count),0) FROM class_sections cs WHERE cs.course_offering_id = o.id) AS enrolled_count,
    (SELECT COALESCE(SUM(cs.max_seats),0) FROM class_sections cs WHERE cs.course_offering_id = o.id) AS max_seats
    FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id
    LEFT JOIN batches b ON b.id = o.offered_for_batch_id ${where(clauses)} ORDER BY ${orderBy}, o.id LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}
export async function createOffering(input, actor) {
  const [term, course, batch] = await Promise.all([
    selectOne('SELECT id FROM terms WHERE id = :id', { id: input.termId }),
    selectOne('SELECT id, department_id FROM courses WHERE id = :id AND deleted_at IS NULL AND status = \'active\'', { id: input.courseId }),
    input.offeredForBatchId ? selectOne('SELECT id FROM batches WHERE id = :id', { id: input.offeredForBatchId }) : null,
  ]);
  if (!term) throw invalid('termId', 'Choose an existing term.');
  if (!course) throw invalid('courseId', 'Choose an active course.');
  if (input.offeredForBatchId && !batch) throw invalid('offeredForBatchId', 'Choose an existing batch.');
  const id = await insertRow('course_offerings', { termId: input.termId, courseId: input.courseId, departmentId: course.departmentId, offeredForBatchId: input.offeredForBatchId ?? null, status: 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'course_offering', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT id, term_id, course_id, offered_for_batch_id, status, version FROM course_offerings WHERE id = :id', { id });
}
export async function previewOfferings({ termId, batchIds, semesterNumber }) {
  if (!await selectOne('SELECT id FROM terms WHERE id = :id', { id: termId })) throw invalid('termId', 'Choose an existing term.');
  const batches = await select(`SELECT b.id, b.code, b.name, b.curriculum_id, p.code AS program_code FROM batches b JOIN programs p ON p.id = b.program_id WHERE b.id IN (:ids)`, { ids: batchIds });
  if (batches.length !== new Set(batchIds).size) throw invalid('batchIds', 'Choose existing batches.');
  const candidates = await select(`SELECT b.id AS batch_id, b.code AS batch_code, b.name AS batch_name, p.code AS program_code,
    c.id AS course_id, c.code AS course_code, c.title AS course_title, c.department_id,
    (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours,
    EXISTS (SELECT 1 FROM course_offerings o WHERE o.term_id = :termId AND o.course_id = c.id AND o.offered_for_batch_id = b.id) AS already_offered
    FROM batches b JOIN programs p ON p.id = b.program_id JOIN curriculum_courses cc ON cc.curriculum_id = b.curriculum_id
    JOIN courses c ON c.id = cc.course_id WHERE b.id IN (:ids) AND cc.semester_number = :semesterNumber AND c.status = 'active' AND c.deleted_at IS NULL
    ORDER BY b.code, c.code`, { termId, ids: batchIds, semesterNumber }, ['creditHours']);
  return { termId, semesterNumber, candidates: candidates.filter((item) => !item.alreadyOffered), skipped: candidates.filter((item) => item.alreadyOffered) };
}
export async function generateOfferings(input, actor) {
  const preview = await previewOfferings(input);
  const transaction = await sequelize.transaction();
  const createdIds = [];
  try {
    for (const item of preview.candidates) createdIds.push(await insertRow('course_offerings', { termId: input.termId, courseId: item.courseId, departmentId: item.departmentId, offeredForBatchId: item.batchId, status: 'planned' }, transaction));
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  if (createdIds.length) await audit({ userId: actor.userId, action: 'create', entityType: 'course_offering', entityId: createdIds.join(','), after: { termId: input.termId, createdIds }, context: actor.context });
  return { created: createdIds.length, skipped: preview.skipped.length, ids: createdIds };
}
export async function setOfferingStatus(id, action, actor) {
  const row = await selectOne('SELECT id, status, version FROM course_offerings WHERE id = :id', { id });
  if (!row) throw notFound('Course offering not found');
  const status = action === 'cancel' ? 'cancelled' : action === 'open' ? 'open' : 'closed';
  if (row.status === 'cancelled') throw new AppError(409, 'INVALID_STATE', 'Cancelled offerings cannot be changed.');
  const affected = await sequelize.query('UPDATE course_offerings SET status = :status, version = version + 1 WHERE id = :id AND version = :version', { replacements: { id, status, version: row.version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This offering changed. Reload and try again.');
  await audit({ userId: actor.userId, action: action === 'cancel' ? 'cancel' : 'update', entityType: 'course_offering', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
}
