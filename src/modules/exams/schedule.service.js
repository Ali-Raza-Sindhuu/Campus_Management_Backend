import { audit } from '../identity/index.js';
import { notify } from '../comms/index.js';
import { examEligibility } from '../registration/index.js';
import { asDate, exec, fail, fromLocal, holdsBlocking, insertRow, invalid, localDay, notFound, one, regulations, rows, studentByUser, transaction, utc } from './shared.js';

/** Date sheet, eligibility, roll-number slips, seating and invigilation — docs/13 §9.0 EX1–EX4. */

const endOf = (startsAt, minutes) => new Date(asDate(startsAt).getTime() + Number(minutes) * 60_000);
const overlaps = (a, b) => asDate(a.startsAt) < endOf(b.startsAt, b.durationMin) && asDate(b.startsAt) < endOf(a.startsAt, a.durationMin);

export const listTerms = () => rows('SELECT id, code, name, status, starts_on, ends_on FROM terms ORDER BY starts_on DESC');
export const listExamSections = (termId) => rows(`SELECT s.id, s.code, s.max_seats, s.enrolled_count, c.code AS course_code, c.title AS course_title, o.term_id
  FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id WHERE o.term_id = :termId AND s.status = 'active' ORDER BY c.code, s.code`, { termId });
export const listExamBatches = () => rows(`SELECT b.id, b.code, p.code AS program_code, (SELECT COUNT(*) FROM students s WHERE s.batch_id = b.id AND s.status = 'active') AS students
  FROM batches b JOIN programs p ON p.id = b.program_id ORDER BY b.code`, {}, undefined, ['students']);
export const listExamRooms = () => rows("SELECT id, code, name, exam_capacity, room_type FROM rooms WHERE status = 'active' AND deleted_at IS NULL AND exam_capacity > 0 ORDER BY code");
export const listExamUsers = (search) => rows(`SELECT id, full_name, email, username FROM users WHERE status = 'active' AND (:search IS NULL OR full_name LIKE :pattern OR email LIKE :pattern OR username LIKE :pattern)
  ORDER BY full_name LIMIT 50`, { search: search ?? null, pattern: `%${search ?? ''}%` });
export const listStudentsForExams = (search) => rows(`SELECT id, registration_no, full_name FROM students WHERE status IN ('active', 'on_leave', 'graduated')
  AND (:search IS NULL OR registration_no LIKE :pattern OR full_name LIKE :pattern) ORDER BY registration_no LIMIT 50`, { search: search ?? null, pattern: `%${search ?? ''}%` });

// ── EX1 date sheet ──────────────────────────────────────────────────────────

/** Student ids registered in each section of the term. */
async function rosters(termId, t) {
  const list = await rows("SELECT class_section_id, student_id FROM student_enrollments WHERE term_id = :termId AND status IN ('registered', 'completed')", { termId }, t, []);
  const map = new Map();
  for (const row of list) {
    const key = Number(row.classSectionId);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(Number(row.studentId));
  }
  return map;
}
const shares = (a, b) => { for (const id of a ?? []) if (b?.has(id)) return true; return false; };

/** Days on which some student has more than `max` papers: [{ date, students }]. */
function heavyDays(sessions, roster, max) {
  const perStudentDay = new Map();
  for (const session of sessions) {
    const day = localDay(session.startsAt);
    for (const id of roster.get(Number(session.classSectionId)) ?? []) {
      const key = `${id}|${day}`;
      perStudentDay.set(key, (perStudentDay.get(key) ?? 0) + 1);
    }
  }
  const days = new Map();
  for (const [key, count] of perStudentDay) if (count > max) { const day = key.split('|')[1]; days.set(day, (days.get(day) ?? 0) + 1); }
  return [...days].map(([date, students]) => ({ date, students })).sort((a, b) => a.date.localeCompare(b.date));
}

