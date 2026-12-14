import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const conflict = (message, details = []) => new AppError(409, 'SCHEDULE_CONFLICT', message, details);
export const SECTION_SORTS = { course: 'c.code', section: 's.code', department: 'd.name', seats: 's.max_seats', status: 's.status' };
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

export async function listClassSections({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (filters.termId) clauses.push('o.term_id = :termId');
  if (filters.department) clauses.push('d.code = :department');
  if (filters.instructorId) clauses.push('(s.instructor_employee_id = :instructorId OR s.co_instructor_employee_id = :instructorId)');
  if (filters.unassignedOnly) clauses.push('s.instructor_employee_id IS NULL');
  if (search) clauses.push('(c.code LIKE :search OR c.title LIKE :search OR s.code LIKE :search OR b.code LIKE :search)');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT s.id, s.code, s.batch_section_id, s.max_seats, s.enrolled_count, s.instructor_employee_id, s.co_instructor_employee_id, s.delivery, s.status, s.version,
    o.id AS offering_id, o.term_id, o.status AS offering_status, c.code AS course_code, c.title AS course_title, (c.credit_hours_theory + c.credit_hours_lab) AS credit_hours,
    d.code AS department_code, d.name AS department_name, b.code AS batch_code, bs.code AS batch_section_code,
    g.code AS grading_scheme_code,
    (SELECT COUNT(*) FROM timetable_slots ts WHERE ts.class_section_id = s.id) AS slot_count,
    (SELECT GROUP_CONCAT(CONCAT(ts.day_of_week, ' ', TIME_FORMAT(ts.start_time,'%H:%i'), '–', TIME_FORMAT(ts.end_time,'%H:%i'), ' · ', r.code) ORDER BY ts.day_of_week, ts.start_time SEPARATOR ', ') FROM timetable_slots ts JOIN rooms r ON r.id = ts.room_id WHERE ts.class_section_id = s.id) AS schedule
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id
    LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id LEFT JOIN batches b ON b.id = bs.batch_id LEFT JOIN grading_schemes g ON g.id = s.grading_scheme_id
    ${where(clauses)} ORDER BY ${orderBy}, s.id LIMIT :limit OFFSET :offset`, replacements, ['maxSeats','enrolledCount','creditHours','slotCount']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id LEFT JOIN batches b ON b.id = bs.batch_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

export async function listFacultyEmployees(){return select("SELECT e.id,e.employee_no,e.full_name,d.title AS designation_title FROM employees e JOIN designations d ON d.id=e.designation_id WHERE e.is_faculty=1 AND e.status='active' ORDER BY e.full_name");}
export async function workloadSummary(termId) {
  const [instructors, unassigned] = await Promise.all([
    select(`SELECT s.instructor_employee_id AS instructor_id, d.code AS department_code, d.name AS department_name,
      COUNT(*) AS section_count, SUM(c.credit_hours_theory + c.credit_hours_lab) AS assigned_credit_hours,
      NULL AS allowed_load
      FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id
      WHERE o.term_id = :termId AND s.instructor_employee_id IS NOT NULL GROUP BY s.instructor_employee_id, d.id ORDER BY d.name, s.instructor_employee_id`, { termId }, ['instructorId','sectionCount','assignedCreditHours','allowedLoad']),
    selectOne('SELECT COUNT(*) AS total FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id = :termId AND s.instructor_employee_id IS NULL', { termId }, ['total']),
  ]);
  return { instructors, unstaffedSections: unassigned.total };
}
export async function createClassSection(input, actor) {
  const offering = await selectOne('SELECT o.id, o.status, b.id AS batch_id FROM course_offerings o LEFT JOIN batches b ON b.id = o.offered_for_batch_id WHERE o.id = :id', { id: input.courseOfferingId });
  if (!offering) throw invalid('courseOfferingId', 'Choose an existing course offering.');
  if (input.batchSectionId && !await selectOne('SELECT id FROM batch_sections WHERE id = :id AND batch_id = :batchId', { id: input.batchSectionId, batchId: offering.batchId })) throw invalid('batchSectionId', 'Choose a section from the offering batch.');
  const id = await insertRow('class_sections', { ...input, enrolledCount: 0, status: 'planned' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'class_section', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT id, code, course_offering_id, batch_section_id, max_seats, enrolled_count, instructor_employee_id, co_instructor_employee_id, delivery, status, version FROM class_sections WHERE id = :id', { id });
}
export async function updateClassSection(id, { version, ...changes }, actor) {
  const before = await selectOne('SELECT id, code, instructor_employee_id, co_instructor_employee_id, max_seats, delivery, status, version FROM class_sections WHERE id = :id', { id });
  if (!before) throw notFound('Class section not found');
  const columns = { code: 'code', maxSeats: 'max_seats', instructorEmployeeId: 'instructor_employee_id', coInstructorEmployeeId: 'co_instructor_employee_id', gradingSchemeId: 'grading_scheme_id', delivery: 'delivery', status: 'status' };
  const keys = Object.keys(changes).filter((key) => key in columns);
  const affected = await sequelize.query(`UPDATE class_sections SET ${keys.map((key) => `\`${columns[key]}\` = :${key}`).concat('version = version + 1').join(', ')} WHERE id = :id AND version = :version`, { replacements: { ...changes, id, version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This class section changed. Reload and try again.');
  await audit({ userId: actor.userId, action: 'update', entityType: 'class_section', entityId: id, before, after: changes, context: actor.context });
  return selectOne('SELECT * FROM class_sections WHERE id = :id', { id });
}
export async function listTeachingPeriods() {
  return select('SELECT id, code, start_time, end_time, sort_order FROM teaching_periods ORDER BY sort_order, start_time');
}
export async function createTeachingPeriod(input, actor) {
  if (input.startTime >= input.endTime) throw invalid('endTime', 'End time must be later than start time.');
  const id = await insertRow('teaching_periods', input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'teaching_period', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT id, code, start_time, end_time, sort_order FROM teaching_periods WHERE id = :id', { id });
}
async function findSlotConflicts(input, excludeId) {
  const section = await selectOne(`SELECT s.id, s.batch_section_id, s.instructor_employee_id, s.co_instructor_employee_id, s.max_seats, o.term_id, o.course_id
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.id = :id`, { id: input.classSectionId });
  if (!section) throw invalid('classSectionId', 'Choose an existing class section.');
  const room = await selectOne('SELECT id, code, capacity FROM rooms WHERE id = :id AND deleted_at IS NULL', { id: input.roomId });
  if (!room) throw invalid('roomId', 'Choose an active room.');
  if (room.capacity < section.maxSeats) throw invalid('roomId', `Room ${room.code} capacity (${room.capacity}) is below the section limit (${section.maxSeats}).`);
  const overlap = `ts.day_of_week = :dayOfWeek AND ts.start_time < :endTime AND ts.end_time > :startTime AND o.term_id = :termId ${excludeId ? 'AND ts.id <> :excludeId' : ''}`;
  const replacements = { ...input, termId: section.termId, excludeId };
  const instructorIds = [section.instructorEmployeeId, section.coInstructorEmployeeId].filter(Boolean);
  const [roomConflict, instructorConflict, batchConflict] = await Promise.all([
    selectOne(`SELECT ts.id, s.code FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE ts.room_id = :roomId AND ${overlap} LIMIT 1`, replacements),
    instructorIds.length ? selectOne(`SELECT ts.id, s.code FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE (s.instructor_employee_id IN (:instructorIds) OR s.co_instructor_employee_id IN (:instructorIds)) AND ${overlap} LIMIT 1`, { ...replacements, instructorIds }) : null,
    section.batchSectionId ? selectOne(`SELECT ts.id, s.code FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.batch_section_id = :batchSectionId AND ${overlap} LIMIT 1`, { ...replacements, batchSectionId: section.batchSectionId }) : null,
  ]);
  const errors = [];
  if (roomConflict) errors.push({ path: 'roomId', message: `Room is already booked by section ${roomConflict.code}.` });
  if (instructorConflict) errors.push({ path: 'classSectionId', message: `Instructor is scheduled with section ${instructorConflict.code}.` });
  if (batchConflict) errors.push({ path: 'classSectionId', message: `Batch section is scheduled with section ${batchConflict.code}.` });
  if (errors.length) throw conflict('Timetable slot conflicts with an existing schedule.', errors);
  return section;
}
export async function createTimetableSlot(input, actor) {
  await findSlotConflicts(input);
  const id = await insertRow('timetable_slots', input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'timetable_slot', entityId: id, after: input, context: actor.context });
  return selectOne(`SELECT ts.id, ts.class_section_id, ts.day_of_week, ts.start_time, ts.end_time, ts.room_id, ts.slot_type, r.code AS room_code
    FROM timetable_slots ts JOIN rooms r ON r.id = ts.room_id WHERE ts.id = :id`, { id });
}
export async function listTimetable({ termId, view = 'department', viewId }) {
  const views = { department: 'd.code', batch: 'bs.id', room: 'r.id', instructor: 's.instructor_employee_id' };
  const clauses = ['o.term_id = :termId'];
  if (viewId && views[view]) clauses.push(`${views[view]} = :viewId`);
  return select(`SELECT ts.id, ts.day_of_week, ts.start_time, ts.end_time, ts.slot_type, ts.room_id, r.code AS room_code, r.capacity AS room_capacity,
    s.id AS class_section_id, s.code AS section_code, s.max_seats, s.instructor_employee_id, s.batch_section_id,
    c.code AS course_code, c.title AS course_title, d.code AS department_code, b.code AS batch_code, bs.code AS batch_section_code
    FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id
    JOIN courses c ON c.id = o.course_id JOIN departments d ON d.id = o.department_id JOIN rooms r ON r.id = ts.room_id
    LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id LEFT JOIN batches b ON b.id = bs.batch_id ${where(clauses)} ORDER BY ts.day_of_week, ts.start_time`, { termId, viewId });
}
export async function validateTimetable(termId) {
  const slots = await listTimetable({ termId });
  const unscheduled = await select(`SELECT s.id, s.code, c.code AS course_code FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE o.term_id = :termId AND NOT EXISTS (SELECT 1 FROM timetable_slots ts WHERE ts.class_section_id = s.id) ORDER BY c.code, s.code`, { termId });
  return { valid: unscheduled.length === 0, slotCount: slots.length, unscheduled };
}
export async function publishTimetable(termId, actor) {
  const term = await selectOne('SELECT id, code, timetable_published FROM terms WHERE id = :termId', { termId });
  if (!term) throw notFound('Term not found');
  const validation = await validateTimetable(termId);
  if (!validation.valid) throw new AppError(409, 'TIMETABLE_INCOMPLETE', 'Schedule every class section before publishing.', validation.unscheduled.map((section) => ({ path: 'unscheduled', message: `${section.courseCode} section ${section.code} has no timetable slot.` })));
  await sequelize.query('UPDATE terms SET timetable_published = 1, version = version + 1 WHERE id = :termId', { replacements: { termId }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'publish', entityType: 'timetable', entityId: termId, before: { published: Boolean(term.timetablePublished) }, after: { published: true }, context: actor.context });
  return { termCode: term.code, published: true };
}
export async function deleteTimetableSlot(id, actor) {
  const before = await selectOne('SELECT id, class_section_id, day_of_week, start_time, end_time, room_id FROM timetable_slots WHERE id = :id', { id });
  if (!before) throw notFound('Timetable slot not found');
  await sequelize.query('DELETE FROM timetable_slots WHERE id = :id', { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'timetable_slot', entityId: id, before, context: actor.context });
}
