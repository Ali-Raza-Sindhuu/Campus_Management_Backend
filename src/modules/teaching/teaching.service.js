import { audit } from '../identity/index.js';
import { sectionResultDetail } from '../exams/exams.service.js';
import * as attendance from './attendance.service.js';
import { addDays, asDate, currentTerm, dateOnly, exec, fail, fromLocal, hhmm, insertRow, invalid, me, mySection, myTerms, notFound, number, one, regulations, rows, today, utc, weekday, transaction } from './shared.js';

/** Teacher portal — docs/14 §Teacher (T-01 … T-15), rules TR1–TR10. */
export { me, myTerms };

const SECTION_SQL = `SELECT cs.id, cs.code AS section_code, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits, b.code AS batch_code, o.term_id,
    COALESCE(r.status, 'draft') AS result_status, r.return_note, sch.status AS scheme_status,
    (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = cs.id AND e.status IN ('registered', 'completed')) AS students,
    (SELECT COUNT(*) FROM attendance_sessions a WHERE a.class_section_id = cs.id AND a.status IN ('submitted', 'locked')) AS sessions_held,
    (SELECT ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(SUM(m.status <> 'leave'), 0), 1) FROM attendance_sessions a JOIN attendance_marks m ON m.attendance_session_id = a.id WHERE a.class_section_id = cs.id AND a.status IN ('submitted', 'locked')) AS attendance_average,
    (SELECT COUNT(*) FROM assessment_components k WHERE k.scheme_id = sch.id) AS component_count,
    (SELECT COUNT(*) FROM assessment_components k WHERE k.scheme_id = sch.id AND k.is_published = 1) AS published_components
  FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id
  LEFT JOIN section_results r ON r.class_section_id = cs.id LEFT JOIN assessment_schemes sch ON sch.class_section_id = cs.id
  WHERE (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId) AND cs.status <> 'cancelled'`;
const COUNTS = ['credits', 'students', 'sessionsHeld', 'attendanceAverage', 'componentCount', 'publishedComponents'];
const slotsOf = (employeeId, termId) => rows(`SELECT ts.id, ts.class_section_id, ts.day_of_week, ts.start_time, ts.end_time, ts.slot_type, r.code AS room_code, cs.code AS section_code, c.code AS course_code, c.title AS course_title, b.code AS batch_code,
    (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = cs.id AND e.status IN ('registered', 'completed')) AS students
  FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN batches b ON b.id = o.offered_for_batch_id LEFT JOIN rooms r ON r.id = ts.room_id
  WHERE o.term_id = :termId AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId) ORDER BY ts.day_of_week, ts.start_time`, { employeeId, termId }, undefined, ['students', 'dayOfWeek'])
  .then((list) => list.map((slot) => ({ ...slot, startTime: hhmm(slot.startTime), endTime: hhmm(slot.endTime) })));

export async function sections(employeeId, termId) {
  const term = await currentTerm(employeeId, termId);
  const minPercent = (await regulations()).attendanceMinPercent;
  if (!term) return { term: null, minPercent, sections: [] };
  const [list, slots] = await Promise.all([rows(`${SECTION_SQL} AND o.term_id = :termId ORDER BY c.code, cs.code`, { employeeId, termId: term.id }, undefined, COUNTS), slotsOf(employeeId, term.id)]);
  return { term, minPercent, sections: list.map((row) => ({ ...row, slots: slots.filter((slot) => Number(slot.classSectionId) === Number(row.id)) })) };
}

export async function timetable(employeeId, termId) {
  const term = await currentTerm(employeeId, termId);
  return { term, slots: term ? await slotsOf(employeeId, term.id) : [], duties: await duties(employeeId) };
}