const SESSION_SQL = `SELECT x.id, x.term_id, x.exam_type, x.class_section_id, x.starts_at, x.duration_min, x.status, s.code AS section_code, c.code AS course_code, c.title AS course_title,
    b.code AS batch_code, emp.full_name AS instructor_name,
    (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = s.id AND e.status IN ('registered', 'completed')) AS enrolled,
    (SELECT GROUP_CONCAT(r.code ORDER BY r.code SEPARATOR ', ') FROM exam_room_allocations a JOIN rooms r ON r.id = a.room_id WHERE a.exam_session_id = x.id) AS rooms,
    (SELECT COUNT(*) FROM exam_seats z JOIN exam_room_allocations a ON a.id = z.exam_room_allocation_id JOIN student_enrollments y ON y.id = z.student_enrollment_id
      WHERE a.exam_session_id = x.id AND y.status IN ('registered', 'completed')) AS assigned_seats
  FROM exam_sessions x JOIN class_sections s ON s.id = x.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN batches b ON b.id = o.offered_for_batch_id LEFT JOIN employees emp ON emp.id = s.instructor_employee_id`;

export async function listExamSessions(termId, examType) {
  const sessions = await rows(`${SESSION_SQL} WHERE x.term_id = :termId ${examType ? 'AND x.exam_type = :examType' : ''} ORDER BY x.starts_at, c.code`, { termId, examType });
  const rules = await regulations();
  const live = sessions.filter((row) => row.status !== 'cancelled');
  const unscheduled = await rows(`SELECT s.id, c.code AS course_code, s.code AS section_code FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE o.term_id = :termId AND s.status = 'active' AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.class_section_id = s.id AND e.status IN ('registered', 'completed'))
    AND NOT EXISTS (SELECT 1 FROM exam_sessions x WHERE x.class_section_id = s.id AND x.status <> 'cancelled' AND x.exam_type = :type) ORDER BY c.code`, { termId, type: examType ?? 'final' });
  return { sessions, heavyDays: heavyDays(live, await rosters(termId), rules.maxPapersPerDay), maxPapersPerDay: rules.maxPapersPerDay, unscheduled };
}

async function assertNoClash({ termId, classSectionId, startsAt, durationMin, ignoreId }, roster, t) {
  const others = await rows("SELECT id, class_section_id, starts_at, duration_min FROM exam_sessions WHERE term_id = :termId AND status <> 'cancelled' AND id <> :ignoreId", { termId, ignoreId: ignoreId ?? 0 }, t);
  const mine = roster.get(Number(classSectionId));
  const clash = others.find((other) => Number(other.classSectionId) !== Number(classSectionId) && overlaps(other, { startsAt, durationMin }) && shares(mine, roster.get(Number(other.classSectionId))));
  if (clash) throw fail(409, 'SCHEDULE_CONFLICT', 'At least one student already has another paper at this time (EX1).');
}

export async function createExamSession(input, actor) {
  const section = await one('SELECT s.id, o.term_id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.id = :id', { id: input.classSectionId });
  if (!section || Number(section.termId) !== Number(input.termId)) throw invalid('classSectionId', 'Choose a class section from this term.');
  const duplicate = await one("SELECT id FROM exam_sessions WHERE class_section_id = :sectionId AND exam_type = :examType AND status <> 'cancelled'", { sectionId: input.classSectionId, examType: input.examType });
  if (duplicate && input.examType !== 'supplementary') throw fail(409, 'INVALID_STATE', `This section already has a ${input.examType} paper. Cancel it first to reschedule.`);
  const startsAt = utc(input.startsAt);
  await assertNoClash({ ...input, startsAt }, await rosters(input.termId));
  const id = await insertRow('exam_sessions', { termId: input.termId, examType: input.examType, classSectionId: input.classSectionId, startsAt, durationMin: input.durationMin, status: 'scheduled' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'exam_session', entityId: id, after: input, context: actor.context });
  return one('SELECT * FROM exam_sessions WHERE id = :id', { id });
}

/**
 * EX1 Generate: sections of the term without a paper of this type are placed, largest first, in the first
 * slot where none of their students sits another paper, preferring days where nobody passes `maxPapersPerDay`.
 */
