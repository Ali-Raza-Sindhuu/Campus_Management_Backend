import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { addDays, asDate, dateInWords, dateOnly, exec, fail, hhmm, insertRow, invalid, mySection, notFound, number, one, regulations, rows, today, transaction, weekday } from './shared.js';

/** Class attendance by the teacher — docs/14 TR2–TR5. Percentages follow docs/13 RG13: (present + late) ÷ (submitted − leave). */
const CORRECTION_HOURS = 48;
const CLOSED_TERMS = ['closed', 'cancelled'];

/** One row per student with attendance so far. Completed enrolments stay on the roster after results are published. */
export async function roster(sectionId) {
  const rules = await regulations();
  const floor = rules.attendanceMinPercent - rules.attendanceCondonePercent;
  const list = await rows(`SELECT e.id AS enrollment_id, e.student_id, s.registration_no, s.full_name, s.photo_file_id AS photo_version, e.enrollment_type, e.condoned_at,
      COUNT(a.id) AS held, COALESCE(SUM(m.status = 'present'), 0) AS present, COALESCE(SUM(m.status = 'late'), 0) AS late, COALESCE(SUM(m.status = 'absent'), 0) AS absent, COALESCE(SUM(m.status = 'leave'), 0) AS on_leave,
      ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(COUNT(a.id) - SUM(m.status = 'leave'), 0), 1) AS attendance_percent
    FROM student_enrollments e JOIN students s ON s.id = e.student_id
    LEFT JOIN attendance_sessions a ON a.class_section_id = e.class_section_id AND a.status IN ('submitted', 'locked')
    LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id
    WHERE e.class_section_id = :sectionId AND e.status IN ('registered', 'completed')
    GROUP BY e.id, e.student_id, s.registration_no, s.full_name, s.photo_file_id, e.enrollment_type, e.condoned_at ORDER BY s.registration_no`, { sectionId });
  return list.map((row) => {
    const percent = number(row.attendancePercent);
    const risk = percent === null || percent >= rules.attendanceMinPercent ? 'ok' : row.condonedAt ? 'condoned' : percent >= floor ? 'low' : 'short';
    return { ...row, held: Number(row.held), present: Number(row.present), late: Number(row.late), absent: Number(row.absent), onLeave: Number(row.onLeave), attendancePercent: percent, risk };
  });
}

export async function listSessions(employeeId, sectionId) {
  await mySection(employeeId, sectionId);
  const list = await rows(`SELECT a.id, a.session_date, a.start_time, a.end_time, a.topic, a.status, a.submitted_at, COUNT(m.student_enrollment_id) AS total,
      COALESCE(SUM(m.status = 'present'), 0) AS present, COALESCE(SUM(m.status = 'late'), 0) AS late, COALESCE(SUM(m.status = 'absent'), 0) AS absent, COALESCE(SUM(m.status = 'leave'), 0) AS on_leave
    FROM attendance_sessions a LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id WHERE a.class_section_id = :sectionId
    GROUP BY a.id ORDER BY a.session_date DESC, a.start_time DESC`, { sectionId });
  return list.map((row) => ({ ...row, startTime: hhmm(row.startTime), endTime: hhmm(row.endTime), total: Number(row.total), present: Number(row.present), late: Number(row.late), absent: Number(row.absent), onLeave: Number(row.onLeave), canReopen: canReopen(row) }));
}
const canReopen = (row) => row.status === 'submitted' && Boolean(row.submittedAt) && Date.now() - asDate(row.submittedAt).getTime() < CORRECTION_HOURS * 3_600_000;