/** Exam papers this person invigilates, from today onwards. */
export async function duties(employeeId) {
  return rows(`SELECT d.id, d.role, x.exam_type, x.starts_at, x.duration_min, r.code AS room_code, c.code AS course_code, c.title AS course_title, cs.code AS section_code,
      (SELECT COUNT(*) FROM exam_seats z WHERE z.exam_room_allocation_id = a.id) AS seats
    FROM invigilation_duties d JOIN exam_room_allocations a ON a.id = d.exam_room_allocation_id JOIN exam_sessions x ON x.id = a.exam_session_id JOIN rooms r ON r.id = a.room_id
    JOIN class_sections cs ON cs.id = x.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    JOIN employees e ON e.user_id = d.user_id WHERE e.id = :employeeId AND x.status <> 'cancelled' AND x.starts_at >= :from ORDER BY x.starts_at`, { employeeId, from: fromLocal(today(), '00:00') });
}

/** T-01 chart — attendance of the teacher's own sections per week (Monday to Sunday), oldest first. */
const weeklyAttendance = (employeeId, termId) => rows(`SELECT DATE_FORMAT(DATE_SUB(a.session_date, INTERVAL WEEKDAY(a.session_date) DAY), '%Y-%m-%d') AS week_start,
    COUNT(DISTINCT a.id) AS classes, ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(SUM(m.status <> 'leave'), 0), 1) AS percent
  FROM attendance_sessions a JOIN class_sections cs ON cs.id = a.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN attendance_marks m ON m.attendance_session_id = a.id
  WHERE o.term_id = :termId AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId) AND a.status IN ('submitted', 'locked') GROUP BY week_start ORDER BY week_start`, { employeeId, termId }, undefined, ['classes', 'percent']);

/** T-01 — everything the teacher must act on today. */
export async function dashboard(employee) {
  const { term, minPercent, sections: mine } = await sections(employee.id);
  if (!term) return { employee, term: null, minPercent, kpis: { sections: 0, students: 0, credits: 0, attendanceAverage: null, classesMarked: 0, classesHeld: 0, resultsSubmitted: 0, resultsTotal: 0 }, today: [], slots: [], weekly: [], sections: [], unmarked: { total: 0, rows: [] }, duties: [], tasks: [], limits: null };
  const now = today();
  const week = await slotsOf(employee.id, term.id);
  const slots = week.filter((slot) => slot.dayOfWeek === weekday(now));
  const bounds = await one('SELECT COALESCE(classes_start_on, starts_on) AS start_date, COALESCE(classes_end_on, ends_on) AS end_date, result_publish_on, final_start, final_end FROM terms WHERE id = :id', { id: term.id });
  const inClasses = dateOnly(bounds.startDate) <= now && dateOnly(bounds.endDate) >= now;
  const sessionsToday = inClasses && slots.length ? await rows('SELECT id, class_section_id, start_time, status FROM attendance_sessions WHERE session_date = :now AND class_section_id IN (:ids)', { now, ids: slots.map((slot) => slot.classSectionId) }) : [];
  const [unmarked, leave, advising, upcoming, load, weekly] = await Promise.all([
    attendance.unmarked(employee.id, term.id, { limit: 1000 }),
    attendance.studentLeave(employee.id, 'pending'),
    advisingRequests(employee.id, 'pending'),
    duties(employee.id),
    one('SELECT r.max_credit_hours FROM teaching_load_rules r JOIN employees e ON e.designation_id = r.designation_id WHERE e.id = :id LIMIT 1', { id: employee.id }),
    weeklyAttendance(employee.id, term.id),
  ]);
  const measured = mine.filter((row) => row.attendanceAverage !== null);
  const graded = mine.filter((row) => row.students > 0);
  const toGrade = graded.filter((row) => row.resultStatus === 'draft');
  const marked = mine.reduce((sum, row) => sum + row.sessionsHeld, 0);
  const tasks = [
    unmarked.length && { key: 'attendance', count: unmarked.length, label: unmarked.length === 1 ? 'class without attendance' : 'classes without attendance', to: '/teacher/attendance' },
    leave.length && { key: 'leave', count: leave.length, label: leave.length === 1 ? 'student leave request' : 'student leave requests', to: '/teacher/attendance?view=leave' },
    advising.length && { key: 'advising', count: advising.length, label: advising.length === 1 ? 'course change request from an advisee' : 'course change requests from advisees', to: '/teacher/advisees?view=requests' },
    toGrade.length && ['exams', 'closed'].includes(term.status) && { key: 'results', count: toGrade.length, label: toGrade.length === 1 ? 'result to submit' : 'results to submit', to: '/teacher/results' },
  ].filter(Boolean);
  return {
    employee, term: { ...term, ...bounds }, minPercent, inClasses,
    kpis: { sections: mine.length, students: mine.reduce((sum, row) => sum + row.students, 0), credits: mine.reduce((sum, row) => sum + row.credits, 0), maxCredits: number(load?.maxCreditHours),
      classesMarked: marked, classesHeld: marked + unmarked.length, resultsSubmitted: graded.length - toGrade.length, resultsTotal: graded.length,
      attendanceAverage: measured.length ? Math.round((measured.reduce((sum, row) => sum + row.attendanceAverage, 0) / measured.length) * 10) / 10 : null },
    today: inClasses ? slots.map((slot) => { const session = sessionsToday.find((row) => Number(row.classSectionId) === Number(slot.classSectionId) && hhmm(row.startTime) === slot.startTime); return { ...slot, sessionId: session?.id ?? null, sessionStatus: session?.status ?? null }; }) : [],
    slots: week, weekly, sections: mine, unmarked: { total: unmarked.length, rows: unmarked.slice(0, 5) }, duties: upcoming, tasks,
  };
}