export async function generateDateSheet({ termId, examType, dates, slots, durationMin, save }, actor) {
  const rules = await regulations();
  const roster = await rosters(termId);
  const existing = (await rows("SELECT id, class_section_id, starts_at, duration_min FROM exam_sessions WHERE term_id = :termId AND status <> 'cancelled'", { termId }))
    .map((row) => ({ ...row, classSectionId: Number(row.classSectionId) }));
  const pending = (await rows(`SELECT s.id, c.code AS course_code, c.title AS course_title, s.code AS section_code FROM class_sections s
      JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
      WHERE o.term_id = :termId AND s.status = 'active' AND NOT EXISTS (SELECT 1 FROM exam_sessions x WHERE x.class_section_id = s.id AND x.exam_type = :examType AND x.status <> 'cancelled')`, { termId, examType }))
    .filter((row) => roster.get(Number(row.id))?.size)
    .sort((a, b) => roster.get(Number(b.id)).size - roster.get(Number(a.id)).size);
  const grid = [...dates].sort().flatMap((date) => [...slots].sort().map((time) => ({ date, time, startsAt: fromLocal(date, time) })));
  const placed = [...existing];
  const papersOn = (studentId, date) => placed.filter((row) => localDay(row.startsAt) === date && roster.get(row.classSectionId)?.has(studentId)).length;
  const preview = []; const unplaced = [];
  for (const section of pending) {
    const students = roster.get(Number(section.id));
    const free = grid.filter((slot) => !placed.some((row) => overlaps(row, { startsAt: slot.startsAt, durationMin }) && shares(students, roster.get(row.classSectionId))));
    const light = free.find((slot) => [...students].every((id) => papersOn(id, slot.date) < rules.maxPapersPerDay));
    const slot = light ?? free[0];
    if (!slot) { unplaced.push({ ...section, reason: 'Every slot clashes for at least one student' }); continue; }
    placed.push({ classSectionId: Number(section.id), startsAt: slot.startsAt, durationMin });
    preview.push({ classSectionId: Number(section.id), courseCode: section.courseCode, courseTitle: section.courseTitle, sectionCode: section.sectionCode,
      date: slot.date, time: slot.time, startsAt: slot.startsAt, students: students.size, heavy: !light });
  }
  if (!save) return { preview, unplaced, saved: 0 };
  await transaction(async (t) => {
    for (const row of preview) await insertRow('exam_sessions', { termId, examType, classSectionId: row.classSectionId, startsAt: row.startsAt, durationMin, status: 'scheduled' }, t);
  });
  await audit({ userId: actor.userId, action: 'generate_date_sheet', entityType: 'term', entityId: termId, after: { examType, saved: preview.length, unplaced: unplaced.length }, context: actor.context });
  return { preview, unplaced, saved: preview.length };
}

export async function publishAll(termId, examType, actor) {
  const count = await exec("UPDATE exam_sessions SET status = 'published', version = version + 1 WHERE term_id = :termId AND exam_type = :examType AND status = 'scheduled'", { termId, examType });
  if (count) {
    const people = await rows("SELECT DISTINCT s.user_id FROM student_enrollments e JOIN students s ON s.id = e.student_id WHERE e.term_id = :termId AND e.status = 'registered' AND s.user_id IS NOT NULL", { termId });
    await notify(people.map((row) => row.userId), { category: 'exams', title: `The ${examType} exam date sheet is published`, link: '/student/exams' });
  }
  await audit({ userId: actor.userId, action: 'publish_date_sheet', entityType: 'term', entityId: termId, after: { examType, count }, context: actor.context });
  return { published: count };
}

export async function transitionExamSession(id, status, actor) {
  const session = await one('SELECT * FROM exam_sessions WHERE id = :id', { id });
  if (!session) throw notFound('Exam session');
  if (!['scheduled', 'published'].includes(session.status) || session.status === status) throw fail(409, 'INVALID_STATE', 'This exam session cannot move to that status.');
  await transaction(async (t) => {
    await exec('UPDATE exam_sessions SET status = :status, version = version + 1 WHERE id = :id', { id, status }, t);
    if (status === 'cancelled') await exec("UPDATE room_bookings SET status = 'cancelled' WHERE source_type = 'exam_session' AND source_id = :id", { id }, t);
  });
  await audit({ userId: actor.userId, action: status, entityType: 'exam_session', entityId: id, before: session, after: { status }, context: actor.context });
  return one('SELECT * FROM exam_sessions WHERE id = :id', { id });
}

// ── EX2 / EX3 eligibility and roll-number slips ──────────────────────────────

