import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit, inScope } from '../identity/index.js';

/*
 * A-223 Batches (docs/13 §5.0, rules B1–B9). A batch is one intake of one programme in one term, studying under one
 * approved scheme (curriculum) whose first-intake year is not later than the intake. Sections split the batch for
 * teaching (A, B … / morning, evening).
 */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);
const inUse = (message) => new AppError(409, 'IN_USE', message);
export const BATCH_SORTS = { code: 'b.code', name: 'b.name', program: 'p.name', intake: 't.starts_on', status: 'b.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';
const TERM_LABEL = { fall: 'Fall', spring: 'Spring', summer: 'Summer' };

/**
 * B6: the term a batch should finish in, counting regular (fall/spring) semesters from the intake. A Fall 2026 intake of
 * an 8-semester programme finishes in Spring 2030.
 */
export function expectedGraduation(intakeType, intakeYear, semesters) {
  if (!['fall', 'spring'].includes(intakeType) || !semesters) return null;
  let type = intakeType;
  let year = intakeYear;
  for (let index = 1; index < semesters; index++) {
    if (type === 'fall') { type = 'spring'; year += 1; } else type = 'fall';
  }
  return `${TERM_LABEL[type]} ${year}`;
}

/** B7: which semester the batch is in now = regular terms from the intake up to the term that is teaching (or the latest started). */
async function currentSemester(batch) {
  const row = await selectOne(`SELECT COUNT(*) AS total FROM terms t WHERE t.term_type IN ('fall', 'spring')
    AND t.starts_on >= :intakeStartsOn AND t.status IN ('registration', 'in_progress', 'exams', 'result_pending', 'closed')`, { intakeStartsOn: batch.intakeStartsOn }, ['total']);
  return Math.min(row.total, batch.totalSemesters);
}

const BATCH_SQL = `SELECT b.id, b.code, b.name, b.program_id, b.curriculum_id, b.intake_term_id, b.expected_graduation_term_id, b.status, b.version,
    p.code AS program_code, p.name AS program_name, p.total_semesters, c.code AS curriculum_code, c.name AS curriculum_name, c.total_credit_hours,
    c.status AS curriculum_status, c.effective_from_batch_year,
    t.code AS intake_term_code, t.name AS intake_term_name, t.term_type AS intake_term_type, t.starts_on AS intake_starts_on, t.status AS intake_term_status,
    g.code AS graduation_term_code,
    (SELECT COUNT(*) FROM batch_sections s WHERE s.batch_id = b.id) AS section_count,
    (SELECT COALESCE(SUM(s.capacity), 0) FROM batch_sections s WHERE s.batch_id = b.id) AS section_capacity,
    (SELECT COUNT(*) FROM students st WHERE st.batch_id = b.id) AS student_count
  FROM batches b JOIN programs p ON p.id = b.program_id JOIN curricula c ON c.id = b.curriculum_id JOIN terms t ON t.id = b.intake_term_id
  LEFT JOIN terms g ON g.id = b.expected_graduation_term_id`;
const NUMBERS = ['totalCreditHours', 'totalSemesters', 'sectionCount', 'sectionCapacity', 'studentCount', 'effectiveFromBatchYear'];
const decorate = async (batch) => ({
  ...batch,
  expectedGraduationLabel: expectedGraduation(batch.intakeTermType, Number(batch.intakeStartsOn.slice(0, 4)), batch.totalSemesters),
  currentSemester: await currentSemester(batch),
});

export async function listBatches({ search, filters, orderBy, limit, offset }, scope = null) {
  const clauses = scope ? [inScope(scope, 'p.department_id')] : [];
  if (search) clauses.push('(b.code LIKE :search OR b.name LIKE :search OR p.name LIKE :search)');
  if (filters.program) clauses.push('p.code = :program');
  if (filters.status) clauses.push('b.status = :status');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`${BATCH_SQL} ${where(clauses)} ORDER BY ${orderBy}, b.id LIMIT :limit OFFSET :offset`, replacements, NUMBERS);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM batches b JOIN programs p ON p.id = b.program_id ${where(clauses)}`, replacements, ['total']);
  return { rows: await Promise.all(rows.map(decorate)), count: total };
}

export async function getBatch(id) {
  const batch = await selectOne(`${BATCH_SQL} WHERE b.id = :id`, { id }, NUMBERS);
  if (!batch) throw notFound('Batch not found');
  const [sections, semesterPlan] = await Promise.all([
    select(`SELECT s.id, s.code, s.capacity, s.advisor_employee_id, s.shift, (SELECT COUNT(*) FROM students st WHERE st.batch_section_id = s.id) AS student_count
      FROM batch_sections s WHERE s.batch_id = :id ORDER BY s.code`, { id }, ['studentCount']),
    select(`SELECT cc.semester_number, COUNT(*) AS course_count, SUM(CASE WHEN cc.elective_group_id IS NULL THEN co.credit_hours_theory + co.credit_hours_lab ELSE 0 END) AS credit_hours
      FROM curriculum_courses cc JOIN courses co ON co.id = cc.course_id WHERE cc.curriculum_id = :curriculumId GROUP BY cc.semester_number ORDER BY cc.semester_number`,
    { curriculumId: batch.curriculumId }, ['semesterNumber', 'courseCount', 'creditHours']),
  ]);
  return { ...(await decorate(batch)), sections, semesterPlan };
}

/** B1–B5 for a new batch or a changed one. */
async function validateBatch(input, before = null) {
  const [program, curriculum, term] = await Promise.all([
    selectOne('SELECT id, code, status FROM programs WHERE id = :id AND deleted_at IS NULL', { id: input.programId }),
    selectOne('SELECT id, code, program_id, status, effective_from_batch_year FROM curricula WHERE id = :id', { id: input.curriculumId }, ['effectiveFromBatchYear']),
    selectOne('SELECT id, code, term_type, starts_on, status FROM terms WHERE id = :id', { id: input.intakeTermId }),
  ]);
  if (!program) throw invalid('programId', 'Choose an existing programme.');
  if (!before && program.status !== 'active') throw invalid('programId', `${program.code} is ${program.status}; only active programmes take a new intake.`);
  if (!term) throw invalid('intakeTermId', 'Choose an existing intake term.');
  if (term.termType === 'summer') throw invalid('intakeTermId', 'Intakes start in a fall or spring term.');
  if ((!before || before.intakeTermId !== term.id) && term.status === 'closed') throw invalid('intakeTermId', `${term.code} is closed.`);
  if (!curriculum || curriculum.programId !== input.programId || !['approved', 'active'].includes(curriculum.status)) throw invalid('curriculumId', 'Choose an approved scheme belonging to the selected programme.');
  const intakeYear = Number(term.startsOn.slice(0, 4));
  if (curriculum.effectiveFromBatchYear > intakeYear) throw invalid('curriculumId', `${curriculum.code} starts with ${curriculum.effectiveFromBatchYear} intakes; this intake is ${intakeYear}.`);
  const twin = await selectOne('SELECT code FROM batches WHERE program_id = :programId AND intake_term_id = :termId' + (before ? ' AND id <> :id' : ''), { programId: input.programId, termId: term.id, id: before?.id });
  if (twin) throw invalid('intakeTermId', `${program.code} already has the ${term.code} batch ${twin.code}. Use sections for morning/evening groups.`);
  if (input.expectedGraduationTermId) {
    const graduation = await selectOne('SELECT code, starts_on FROM terms WHERE id = :id', { id: input.expectedGraduationTermId });
    if (!graduation || graduation.startsOn <= term.startsOn) throw invalid('expectedGraduationTermId', 'Graduation comes after the intake term.');
  }
}

export async function createBatch(input, actor) {
  await validateBatch(input);
  if (await selectOne('SELECT id FROM batches WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', 'Batch code is already used', [{ path: 'code', message: 'Code already used' }]);
  const id = await insertRow('batches', { ...input, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'batch', entityId: id, after: input, context: actor.context });
  return getBatch(id);
}

/** B8: once students joined or teaching began, the scheme and intake are history — only the name and graduation term change. */
export async function updateBatch(id, { version, ...input }, actor) {
  const before = await getBatch(id);
  const next = {
    name: input.name ?? before.name, programId: before.programId,
    curriculumId: input.curriculumId ?? before.curriculumId, intakeTermId: input.intakeTermId ?? before.intakeTermId,
    expectedGraduationTermId: input.expectedGraduationTermId === undefined ? before.expectedGraduationTermId : input.expectedGraduationTermId,
  };
  if (input.programId !== undefined && input.programId !== before.programId) throw invalid('programId', 'A batch cannot move to another programme.');
  const started = before.studentCount > 0 || !['planned', 'registration'].includes(before.intakeTermStatus);
  if (started && next.curriculumId !== before.curriculumId) throw invalid('curriculumId', `${before.code} has ${before.studentCount ? 'students' : 'started teaching'}; its scheme is fixed. Move students through a transfer instead.`);
  if (started && next.intakeTermId !== before.intakeTermId) throw invalid('intakeTermId', `${before.code} has ${before.studentCount ? 'students' : 'started teaching'}; its intake term is fixed.`);
  await validateBatch(next, before);
  const affected = await sequelize.query(`UPDATE batches SET name = :name, curriculum_id = :curriculumId, intake_term_id = :intakeTermId,
    expected_graduation_term_id = :expectedGraduationTermId, version = version + 1 WHERE id = :id AND version = :version`, { replacements: { ...next, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this batch. Reload and try again.');
  await audit({ userId: actor.userId, action: 'update', entityType: 'batch', entityId: id, before: { name: before.name, curriculumId: before.curriculumId, intakeTermId: before.intakeTermId }, after: next, context: actor.context });
  return getBatch(id);
}

/* ------------------------------ Sections (B9) ------------------------------ */

async function getSection(batchId, sectionId) {
  const section = await selectOne(`SELECT s.id, s.batch_id, s.code, s.capacity, s.advisor_employee_id, s.shift,
    (SELECT COUNT(*) FROM students st WHERE st.batch_section_id = s.id) AS student_count FROM batch_sections s WHERE s.id = :sectionId AND s.batch_id = :batchId`, { batchId, sectionId }, ['studentCount']);
  if (!section) throw notFound('Section not found');
  return section;
}

export async function createBatchSection(batchId, input, actor) {
  await getBatch(batchId);
  if (await selectOne('SELECT id FROM batch_sections WHERE batch_id = :batchId AND code = :code', { batchId, code: input.code })) throw invalid('code', `Section ${input.code} already exists in this batch.`);
  const id = await insertRow('batch_sections', { batchId, ...input });
  await audit({ userId: actor.userId, action: 'create', entityType: 'batch_section', entityId: id, after: { batchId, ...input }, context: actor.context });
  return getSection(batchId, id);
}

export async function updateBatchSection(batchId, sectionId, input, actor) {
  const before = await getSection(batchId, sectionId);
  const next = { code: input.code ?? before.code, capacity: input.capacity ?? before.capacity, shift: input.shift === undefined ? before.shift : input.shift };
  if (next.code !== before.code && await selectOne('SELECT id FROM batch_sections WHERE batch_id = :batchId AND code = :code AND id <> :sectionId', { batchId, sectionId, code: next.code })) throw invalid('code', `Section ${next.code} already exists in this batch.`);
  if (next.capacity < before.studentCount) throw invalid('capacity', `${before.studentCount} students are already in section ${before.code}.`);
  await sequelize.query('UPDATE batch_sections SET code = :code, capacity = :capacity, shift = :shift WHERE id = :sectionId', { replacements: { ...next, sectionId }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'update', entityType: 'batch_section', entityId: sectionId, before, after: next, context: actor.context });
  return getSection(batchId, sectionId);
}

export async function deleteBatchSection(batchId, sectionId, actor) {
  const section = await getSection(batchId, sectionId);
  if (section.studentCount) throw inUse(`Section ${section.code} has ${plural(section.studentCount, 'student')}. Move them first.`);
  if (await selectOne('SELECT id FROM class_sections WHERE batch_section_id = :sectionId LIMIT 1', { sectionId })) throw inUse(`Section ${section.code} is used by class sections in Scheduling.`);
  await sequelize.query('DELETE FROM batch_sections WHERE id = :sectionId', { replacements: { sectionId }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'batch_section', entityId: sectionId, before: section, context: actor.context });
}

export async function deleteBatch(id, actor) {
  const batch = await getBatch(id);
  if (batch.studentCount) throw inUse(`${batch.code} has ${plural(batch.studentCount, 'student')}.`);
  if (batch.sections.length) throw inUse('Remove batch sections before deleting this batch.');
  if (await selectOne('SELECT id FROM course_offerings WHERE offered_for_batch_id = :id LIMIT 1', { id })) throw inUse('Cancel or remove this batch’s course offerings before deleting it.');
  await sequelize.query('DELETE FROM batches WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'batch', entityId: id, before: { code: batch.code, name: batch.name }, context: actor.context });
}

export const batchLookups = async (scope = null) => select(`SELECT b.id, b.code, b.name FROM batches b JOIN programs p ON p.id = b.program_id WHERE ${inScope(scope, 'p.department_id')} ORDER BY b.code`);
/** Schemes a batch may use, newest first; `intakeYear` keeps only schemes that already apply to that intake (B4). */
export const curriculumLookup = (programId, intakeYear) => select(`SELECT c.id, c.code, c.name, c.total_credit_hours, c.status, c.effective_from_batch_year, p.code AS program_code
  FROM curricula c JOIN programs p ON p.id = c.program_id WHERE c.status IN ('approved','active') AND (:programId IS NULL OR c.program_id = :programId)
  AND (:intakeYear IS NULL OR c.effective_from_batch_year <= :intakeYear) ORDER BY c.effective_from_batch_year DESC, c.status = 'active' DESC`,
{ programId: programId ?? null, intakeYear: intakeYear ?? null }, ['totalCreditHours', 'effectiveFromBatchYear']);
export const termLookup = () => select('SELECT id, code, name, term_type, starts_on, status, timetable_published FROM terms ORDER BY starts_on DESC');