/** T-03 — section workspace: header, roster with attendance and marks so far. */
export async function sectionDetail(employeeId, sectionId) {
  const section = await mySection(employeeId, sectionId);
  const [roster, result, slots] = await Promise.all([attendance.roster(sectionId), sectionResultDetail(sectionId), slotsOf(employeeId, section.termId)]);
  const marks = new Map(result.students.map((row) => [Number(row.enrollmentId), row]));
  return { ...section, minPercent: (await regulations()).attendanceMinPercent, schemeStatus: result.schemeStatus, slots: slots.filter((slot) => Number(slot.classSectionId) === Number(sectionId)),
    roster: roster.map((row) => { const mark = marks.get(Number(row.enrollmentId)); return { ...row, totalPercent: mark?.totalPercent ?? null, missing: mark?.missing ?? null }; }) };
}

export async function results(employeeId, sectionId) {
  await mySection(employeeId, sectionId);
  return sectionResultDetail(sectionId);
}

export async function assertComponent(employeeId, componentId) {
  const component = await one('SELECT s.class_section_id FROM assessment_components k JOIN assessment_schemes s ON s.id = k.scheme_id WHERE k.id = :componentId', { componentId });
  if (!component) throw notFound('Assessment');
  await mySection(employeeId, component.classSectionId);
}

/** TR1 — a photo is visible to a teacher only for students they teach or advise. */
export async function assertStudent(employeeId, studentId) {
  const found = await one(`SELECT s.id FROM students s WHERE s.id = :studentId AND (
      EXISTS (SELECT 1 FROM student_enrollments e JOIN class_sections cs ON cs.id = e.class_section_id WHERE e.student_id = s.id AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId))
      OR EXISTS (SELECT 1 FROM batch_sections b WHERE b.id = s.batch_section_id AND b.advisor_employee_id = :employeeId))`, { employeeId, studentId });
  if (!found) throw fail(403, 'FORBIDDEN', 'This student is not in your sections or advisees.');
}

// ── TR6, TR9 advising ────────────────────────────────────────────────────────

const ADVISEE_SQL = `SELECT s.id, s.registration_no, s.full_name, s.photo_file_id AS photo_version, (SELECT COUNT(*) FROM student_terms st WHERE st.student_id = s.id) AS current_semester, s.status, s.academic_standing, s.cgpa, s.phone, u.email, b.code AS batch_code, bs.code AS batch_section, p.code AS program_code,
    s.earned_credits,
    (SELECT COUNT(*) FROM student_holds h WHERE h.student_id = s.id AND h.released_at IS NULL) AS holds
  FROM students s JOIN batch_sections bs ON bs.id = s.batch_section_id JOIN batches b ON b.id = bs.batch_id JOIN programs p ON p.id = b.program_id LEFT JOIN users u ON u.id = s.user_id
  WHERE bs.advisor_employee_id = :employeeId AND s.status IN ('active', 'on_leave')`;