/** TR15 — classes still to mark, newest first: timetabled ones up to today without a sheet, and sheets that were opened but not submitted (`sessionId`). */
export async function unmarked(employeeId, termId, { limit = 100, sectionId } = {}) {
  const slots = await rows(`SELECT ts.class_section_id, ts.day_of_week, ts.start_time, ts.end_time, r.code AS room_code, cs.code AS section_code, c.code AS course_code, c.title AS course_title,
      COALESCE(t.classes_start_on, t.starts_on) AS classes_start_on, COALESCE(t.classes_end_on, t.ends_on) AS classes_end_on
    FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id
    LEFT JOIN rooms r ON r.id = ts.room_id WHERE o.term_id = :termId AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId)
      AND NOT EXISTS (SELECT 1 FROM section_results sr WHERE sr.class_section_id = cs.id AND sr.status <> 'draft') AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.class_section_id = cs.id AND e.status = 'registered')
      ${sectionId ? 'AND cs.id = :sectionId' : ''}`, { termId, employeeId, sectionId });
  const open = (await rows(`SELECT a.id AS session_id, a.class_section_id, a.session_date AS date, a.start_time, a.end_time, r.code AS room_code, cs.code AS section_code, c.code AS course_code, c.title AS course_title
    FROM attendance_sessions a JOIN class_sections cs ON cs.id = a.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN rooms r ON r.id = a.room_id
    WHERE a.status = 'open' AND o.term_id = :termId AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId)
      AND NOT EXISTS (SELECT 1 FROM section_results sr WHERE sr.class_section_id = cs.id AND sr.status <> 'draft') ${sectionId ? 'AND cs.id = :sectionId' : ''}`, { termId, employeeId, sectionId }))
    .map((row) => ({ ...row, date: dateOnly(row.date), startTime: hhmm(row.startTime), endTime: hhmm(row.endTime) }));
  const newestFirst = (list) => list.sort((a, b) => b.date.localeCompare(a.date) || String(b.startTime).localeCompare(String(a.startTime))).slice(0, limit);
  if (!slots.length) return newestFirst(open);
  const from = dateOnly(slots[0].classesStartOn); const end = dateOnly(slots[0].classesEndOn); const now = today();
  const to = end < now ? end : now;
  const done = new Set((await rows(`SELECT class_section_id, session_date, start_time FROM attendance_sessions WHERE class_section_id IN (:ids)`, { ids: [...new Set(slots.map((slot) => slot.classSectionId))] }))
    .map((row) => `${row.classSectionId}|${dateOnly(row.sessionDate)}|${hhmm(row.startTime)}`));
  const holidays = new Set();
  for (const row of await rows("SELECT starts_on, COALESCE(ends_on, starts_on) AS ends_on FROM calendar_events WHERE category = 'holiday' AND starts_on <= :to AND COALESCE(ends_on, starts_on) >= :from", { from, to })) {
    for (let day = dateOnly(row.startsOn); day <= dateOnly(row.endsOn); day = addDays(day, 1)) holidays.add(day);
  }
  const clock = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(11, 16);
  const found = [];
  for (let day = to; day >= from && found.length < limit; day = addDays(day, -1)) {
    if (holidays.has(day)) continue;
    for (const slot of slots.filter((row) => Number(row.dayOfWeek) === weekday(day)).sort((a, b) => String(b.startTime).localeCompare(String(a.startTime)))) {
      if (day === now && hhmm(slot.startTime) > clock) continue;
      if (!done.has(`${slot.classSectionId}|${day}|${hhmm(slot.startTime)}`)) found.push({ classSectionId: slot.classSectionId, courseCode: slot.courseCode, courseTitle: slot.courseTitle, sectionCode: slot.sectionCode, date: day, startTime: hhmm(slot.startTime), endTime: hhmm(slot.endTime), roomCode: slot.roomCode });
    }
  }
  return newestFirst([...open, ...found]);
}

/** TR2, TR3 — opens a class: not in the future, inside the teaching dates, once per date and time; everyone starts present, approved leave as leave. */
export async function openSession(employeeId, sectionId, input, actor) {
  const section = await mySection(employeeId, sectionId);
  if (CLOSED_TERMS.includes(section.termStatus)) throw fail(423, 'TERM_CLOSED', `${section.termCode} is closed. Attendance is read-only.`);
  if (section.resultStatus !== 'draft') throw fail(423, 'RESULT_SUBMITTED', 'The result of this section is already submitted, so attendance is read-only.');
  if (input.sessionDate > today()) throw invalid('sessionDate', 'Attendance cannot be marked for a future date.');
  if (input.sessionDate < dateOnly(section.classesStartOn) || input.sessionDate > dateOnly(section.classesEndOn)) throw invalid('sessionDate', `Classes of ${section.termCode} run from ${dateInWords(section.classesStartOn)} to ${dateInWords(section.classesEndOn)}.`);
  if (input.endTime && input.startTime && input.endTime <= input.startTime) throw invalid('endTime', 'End time must be after the start time.');
  const same = await one('SELECT id FROM attendance_sessions WHERE class_section_id = :sectionId AND session_date = :date AND start_time <=> :time', { sectionId, date: input.sessionDate, time: input.startTime ?? null });
  if (same) throw fail(409, 'ALREADY_MARKED', 'Attendance for this class is already started.');
  if (!await one("SELECT id FROM student_enrollments WHERE class_section_id = :sectionId AND status = 'registered' LIMIT 1", { sectionId })) throw fail(409, 'INVALID_STATE', 'No students are registered in this section.');
  const id = await transaction(async (t) => {
    const slot = await one('SELECT room_id FROM timetable_slots WHERE class_section_id = :sectionId AND day_of_week = :day AND start_time <=> :time', { sectionId, day: weekday(input.sessionDate), time: input.startTime ?? null }, t);
    const sessionId = await insertRow('attendance_sessions', { classSectionId: sectionId, sessionDate: input.sessionDate, startTime: input.startTime ?? null, endTime: input.endTime ?? null, roomId: slot?.roomId ?? null, topic: input.topic || null, markedBy: actor.userId, status: 'open' }, t);
    await exec(`INSERT INTO attendance_marks (attendance_session_id, student_enrollment_id, status) SELECT :sessionId, e.id,
        IF(EXISTS (SELECT 1 FROM attendance_leave_requests l WHERE l.student_id = e.student_id AND l.class_section_id = e.class_section_id AND l.status = 'approved' AND :date BETWEEN l.from_date AND l.to_date), 'leave', 'present')
      FROM student_enrollments e WHERE e.class_section_id = :sectionId AND e.status = 'registered'`, { sessionId, date: input.sessionDate, sectionId }, t);
    return sessionId;
  });
  return sessionDetail(employeeId, id);
}

