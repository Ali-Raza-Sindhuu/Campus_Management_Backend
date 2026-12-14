import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.');
export const TERM_SORTS = { code: 't.code', name: 't.name', type: 't.term_type', starts: 't.starts_on', status: 't.status' };
export const EVENT_SORTS = { date: 'e.starts_on', title: 'e.title', category: 'e.category' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

export async function listAcademicYears() {
  const years = await select('SELECT id, code, starts_on, ends_on, status FROM academic_years ORDER BY starts_on DESC');
  for (const year of years) year.terms = await select(`SELECT t.id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.classes_start_on, t.classes_end_on, t.midterm_start, t.midterm_end, t.final_start, t.final_end, t.result_publish_on, t.status, t.version
    FROM terms t WHERE t.academic_year_id = :id ORDER BY t.starts_on`, { id: year.id });
  return years;
}
export async function createAcademicYear(input, actor) {
  const id = await insertRow('academic_years', { ...input, status: 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'academic_year', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT id, code, starts_on, ends_on, status FROM academic_years WHERE id = :id', { id });
}
export async function listTerms({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(t.code LIKE :search OR t.name LIKE :search OR y.code LIKE :search)');
  if (filters.status) clauses.push('t.status = :status');
  if (filters.type) clauses.push('t.term_type = :type');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT t.id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.classes_start_on, t.classes_end_on, t.midterm_start, t.midterm_end, t.final_start, t.final_end, t.result_publish_on, t.status, t.version,
    y.id AS academic_year_id, y.code AS academic_year_code
    FROM terms t JOIN academic_years y ON y.id = t.academic_year_id ${where(clauses)} ORDER BY ${orderBy}, t.id LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM terms t JOIN academic_years y ON y.id = t.academic_year_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}
export async function createTerm(input, actor) {
  if (input.startsOn > input.endsOn) throw invalid('endsOn', 'Term end must be on or after its start.');
  if (!await selectOne('SELECT id FROM academic_years WHERE id = :id', { id: input.academicYearId })) throw invalid('academicYearId', 'Choose an academic year.');
  const id = await insertRow('terms', { ...input, status: 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'term', entityId: id, after: input, context: actor.context });
  return selectOne(`SELECT t.*, y.code AS academic_year_code FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE t.id = :id`, { id });
}
export async function updateTerm(id, { version, ...changes }, actor) {
  const before = await selectOne('SELECT * FROM terms WHERE id = :id', { id });
  if (!before) throw notFound('Term not found');
  if (before.status !== 'planned') throw new AppError(409, 'INVALID_STATE', 'Term dates can only be edited while the term is planned.');
  if (changes.startsOn && changes.endsOn && changes.startsOn > changes.endsOn) throw invalid('endsOn', 'Term end must be on or after its start.');
  const columns = { name: 'name', termType: 'term_type', startsOn: 'starts_on', endsOn: 'ends_on', classesStartOn: 'classes_start_on', classesEndOn: 'classes_end_on', midtermStart: 'midterm_start', midtermEnd: 'midterm_end', finalStart: 'final_start', finalEnd: 'final_end', resultPublishOn: 'result_publish_on' };
  const keys = Object.keys(changes).filter((key) => key in columns);
  const affected = await sequelize.query(`UPDATE terms SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version AND status = 'planned'`, { replacements: { ...changes, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: 'update', entityType: 'term', entityId: id, before, after: changes, context: actor.context });
  return selectOne(`SELECT t.*, y.code AS academic_year_code FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE t.id = :id`, { id });
}
const NEXT_STATUS = { 'open-registration': ['planned','registration'], 'start-classes': ['registration','in_progress'], 'begin-exams': ['in_progress','exams'], 'publish-results': ['exams','result_pending'], close: ['result_pending','closed'] };
export async function transitionTerm(id, action, actor) {
  const row = await selectOne('SELECT id, status, version FROM terms WHERE id = :id', { id });
  if (!row) throw notFound('Term not found');
  const [from, status] = NEXT_STATUS[action] ?? [];
  if (row.status !== from) throw new AppError(409, 'INVALID_STATE', `Cannot ${action} a term in ${row.status} status.`);
  const affected = await sequelize.query('UPDATE terms SET status = :status, version = version + 1 WHERE id = :id AND version = :version', { replacements: { id, status, version: row.version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: 'update', entityType: 'term', entityId: id, before: { status: from }, after: { status }, context: actor.context });
  return selectOne('SELECT * FROM terms WHERE id = :id', { id });
}
export async function listCalendarEvents({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(e.title LIKE :search OR e.description LIKE :search)');
  if (filters.category) clauses.push('e.category = :category');
  if (filters.term) clauses.push('t.code = :term');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT e.id, e.title, e.category, e.starts_on, e.ends_on, e.description, e.is_public, e.term_id, t.code AS term_code
    FROM calendar_events e LEFT JOIN terms t ON t.id = e.term_id ${where(clauses)} ORDER BY ${orderBy}, e.id LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM calendar_events e LEFT JOIN terms t ON t.id = e.term_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}
export async function createCalendarEvent(input, actor) {
  const id = await insertRow('calendar_events', input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'calendar_event', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT * FROM calendar_events WHERE id = :id', { id });
}
export async function updateCalendarEvent(id, changes, actor) {
  const before = await selectOne('SELECT * FROM calendar_events WHERE id = :id', { id });
  if (!before) throw notFound('Calendar event not found');
  const columns = { title: 'title', category: 'category', startsOn: 'starts_on', endsOn: 'ends_on', description: 'description', isPublic: 'is_public', termId: 'term_id' };
  const keys = Object.keys(changes).filter((key) => key in columns);
  const affected = await sequelize.query(`UPDATE calendar_events SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).join(', ')} WHERE id = :id`, { replacements: { ...changes, id }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw notFound('Calendar event not found');
  await audit({ userId: actor.userId, action: 'update', entityType: 'calendar_event', entityId: id, before, after: changes, context: actor.context });
  return selectOne('SELECT * FROM calendar_events WHERE id = :id', { id });
}
export async function deleteCalendarEvent(id, actor) {
  const before = await selectOne('SELECT id, title, category FROM calendar_events WHERE id = :id', { id });
  if (!before) throw notFound('Calendar event not found');
  await sequelize.query('DELETE FROM calendar_events WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'calendar_event', entityId: id, before, context: actor.context });
}
export async function publishCalendarEvent(id, actor) {
  const before = await selectOne('SELECT id, is_public FROM calendar_events WHERE id = :id', { id });
  if (!before) throw notFound('Calendar event not found');
  await sequelize.query('UPDATE calendar_events SET is_public = 1 WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'publish', entityType: 'calendar_event', entityId: id, before, after: { isPublic: true }, context: actor.context });
}
