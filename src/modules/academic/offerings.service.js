import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit, inScope } from '../identity/index.js';

/*
 * A-224 Course offerings (docs/13 §5.1, rules S1–S7). An offering is "course X runs in term T for batch B". Offerings
 * are generated from each batch's scheme for the semester that batch is in during the term (S2), optionally with one
 * class section per batch section (S3). Registration (M08) only lists OPEN offerings with ACTIVE class sections.
 */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);
export const OFFERING_SORTS = { course: 'c.code', title: 'c.title', department: 'd.name', batch: 'b.code', status: 'o.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

/** S1: offerings are planned before teaching starts. */
const PLANNING_STAGES = ['planned', 'registration'];

async function getTermRow(termId) {
  const term = await selectOne('SELECT id, code, name, term_type, starts_on, status FROM terms WHERE id = :termId', { termId });
  if (!term) throw invalid('termId', 'Choose an existing term.');
  return term;
}

/**
 * S2: the semester a batch is in during a term = regular (fall/spring) terms from its intake up to that term.
 * A Spring 2027 intake is in semester 1 in SP27 and semester 2 in FA27. Summer terms have no scheme semester.
 */
export async function semesterForTerm(batchId, term) {
  if (term.termType === 'summer') return null;
  const row = await selectOne(`SELECT COUNT(*) AS total FROM terms t JOIN batches b ON b.id = :batchId JOIN terms i ON i.id = b.intake_term_id
    WHERE t.term_type IN ('fall', 'spring') AND t.starts_on >= i.starts_on AND t.starts_on <= :startsOn`, { batchId, startsOn: term.startsOn }, ['total']);
  return row.total || null;
}

export async function listOfferings({ search, filters, orderBy, limit, offset }, scope = null) {
  const clauses = ['o.term_id = :termId', inScope(scope, 'o.department_id')];
  if (search) clauses.push('(c.code LIKE :search OR c.title LIKE :search OR b.code LIKE :search)');
  if (filters.status) clauses.push('o.status = :status');
  if (filters.department) clauses.push('d.code = :department');
  if (filters.batch) clauses.push('b.code = :batch');
  const replacements = { termId: filters.termId, search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT o.id, o.status, o.version, c.id AS course_id, c.code AS course_code, c.title AS course_title,
    (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours, c.course_type,
    d.code AS department_code, d.name AS department_name, b.id AS batch_id, b.code AS batch_code, b.name AS batch_name,
    (SELECT COUNT(*) FROM class_sections cs WHERE cs.course_offering_id = o.id AND cs.status <> 'cancelled') AS section_count,
    (SELECT COUNT(*) FROM class_sections cs WHERE cs.course_offering_id = o.id AND cs.status <> 'cancelled' AND cs.instructor_employee_id IS NULL) AS unstaffed_count,
    (SELECT COUNT(*) FROM class_sections cs WHERE cs.course_offering_id = o.id AND cs.status <> 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM timetable_slots ts WHERE ts.class_section_id = cs.id)) AS unscheduled_count,
    (SELECT COALESCE(SUM(cs.enrolled_count),0) FROM class_sections cs WHERE cs.course_offering_id = o.id AND cs.status <> 'cancelled') AS enrolled_count,
    (SELECT COALESCE(SUM(cs.max_seats),0) FROM class_sections cs WHERE cs.course_offering_id = o.id AND cs.status <> 'cancelled') AS max_seats
    FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id
    LEFT JOIN batches b ON b.id = o.offered_for_batch_id ${where(clauses)} ORDER BY ${orderBy}, o.id LIMIT :limit OFFSET :offset`, replacements,
  ['creditHours', 'sectionCount', 'unstaffedCount', 'unscheduledCount', 'enrolledCount', 'maxSeats']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

async function defaultGradingScheme(transaction) {
  const [row] = await sequelize.query('SELECT id FROM grading_schemes WHERE is_default = 1 LIMIT 1', { type: QueryTypes.SELECT, transaction });
  return row?.id ?? null;
}

/** S3: one class section per batch section (A, B …), seats = the batch section's capacity, default grading scheme. */
async function createSectionsFor(offeringId, batchId, transaction) {
  const sections = batchId ? await sequelize.query('SELECT id, code, capacity FROM batch_sections WHERE batch_id = :batchId ORDER BY code', { replacements: { batchId }, type: QueryTypes.SELECT, transaction }) : [];
  const gradingSchemeId = await defaultGradingScheme(transaction);
  const plan = sections.length ? sections.map((section) => ({ code: section.code, batchSectionId: section.id, maxSeats: section.capacity })) : [{ code: 'A', batchSectionId: null, maxSeats: 40 }];
  for (const item of plan) await insertRow('class_sections', { courseOfferingId: offeringId, ...item, enrolledCount: 0, gradingSchemeId, delivery: 'onsite', status: 'planned' }, transaction);
  return plan.length;
}

export async function createOffering(input, actor) {
  const term = await getTermRow(input.termId);
  if (!PLANNING_STAGES.includes(term.status)) throw blocked(`${term.code} is ${term.status.replace('_', ' ')}; offerings are added before classes start.`);
  const course = await selectOne("SELECT id, code, department_id FROM courses WHERE id = :id AND deleted_at IS NULL AND status = 'active'", { id: input.courseId });
  if (!course) throw invalid('courseId', 'Choose an active course.');
  if (input.offeredForBatchId) {
    const batch = await selectOne('SELECT b.id, b.code, b.curriculum_id FROM batches b WHERE b.id = :id', { id: input.offeredForBatchId });
    if (!batch) throw invalid('offeredForBatchId', 'Choose an existing batch.');
    // S4: a batch-specific offering teaches a course of that batch's scheme; anything else is an open offering (no batch).
    if (!await selectOne('SELECT id FROM curriculum_courses WHERE curriculum_id = :curriculumId AND course_id = :courseId', { curriculumId: batch.curriculumId, courseId: course.id })) {
      throw invalid('courseId', `${course.code} is not in ${batch.code}'s scheme of studies. Offer it without a batch to make it open to all.`);
    }
  }
  // S5: one offering per course per batch per term (the unique key cannot see NULL batches, so check here).
  const twin = await selectOne('SELECT id FROM course_offerings WHERE term_id = :termId AND course_id = :courseId AND offered_for_batch_id <=> :batchId', { termId: term.id, courseId: course.id, batchId: input.offeredForBatchId ?? null });
  if (twin) throw invalid('courseId', `${course.code} is already offered in ${term.code}${input.offeredForBatchId ? ' for this batch' : ' as an open offering'}.`);
  const transaction = await sequelize.transaction();
  let id;
  try {
    id = await insertRow('course_offerings', { termId: term.id, courseId: course.id, departmentId: course.departmentId, offeredForBatchId: input.offeredForBatchId ?? null, status: 'planned' }, transaction);
    if (input.createSections) await createSectionsFor(id, input.offeredForBatchId, transaction);
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  await audit({ userId: actor.userId, action: 'create', entityType: 'course_offering', entityId: id, after: input, context: actor.context });
  return getOffering(id);
}

export async function getOffering(id) {
  const offering = await selectOne(`SELECT o.id, o.term_id, o.course_id, o.offered_for_batch_id, o.status, o.version, c.code AS course_code, c.title AS course_title, t.code AS term_code
    FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id WHERE o.id = :id`, { id });
  if (!offering) throw notFound('Course offering not found');
  return offering;
}

/** S2/S3 preview: per batch, the semester it is in during the term and the scheme courses it needs (elective options flagged). */
export async function previewOfferings({ termId, batchIds, semesterNumber }) {
  const term = await getTermRow(termId);
  const batches = await select('SELECT b.id, b.code, b.name, b.curriculum_id, p.code AS program_code FROM batches b JOIN programs p ON p.id = b.program_id WHERE b.id IN (:ids)', { ids: batchIds });
  if (batches.length !== new Set(batchIds).size) throw invalid('batchIds', 'Choose existing batches.');
  const candidates = [];
  const perBatch = [];
  for (const batch of batches) {
    const semester = semesterNumber ?? await semesterForTerm(batch.id, term);
    perBatch.push({ batchId: batch.id, batchCode: batch.code, semesterNumber: semester });
    if (!semester) continue;
    const rows = await select(`SELECT c.id AS course_id, c.code AS course_code, c.title AS course_title, c.department_id, cc.elective_group_id,
      (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours, c.status AS course_status,
      EXISTS (SELECT 1 FROM course_offerings o WHERE o.term_id = :termId AND o.course_id = c.id AND o.offered_for_batch_id = :batchId) AS already_offered
      FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id WHERE cc.curriculum_id = :curriculumId AND cc.semester_number = :semester AND c.deleted_at IS NULL
      ORDER BY cc.elective_group_id IS NOT NULL, c.code`, { termId, batchId: batch.id, curriculumId: batch.curriculumId, semester }, ['creditHours']);
    for (const row of rows) candidates.push({ ...row, batchId: batch.id, batchCode: batch.code, batchName: batch.name, programCode: batch.programCode, semesterNumber: semester, elective: Boolean(row.electiveGroupId), alreadyOffered: Boolean(row.alreadyOffered) });
  }
  const usable = candidates.filter((item) => !item.alreadyOffered && item.courseStatus === 'active');
  return {
    termId: term.id, termCode: term.code, batches: perBatch,
    candidates: usable,
    skipped: candidates.filter((item) => item.alreadyOffered),
    inactive: candidates.filter((item) => !item.alreadyOffered && item.courseStatus !== 'active'),
  };
}

export async function generateOfferings(input, actor) {
  const term = await getTermRow(input.termId);
  if (!PLANNING_STAGES.includes(term.status)) throw blocked(`${term.code} is ${term.status.replace('_', ' ')}; offerings are generated before classes start.`);
  const preview = await previewOfferings(input);
  const chosen = input.courseIds ? preview.candidates.filter((item) => input.courseIds.includes(`${item.batchId}:${item.courseId}`)) : preview.candidates;
  const transaction = await sequelize.transaction();
  const createdIds = [];
  let sections = 0;
  try {
    for (const item of chosen) {
      const id = await insertRow('course_offerings', { termId: term.id, courseId: item.courseId, departmentId: item.departmentId, offeredForBatchId: item.batchId, status: 'planned' }, transaction);
      createdIds.push(id);
      if (input.createSections) sections += await createSectionsFor(id, item.batchId, transaction);
    }
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  if (createdIds.length) await audit({ userId: actor.userId, action: 'create', entityType: 'course_offering', entityId: createdIds.join(','), after: { termId: term.id, createdIds, sections }, context: actor.context });
  return { created: createdIds.length, sections, skipped: preview.skipped.length, inactive: preview.inactive.length, ids: createdIds };
}

/**
 * S6 lifecycle: planned → open (needs a section; its planned sections become active, so Registration can list them)
 * ⇄ closed; any → cancelled (final; refused once students registered).
 */
export async function setOfferingStatus(id, action, actor) {
  const row = await selectOne(`SELECT o.id, o.status, o.version, c.code AS course_code, t.code AS term_code, t.status AS term_status,
      (SELECT COUNT(*) FROM class_sections s WHERE s.course_offering_id = o.id AND s.status <> 'cancelled') AS sections,
      (SELECT COALESCE(SUM(s.enrolled_count), 0) FROM class_sections s WHERE s.course_offering_id = o.id) AS enrolled
    FROM course_offerings o JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id WHERE o.id = :id`, { id }, ['sections', 'enrolled']);
  if (!row) throw notFound('Course offering not found');
  if (row.status === 'cancelled') throw blocked('Cancelled offerings cannot be changed.');
  if (row.termStatus === 'closed') throw blocked(`${row.termCode} is closed.`);
  const moves = { open: ['planned', 'closed'], close: ['open'], cancel: ['planned', 'open', 'closed'] };
  if (!moves[action]?.includes(row.status)) throw blocked(`Cannot ${action} a ${row.status} offering.`);
  if (action === 'open' && !row.sections) throw blocked(`${row.courseCode} has no class section yet. Add one before opening it.`);
  if (action === 'cancel' && row.enrolled) throw blocked(`${plural(row.enrolled, 'student')} registered in ${row.courseCode}. Drop them first.`);
  const status = { open: 'open', close: 'closed', cancel: 'cancelled' }[action];
  const transaction = await sequelize.transaction();
  try {
    const affected = await sequelize.query('UPDATE course_offerings SET status = :status, version = version + 1 WHERE id = :id AND version = :version', { replacements: { id, status, version: row.version }, type: QueryTypes.BULKUPDATE, transaction });
    if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This offering changed. Reload and try again.');
    if (action === 'open') await sequelize.query("UPDATE class_sections SET status = 'active', version = version + 1 WHERE course_offering_id = :id AND status = 'planned'", { replacements: { id }, type: QueryTypes.BULKUPDATE, transaction });
    if (action === 'cancel') {
      await sequelize.query('DELETE ts FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id WHERE s.course_offering_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE, transaction });
      await sequelize.query("UPDATE class_sections SET status = 'cancelled', version = version + 1 WHERE course_offering_id = :id", { replacements: { id }, type: QueryTypes.BULKUPDATE, transaction });
    }
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  await audit({ userId: actor.userId, action: action === 'cancel' ? 'cancel' : 'update', entityType: 'course_offering', entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
  return getOffering(id);
}

/** S7: delete only a planned offering nobody has touched (no class sections). */
export async function deleteOffering(id, actor) {
  const offering = await getOffering(id);
  if (offering.status !== 'planned') throw blocked('Only a planned offering can be deleted; cancel it instead.');
  if (await selectOne('SELECT id FROM class_sections WHERE course_offering_id = :id LIMIT 1', { id })) throw new AppError(409, 'IN_USE', 'Delete its class sections first, or cancel the offering.');
  await sequelize.query('DELETE FROM course_offerings WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'course_offering', entityId: id, before: { courseCode: offering.courseCode, termCode: offering.termCode }, context: actor.context });
}