async function ownSession(employeeId, sessionId) {
  const session = await one('SELECT id, class_section_id, session_date, start_time, end_time, topic, status, submitted_at FROM attendance_sessions WHERE id = :sessionId', { sessionId });
  if (!session) throw notFound('Attendance session');
  return { session, section: await mySection(employeeId, session.classSectionId) };
}

export async function sessionDetail(employeeId, sessionId) {
  const { session, section } = await ownSession(employeeId, sessionId);
  const soFar = new Map((await roster(section.id)).map((row) => [Number(row.enrollmentId), row]));
  const marks = await rows(`SELECT m.student_enrollment_id AS enrollment_id, e.student_id, s.registration_no, s.full_name, s.photo_file_id AS photo_version, m.status, m.remarks
    FROM attendance_marks m JOIN student_enrollments e ON e.id = m.student_enrollment_id JOIN students s ON s.id = e.student_id WHERE m.attendance_session_id = :sessionId ORDER BY s.registration_no`, { sessionId });
  return { ...session, startTime: hhmm(session.startTime), endTime: hhmm(session.endTime), canReopen: canReopen(session), correctionHours: CORRECTION_HOURS, section,
    marks: marks.map((row) => ({ ...row, attendancePercent: soFar.get(Number(row.enrollmentId))?.attendancePercent ?? null, risk: soFar.get(Number(row.enrollmentId))?.risk ?? 'ok' })) };
}

/** TR4 — saves the marks; `submit` counts the class and makes it read-only. */
export async function saveSession(employeeId, sessionId, input, actor) {
  const { session } = await ownSession(employeeId, sessionId);
  if (session.status !== 'open') throw fail(409, 'INVALID_STATE', 'This class is already submitted. Reopen it to make a correction.');
  const known = new Set((await rows('SELECT student_enrollment_id FROM attendance_marks WHERE attendance_session_id = :sessionId', { sessionId })).map((row) => Number(row.studentEnrollmentId)));
  if (input.marks.some((mark) => !known.has(mark.enrollmentId))) throw invalid('marks', 'Marks must belong to students of this class.');
  await transaction(async (t) => {
    for (const mark of input.marks) await exec('UPDATE attendance_marks SET status = :status, remarks = :remarks WHERE attendance_session_id = :sessionId AND student_enrollment_id = :enrollmentId', { ...mark, remarks: mark.remarks || null, sessionId }, t);
    await exec(`UPDATE attendance_sessions SET topic = :topic, marked_by = :userId ${input.submit ? ", status = 'submitted', submitted_at = UTC_TIMESTAMP()" : ''} WHERE id = :sessionId`, { topic: input.topic || null, userId: actor.userId, sessionId }, t);
  });
  if (input.submit) await audit({ userId: actor.userId, action: 'submitted', entityType: 'attendance_session', entityId: sessionId, after: { status: 'submitted' }, context: actor.context });
  return sessionDetail(employeeId, sessionId);
}

export async function reopenSession(employeeId, sessionId, actor) {
  const { session, section } = await ownSession(employeeId, sessionId);
  if (session.status !== 'submitted') throw fail(409, 'INVALID_STATE', 'Only a submitted class can be reopened.');
  if (section.resultStatus !== 'draft') throw fail(423, 'RESULT_SUBMITTED', 'The result of this section is already submitted.');
  if (!canReopen(session)) throw fail(423, 'CORRECTION_CLOSED', `A class can be corrected for ${CORRECTION_HOURS} hours after it is submitted. Ask the Registrar.`);
  await exec("UPDATE attendance_sessions SET status = 'open' WHERE id = :sessionId", { sessionId });
  await audit({ userId: actor.userId, action: 'reopened', entityType: 'attendance_session', entityId: sessionId, before: { status: 'submitted' }, after: { status: 'open' }, context: actor.context });
  return sessionDetail(employeeId, sessionId);
}