/** EX2 — every registered enrolment of the term: allowed to sit the final, or barred with the reason. */
export async function eligibility(termId, { batchCode, barredOnly } = {}) {
  const attendance = await examEligibility({ termId });
  const holds = await holdsBlocking([...new Set(attendance.rows.map((row) => Number(row.studentId)))], 'exams');
  const list = attendance.rows.map((row) => {
    const hold = holds.get(Number(row.studentId));
    const reasons = [];
    if (row.eligibility === 'short' || row.eligibility === 'condonable') reasons.push(`Short attendance (${row.attendancePercent}%)`);
    if (hold) reasons.push(`${hold[0]}${hold.slice(1).toLowerCase()} hold`);
    return { ...row, allowed: reasons.length === 0, reasons, barredBy: hold ? 'hold' : reasons.length ? 'attendance' : null };
  }).filter((row) => (!batchCode || row.batchCode === batchCode) && (!barredOnly || !row.allowed));
  const counts = { enrolments: attendance.rows.length, allowed: 0, attendance: 0, hold: 0 };
  for (const row of list) { if (row.allowed) counts.allowed += 1; else counts[row.barredBy] += 1; }
  return { rules: attendance.rules, counts, rows: list };
}

/** Allowed enrolment ids of one section (seating, EX4). */
async function allowedEnrollments(termId, sectionId) {
  const all = await eligibility(termId);
  return new Set(all.rows.filter((row) => Number(row.classSectionId) === Number(sectionId) && row.allowed).map((row) => Number(row.enrollmentId)));
}

/** EX3 — the signed-in student's date sheet and roll-number slip for a term. */
export const studentSlip = async (userId, termId) => slipOf(await studentByUser(userId), termId);

/** EX3 — slips of every student registered in the term (one batch, or all), for printing by the exam office. */
export async function batchSlips(termId, batchCode) {
  const { rows: list } = await eligibility(termId, { batchCode });
  const slips = [];
  for (const studentId of [...new Set(list.map((row) => Number(row.studentId)))]) slips.push(await slipOf(studentId, termId, list));
  return slips.sort((a, b) => a.student.registrationNo.localeCompare(b.student.registrationNo));
}

async function slipOf(studentId, termId, checked) {
  const student = await one(`SELECT s.id, s.registration_no, s.full_name, s.father_name, s.photo_file_id IS NOT NULL AS has_photo, s.photo_file_id AS photo_version, p.name AS program_name, b.code AS batch_code
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id WHERE s.id = :studentId`, { studentId });
  const term = termId ? await one('SELECT id, code, name FROM terms WHERE id = :termId', { termId })
    : await one("SELECT t.id, t.code, t.name FROM terms t WHERE EXISTS (SELECT 1 FROM student_enrollments e WHERE e.term_id = t.id AND e.student_id = :studentId AND e.status = 'registered') ORDER BY t.starts_on LIMIT 1", { studentId });
  if (!term) return { student, term: null, courses: [], published: false };
  const status = (checked ?? (await eligibility(term.id)).rows).filter((row) => Number(row.studentId) === studentId);
  const seats = await rows(`SELECT a.exam_session_id, r.code AS room_code, z.seat_no FROM exam_seats z JOIN exam_room_allocations a ON a.id = z.exam_room_allocation_id
    JOIN rooms r ON r.id = a.room_id JOIN student_enrollments e ON e.id = z.student_enrollment_id WHERE e.student_id = :studentId AND e.term_id = :termId`, { studentId, termId: term.id });
  const papers = (await rows(`SELECT x.id, x.exam_type, x.class_section_id, x.starts_at, x.duration_min FROM exam_sessions x
      JOIN student_enrollments e ON e.class_section_id = x.class_section_id AND e.student_id = :studentId AND e.term_id = :termId
      WHERE x.term_id = :termId AND x.status = 'published' ORDER BY x.starts_at`, { studentId, termId: term.id }))
    .map((paper) => { const seat = seats.find((row) => Number(row.examSessionId) === Number(paper.id)); return { ...paper, roomCode: seat?.roomCode ?? null, seatNo: seat?.seatNo ?? null }; });
  const courses = (await rows(`SELECT e.id AS enrollment_id, cs.id AS class_section_id, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits
      FROM student_enrollments e JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
      WHERE e.student_id = :studentId AND e.term_id = :termId AND e.status = 'registered' ORDER BY c.code`, { studentId, termId: term.id }))
    .map((course) => {
      const check = status.find((row) => Number(row.enrollmentId) === Number(course.enrollmentId));
      const mine = papers.filter((paper) => Number(paper.classSectionId) === Number(course.classSectionId));
      const pick = (type) => mine.find((paper) => paper.examType === type) ?? null;
      return { ...course, attendancePercent: check?.attendancePercent ?? null, allowed: check ? check.allowed : true, reasons: check?.reasons ?? [], midterm: pick('midterm'), final: pick('final') };
    });
  return { student, term, courses, published: courses.some((course) => course.final), allowed: courses.filter((course) => course.allowed).length };
}