export async function advisees(employeeId) {
  const list = await rows(`${ADVISEE_SQL} ORDER BY b.code, s.registration_no`, { employeeId }, undefined, ['cgpa', 'earnedCredits', 'holds', 'currentSemester']);
  if (!list.length) return [];
  const low = await rows(`SELECT x.student_id, SUM(x.percent < :min) AS low FROM (SELECT e.student_id, e.id, 100 * SUM(m.status IN ('present', 'late')) / NULLIF(SUM(m.status <> 'leave'), 0) AS percent
      FROM student_enrollments e JOIN attendance_marks m ON m.student_enrollment_id = e.id JOIN attendance_sessions a ON a.id = m.attendance_session_id AND a.status IN ('submitted', 'locked')
      WHERE e.student_id IN (:ids) AND e.status = 'registered' GROUP BY e.id, e.student_id) x GROUP BY x.student_id`, { ids: list.map((row) => row.id), min: (await one("SELECT JSON_VALUE(value, '$.attendanceMinPercent') AS min FROM settings WHERE `key` = 'academic.regulations'"))?.min ?? 75 }, undefined, ['low']);
  const byStudent = new Map(low.map((row) => [Number(row.studentId), row.low]));
  return list.map((row) => ({ ...row, lowAttendance: byStudent.get(Number(row.id)) ?? 0 }));
}

export async function advisee(employeeId, studentId) {
  const student = await one(`${ADVISEE_SQL} AND s.id = :studentId`, { employeeId, studentId }, undefined, ['cgpa', 'earnedCredits', 'holds', 'currentSemester']);
  if (!student) throw fail(403, 'FORBIDDEN', 'This student is not one of your advisees.');
  const [terms, courses, holds] = await Promise.all([
    rows('SELECT t.code AS term_code, r.sgpa, r.cgpa, r.attempted_credits, r.earned_credits FROM term_results r JOIN terms t ON t.id = r.term_id WHERE r.student_id = :studentId ORDER BY t.starts_on', { studentId }),
    rows(`SELECT e.id, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits, emp.full_name AS instructor_name, t.code AS term_code,
        ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(SUM(m.status <> 'leave'), 0), 1) AS attendance_percent
      FROM student_enrollments e JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = e.term_id
      LEFT JOIN employees emp ON emp.id = cs.instructor_employee_id LEFT JOIN attendance_sessions a ON a.class_section_id = cs.id AND a.status IN ('submitted', 'locked') LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id
      WHERE e.student_id = :studentId AND e.status = 'registered' GROUP BY e.id ORDER BY t.starts_on, c.code`, { studentId }),
    rows('SELECT hold_type, reason, placed_at FROM student_holds WHERE student_id = :studentId AND released_at IS NULL', { studentId }),
  ]);
  return { ...student, minPercent: (await regulations()).attendanceMinPercent, terms, courses, activeHolds: holds };
}