/** Only a class that was never submitted can be discarded. */
export async function discardSession(employeeId, sessionId, actor) {
  const { session } = await ownSession(employeeId, sessionId);
  if (session.status !== 'open' || session.submittedAt) throw fail(409, 'INVALID_STATE', 'Only a class that was never submitted can be discarded.');
  await transaction(async (t) => {
    await exec('DELETE FROM attendance_marks WHERE attendance_session_id = :sessionId', { sessionId }, t);
    await exec('DELETE FROM attendance_sessions WHERE id = :sessionId', { sessionId }, t);
  });
  await audit({ userId: actor.userId, action: 'discarded', entityType: 'attendance_session', entityId: sessionId, before: { date: dateOnly(session.sessionDate) }, context: actor.context });
  return { id: Number(sessionId) };
}

export const studentLeave = (employeeId, status) => rows(`SELECT l.id, l.class_section_id, l.from_date, l.to_date, l.reason, l.status, l.review_note, l.reviewed_at, l.created_at, s.registration_no, s.full_name, s.id AS student_id, s.photo_file_id AS photo_version,
    c.code AS course_code, c.title AS course_title, cs.code AS section_code,
    (SELECT COUNT(*) FROM attendance_sessions a WHERE a.class_section_id = l.class_section_id AND a.session_date BETWEEN l.from_date AND l.to_date) AS sessions_in_range
  FROM attendance_leave_requests l JOIN students s ON s.id = l.student_id JOIN class_sections cs ON cs.id = l.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  WHERE (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId) ${status ? 'AND l.status = :status' : ''} ORDER BY l.status = 'pending' DESC, l.created_at DESC LIMIT 200`, { employeeId, status });

/** TR5 — approval turns the student's marks in the range into leave, so they no longer count against attendance. */
export async function reviewStudentLeave(employeeId, id, { decision, note }, actor) {
  const request = await one('SELECT id, student_id, class_section_id, from_date, to_date, status FROM attendance_leave_requests WHERE id = :id', { id });
  if (!request) throw notFound('Leave request');
  const section = await mySection(employeeId, request.classSectionId);
  if (request.status !== 'pending') throw fail(409, 'INVALID_STATE', 'This request is already decided.');
  if (decision === 'rejected' && !note) throw invalid('note', 'Give the student a reason.');
  if (decision === 'approved' && section.resultStatus !== 'draft') throw fail(423, 'RESULT_SUBMITTED', 'The result of this section is already submitted.');
  let changed = 0;
  await transaction(async (t) => {
    const taken = await exec('UPDATE attendance_leave_requests SET status = :decision, reviewed_by = :userId, reviewed_at = UTC_TIMESTAMP(), review_note = :note WHERE id = :id AND status = \'pending\'', { decision, userId: actor.userId, note: note || null, id }, t);
    if (!taken) throw fail(409, 'INVALID_STATE', 'This request is already decided.');
    await notifyStudent(request.studentId, { category: 'attendance', title: `Leave ${decision}`, body: note || `${dateOnly(request.fromDate)} to ${dateOnly(request.toDate)}`, link: '/student/attendance' }, t);
    if (decision === 'approved') changed = await exec(`UPDATE attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id JOIN student_enrollments e ON e.id = m.student_enrollment_id
      SET m.status = 'leave' WHERE a.class_section_id = :sectionId AND e.student_id = :studentId AND a.session_date BETWEEN :from AND :to AND m.status = 'absent'`, { sectionId: request.classSectionId, studentId: request.studentId, from: dateOnly(request.fromDate), to: dateOnly(request.toDate) }, t);
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'attendance_leave_request', entityId: id, after: { note, changed }, context: actor.context });
  return { id: Number(id), status: decision, changed };
}

/** A student's own leave requests, newest first. */
export const ownLeave = (userId) => rows(`SELECT l.id, l.class_section_id, l.from_date, l.to_date, l.reason, l.status, l.review_note, l.reviewed_at, l.created_at, c.code AS course_code, c.title AS course_title
  FROM attendance_leave_requests l JOIN students s ON s.id = l.student_id JOIN class_sections cs ON cs.id = l.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  WHERE s.user_id = :userId ORDER BY l.created_at DESC LIMIT 50`, { userId });