// ── EX4 seating and invigilation ─────────────────────────────────────────────

export async function allocateExamRoom(sessionId, input, actor) {
  const session = await one('SELECT * FROM exam_sessions WHERE id = :id', { id: sessionId });
  if (!session) throw notFound('Exam session');
  if (session.status === 'cancelled') throw fail(409, 'INVALID_STATE', 'Cancelled exams cannot use rooms.');
  const room = await one("SELECT id, code, exam_capacity FROM rooms WHERE id = :id AND status = 'active' AND deleted_at IS NULL", { id: input.roomId });
  if (!room) throw invalid('roomId', 'Choose an active exam room.');
  const taken = await one('SELECT id FROM exam_room_allocations WHERE exam_session_id = :sessionId AND room_id = :roomId', { sessionId, roomId: room.id });
  if (taken) throw fail(409, 'INVALID_STATE', `Room ${room.code} is already allocated to this paper.`);
  const roster = await one("SELECT COUNT(*) AS total FROM student_enrollments WHERE class_section_id = :sectionId AND status IN ('registered', 'completed')", { sectionId: session.classSectionId }, undefined, ['total']);
  const seats = Number(input.seatsAllocated ?? Math.min(Number(roster.total), Number(room.examCapacity)));
  if (seats > Number(room.examCapacity)) throw invalid('seatsAllocated', `Room ${room.code} holds only ${room.examCapacity} exam seats.`);
  const startsAt = utc(session.startsAt); const endsAt = utc(endOf(session.startsAt, session.durationMin));
  const clash = await one("SELECT id, title FROM room_bookings WHERE room_id = :roomId AND status = 'confirmed' AND starts_at < :endsAt AND ends_at > :startsAt LIMIT 1", { roomId: room.id, startsAt, endsAt });
  if (clash) throw fail(409, 'SCHEDULE_CONFLICT', `Room ${room.code} is booked at that time (${clash.title}).`);
  const id = await transaction(async (t) => {
    const bookingId = await insertRow('room_bookings', { roomId: room.id, startsAt, endsAt, bookingType: 'exam', sourceType: 'exam_session', sourceId: session.id, title: `${session.examType} examination`, bookedBy: actor.userId, status: 'confirmed' }, t);
    return insertRow('exam_room_allocations', { examSessionId: sessionId, roomId: room.id, roomBookingId: bookingId, seatsAllocated: seats }, t);
  });
  await audit({ userId: actor.userId, action: 'allocate_room', entityType: 'exam_session', entityId: sessionId, after: { roomId: room.id, seatsAllocated: seats }, context: actor.context });
  return one('SELECT * FROM exam_room_allocations WHERE id = :id', { id });
}

export const listExamAllocations = (sessionId) => rows(`SELECT a.id, a.exam_session_id, a.room_id, a.seats_allocated, r.code AS room_code, r.name AS room_name, r.exam_capacity,
  (SELECT COUNT(*) FROM exam_seats s JOIN student_enrollments y ON y.id = s.student_enrollment_id WHERE s.exam_room_allocation_id = a.id AND y.status IN ('registered', 'completed')) AS assigned_seats FROM exam_room_allocations a JOIN rooms r ON r.id = a.room_id WHERE a.exam_session_id = :sessionId ORDER BY r.code`, { sessionId });

/** Releases a room: its seats and duties are removed and the room booking is cancelled. */
export async function removeExamRoom(allocationId, actor) {
  const allocation = await one('SELECT id, exam_session_id, room_id, room_booking_id, seats_allocated FROM exam_room_allocations WHERE id = :id', { id: allocationId });
  if (!allocation) throw notFound('Room allocation');
  await transaction(async (t) => {
    await exec('DELETE FROM exam_seats WHERE exam_room_allocation_id = :id', { id: allocationId }, t);
    await exec('DELETE FROM invigilation_duties WHERE exam_room_allocation_id = :id', { id: allocationId }, t);
    await exec('DELETE FROM exam_room_allocations WHERE id = :id', { id: allocationId }, t);
    if (allocation.roomBookingId) await exec("UPDATE room_bookings SET status = 'cancelled' WHERE id = :id", { id: allocation.roomBookingId }, t);
  });
  await audit({ userId: actor.userId, action: 'release_room', entityType: 'exam_session', entityId: allocation.examSessionId, before: allocation, context: actor.context });
  return { id: Number(allocationId) };
}