export const advisingRequests = (employeeId, status) => rows(`SELECT q.id, q.action, q.reason, q.status, q.advisor_status, q.advisor_note, q.review_note, q.created_at, s.id AS student_id, s.registration_no, s.full_name, s.cgpa, t.code AS term_code,
    c.code AS course_code, c.title AS course_title, cs.code AS section_code, c2.code AS to_course_code, c2.title AS to_course_title, cs2.code AS to_section_code,
    (SELECT COALESCE(SUM(k.credit_hours_theory + k.credit_hours_lab), 0) FROM student_enrollments e JOIN class_sections z ON z.id = e.class_section_id JOIN course_offerings y ON y.id = z.course_offering_id JOIN courses k ON k.id = y.course_id WHERE e.student_id = s.id AND e.term_id = q.term_id AND e.status = 'registered') AS registered_credits
  FROM add_drop_requests q JOIN students s ON s.id = q.student_id JOIN batch_sections bs ON bs.id = s.batch_section_id JOIN terms t ON t.id = q.term_id
  JOIN class_sections cs ON cs.id = q.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN class_sections cs2 ON cs2.id = q.to_class_section_id LEFT JOIN course_offerings o2 ON o2.id = cs2.course_offering_id LEFT JOIN courses c2 ON c2.id = o2.course_id
  WHERE bs.advisor_employee_id = :employeeId ${status ? "AND q.status = 'pending' AND q.advisor_status = :status" : ''} ORDER BY q.advisor_status = 'pending' DESC, q.created_at DESC LIMIT 200`, { employeeId, status }, undefined, ['cgpa', 'registeredCredits']);

/** TR6 — the advisor recommends; the Registrar still takes the decision. */
export async function recommend(employeeId, id, { decision, note }, actor) {
  const request = (await advisingRequests(employeeId)).find((row) => Number(row.id) === Number(id));
  if (!request) throw fail(403, 'FORBIDDEN', 'This request is not from one of your advisees.');
  if (request.status !== 'pending' || request.advisorStatus !== 'pending') throw fail(409, 'INVALID_STATE', 'This request already has your answer.');
  if (decision === 'not_recommended' && !note) throw invalid('note', 'Say why you do not recommend it.');
  await exec("UPDATE add_drop_requests SET advisor_status = :decision, advisor_note = :note, advisor_user_id = :userId, advisor_at = UTC_TIMESTAMP() WHERE id = :id AND status = 'pending'", { decision, note: note || null, userId: actor.userId, id });
  await audit({ userId: actor.userId, action: decision, entityType: 'add_drop_request', entityId: id, after: { note }, context: actor.context });
  return { id: Number(id), advisorStatus: decision };
}

export const supervisions = (employeeId) => rows(`SELECT v.id, v.title, v.status, v.supervisor_employee_id = :employeeId AS is_main, s.registration_no, s.full_name FROM thesis_supervisions v JOIN students s ON s.id = v.student_id
  WHERE v.supervisor_employee_id = :employeeId OR v.co_supervisor_employee_id = :employeeId ORDER BY v.status, v.id DESC`, { employeeId });

// ── TR10 posts ───────────────────────────────────────────────────────────────

const POST_SQL = `SELECT p.id, p.class_section_id, p.kind, p.title, p.body, p.link_url, p.is_pinned, p.created_at, u.full_name AS posted_by_name, c.code AS course_code, c.title AS course_title, cs.code AS section_code
  FROM section_posts p JOIN users u ON u.id = p.posted_by JOIN class_sections cs ON cs.id = p.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id`;
export async function listPosts(employeeId, sectionId) {
  await mySection(employeeId, sectionId);
  return rows(`${POST_SQL} WHERE p.class_section_id = :sectionId ORDER BY p.is_pinned DESC, p.created_at DESC`, { sectionId });
}
export async function savePost(employeeId, sectionId, input, actor) {
  await mySection(employeeId, sectionId);
  if (input.kind === 'material' && !input.linkUrl && !input.body) throw invalid('linkUrl', 'Add a link or write the material.');
  const id = await insertRow('section_posts', { classSectionId: sectionId, kind: input.kind, title: input.title, body: input.body || null, linkUrl: input.linkUrl || null, isPinned: input.isPinned ? 1 : 0, postedBy: actor.userId });
  await audit({ userId: actor.userId, action: 'create', entityType: 'section_post', entityId: id, after: { title: input.title, kind: input.kind }, context: actor.context });
  return one(`${POST_SQL} WHERE p.id = :id`, { id });
}
export async function removePost(employeeId, id, actor) {
  const post = await one('SELECT id, class_section_id, title FROM section_posts WHERE id = :id', { id });
  if (!post) throw notFound('Post');
  await mySection(employeeId, post.classSectionId);
  await exec('DELETE FROM section_posts WHERE id = :id', { id });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'section_post', entityId: id, before: { title: post.title }, context: actor.context });
  return { id: Number(id) };
}
/** Student side: posts of the sections they are enrolled in. */
export const studentPosts = (userId, sectionId) => rows(`${POST_SQL} JOIN student_enrollments e ON e.class_section_id = p.class_section_id AND e.status IN ('registered', 'completed') JOIN students s ON s.id = e.student_id
  WHERE s.user_id = :userId ${sectionId ? 'AND p.class_section_id = :sectionId' : ''} ORDER BY p.is_pinned DESC, p.created_at DESC LIMIT 100`, { userId, sectionId });

