import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit, inScope } from '../identity/index.js';
import { teachingLoad } from '../hr/people.service.js';
import { OPEN_TERM, stageOf } from './stages.js';

/*
 * A-225 Class sections, A-226 Timetable, A-227 Faculty workload (docs/13 §5.1, rules S8–S20).
 * A class section is one taught group of an offering. Its timetable slots sit on the bell schedule (teaching periods),
 * in a teaching room big enough for it, never clashing with the room, the instructor, the batch section or itself.
 */

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const blocked = (message) => new AppError(409, 'INVALID_STATE', message);
const conflict = (message, details = []) => new AppError(409, 'SCHEDULE_CONFLICT', message, details);
export const SECTION_SORTS = { course: 'c.code', section: 's.code', department: 'd.name', seats: 's.max_seats', status: 's.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

/** S14: rooms a class can be taught in; labs need a lab. */
export const TEACHING_ROOMS = ['classroom', 'lecture_hall', 'seminar_room', 'lab', 'computer_lab'];
const LAB_ROOMS = ['lab', 'computer_lab'];
/**
 * S17: weekly contact time — HEC: one theory credit hour = 50 minutes of teaching a week; one lab credit = three such
 * contact hours (150 minutes). A 3(3-0) course therefore needs 150 minutes (two 80-minute periods); 4(3-1) needs 300.
 */
export const THEORY_MINUTES = 50;
export const LAB_MINUTES = 150;
const contactMinutes = (theory, lab) => theory * THEORY_MINUTES + lab * LAB_MINUTES;
/** S19: default teaching load until HR designations carry one (credit hours a term). */
export const DEFAULT_TEACHING_LOAD = 12;

const minutes = (time) => { const [h, m] = String(time).split(':').map(Number); return h * 60 + m; };
const hhmm = (time) => String(time).slice(0, 5);

/* ------------------------------ Class sections (S8–S13) ------------------------------ */

const SECTION_SQL = `SELECT s.id, s.code, s.batch_section_id, s.max_seats, s.enrolled_count, s.instructor_employee_id, s.co_instructor_employee_id, s.delivery, s.status, s.version,
    s.grading_scheme_id, o.id AS offering_id, o.term_id, o.status AS offering_status, t.code AS term_code, t.status AS term_status,
    c.code AS course_code, c.title AS course_title, c.credit_hours_theory, c.credit_hours_lab, (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours,
    d.code AS department_code, d.name AS department_name, b.code AS batch_code, bs.code AS batch_section_code, ob.code AS offered_for_batch_code,
    g.code AS grading_scheme_code, e.full_name AS instructor_name, ce.full_name AS co_instructor_name,
    (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.class_section_id = s.id) AS slot_count,
    (SELECT COALESCE(SUM(TIME_TO_SEC(TIMEDIFF(ts.end_time, ts.start_time))) / 60, 0) FROM timetable_slots ts WHERE ts.class_section_id = s.id) AS scheduled_minutes,
    (SELECT MIN(r.capacity) FROM timetable_slots ts JOIN rooms r ON r.id = ts.room_id WHERE ts.class_section_id = s.id) AS smallest_room,
    (SELECT GROUP_CONCAT(CONCAT(ELT(ts.day_of_week, 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'), ' ', TIME_FORMAT(ts.start_time,'%H:%i'), '–', TIME_FORMAT(ts.end_time,'%H:%i'), ' · ', r.code)
      ORDER BY ts.day_of_week, ts.start_time SEPARATOR ', ') FROM timetable_slots ts JOIN rooms r ON r.id = ts.room_id WHERE ts.class_section_id = s.id) AS schedule
  FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN terms t ON t.id = o.term_id JOIN courses c ON c.id = o.course_id
  JOIN departments d ON d.id = o.department_id LEFT JOIN batches ob ON ob.id = o.offered_for_batch_id
  LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id LEFT JOIN batches b ON b.id = bs.batch_id LEFT JOIN grading_schemes g ON g.id = s.grading_scheme_id
  LEFT JOIN employees e ON e.id = s.instructor_employee_id LEFT JOIN employees ce ON ce.id = s.co_instructor_employee_id`;
const SECTION_NUMBERS = ['maxSeats', 'enrolledCount', 'creditHours', 'creditHoursTheory', 'creditHoursLab', 'slotCount', 'scheduledMinutes', 'smallestRoom'];
const withHours = (row) => {
  const requiredMinutes = contactMinutes(row.creditHoursTheory, row.creditHoursLab);
  return { ...row, requiredMinutes, requiredContactHours: Math.round(requiredMinutes / 6) / 10, scheduledHours: Math.round(row.scheduledMinutes / 6) / 10, underScheduled: row.scheduledMinutes < requiredMinutes };
};

export async function listClassSections({ search, filters, orderBy, limit, offset }, scope = null) {
  const clauses = scope ? [inScope(scope, 'o.department_id')] : [];
  if (filters.termId) clauses.push('o.term_id = :termId');
  if (filters.department) clauses.push('d.code = :department');
  if (filters.instructorId) clauses.push('(s.instructor_employee_id = :instructorId OR s.co_instructor_employee_id = :instructorId)');
  if (filters.unassignedOnly) clauses.push('s.instructor_employee_id IS NULL');
  if (filters.unscheduledOnly) clauses.push('NOT EXISTS (SELECT 1 FROM timetable_slots ts WHERE ts.class_section_id = s.id)');
  if (filters.status) clauses.push('s.status = :status');
  if (search) clauses.push('(c.code LIKE :search OR c.title LIKE :search OR s.code LIKE :search OR b.code LIKE :search OR ob.code LIKE :search)');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`${SECTION_SQL} ${where(clauses)} ORDER BY ${orderBy}, s.id LIMIT :limit OFFSET :offset`, replacements, SECTION_NUMBERS);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    JOIN departments d ON d.id = o.department_id LEFT JOIN batches ob ON ob.id = o.offered_for_batch_id LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id
    LEFT JOIN batches b ON b.id = bs.batch_id ${where(clauses)}`, replacements, ['total']);
  return { rows: rows.map(withHours), count: total };
}

export async function getClassSection(id) {
  const row = await selectOne(`${SECTION_SQL} WHERE s.id = :id`, { id }, SECTION_NUMBERS);
  if (!row) throw notFound('Class section not found');
  return withHours(row);
}

/** S11: an instructor is an active faculty member (HR). Until HR records exist the field stays empty. */
/** HR14 (docs/13 §11.0): an instructor's credit hours in the term stay within their designation's teaching load. */
async function assertLoad(employeeId, offeringId, excludeSectionId, path) {
  if (!employeeId) return;
  const course = await selectOne(`SELECT o.term_id, c.credit_hours_theory + c.credit_hours_lab AS credit_hours FROM course_offerings o
    JOIN courses c ON c.id = o.course_id WHERE o.id = :offeringId`, { offeringId });
  const load = await teachingLoad(employeeId, course.termId, excludeSectionId);
  if (load.maxCreditHours === null) return;
  const adding = Number(course.creditHours);
  if (load.creditHours + adding > load.maxCreditHours) {
    throw new AppError(409, 'TEACHING_LOAD_EXCEEDED', `This teacher already teaches ${load.creditHours} credit hours this term; adding ${adding} would pass the ${load.maxCreditHours}-hour limit for their designation.`, [{ path: path, message: 'Teaching load limit reached.' }]);
  }
}

async function assertInstructor(employeeId, path) {
  if (!employeeId) return;
  const employee = await selectOne("SELECT id FROM employees WHERE id = :employeeId AND is_faculty = 1 AND status = 'active'", { employeeId });
  if (!employee) throw invalid(path, 'Choose an active faculty member.');
}

export async function createClassSection(input, actor) {
  const offering = await selectOne(`SELECT o.id, o.status, o.offered_for_batch_id, t.code AS term_code, t.status AS term_status
    FROM course_offerings o JOIN terms t ON t.id = o.term_id WHERE o.id = :id`, { id: input.courseOfferingId });
  if (!offering) throw invalid('courseOfferingId', 'Choose an existing course offering.');
  if (offering.status === 'cancelled') throw invalid('courseOfferingId', 'This offering is cancelled.');
  if (!OPEN_TERM.includes(offering.termStatus)) throw blocked(`${stageOf(offering.termCode, offering.termStatus)}. Sections can no longer be added.`);
  if (await selectOne('SELECT id FROM class_sections WHERE course_offering_id = :offeringId AND code = :code', { offeringId: offering.id, code: input.code })) throw invalid('code', `Section ${input.code} already exists for this offering.`);
  if (input.batchSectionId) {
    const batchSection = await selectOne('SELECT id, capacity FROM batch_sections WHERE id = :id AND batch_id = :batchId', { id: input.batchSectionId, batchId: offering.offeredForBatchId });
    if (!batchSection) throw invalid('batchSectionId', 'Choose a section of the offering\'s batch.');
    if (await selectOne("SELECT id FROM class_sections WHERE course_offering_id = :offeringId AND batch_section_id = :batchSectionId AND status <> 'cancelled'", { offeringId: offering.id, batchSectionId: input.batchSectionId })) {
      throw invalid('batchSectionId', 'This batch section already has a class section for this course.');
    }
  }
  await assertInstructor(input.instructorEmployeeId, 'instructorEmployeeId');
  await assertInstructor(input.coInstructorEmployeeId, 'coInstructorEmployeeId');
  await assertLoad(input.instructorEmployeeId, offering.id, null, 'instructorEmployeeId');
  await assertLoad(input.coInstructorEmployeeId, offering.id, null, 'coInstructorEmployeeId');
  if (input.instructorEmployeeId && input.instructorEmployeeId === input.coInstructorEmployeeId) throw invalid('coInstructorEmployeeId', 'The second teacher must be someone else.');
  const gradingSchemeId = input.gradingSchemeId ?? (await selectOne('SELECT id FROM grading_schemes WHERE is_default = 1'))?.id ?? null;
  // A section added to an offering that is already open is live at once; otherwise it waits for the offering to open.
  const id = await insertRow('class_sections', { ...input, gradingSchemeId, enrolledCount: 0, status: offering.status === 'open' ? 'active' : 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'class_section', entityId: id, after: input, context: actor.context });
  return getClassSection(id);
}

export async function updateClassSection(id, { version, ...changes }, actor) {
  const before = await getClassSection(id);
  if (before.status === 'cancelled') throw blocked('A cancelled section cannot change.');
  if (!OPEN_TERM.includes(before.termStatus) && Object.keys(changes).some((key) => key !== 'gradingSchemeId')) throw blocked(`${stageOf(before.termCode, before.termStatus)}. Its sections can no longer change.`);
  const columns = { code: 'code', maxSeats: 'max_seats', instructorEmployeeId: 'instructor_employee_id', coInstructorEmployeeId: 'co_instructor_employee_id', gradingSchemeId: 'grading_scheme_id', delivery: 'delivery' };
  const keys = Object.keys(changes).filter((key) => key in columns);
  if (!keys.length) return before;
  if (changes.code && changes.code !== before.code && await selectOne('SELECT id FROM class_sections WHERE course_offering_id = :offeringId AND code = :code AND id <> :id', { offeringId: before.offeringId, code: changes.code, id })) throw invalid('code', `Section ${changes.code} already exists for this offering.`);
  if (changes.maxSeats !== undefined) {
    if (changes.maxSeats < before.enrolledCount) throw invalid('maxSeats', `${before.enrolledCount} registered; seats cannot go below that.`);
    if (before.smallestRoom && changes.maxSeats > before.smallestRoom && (changes.delivery ?? before.delivery) !== 'online') throw invalid('maxSeats', `Its smallest scheduled room seats ${before.smallestRoom}.`);
  }
  await assertInstructor(changes.instructorEmployeeId, 'instructorEmployeeId');
  await assertInstructor(changes.coInstructorEmployeeId, 'coInstructorEmployeeId');
  if (changes.instructorEmployeeId && changes.instructorEmployeeId !== before.instructorEmployeeId) await assertLoad(changes.instructorEmployeeId, before.offeringId, id, 'instructorEmployeeId');
  if (changes.coInstructorEmployeeId && changes.coInstructorEmployeeId !== before.coInstructorEmployeeId) await assertLoad(changes.coInstructorEmployeeId, before.offeringId, id, 'coInstructorEmployeeId');
  const instructor = changes.instructorEmployeeId === undefined ? before.instructorEmployeeId : changes.instructorEmployeeId;
  const coInstructor = changes.coInstructorEmployeeId === undefined ? before.coInstructorEmployeeId : changes.coInstructorEmployeeId;
  if (instructor && instructor === coInstructor) throw invalid('coInstructorEmployeeId', 'The second teacher must be someone else.');
  // S12: a new instructor must be free at every time this section already meets.
  if ((instructor && instructor !== before.instructorEmployeeId) || (coInstructor && coInstructor !== before.coInstructorEmployeeId)) {
    const slots = await select('SELECT day_of_week, start_time, end_time FROM timetable_slots WHERE class_section_id = :id', { id });
    for (const slot of slots) {
      const busy = await selectOne(`SELECT s.code, c.code AS course_code FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id
        JOIN courses c ON c.id = o.course_id WHERE o.term_id = :termId AND s.id <> :id AND ts.day_of_week = :dayOfWeek AND ts.start_time < :endTime AND ts.end_time > :startTime
        AND (s.instructor_employee_id IN (:people) OR s.co_instructor_employee_id IN (:people)) LIMIT 1`, { ...slot, termId: before.termId, id, people: [instructor, coInstructor].filter(Boolean) });
      if (busy) throw conflict('The teacher already teaches at this section\'s time.', [{ path: 'instructorEmployeeId', message: `Busy with ${busy.courseCode} ${busy.code} at that time.` }]);
    }
  }
  const affected = await sequelize.query(`UPDATE class_sections SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version`, { replacements: { ...changes, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This class section changed. Reload and try again.');
  await audit({ userId: actor.userId, action: 'update', entityType: 'class_section', entityId: id, before: Object.fromEntries(keys.map((key) => [key, before[key]])), after: changes, context: actor.context });
  return getClassSection(id);
}

/** S13: cancel (no registered students) removes its slots; delete only a planned, empty, unscheduled section. */
export async function cancelClassSection(id, actor) {
  const section = await getClassSection(id);
  if (section.status === 'cancelled') return section;
  if (section.enrolledCount) throw blocked(`${plural(section.enrolledCount, 'student')} registered in ${section.courseCode} ${section.code}.`);
  await sequelize.query('DELETE FROM timetable_slots WHERE class_section_id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await sequelize.query("UPDATE class_sections SET status = 'cancelled', version = version + 1 WHERE id = :id", { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'class_section', entityId: id, before: { status: section.status }, after: { status: 'cancelled' }, context: actor.context });
  return getClassSection(id);
}
export async function deleteClassSection(id, actor) {
  const section = await getClassSection(id);
  if (section.status !== 'planned' || section.enrolledCount || section.slotCount) throw blocked('Only a planned section with no students and no timetable slots can be deleted; cancel it instead.');
  await sequelize.query('DELETE FROM class_sections WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'class_section', entityId: id, before: { code: section.code, courseCode: section.courseCode }, context: actor.context });
}

/* ------------------------------ Bell schedule (S15) ------------------------------ */

/** Classes of terms that are not over yet and that begin or end with the period. */
const PERIOD_USES = `(SELECT COUNT(*) FROM timetable_slots x JOIN class_sections cs ON cs.id = x.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms t ON t.id = o.term_id
  WHERE t.ends_on >= CURDATE() AND cs.status <> 'cancelled' AND (x.start_time = p.start_time OR x.end_time = p.end_time))`;
export async function listTeachingPeriods() {
  return select(`SELECT p.id, p.code, p.start_time, p.end_time, ${PERIOD_USES} AS uses FROM teaching_periods p ORDER BY p.start_time`, {}, ['uses']);
}
export async function createTeachingPeriod(input, actor) {
  if (input.startTime >= input.endTime) throw invalid('endTime', 'It must end after it starts.');
  if (await selectOne('SELECT id FROM teaching_periods WHERE code = :code', { code: input.code })) throw invalid('code', `Period ${input.code} already exists.`);
  const clash = await selectOne('SELECT code FROM teaching_periods WHERE start_time < :endTime AND end_time > :startTime LIMIT 1', input);
  if (clash) throw invalid('startTime', `Overlaps period ${clash.code}.`);
  const [hours, minutes] = input.startTime.split(':').map(Number);
  const id = await insertRow('teaching_periods', { ...input, sortOrder: hours * 60 + minutes });
  await audit({ userId: actor.userId, action: 'create', entityType: 'teaching_period', entityId: id, after: input, context: actor.context });
  return listTeachingPeriods();
}
/** S15 — a period stays while a class of a running or coming term begins or ends with it. */
export async function deleteTeachingPeriod(id, actor) {
  const period = (await listTeachingPeriods()).find((row) => Number(row.id) === Number(id));
  if (!period) throw notFound('Class period');
  if (period.uses) throw blocked(`${plural(period.uses, 'class', 'classes')} ${period.uses === 1 ? 'uses' : 'use'} ${period.code}. Move ${period.uses === 1 ? 'it' : 'them'} to another period first.`);
  await sequelize.query('DELETE FROM teaching_periods WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'teaching_period', entityId: id, before: period, context: actor.context });
  return listTeachingPeriods();
}

/* ------------------------------ Timetable slots (S14–S18) ------------------------------ */

async function checkSlot(input, excludeId) {
  const section = await getClassSection(input.classSectionId).catch(() => null);
  if (!section) throw invalid('classSectionId', 'Choose an existing class section.');
  if (section.status === 'cancelled') throw invalid('classSectionId', 'This section is cancelled.');
  if (!OPEN_TERM.includes(section.termStatus)) throw blocked(`${stageOf(section.termCode, section.termStatus)}. Its timetable can no longer change.`);
  if (minutes(input.startTime) >= minutes(input.endTime)) throw invalid('endTime', 'The slot must end after it starts.');
  const periods = await listTeachingPeriods();
  if (periods.length) {
    const startsOnPeriod = periods.some((period) => hhmm(period.startTime) === hhmm(input.startTime));
    const endsOnPeriod = periods.some((period) => hhmm(period.endTime) === hhmm(input.endTime));
    if (!startsOnPeriod || !endsOnPeriod) throw invalid('startTime', `Slots follow the bell schedule: start at a period start and end at a period end (${periods.map((period) => `${period.code} ${hhmm(period.startTime)}–${hhmm(period.endTime)}`).join(', ')}).`);
  }
  const room = await selectOne('SELECT id, code, capacity, room_type, status FROM rooms WHERE id = :id AND deleted_at IS NULL', { id: input.roomId });
  if (!room) throw invalid('roomId', 'Choose an existing room.');
  if (room.status && room.status !== 'active') throw invalid('roomId', `Room ${room.code} is ${room.status}.`);
  if (!TEACHING_ROOMS.includes(room.roomType)) { const kind = room.roomType.replace(/_/g, ' '); throw invalid('roomId', `Room ${room.code} is ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}, not a teaching room.`); }
  if (input.slotType === 'lab' && !LAB_ROOMS.includes(room.roomType)) throw invalid('roomId', 'A lab slot needs a lab or computer lab.');
  if (section.delivery !== 'online' && room.capacity < section.maxSeats) throw invalid('roomId', `Room ${room.code} seats ${room.capacity}; the section allows ${section.maxSeats}.`);
  const overlap = `ts.day_of_week = :dayOfWeek AND ts.start_time < :endTime AND ts.end_time > :startTime AND o.term_id = :termId ${excludeId ? 'AND ts.id <> :excludeId' : ''}`;
  const base = 'FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id';
  const replacements = { ...input, termId: section.termId, excludeId };
  const people = [section.instructorEmployeeId, section.coInstructorEmployeeId].filter(Boolean);
  const [self, roomClash, personClash, batchClash] = await Promise.all([
    selectOne(`SELECT ts.id ${base} WHERE s.id = :classSectionId AND ${overlap} LIMIT 1`, replacements),
    selectOne(`SELECT s.code, c.code AS course_code ${base} WHERE ts.room_id = :roomId AND ${overlap} LIMIT 1`, replacements),
    people.length ? selectOne(`SELECT s.code, c.code AS course_code ${base} WHERE (s.instructor_employee_id IN (:people) OR s.co_instructor_employee_id IN (:people)) AND ${overlap} LIMIT 1`, { ...replacements, people }) : null,
    section.batchSectionId ? selectOne(`SELECT s.code, c.code AS course_code ${base} WHERE s.batch_section_id = :batchSectionId AND ${overlap} LIMIT 1`, { ...replacements, batchSectionId: section.batchSectionId }) : null,
  ]);
  const errors = [];
  if (self) errors.push({ path: 'startTime', message: 'This section already meets at that time.' });
  if (roomClash) errors.push({ path: 'roomId', message: `Room ${room.code} is taken by ${roomClash.courseCode} ${roomClash.code}.` });
  if (personClash) errors.push({ path: 'classSectionId', message: `The teacher has ${personClash.courseCode} ${personClash.code} at that time.` });
  if (batchClash) errors.push({ path: 'classSectionId', message: `Batch section ${section.batchSectionCode} has ${batchClash.courseCode} ${batchClash.code} at that time.` });
  if (errors.length) throw conflict(errors[0].message, errors);
  return section;
}

/**
 * A-226 room picker: teaching rooms (S14) that seat the section (S10), suit a lab slot, and are free at that day and
 * time in the term — grouped by building on the page.
 */
export async function freeRooms({ classSectionId, dayOfWeek, startTime, endTime, slotType }) {
  const section = await getClassSection(classSectionId);
  const types = slotType === 'lab' ? LAB_ROOMS : TEACHING_ROOMS;
  return select(`SELECT r.id, r.code, r.name, r.room_type, r.capacity, b.name AS building_name
    FROM rooms r JOIN buildings b ON b.id = r.building_id
    WHERE r.deleted_at IS NULL AND r.status = 'active' AND r.room_type IN (:types) AND r.capacity >= :seats
      AND NOT EXISTS (SELECT 1 FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id
        WHERE ts.room_id = r.id AND o.term_id = :termId AND ts.day_of_week = :dayOfWeek AND ts.start_time < :endTime AND ts.end_time > :startTime)
    ORDER BY b.name, r.capacity, r.code`, { types, seats: section.delivery === 'online' ? 0 : section.maxSeats, termId: section.termId, dayOfWeek, startTime, endTime }, ['capacity']);
}

/** S18: a change after publishing takes the timetable back to unpublished, so students never see a stale one. */
async function markChanged(termId) {
  await sequelize.query('UPDATE terms SET timetable_published = 0 WHERE id = :termId AND timetable_published = 1', { replacements: { termId }, type: QueryTypes.BULKUPDATE });
}

export async function createTimetableSlot(input, actor) {
  const section = await checkSlot(input);
  const id = await insertRow('timetable_slots', input);
  await markChanged(section.termId);
  await audit({ userId: actor.userId, action: 'create', entityType: 'timetable_slot', entityId: id, after: input, context: actor.context });
  return selectOne(`SELECT ts.id, ts.class_section_id, ts.day_of_week, ts.start_time, ts.end_time, ts.room_id, ts.slot_type, r.code AS room_code
    FROM timetable_slots ts JOIN rooms r ON r.id = ts.room_id WHERE ts.id = :id`, { id });
}

export async function deleteTimetableSlot(id, actor) {
  const before = await selectOne(`SELECT ts.id, ts.class_section_id, ts.day_of_week, ts.start_time, ts.end_time, ts.room_id, o.term_id, t.status AS term_status, t.code AS term_code
    FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id JOIN terms t ON t.id = o.term_id WHERE ts.id = :id`, { id });
  if (!before) throw notFound('Timetable slot not found');
  if (!OPEN_TERM.includes(before.termStatus)) throw blocked(`${stageOf(before.termCode, before.termStatus)}. Its timetable can no longer change.`);
  await sequelize.query('DELETE FROM timetable_slots WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await markChanged(before.termId);
  await audit({ userId: actor.userId, action: 'delete', entityType: 'timetable_slot', entityId: id, before, context: actor.context });
}

export async function listTimetable({ termId, view = 'department', viewId }) {
  const views = { department: 'd.code', batch: 'bs.id', room: 'r.id', instructor: 's.instructor_employee_id' };
  const clauses = ['o.term_id = :termId', "s.status <> 'cancelled'"];
  if (viewId && views[view]) clauses.push(`${views[view]} = :viewId`);
  return select(`SELECT ts.id, ts.day_of_week, ts.start_time, ts.end_time, ts.slot_type, ts.room_id, r.code AS room_code, r.capacity AS room_capacity,
    s.id AS class_section_id, s.code AS section_code, s.max_seats, s.enrolled_count, s.instructor_employee_id, e.full_name AS instructor_name, s.batch_section_id,
    c.code AS course_code, c.title AS course_title, d.code AS department_code, b.code AS batch_code, bs.code AS batch_section_code, ob.code AS offered_for_batch_code
    FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id
    JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id JOIN rooms r ON r.id = ts.room_id
    LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id LEFT JOIN batches b ON b.id = bs.batch_id LEFT JOIN batches ob ON ob.id = o.offered_for_batch_id
    LEFT JOIN employees e ON e.id = s.instructor_employee_id
    ${where(clauses)} ORDER BY ts.day_of_week, ts.start_time, c.code`, { termId, viewId });
}

/** S16/S17: publish needs every live section scheduled; under-scheduled contact hours and unstaffed sections are reported. */
export async function validateTimetable(termId) {
  const term = await selectOne('SELECT id, code, timetable_published FROM terms WHERE id = :termId', { termId });
  if (!term) throw notFound('Term not found');
  const sections = (await select(`${SECTION_SQL} WHERE o.term_id = :termId AND s.status <> 'cancelled' ORDER BY c.code, s.code`, { termId }, SECTION_NUMBERS)).map(withHours);
  const unscheduled = sections.filter((section) => !section.slotCount).map((section) => ({ id: section.id, code: section.code, courseCode: section.courseCode }));
  const underScheduled = sections.filter((section) => section.slotCount && section.underScheduled)
    .map((section) => ({ id: section.id, code: section.code, courseCode: section.courseCode, scheduledHours: section.scheduledHours, requiredHours: section.requiredContactHours }));
  const unstaffed = sections.filter((section) => !section.instructorEmployeeId).length;
  const slotCount = sections.reduce((sum, section) => sum + section.slotCount, 0);
  return { valid: unscheduled.length === 0, published: Boolean(term.timetablePublished), sectionCount: sections.length, slotCount, unscheduled, underScheduled, unstaffed };
}

export async function publishTimetable(termId, actor) {
  const term = await selectOne('SELECT id, code, timetable_published, status FROM terms WHERE id = :termId', { termId });
  if (!term) throw notFound('Term not found');
  const validation = await validateTimetable(termId);
  if (!validation.sectionCount) throw new AppError(409, 'TIMETABLE_INCOMPLETE', `${term.code} has no class sections to publish.`);
  if (!validation.valid) throw new AppError(409, 'TIMETABLE_INCOMPLETE', 'Schedule every class section before publishing.', validation.unscheduled.map((section) => ({ path: 'unscheduled', message: `${section.courseCode} section ${section.code} has no timetable slot.` })));
  await sequelize.query('UPDATE terms SET timetable_published = 1, version = version + 1 WHERE id = :termId', { replacements: { termId }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'publish', entityType: 'timetable', entityId: termId, before: { published: Boolean(term.timetablePublished) }, after: { published: true }, context: actor.context });
  return { termCode: term.code, published: true, underScheduled: validation.underScheduled.length };
}

/* ------------------------------ Workload (S19–S20) ------------------------------ */

export async function listFacultyEmployees() {
  return select("SELECT e.id, e.employee_no, e.full_name, d.title AS designation_title FROM employees e LEFT JOIN designations d ON d.id = e.designation_id WHERE e.is_faculty = 1 AND e.status = 'active' ORDER BY e.full_name");
}

export async function workloadSummary(termId, scope = null) {
  const [instructors, unassigned] = await Promise.all([
    select(`SELECT s.instructor_employee_id AS instructor_id, e.full_name AS instructor_name, e.employee_no, dg.title AS designation_title,
      d.code AS department_code, d.name AS department_name, COUNT(*) AS section_count, SUM(c.credit_hours_theory + c.credit_hours_lab) AS assigned_credit_hours,
      MAX(tl.max_credit_hours) AS max_credit_hours
      FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id
      LEFT JOIN employees e ON e.id = s.instructor_employee_id LEFT JOIN designations dg ON dg.id = e.designation_id LEFT JOIN teaching_load_rules tl ON tl.designation_id = e.designation_id
      WHERE o.term_id = :termId AND s.instructor_employee_id IS NOT NULL AND s.status <> 'cancelled' AND ${inScope(scope, 'o.department_id')}
      GROUP BY s.instructor_employee_id, e.full_name, e.employee_no, dg.title, d.id ORDER BY d.name, e.full_name`, { termId }, ['instructorId', 'sectionCount', 'assignedCreditHours', 'maxCreditHours']),
    selectOne(`SELECT COUNT(*) AS total FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id = :termId AND s.instructor_employee_id IS NULL AND s.status <> 'cancelled' AND ${inScope(scope, 'o.department_id')}`, { termId }, ['total']),
  ]);
  return {
    allowedLoad: DEFAULT_TEACHING_LOAD,
    instructors: instructors.map((row) => { const allowed = row.maxCreditHours ?? DEFAULT_TEACHING_LOAD; return { ...row, allowedLoad: allowed, loadPercent: Math.round((row.assignedCreditHours / allowed) * 100) }; }),
    unstaffedSections: unassigned.total,
  };
}