/** EX4 — seats every student allowed to sit (EX2: a midterm checks holds only), room by room. */
export async function generateExamSeats(sessionId, allocationIds, actor) {
  const session = await one('SELECT * FROM exam_sessions WHERE id = :id', { id: sessionId });
  if (!session) throw notFound('Exam session');
  let roster = await rows(`SELECT e.id, e.student_id, s.registration_no FROM student_enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.class_section_id = :sectionId AND e.status IN ('registered', 'completed') ORDER BY s.registration_no`, { sectionId: session.classSectionId });
  let barred = 0;
  if (session.examType === 'final') {
    const allowed = await allowedEnrollments(session.termId, session.classSectionId);
    barred = roster.length - roster.filter((row) => allowed.has(Number(row.id))).length;
    roster = roster.filter((row) => allowed.has(Number(row.id)));
  } else {
    const held = await holdsBlocking(roster.map((row) => Number(row.studentId)), 'exams');
    barred = roster.filter((row) => held.has(Number(row.studentId))).length;
    roster = roster.filter((row) => !held.has(Number(row.studentId)));
  }
  const allocations = await rows('SELECT a.id, a.seats_allocated, r.code FROM exam_room_allocations a JOIN rooms r ON r.id = a.room_id WHERE a.exam_session_id = :sessionId AND a.id IN (:ids) ORDER BY r.code', { sessionId, ids: allocationIds });
  if (!allocations.length) throw invalid('allocationIds', 'Choose at least one room allocation.');
  const capacity = allocations.reduce((sum, row) => sum + Number(row.seatsAllocated), 0);
  if (capacity < roster.length) throw fail(409, 'CAPACITY_EXCEEDED', `The rooms seat ${capacity}; ${roster.length} students are allowed to sit. Add a room.`);
  await transaction(async (t) => {
    await exec('DELETE FROM exam_seats WHERE exam_room_allocation_id IN (SELECT id FROM exam_room_allocations WHERE exam_session_id = :sessionId)', { sessionId }, t);
    let cursor = 0;
    for (const [index, allocation] of allocations.entries()) {
      for (let seat = 1; seat <= Number(allocation.seatsAllocated) && cursor < roster.length; seat += 1, cursor += 1) {
        await insertRow('exam_seats', { examRoomAllocationId: allocation.id, studentEnrollmentId: roster[cursor].id, seatNo: `${String.fromCharCode(65 + index)}-${String(seat).padStart(3, '0')}` }, t);
      }
    }
  });
  await audit({ userId: actor.userId, action: 'generate_seating', entityType: 'exam_session', entityId: sessionId, after: { seated: roster.length, barred, allocationIds }, context: actor.context });
  return { seated: roster.length, barred, seats: await listSeats(sessionId) };
}

/** EX4 — rooms and seats for every paper that has none: the smallest free room that fits, or several when no single room does. */
export async function seatAllPapers(termId, examType, actor) {
  const papers = await rows(`SELECT x.id, c.code AS course_code, (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = x.class_section_id AND e.status IN ('registered', 'completed')) AS enrolled
    FROM exam_sessions x JOIN class_sections s ON s.id = x.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE x.term_id = :termId AND x.exam_type = :examType AND x.status <> 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM exam_seats z JOIN exam_room_allocations a ON a.id = z.exam_room_allocation_id WHERE a.exam_session_id = x.id) ORDER BY enrolled DESC, x.starts_at`, { termId, examType });
  const rooms = (await listExamRooms()).map((room) => ({ id: Number(room.id), capacity: Number(room.examCapacity) })).sort((a, b) => a.capacity - b.capacity);
  const result = { papers: 0, students: 0, barred: 0, failed: [] };
  for (const paper of papers) {
    if (!Number(paper.enrolled)) continue;
    try {
      let booked = await listExamAllocations(paper.id);
      let left = Number(paper.enrolled) - booked.reduce((sum, row) => sum + Number(row.seatsAllocated), 0);
      const fits = rooms.filter((room) => room.capacity >= left);
      const smaller = rooms.filter((room) => room.capacity < left).reverse();
      for (const room of [...fits, ...smaller]) {
        if (left <= 0) break;
        try { await allocateExamRoom(paper.id, { roomId: room.id, seatsAllocated: Math.min(left, room.capacity) }, actor); left -= room.capacity; } catch (error) { if (![409].includes(error.status)) throw error; }
      }
      booked = await listExamAllocations(paper.id);
      if (!booked.length) throw fail(409, 'CAPACITY_EXCEEDED', 'No exam room is free at that time.');
      const seated = await generateExamSeats(paper.id, booked.map((row) => row.id), actor);
      result.papers += 1; result.students += seated.seated; result.barred += seated.barred;
    } catch (error) {
      if (error.status !== 409) throw error;
      result.failed.push({ courseCode: paper.courseCode, reason: error.message });
    }
  }
  return result;
}