// ── TR7 room booking ─────────────────────────────────────────────────────────

const TEACHING_ROOMS = ['classroom', 'lecture_hall', 'computer_lab', 'lab', 'seminar_room', 'meeting_room'];
const MAX_AHEAD_DAYS = 60;
function checkWindow({ date, startTime, endTime }) {
  if (endTime <= startTime) throw invalid('endTime', 'End time must be after the start time.');
  if (startTime < '08:00' || endTime > '20:00') throw invalid('startTime', 'Rooms can be booked from 08:00 to 20:00.');
  if (new Date(`${date}T${startTime}:00+05:00`) < new Date()) throw invalid('date', 'Choose a time in the future.');
  if (date > addDays(today(), MAX_AHEAD_DAYS)) throw invalid('date', `Rooms can be booked up to ${MAX_AHEAD_DAYS} days ahead.`);
}
/** Free = no confirmed booking and no timetabled class of a term that teaches on that date. */
export async function freeRooms(input, t) {
  checkWindow(input);
  const { date, startTime, endTime, capacity = 1, roomId } = input;
  return rows(`SELECT r.id, r.code, r.name, r.room_type, r.capacity, b.name AS building_name FROM rooms r LEFT JOIN floors f ON f.id = r.floor_id LEFT JOIN buildings b ON b.id = f.building_id
    WHERE r.status = 'active' AND r.deleted_at IS NULL AND r.is_bookable = 1 AND r.room_type IN (:types) AND r.capacity >= :capacity ${roomId ? 'AND r.id = :roomId' : ''}
      AND NOT EXISTS (SELECT 1 FROM room_bookings k WHERE k.room_id = r.id AND k.status = 'confirmed' AND k.starts_at < :endsAt AND k.ends_at > :startsAt)
      AND NOT EXISTS (SELECT 1 FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms t ON t.id = o.term_id
        WHERE ts.room_id = r.id AND ts.day_of_week = :day AND ts.start_time < :endTime AND ts.end_time > :startTime AND :date BETWEEN COALESCE(t.classes_start_on, t.starts_on) AND COALESCE(t.classes_end_on, t.ends_on))
    ORDER BY r.capacity, r.code LIMIT 60`, { types: TEACHING_ROOMS, capacity, roomId, startsAt: fromLocal(date, startTime), endsAt: fromLocal(date, endTime), day: weekday(date), startTime, endTime, date }, t, ['capacity']);
}
export async function bookRoom(employee, input, actor) {
  checkWindow(input);
  const { id, room } = await transaction(async (t) => {
    // The row lock makes two people asking for the same room wait for each other.
    const locked = await one('SELECT id, code FROM rooms WHERE id = :id FOR UPDATE', { id: input.roomId }, t);
    const [free] = locked ? await freeRooms({ ...input, capacity: 1 }, t) : [];
    if (!free) throw fail(409, 'SCHEDULE_CONFLICT', 'This room is no longer free at that time. Search again.');
    return { room: free, id: await insertRow('room_bookings', { roomId: free.id, startsAt: fromLocal(input.date, input.startTime), endsAt: fromLocal(input.date, input.endTime), bookingType: input.purpose, sourceType: 'employee', sourceId: employee.id, title: input.title, bookedBy: actor.userId, status: 'confirmed' }, t) };
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'room_booking', entityId: id, after: { room: room.code, ...input }, context: actor.context });
  return { id, roomCode: room.code };
}
export const myBookings = (employeeId) => rows(`SELECT k.id, k.starts_at, k.ends_at, k.booking_type, k.title, k.status, r.code AS room_code, r.name AS room_name, k.starts_at > UTC_TIMESTAMP() AS is_upcoming FROM room_bookings k JOIN rooms r ON r.id = k.room_id
  WHERE k.source_type = 'employee' AND k.source_id = :employeeId ORDER BY k.starts_at DESC LIMIT 100`, { employeeId });
