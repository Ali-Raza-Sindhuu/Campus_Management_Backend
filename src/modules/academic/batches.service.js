import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
export const BATCH_SORTS = { code: 'b.code', name: 'b.name', program: 'p.name', intake: 't.starts_on', status: 'b.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';
export async function listBatches({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(b.code LIKE :search OR b.name LIKE :search OR p.name LIKE :search)');
  if (filters.program) clauses.push('p.code = :program');
  if (filters.status) clauses.push('b.status = :status');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT b.id, b.code, b.name, b.status, b.version, b.expected_graduation_term_id,
    p.code AS program_code, p.name AS program_name, c.code AS curriculum_code, c.name AS curriculum_name,
    c.total_credit_hours, t.code AS intake_term_code, t.name AS intake_term_name,
    (SELECT COUNT(*) FROM batch_sections s WHERE s.batch_id = b.id) AS section_count,
    (SELECT COALESCE(SUM(s.capacity),0) FROM batch_sections s WHERE s.batch_id = b.id) AS section_capacity
    FROM batches b JOIN programs p ON p.id = b.program_id JOIN curricula c ON c.id = b.curriculum_id JOIN terms t ON t.id = b.intake_term_id
    ${where(clauses)} ORDER BY ${orderBy}, b.id LIMIT :limit OFFSET :offset`, replacements, ['totalCreditHours','sectionCount','sectionCapacity']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM batches b JOIN programs p ON p.id = b.program_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}
export async function getBatch(id) {
  const batch = await selectOne(`SELECT b.id, b.code, b.name, b.program_id, b.curriculum_id, b.intake_term_id, b.expected_graduation_term_id, b.status, b.version,
    p.code AS program_code, p.name AS program_name, c.code AS curriculum_code, c.name AS curriculum_name, c.total_credit_hours, c.status AS curriculum_status,
    t.code AS intake_term_code, t.name AS intake_term_name
    FROM batches b JOIN programs p ON p.id = b.program_id JOIN curricula c ON c.id = b.curriculum_id JOIN terms t ON t.id = b.intake_term_id WHERE b.id = :id`, { id }, ['totalCreditHours']);
  if (!batch) throw notFound('Batch not found');
  const [sections, semesterPlan] = await Promise.all([
    select('SELECT id, code, capacity, advisor_employee_id, shift FROM batch_sections WHERE batch_id = :id ORDER BY code', { id }),
    select(`SELECT cc.semester_number, COUNT(*) AS course_count, SUM(co.credit_hours_theory + co.credit_hours_lab) AS credit_hours
      FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id WHERE cc.curriculum_id = :curriculumId GROUP BY cc.semester_number ORDER BY cc.semester_number`, { curriculumId: batch.curriculumId }, ['semesterNumber','courseCount','creditHours']),
  ]);
  return { ...batch, sections, semesterPlan };
}
async function validateBatch(input) {
  const [program, curriculum, term] = await Promise.all([
    selectOne('SELECT id FROM programs WHERE id = :id AND deleted_at IS NULL', { id: input.programId }),
    selectOne('SELECT id, program_id, status FROM curricula WHERE id = :id', { id: input.curriculumId }),
    selectOne('SELECT id FROM terms WHERE id = :id', { id: input.intakeTermId }),
  ]);
  if (!program) throw invalid('programId', 'Choose an existing programme.');
  if (!curriculum || curriculum.programId !== input.programId || !['approved','active'].includes(curriculum.status)) throw invalid('curriculumId', 'Choose an approved curriculum belonging to the selected programme.');
  if (!term) throw invalid('intakeTermId', 'Choose an existing intake term.');
}
export async function createBatch(input, actor) {
  await validateBatch(input);
  if (await selectOne('SELECT id FROM batches WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', 'Batch code is already used', [{ path: 'code', message: 'Code already used' }]);
  const id = await insertRow('batches', { ...input, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'batch', entityId: id, after: input, context: actor.context });
  return getBatch(id);
}
export async function updateBatch(id, { version, ...input }, actor) {
  const before = await getBatch(id);
  await validateBatch(input);
  const affected = await sequelize.query(`UPDATE batches SET name = :name, curriculum_id = :curriculumId, intake_term_id = :intakeTermId,
    expected_graduation_term_id = :expectedGraduationTermId, version = version + 1 WHERE id = :id AND version = :version`, { replacements: { ...input, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this batch. Reload and try again.');
  await audit({ userId: actor.userId, action: 'update', entityType: 'batch', entityId: id, before, after: input, context: actor.context });
  return getBatch(id);
}
export async function createBatchSection(batchId, input, actor) {
  await getBatch(batchId);
  const id = await insertRow('batch_sections', { batchId, ...input });
  await audit({ userId: actor.userId, action: 'create', entityType: 'batch_section', entityId: id, after: { batchId, ...input }, context: actor.context });
  return selectOne('SELECT id, batch_id, code, capacity, advisor_employee_id, shift FROM batch_sections WHERE id = :id', { id });
}
export async function deleteBatch(id, actor) {
  const batch = await getBatch(id);
  if (batch.sections.length) throw new AppError(409, 'IN_USE', 'Remove batch sections before deleting this batch.');
  if (await selectOne('SELECT id FROM course_offerings WHERE offered_for_batch_id = :id LIMIT 1', { id })) throw new AppError(409, 'IN_USE', 'Cancel or remove this batch’s course offerings before deleting it.');
  await sequelize.query('DELETE FROM batches WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'batch', entityId: id, before: batch, context: actor.context });
}
export const batchLookups = async () => select('SELECT id, code, name FROM batches ORDER BY code');
export const curriculumLookup = (programId) => select(`SELECT c.id, c.code, c.name, c.total_credit_hours, c.status, p.code AS program_code
  FROM curricula c JOIN programs p ON p.id = c.program_id WHERE c.status IN ('approved','active') AND (:programId IS NULL OR c.program_id = :programId) ORDER BY c.effective_from_batch_year DESC`, { programId: programId ?? null }, ['totalCreditHours']);
export const termLookup = () => select('SELECT id, code, name, starts_on, status, timetable_published FROM terms ORDER BY starts_on DESC');
