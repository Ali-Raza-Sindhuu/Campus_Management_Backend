import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/*
 * A-221 Years & terms, A-222 Academic calendar (docs/13 §5.0, rules T1–T14).
 *
 * The TERM owns its key dates (classes, midterms, finals, results). Calendar entries for those dates are generated
 * from the term (`term_milestone`) and cannot be edited on the calendar — one source of truth. Holidays, events and
 * deadlines are ordinary calendar entries that may be linked to a term.
 * Dates are ISO strings (YYYY-MM-DD), so string comparison orders them.
 */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const conflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.');
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);
export const TERM_SORTS = { code: 't.code', name: 't.name', type: 't.term_type', starts: 't.starts_on', status: 't.status' };
export const EVENT_SORTS = { date: 'e.starts_on', title: 'e.title', category: 'e.category' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

const day = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const daysBetween = (from, to) => Math.round((day(to) - day(from)) / 86_400_000);
const fmt = (iso) => new Date(day(iso)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Minimum teaching weeks (HEC: 16 weeks of teaching excluding examinations; summer terms are short sessions). */
export const MIN_TEACHING_WEEKS = { fall: 16, spring: 16, summer: 6 };
/** Results may be announced up to this many days after the term ends (rule T5). */
const RESULT_GRACE_DAYS = 45;

/* ------------------------------ Academic years (T1, T2) ------------------------------ */

const YEAR_SQL = `SELECT y.id, y.code, y.starts_on, y.ends_on, y.status,
  (SELECT COUNT(*) FROM terms t WHERE t.academic_year_id = y.id) AS term_count,
  (SELECT COUNT(*) FROM terms t WHERE t.academic_year_id = y.id AND t.status <> 'closed') AS open_term_count
  FROM academic_years y`;

async function getYear(id) {
  const year = await selectOne(`${YEAR_SQL} WHERE y.id = :id`, { id }, ['termCount', 'openTermCount']);
  if (!year) throw notFound('Academic year not found');
  return year;
}

/** T1: code "2026-27" names the years it spans; 300–400 days; years never overlap. */
async function assertYear({ code, startsOn, endsOn }, exceptId) {
  if (startsOn >= endsOn) throw invalid('endsOn', 'The year must end after it starts');
  const length = daysBetween(startsOn, endsOn);
  if (length < 300 || length > 400) throw invalid('endsOn', `An academic year runs about twelve months; this one is ${length} days`);
  const match = /^(\d{4})-(\d{2})$/.exec(code);
  if (!match) throw invalid('code', 'Use the form 2026-27');
  if (match[1] !== startsOn.slice(0, 4) || match[2] !== endsOn.slice(2, 4)) throw invalid('code', `The code should be ${startsOn.slice(0, 4)}-${endsOn.slice(2, 4)} for these dates`);
  const twin = await selectOne(`SELECT code FROM academic_years WHERE (code = :code OR (starts_on <= :endsOn AND ends_on >= :startsOn)) ${exceptId ? 'AND id <> :exceptId' : ''} LIMIT 1`, { code, startsOn, endsOn, exceptId });
  if (twin) throw invalid(twin.code === code ? 'code' : 'startsOn', twin.code === code ? `${code} already exists` : `These dates overlap ${twin.code}`);
}

export async function listAcademicYears() {
  const years = await select(`${YEAR_SQL} ORDER BY y.starts_on DESC`, {}, ['termCount', 'openTermCount']);
  const terms = await select(`SELECT t.id, t.academic_year_id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.classes_start_on, t.classes_end_on,
      t.midterm_start, t.midterm_end, t.final_start, t.final_end, t.result_publish_on, t.status, t.version, t.timetable_published,
      (SELECT COUNT(*) FROM batches b WHERE b.intake_term_id = t.id) AS intake_batch_count,
      (SELECT COUNT(*) FROM course_offerings o WHERE o.term_id = t.id) AS offering_count
    FROM terms t ORDER BY t.starts_on`, {}, ['intakeBatchCount', 'offeringCount']);
  return years.map((year) => ({ ...year, terms: terms.filter((term) => term.academicYearId === year.id) }));
}

export async function createAcademicYear(input, actor) {
  await assertYear(input);
  const id = await insertRow('academic_years', { ...input, status: 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'academic_year', entityId: id, after: input, context: actor.context });
  return getYear(id);
}

export async function updateAcademicYear(id, changes, actor) {
  const before = await getYear(id);
  if (before.status === 'closed') throw blocked(`${before.code} is closed.`);
  const next = { code: changes.code ?? before.code, startsOn: changes.startsOn ?? before.startsOn, endsOn: changes.endsOn ?? before.endsOn };
  await assertYear(next, id);
  const outside = await selectOne('SELECT code FROM terms WHERE academic_year_id = :id AND (starts_on < :startsOn OR ends_on > :endsOn) LIMIT 1', { id, ...next });
  if (outside) throw invalid('startsOn', `${outside.code} would fall outside the year. Move the term first.`);
  await sequelize.query('UPDATE academic_years SET code = :code, starts_on = :startsOn, ends_on = :endsOn WHERE id = :id', { replacements: { ...next, id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'update', entityType: 'academic_year', entityId: id, before, after: next, context: actor.context });
  return getYear(id);
}

/** T2: planned → current → closed; one current year; a year closes only when all its terms are closed. */
export async function transitionAcademicYear(id, action, actor) {
  const year = await getYear(id);
  if (action === 'make-current') {
    if (year.status !== 'planned') throw blocked(`${year.code} is ${year.status}; only a planned year can become current.`);
    const current = await selectOne("SELECT code FROM academic_years WHERE status = 'current' AND id <> :id", { id });
    if (current) throw blocked(`${current.code} is still the current year. Close it first.`);
  } else if (action === 'close') {
    if (year.status !== 'current') throw blocked(`${year.code} is ${year.status}; only the current year can be closed.`);
    if (year.openTermCount) throw blocked(`${year.code} still has ${plural(year.openTermCount, 'term')} that are not closed.`);
  } else throw notFound();
  const status = action === 'close' ? 'closed' : 'current';
  await sequelize.query('UPDATE academic_years SET status = :status WHERE id = :id', { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: action === 'close' ? 'close' : 'activate', entityType: 'academic_year', entityId: id, before: { status: year.status }, after: { status }, context: actor.context });
  return getYear(id);
}

export async function deleteAcademicYear(id, actor) {
  const year = await getYear(id);
  if (year.status !== 'planned') throw blocked('Only a planned year can be deleted.');
  if (year.termCount) throw new AppError(409, 'IN_USE', `${year.code} has ${plural(year.termCount, 'term')}. Delete them first.`);
  await sequelize.query('DELETE FROM academic_years WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'academic_year', entityId: id, before: year, context: actor.context });
}

/* ------------------------------ Terms (T3–T10) ------------------------------ */

const DATE_FIELDS = ['startsOn', 'endsOn', 'classesStartOn', 'classesEndOn', 'midtermStart', 'midtermEnd', 'finalStart', 'finalEnd', 'resultPublishOn'];
const COLUMNS = { name: 'name', termType: 'term_type', startsOn: 'starts_on', endsOn: 'ends_on', classesStartOn: 'classes_start_on', classesEndOn: 'classes_end_on',
  midtermStart: 'midterm_start', midtermEnd: 'midterm_end', finalStart: 'final_start', finalEnd: 'final_end', resultPublishOn: 'result_publish_on' };

/** T7: what may still change once a term has moved on. Dates already lived through are history. */
export const EDITABLE_BY_STATUS = {
  planned: Object.keys(COLUMNS),
  registration: ['name', 'classesEndOn', 'midtermStart', 'midtermEnd', 'finalStart', 'finalEnd', 'resultPublishOn', 'endsOn'],
  in_progress: ['name', 'midtermStart', 'midtermEnd', 'finalStart', 'finalEnd', 'resultPublishOn', 'endsOn'],
  exams: ['finalEnd', 'resultPublishOn', 'endsOn'],
  result_pending: ['resultPublishOn'],
  closed: [],
};

const TERM_SQL = `SELECT t.id, t.academic_year_id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, t.classes_start_on, t.classes_end_on,
    t.midterm_start, t.midterm_end, t.final_start, t.final_end, t.result_publish_on, t.status, t.version, t.timetable_published,
    y.code AS academic_year_code, y.starts_on AS year_starts_on, y.ends_on AS year_ends_on, y.status AS year_status
  FROM terms t JOIN academic_years y ON y.id = t.academic_year_id`;

/**
 * Teaching weeks = whole weeks in the classes window (first to last day of classes). The midterm week counts toward
 * it and the final examinations do not — the "18 weeks = 16 lecturing + 2 examination" model of Punjab University
 * semester rules, within HEC's 16–18 week semester.
 */
export function teachingWeeks(term) {
  if (!term.classesStartOn || !term.classesEndOn) return null;
  return Math.floor((daysBetween(term.classesStartOn, term.classesEndOn) + 1) / 7);
}

/** T3–T6: dates sit inside the year, follow the teaching order, and terms of a year never overlap. */
async function assertTermDates(term, exceptId) {
  const fail = invalid;
  if (term.startsOn >= term.endsOn) throw fail('endsOn', 'The term must end after it starts');
  if (term.startsOn < term.yearStartsOn || term.endsOn > term.yearEndsOn) throw fail('startsOn', `The term must sit inside ${term.academicYearCode} (${fmt(term.yearStartsOn)} – ${fmt(term.yearEndsOn)})`);
  const order = [
    ['classesStartOn', 'startsOn', 'Classes cannot begin before the term starts'],
    ['classesEndOn', 'classesStartOn', 'Classes must end after they begin'],
    ['midtermStart', 'classesStartOn', 'Midterms fall inside the teaching weeks'],
    ['midtermEnd', 'midtermStart', 'The midterm window ends after it starts'],
    ['finalStart', 'classesEndOn', 'Final examinations start after the last day of classes'],
    ['finalEnd', 'finalStart', 'The final window ends after it starts'],
    ['resultPublishOn', 'finalEnd', 'Results come after the final examinations'],
  ];
  for (const [field, after, message] of order) {
    if (term[field] && term[after] && term[field] < term[after]) throw fail(field, message);
  }
  if (term.finalStart && term.classesEndOn && term.finalStart === term.classesEndOn) throw fail('finalStart', 'Final examinations start after the last day of classes');
  if (term.midtermEnd && term.classesEndOn && term.midtermEnd > term.classesEndOn) throw fail('midtermEnd', 'Midterms fall inside the teaching weeks');
  for (const field of ['classesEndOn', 'finalEnd']) if (term[field] && term[field] > term.endsOn) throw fail(field, 'This date is after the term ends');
  if (term.resultPublishOn && daysBetween(term.endsOn, term.resultPublishOn) > RESULT_GRACE_DAYS) throw fail('resultPublishOn', `Announce results within ${RESULT_GRACE_DAYS} days of the term end`);
  const clash = await selectOne(`SELECT code, term_type, starts_on, ends_on FROM terms WHERE academic_year_id = :yearId ${exceptId ? 'AND id <> :exceptId' : ''}
    AND (term_type = :termType OR (starts_on <= :endsOn AND ends_on >= :startsOn)) LIMIT 1`, { yearId: term.academicYearId, exceptId, termType: term.termType, startsOn: term.startsOn, endsOn: term.endsOn });
  if (clash) {
    throw clash.termType === term.termType
      ? fail('termType', `${term.academicYearCode} already has a ${term.termType} term (${clash.code})`)
      : fail('startsOn', `These dates overlap ${clash.code} (${fmt(clash.startsOn)} – ${fmt(clash.endsOn)})`);
  }
}

/** The calendar entries a term owns (T8). */
const MILESTONES = [
  { key: 'classes_start', from: 'classesStartOn', category: 'event', title: (t) => `${t.name} classes begin` },
  { key: 'classes_end', from: 'classesEndOn', category: 'deadline', title: (t) => `${t.name} last day of classes` },
  { key: 'midterms', from: 'midtermStart', to: 'midtermEnd', category: 'exam', title: (t) => `${t.name} midterm examinations` },
  { key: 'finals', from: 'finalStart', to: 'finalEnd', category: 'exam', title: (t) => `${t.name} final examinations` },
  { key: 'results', from: 'resultPublishOn', category: 'deadline', title: (t) => `${t.name} results announced` },
];

async function syncMilestones(termId) {
  const term = await selectOne(TERM_SQL + ' WHERE t.id = :termId', { termId });
  for (const milestone of MILESTONES) {
    const startsOn = term[milestone.from];
    const existing = await selectOne('SELECT id FROM calendar_events WHERE term_id = :termId AND term_milestone = :key', { termId, key: milestone.key });
    if (!startsOn) {
      if (existing) await sequelize.query('DELETE FROM calendar_events WHERE id = :id', { replacements: { id: existing.id }, type: QueryTypes.BULKDELETE });
      continue;
    }
    const values = { title: milestone.title(term), category: milestone.category, startsOn, endsOn: milestone.to ? term[milestone.to] : null };
    if (existing) {
      await sequelize.query('UPDATE calendar_events SET title = :title, category = :category, starts_on = :startsOn, ends_on = :endsOn WHERE id = :id', { replacements: { ...values, id: existing.id }, type: QueryTypes.BULKUPDATE });
    } else {
      await insertRow('calendar_events', { ...values, termId, termMilestone: milestone.key, isPublic: true, description: 'Set on the term (Years & terms).' });
    }
  }
}

/**
 * Readiness for the next step (T9). `error` items block the transition; `warning` items are advice.
 * Feeds the term detail checklist (A-221).
 */
async function termReadiness(term) {
  const items = [];
  const add = (key, level, done, label) => items.push({ key, level, done, label });
  const missing = DATE_FIELDS.filter((field) => !term[field]);
  add('dates', 'error', missing.length === 0, missing.length ? `Key dates missing: ${missing.length} of ${DATE_FIELDS.length}` : 'All key dates set');
  const weeks = teachingWeeks(term);
  const minimum = MIN_TEACHING_WEEKS[term.termType];
  add('weeks', 'error', weeks !== null && weeks >= minimum, weeks === null ? `Teaching weeks: set the classes window (minimum ${minimum})` : `${weeks} teaching weeks (minimum ${minimum})`);
  const [offerings, staffed, holidays, other] = await Promise.all([
    selectOne('SELECT COUNT(*) AS total FROM course_offerings WHERE term_id = :id AND status <> \'cancelled\'', { id: term.id }, ['total']),
    selectOne(`SELECT COUNT(*) AS total, SUM(cs.instructor_employee_id IS NULL) AS unstaffed FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id
      WHERE o.term_id = :id`, { id: term.id }, ['total', 'unstaffed']),
    term.finalStart && term.finalEnd ? select(`SELECT title, starts_on FROM calendar_events WHERE category = 'holiday' AND term_milestone IS NULL
      AND starts_on <= :finalEnd AND COALESCE(ends_on, starts_on) >= :finalStart`, { finalStart: term.finalStart, finalEnd: term.finalEnd }) : [],
    selectOne("SELECT code FROM terms WHERE status IN ('in_progress', 'exams') AND id <> :id LIMIT 1", { id: term.id }),
  ]);
  add('offerings', 'warning', offerings.total > 0, offerings.total ? `${plural(offerings.total, 'course offering')} planned` : 'No course offerings yet (Scheduling)');
  add('staffed', 'warning', staffed.total > 0 && !staffed.unstaffed, staffed.total ? `${staffed.total - (staffed.unstaffed ?? 0)} of ${staffed.total} class sections have an instructor` : 'No class sections yet');
  add('holidays', 'warning', holidays.length === 0, holidays.length ? `Holiday during finals: ${holidays.map((row) => `${row.title} (${fmt(row.startsOn)})`).join(', ')}` : 'No holidays fall in the final examinations');
  // Only starting classes needs the other term finished; registration may open while it is still examining.
  add('parallel', term.status === 'registration' ? 'error' : 'warning', !other, other ? `${other.code} is still teaching or examining — classes cannot start until it moves to results` : 'No other term is teaching');
  return items;
}

/** T9: the state machine. `requires` names the readiness items that must be done before the move. */
const TRANSITIONS = {
  'open-registration': { from: 'planned', to: 'registration', requires: ['dates', 'weeks'] },
  'start-classes': { from: 'registration', to: 'in_progress', requires: ['dates', 'weeks', 'parallel'] },
  'begin-exams': { from: 'in_progress', to: 'exams', requires: [] },
  'publish-results': { from: 'exams', to: 'result_pending', requires: [] },
  close: { from: 'result_pending', to: 'closed', requires: [] },
};
const ACTION_FOR = Object.fromEntries(Object.entries(TRANSITIONS).map(([action, rule]) => [rule.from, action]));

export async function getTerm(id) {
  const term = await selectOne(TERM_SQL + ' WHERE t.id = :id', { id });
  if (!term) throw notFound('Term not found');
  const [events, batches] = await Promise.all([
    select('SELECT id, title, category, starts_on, ends_on, is_public, term_milestone FROM calendar_events WHERE term_id = :id ORDER BY starts_on, id', { id }),
    select(`SELECT b.id, b.code, b.name, p.code AS program_code, (SELECT COUNT(*) FROM students s WHERE s.batch_id = b.id) AS student_count
      FROM batches b JOIN programs p ON p.id = b.program_id WHERE b.intake_term_id = :id ORDER BY b.code`, { id }, ['studentCount']),
  ]);
  const readiness = await termReadiness(term);
  const nextAction = ACTION_FOR[term.status] ?? null;
  const blockers = nextAction ? readiness.filter((item) => TRANSITIONS[nextAction].requires.includes(item.key) && !item.done).map((item) => item.label) : [];
  return { ...term, teachingWeeks: teachingWeeks(term), minTeachingWeeks: MIN_TEACHING_WEEKS[term.termType], editable: EDITABLE_BY_STATUS[term.status], readiness, nextAction, blockers, events, intakeBatches: batches };
}

export async function listTerms({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(t.code LIKE :search OR t.name LIKE :search OR y.code LIKE :search)');
  if (filters.status) clauses.push('t.status = :status');
  if (filters.type) clauses.push('t.term_type = :type');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`${TERM_SQL} ${where(clauses)} ORDER BY ${orderBy}, t.id LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM terms t JOIN academic_years y ON y.id = t.academic_year_id ${where(clauses)}`, replacements, ['total']);
  return { rows: rows.map((row) => ({ ...row, teachingWeeks: teachingWeeks(row) })), count: total };
}

export async function createTerm(input, actor) {
  const year = await selectOne('SELECT id, code, starts_on, ends_on, status FROM academic_years WHERE id = :id', { id: input.academicYearId });
  if (!year) throw invalid('academicYearId', 'Choose an academic year.');
  if (year.status === 'closed') throw invalid('academicYearId', `${year.code} is closed.`);
  if (await selectOne('SELECT id FROM terms WHERE code = :code', { code: input.code })) throw new AppError(409, 'DUPLICATE', `Term ${input.code} already exists`, [{ path: 'code', message: 'Code already used' }]);
  await assertTermDates({ ...input, academicYearCode: year.code, yearStartsOn: year.startsOn, yearEndsOn: year.endsOn });
  const id = await insertRow('terms', { ...input, status: 'planned' });
  await syncMilestones(id);
  await audit({ userId: actor.userId, action: 'create', entityType: 'term', entityId: id, after: input, context: actor.context });
  return getTerm(id);
}

export async function updateTerm(id, { version, ...changes }, actor) {
  const before = await getTerm(id);
  const keys = Object.keys(changes).filter((key) => key in COLUMNS && (changes[key] ?? null) !== (before[key] ?? null));
  if (!keys.length) return before;
  const locked = keys.filter((key) => !before.editable.includes(key));
  if (locked.length) throw invalid(locked[0], before.status === 'closed' ? 'A closed term cannot change.' : `This date has passed its stage (term is ${before.status.replace('_', ' ')}).`);
  const next = { ...before, ...Object.fromEntries(keys.map((key) => [key, changes[key] ?? null])) };
  await assertTermDates(next, id);
  const affected = await sequelize.query(`UPDATE terms SET ${keys.map((key) => `\`${COLUMNS[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version`,
    { replacements: { ...Object.fromEntries(keys.map((key) => [key, changes[key] ?? null])), id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await syncMilestones(id);
  await audit({ userId: actor.userId, action: 'update', entityType: 'term', entityId: id, before: Object.fromEntries(keys.map((key) => [key, before[key]])), after: Object.fromEntries(keys.map((key) => [key, changes[key]])), context: actor.context });
  return getTerm(id);
}

export async function transitionTerm(id, action, actor) {
  const term = await getTerm(id);
  const rule = TRANSITIONS[action];
  if (!rule) throw notFound();
  if (term.status !== rule.from) throw blocked(`Cannot ${action.replace('-', ' ')} a term in ${term.status.replace('_', ' ')} status.`);
  if (term.yearStatus === 'closed') throw blocked(`${term.academicYearCode} is closed.`);
  const missing = term.readiness.filter((item) => rule.requires.includes(item.key) && !item.done);
  if (missing.length) throw blocked(`${term.code} is not ready: ${missing.map((item) => item.label).join('; ')}.`);
  const affected = await sequelize.query('UPDATE terms SET status = :status, version = version + 1 WHERE id = :id AND version = :version', { replacements: { id, status: rule.to, version: term.version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw conflict();
  await audit({ userId: actor.userId, action: 'update', entityType: 'term', entityId: id, before: { status: term.status }, after: { status: rule.to }, context: actor.context });
  return getTerm(id);
}

export async function deleteTerm(id, actor) {
  const term = await getTerm(id);
  if (term.status !== 'planned') throw blocked('Only a planned term can be deleted.');
  const usage = await selectOne(`SELECT (SELECT COUNT(*) FROM batches WHERE intake_term_id = :id OR expected_graduation_term_id = :id) AS batches,
      (SELECT COUNT(*) FROM course_offerings WHERE term_id = :id) AS offerings,
      (SELECT COUNT(*) FROM admission_cycles WHERE intake_term_id = :id) AS cycles,
      (SELECT COUNT(*) FROM calendar_events WHERE term_id = :id AND term_milestone IS NULL) AS events`, { id }, ['batches', 'offerings', 'cycles', 'events']);
  const blockers = [['batch', usage.batches], ['course offering', usage.offerings], ['admission cycle', usage.cycles], ['calendar event', usage.events]].filter(([, count]) => count);
  if (blockers.length) throw new AppError(409, 'IN_USE', `${term.code} is used by ${blockers.map(([label, count]) => `${count} ${label}${count === 1 ? '' : 's'}`).join(', ')}.`);
  await sequelize.query('DELETE FROM calendar_events WHERE term_id = :id AND term_milestone IS NOT NULL', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await sequelize.query('DELETE FROM terms WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'term', entityId: id, before: { code: term.code, name: term.name }, context: actor.context });
}

/* ------------------------------ Calendar (T8, T11–T12) ------------------------------ */

export async function listCalendarEvents({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(e.title LIKE :search OR e.description LIKE :search)');
  if (filters.category) clauses.push('e.category = :category');
  if (filters.term) clauses.push('t.code = :term');
  if (filters.from) clauses.push('COALESCE(e.ends_on, e.starts_on) >= :from');
  if (filters.to) clauses.push('e.starts_on <= :to');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT e.id, e.title, e.category, e.starts_on, e.ends_on, e.description, e.is_public, e.term_id, e.term_milestone, t.code AS term_code
    FROM calendar_events e LEFT JOIN terms t ON t.id = e.term_id ${where(clauses)} ORDER BY ${orderBy}, e.id LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM calendar_events e LEFT JOIN terms t ON t.id = e.term_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

/** T11: an event linked to a term overlaps that term (results may come up to the grace period after it). */
async function assertEvent(event) {
  if (event.endsOn && event.endsOn < event.startsOn) throw invalid('endsOn', 'The event ends before it starts');
  if (event.endsOn && daysBetween(event.startsOn, event.endsOn) > 120) throw invalid('endsOn', 'An event spans at most 120 days');
  if (!event.termId) return;
  const term = await selectOne('SELECT code, starts_on, ends_on FROM terms WHERE id = :id', { id: event.termId });
  if (!term) throw invalid('termId', 'Choose an existing term');
  const end = event.endsOn ?? event.startsOn;
  const before = daysBetween(event.startsOn, term.startsOn);
  if (end < term.startsOn && before > 30) throw invalid('termId', `This is long before ${term.code} starts (${fmt(term.startsOn)}). Leave the term empty.`);
  if (event.startsOn > term.endsOn && daysBetween(term.endsOn, event.startsOn) > RESULT_GRACE_DAYS) throw invalid('termId', `This is after ${term.code} ends (${fmt(term.endsOn)}). Leave the term empty.`);
}

async function getEvent(id) {
  const event = await selectOne('SELECT * FROM calendar_events WHERE id = :id', { id });
  if (!event) throw notFound('Calendar event not found');
  return event;
}
const termOwned = (event) => { if (event.termMilestone) throw blocked('This date belongs to the term. Change it under Years & terms.'); };

export async function createCalendarEvent(input, actor) {
  await assertEvent(input);
  const id = await insertRow('calendar_events', input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'calendar_event', entityId: id, after: input, context: actor.context });
  return getEvent(id);
}
export async function updateCalendarEvent(id, changes, actor) {
  const before = await getEvent(id);
  termOwned(before);
  await assertEvent({ ...before, ...changes });
  const columns = { title: 'title', category: 'category', startsOn: 'starts_on', endsOn: 'ends_on', description: 'description', isPublic: 'is_public', termId: 'term_id' };
  const keys = Object.keys(changes).filter((key) => key in columns);
  if (keys.length) await sequelize.query(`UPDATE calendar_events SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).join(', ')} WHERE id = :id`, { replacements: { ...changes, id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'update', entityType: 'calendar_event', entityId: id, before, after: changes, context: actor.context });
  return getEvent(id);
}
export async function deleteCalendarEvent(id, actor) {
  const before = await getEvent(id);
  termOwned(before);
  await sequelize.query('DELETE FROM calendar_events WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'calendar_event', entityId: id, before: { title: before.title, category: before.category }, context: actor.context });
}
export async function publishCalendarEvent(id, actor) {
  const before = await getEvent(id);
  await sequelize.query('UPDATE calendar_events SET is_public = 1 WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'publish', entityType: 'calendar_event', entityId: id, before: { isPublic: before.isPublic }, after: { isPublic: true }, context: actor.context });
}

/** One-off repair used by the T8 migration path: regenerate milestone entries for every term. */
export async function syncAllMilestones() {
  const terms = await select('SELECT id FROM terms');
  for (const term of terms) await syncMilestones(term.id);
  return terms.length;
}