export const listSeats = (sessionId) => rows(`SELECT a.id AS allocation_id, r.code AS room_code, x.seat_no, s.registration_no, s.full_name FROM exam_seats x
  JOIN exam_room_allocations a ON a.id = x.exam_room_allocation_id JOIN rooms r ON r.id = a.room_id JOIN student_enrollments e ON e.id = x.student_enrollment_id
  JOIN students s ON s.id = e.student_id WHERE a.exam_session_id = :sessionId AND e.status IN ('registered', 'completed') ORDER BY r.code, x.seat_no`, { sessionId });

/** EX4 — an invigilator cannot be in two rooms at overlapping times. */
export async function assignInvigilator(allocationId, userId, role, actor) {
  const allocation = await one('SELECT a.id, x.starts_at, x.duration_min, x.id AS session_id FROM exam_room_allocations a JOIN exam_sessions x ON x.id = a.exam_session_id WHERE a.id = :id', { id: allocationId });
  if (!allocation) throw notFound('Room allocation');
  const duties = await rows(`SELECT d.exam_room_allocation_id, x.starts_at, x.duration_min, r.code AS room_code FROM invigilation_duties d JOIN exam_room_allocations a ON a.id = d.exam_room_allocation_id
    JOIN exam_sessions x ON x.id = a.exam_session_id JOIN rooms r ON r.id = a.room_id WHERE d.user_id = :userId AND x.status <> 'cancelled' AND d.exam_room_allocation_id <> :allocationId`, { userId, allocationId });
  const clash = duties.find((duty) => overlaps(duty, allocation));
  if (clash) throw fail(409, 'SCHEDULE_CONFLICT', `This person already invigilates in ${clash.roomCode} at that time (EX4).`);
  await exec('INSERT INTO invigilation_duties (exam_room_allocation_id, user_id, role) VALUES (:allocationId, :userId, :role) ON DUPLICATE KEY UPDATE role = VALUES(role)', { allocationId, userId, role });
  await audit({ userId: actor.userId, action: 'assign_invigilator', entityType: 'exam_room_allocation', entityId: allocationId, after: { userId, role }, context: actor.context });
  return one('SELECT id FROM invigilation_duties WHERE exam_room_allocation_id = :allocationId AND user_id = :userId', { allocationId, userId });
}

export async function removeInvigilator(dutyId, actor) {
  const duty = await one('SELECT * FROM invigilation_duties WHERE id = :id', { id: dutyId });
  if (!duty) throw notFound('Invigilation duty');
  await exec('DELETE FROM invigilation_duties WHERE id = :id', { id: dutyId });
  await audit({ userId: actor.userId, action: 'remove_invigilator', entityType: 'exam_room_allocation', entityId: duty.examRoomAllocationId, before: duty, context: actor.context });
  return { id: Number(dutyId) };
}

export const listInvigilators = (sessionId) => rows(`SELECT d.id, d.exam_room_allocation_id, d.user_id, d.role, u.full_name, u.email, r.code AS room_code FROM invigilation_duties d
  JOIN exam_room_allocations a ON a.id = d.exam_room_allocation_id JOIN rooms r ON r.id = a.room_id JOIN users u ON u.id = d.user_id WHERE a.exam_session_id = :sessionId ORDER BY r.code, d.role, u.full_name`, { sessionId });