export async function cancelBooking(employeeId, id, actor) {
  const booking = await one("SELECT id, starts_at, status FROM room_bookings WHERE id = :id AND source_type = 'employee' AND source_id = :employeeId", { id, employeeId });
  if (!booking) throw notFound('Booking');
  if (booking.status !== 'confirmed' || asDate(booking.startsAt) < new Date()) throw fail(409, 'INVALID_STATE', 'Only an upcoming booking can be cancelled.');
  await exec("UPDATE room_bookings SET status = 'cancelled' WHERE id = :id", { id });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'room_booking', entityId: id, context: actor.context });
  return { id: Number(id) };
}

// ── TR8 self-service ─────────────────────────────────────────────────────────

const MONEY = ['gross', 'deductions', 'tax', 'net', 'amount', 'paidDays', 'absentDays'];
export const payslips = (employeeId) => rows(`SELECT p.id, p.payslip_no, r.month AS payroll_month, p.gross, p.deductions, p.tax, p.net, p.paid_days, p.absent_days FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id
  WHERE p.employee_id = :employeeId AND p.status = 'posted' ORDER BY r.month DESC`, { employeeId }, undefined, MONEY);
export async function payslip(employeeId, id) {
  const slip = await one(`SELECT p.id, p.payslip_no, r.month AS payroll_month, p.gross, p.deductions, p.tax, p.net, p.paid_days, p.absent_days, e.employee_no, e.full_name, g.title AS designation_title, d.name AS department_name, e.bank_name, RIGHT(e.bank_iban, 4) AS iban_last4
    FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id JOIN employees e ON e.id = p.employee_id LEFT JOIN designations g ON g.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id
    WHERE p.id = :id AND p.employee_id = :employeeId AND p.status = 'posted'`, { id, employeeId }, undefined, MONEY);
  if (!slip) throw notFound('Payslip');
  return { ...slip, lines: await rows('SELECT line_code, description, line_type, amount FROM payslip_lines WHERE payslip_id = :id ORDER BY line_type, id', { id }, undefined, MONEY) };
}
export async function myAttendance(employeeId, month) {
  const list = await rows("SELECT attendance_date, check_in, check_out, status, note FROM staff_attendance WHERE employee_id = :employeeId AND DATE_FORMAT(attendance_date, '%Y-%m') = :month ORDER BY attendance_date", { employeeId, month });
  const counts = { present: 0, late: 0, absent: 0, on_leave: 0 };
  for (const row of list) counts[row.status] += 1;
  return { month, counts, days: list.map((row) => ({ ...row, checkIn: hhmm(row.checkIn), checkOut: hhmm(row.checkOut) })) };
}
export async function profile(employee) {
  const [record, qualifications] = await Promise.all([
    one(`SELECT e.employee_no, e.full_name, e.phone, e.personal_email, e.joining_date, e.employment_type, e.status, u.email, d.name AS department_name, g.title AS designation_title, m.full_name AS reports_to, r.code AS office_room
      FROM employees e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN designations g ON g.id = e.designation_id LEFT JOIN employees m ON m.id = e.reporting_to_employee_id LEFT JOIN rooms r ON r.id = e.office_room_id WHERE e.id = :id`, { id: employee.id }),
    rows('SELECT * FROM employee_qualifications WHERE employee_id = :id ORDER BY id DESC', { id: employee.id }),
  ]);
  return { ...record, qualifications };
}
