import { audit } from '../identity/index.js';
import { dateInWords, dateOnly, exec, fail, insertRow, invalid, notFound, one, regulations, rows, studentByUser, transaction } from './shared.js';

/** Attendance and exam eligibility — docs/13 RG13 (percentage) and RG14 (eligible / condonable / SA / condoned). */

/** Per-enrolment attendance for a term: (present + late) ÷ (submitted sessions − leave). */
const ATTENDANCE_SQL = `SELECT e.id AS enrollment_id, e.student_id, s.registration_no, s.full_name, b.code AS batch_code, cs.id AS class_section_id, cs.code AS section_code,
    c.code AS course_code, c.title AS course_title, e.condoned_at, e.condone_note, cu.username AS condoned_by_username,
    COUNT(a.id) AS sessions_held, COALESCE(SUM(m.status = 'present'), 0) AS present, COALESCE(SUM(m.status = 'late'), 0) AS late,
    COALESCE(SUM(m.status = 'absent'), 0) AS absent, COALESCE(SUM(m.status = 'leave'), 0) AS leave_count,
    ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(COUNT(a.id) - SUM(m.status = 'leave'), 0), 1) AS attendance_percent
  FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN batches b ON b.id = s.batch_id
  JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN attendance_sessions a ON a.class_section_id = cs.id AND a.status IN ('submitted', 'locked')
  LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id
  LEFT JOIN users cu ON cu.id = e.condoned_by`;
const GROUP = 'GROUP BY e.id, e.student_id, s.registration_no, s.full_name, b.code, cs.id, cs.code, c.code, c.title, e.condoned_at, e.condone_note, cu.username';

function classify(row, rules) {
  const percent = row.attendancePercent === null || row.attendancePercent === undefined ? null : Number(row.attendancePercent);
  const floor = rules.attendanceMinPercent - rules.attendanceCondonePercent;
  let eligibility = 'eligible';
  if (percent !== null && percent < rules.attendanceMinPercent) eligibility = row.condonedAt ? 'condoned' : percent >= floor ? 'condonable' : 'short';
  return { ...row, attendancePercent: percent, eligibility };
}

/** RG14 — for Exams and A-244: every registered enrolment of a term with its eligibility. */
export async function examEligibility({ termId, sectionId, eligibility } = {}) {
  const rules = await regulations();
  const list = (await rows(`${ATTENDANCE_SQL} WHERE e.term_id = :termId AND e.status = 'registered' ${sectionId ? 'AND cs.id = :sectionId' : ''} ${GROUP} ORDER BY s.registration_no`, { termId, sectionId }))
    .map((row) => classify(row, rules))
    .sort((x, y) => (x.attendancePercent ?? 101) - (y.attendancePercent ?? 101));
  const counts = { eligible: 0, condonable: 0, short: 0, condoned: 0 };
  for (const row of list) counts[row.eligibility] += 1;
  return { rules: { minPercent: rules.attendanceMinPercent, condonePercent: rules.attendanceCondonePercent }, counts, rows: eligibility ? list.filter((row) => row.eligibility === eligibility) : list };
}

export async function condone(enrollmentId, note, actor) {
  const rules = await regulations();
  const [row] = (await rows(`${ATTENDANCE_SQL} WHERE e.id = :enrollmentId ${GROUP}`, { enrollmentId })).map((item) => classify(item, rules));
  if (!row) throw notFound('Enrollment');
  if (row.eligibility === 'condoned') throw fail(409, 'INVALID_STATE', 'Attendance for this course is already condoned.');
  if (row.eligibility !== 'condonable') {
    throw fail(409, 'NOT_CONDONABLE', row.eligibility === 'eligible' ? 'The student already meets the attendance requirement.'
      : `Only attendance from ${rules.attendanceMinPercent - rules.attendanceCondonePercent}% to below ${rules.attendanceMinPercent}% can be condoned (this is ${row.attendancePercent}%).`);
  }
  await exec('UPDATE student_enrollments SET condoned_by = :userId, condoned_at = NOW(), condone_note = :note WHERE id = :id', { userId: actor.userId, note, id: enrollmentId });
  await audit({ userId: actor.userId, action: 'condone_attendance', entityType: 'student_enrollment', entityId: enrollmentId, after: { percent: row.attendancePercent, note }, context: actor.context });
  return { id: enrollmentId, eligibility: 'condoned' };
}

export async function bySection(termId) {
  const rules = await regulations();
  const perStudent = (await rows(`${ATTENDANCE_SQL} WHERE e.term_id = :termId AND e.status = 'registered' ${GROUP}`, { termId })).map((row) => classify(row, rules));
  const sections = await rows(`SELECT cs.id AS class_section_id, cs.code AS section_code, c.code AS course_code, c.title AS course_title, b.code AS batch_code, emp.full_name AS instructor_name,
      (SELECT COUNT(*) FROM attendance_sessions a WHERE a.class_section_id = cs.id AND a.status IN ('submitted', 'locked')) AS sessions_held,
      (SELECT MAX(a.session_date) FROM attendance_sessions a WHERE a.class_section_id = cs.id) AS last_marked
    FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id
    LEFT JOIN employees emp ON emp.id = cs.instructor_employee_id WHERE o.term_id = :termId AND cs.status = 'active' ORDER BY b.code, c.code`, { termId });
  return sections.map((section) => {
    const mine = perStudent.filter((row) => Number(row.classSectionId) === Number(section.classSectionId));
    const measured = mine.filter((row) => row.attendancePercent !== null);
    return { ...section, enrolledStudents: mine.length, averageAttendance: measured.length ? Math.round((measured.reduce((sum, row) => sum + row.attendancePercent, 0) / measured.length) * 10) / 10 : null,
      belowCount: mine.filter((row) => ['condonable', 'short'].includes(row.eligibility)).length };
  });
}

export async function sectionRoster(sectionId) {
  const section = await one('SELECT o.term_id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id WHERE cs.id = :sectionId', { sectionId });
  if (!section) throw notFound('Class section');
  return (await examEligibility({ termId: section.termId, sectionId })).rows;
}

/** S-05 — the student's own attendance with eligibility. */
export async function myAttendance(userId, termId) {
  const studentId = await studentByUser(userId);
  const rules = await regulations();
  const list = (await rows(`${ATTENDANCE_SQL} WHERE e.student_id = :studentId AND e.term_id = :termId AND e.status IN ('registered', 'completed') ${GROUP} ORDER BY c.code`, { studentId, termId })).map((row) => classify(row, rules));
  return { rules: { minPercent: rules.attendanceMinPercent, condonePercent: rules.attendanceCondonePercent }, rows: list };
}

/** TR12 — only classes the teacher has submitted; one that is open or reopened is not shown. */
export async function myAttendanceDetail(userId, sectionId) {
  const studentId = await studentByUser(userId);
  return rows(`SELECT a.id, a.session_date, a.start_time, a.end_time, a.topic, a.status, m.status AS attendance_status, m.remarks
    FROM attendance_sessions a JOIN student_enrollments e ON e.class_section_id = a.class_section_id AND e.student_id = :studentId AND e.status IN ('registered', 'completed')
    LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id
    WHERE a.class_section_id = :sectionId AND a.status IN ('submitted', 'locked') ORDER BY a.session_date DESC, a.start_time DESC`, { studentId, sectionId });
}

/** TR11 — leave is asked for days inside the teaching dates, once for the same days of a course. */
export async function requestLeave(userId, input) {
  const studentId = await studentByUser(userId);
  if (input.fromDate > input.toDate) throw invalid('toDate', 'End date must be on or after start date.');
  return transaction(async (t) => {
    // The row lock makes a double click wait, so the second request sees the first.
    const course = await one(`SELECT e.id, COALESCE(t.classes_start_on, t.starts_on) AS first_day, COALESCE(t.classes_end_on, t.ends_on) AS last_day
      FROM student_enrollments e JOIN terms t ON t.id = e.term_id WHERE e.student_id = :studentId AND e.class_section_id = :sectionId AND e.status = 'registered' FOR UPDATE`, { studentId, sectionId: input.classSectionId }, t);
    if (!course) throw invalid('classSectionId', 'Choose one of your registered courses.');
    const [first, last] = [dateOnly(course.firstDay), dateOnly(course.lastDay)];
    if (input.fromDate < first) throw invalid('fromDate', `Classes of this term start on ${dateInWords(first)}.`);
    if (input.toDate > last) throw invalid('toDate', `Classes of this term end on ${dateInWords(last)}.`);
    const same = await one(`SELECT from_date, to_date, status FROM attendance_leave_requests WHERE student_id = :studentId AND class_section_id = :sectionId AND status IN ('pending', 'approved')
      AND from_date <= :toDate AND to_date >= :fromDate LIMIT 1`, { studentId, sectionId: input.classSectionId, fromDate: input.fromDate, toDate: input.toDate }, t);
    if (same) throw fail(409, 'DUPLICATE_REQUEST', `You already asked for leave in this course from ${dateInWords(same.fromDate)} to ${dateInWords(same.toDate)}.`);
    return { id: await insertRow('attendance_leave_requests', { studentId, ...input, status: 'pending' }, t) };
  });
}

// Session marking (Registrar / instructor) — unchanged behaviour from v2
export async function createSession(sectionId, input, actor) {
  const section = await one('SELECT cs.id, o.term_id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id WHERE cs.id = :sectionId', { sectionId });
  if (!section) throw notFound('Class section');
  const id = await insertRow('attendance_sessions', { classSectionId: sectionId, sessionDate: input.sessionDate, startTime: input.startTime ?? null, endTime: input.endTime ?? null, roomId: input.roomId ?? null, topic: input.topic ?? null, markedBy: actor.userId, status: 'open' });
  await exec(`INSERT INTO attendance_marks (attendance_session_id, student_enrollment_id, status)
    SELECT :sessionId, e.id, 'absent' FROM student_enrollments e WHERE e.class_section_id = :sectionId AND e.term_id = :termId AND e.status = 'registered'`, { sessionId: id, sectionId, termId: section.termId });
  return one('SELECT * FROM attendance_sessions WHERE id = :id', { id });
}
export const listSessions = (sectionId) => rows('SELECT * FROM attendance_sessions WHERE class_section_id = :sectionId ORDER BY session_date DESC, start_time DESC', { sectionId });
export const sessionRoster = (sessionId) => rows(`SELECT m.attendance_session_id, m.student_enrollment_id, m.status, m.remarks, s.registration_no, s.full_name
  FROM attendance_marks m JOIN student_enrollments e ON e.id = m.student_enrollment_id JOIN students s ON s.id = e.student_id WHERE m.attendance_session_id = :sessionId ORDER BY s.registration_no`, { sessionId });
export async function saveMarks(sessionId, marks) {
  const session = await one('SELECT id, status FROM attendance_sessions WHERE id = :id', { id: sessionId });
  if (!session) throw notFound('Attendance session');
  if (session.status !== 'open') throw fail(409, 'INVALID_STATE', 'Only open sessions can be edited.');
  if (new Set(marks.map((mark) => String(mark.studentEnrollmentId))).size !== marks.length) throw invalid('marks', 'Each enrolled student can appear only once.');
  const enrolled = new Set((await sessionRoster(sessionId)).map((mark) => String(mark.studentEnrollmentId)));
  if (marks.some((mark) => !enrolled.has(String(mark.studentEnrollmentId)))) throw invalid('marks', 'Marks must belong to students enrolled in this session.');
  for (const mark of marks) await exec('UPDATE attendance_marks SET status = :status, remarks = :remarks WHERE attendance_session_id = :sessionId AND student_enrollment_id = :enrollmentId', { status: mark.status, remarks: mark.remarks ?? null, sessionId, enrollmentId: mark.studentEnrollmentId });
  return sessionRoster(sessionId);
}
export async function setSessionStatus(sessionId, nextStatus, actor) {
  const allowed = { submitted: ['open'], locked: ['submitted'] };
  const session = await one('SELECT * FROM attendance_sessions WHERE id = :id', { id: sessionId });
  if (!session) throw notFound('Attendance session');
  if (!allowed[nextStatus]?.includes(session.status)) throw fail(409, 'INVALID_STATE', 'Attendance session cannot move to that status.');
  await exec('UPDATE attendance_sessions SET status = :status WHERE id = :id', { status: nextStatus, id: sessionId });
  await audit({ userId: actor.userId, action: nextStatus, entityType: 'attendance_session', entityId: sessionId, after: { status: nextStatus }, context: actor.context });
  return one('SELECT * FROM attendance_sessions WHERE id = :id', { id: sessionId });
}

/** Student timetable (S-03). */
export async function myTimetable(userId, termId) {
  const studentId = await studentByUser(userId);
  return rows(`SELECT ts.day_of_week, ts.start_time, ts.end_time, ts.slot_type, r.code AS room_code, cs.id AS class_section_id, cs.code AS section_code, c.code AS course_code, c.title AS course_title,
      c.credit_hours_theory + c.credit_hours_lab AS credits, emp.full_name AS instructor_name
    FROM student_enrollments e JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    JOIN timetable_slots ts ON ts.class_section_id = cs.id LEFT JOIN rooms r ON r.id = ts.room_id LEFT JOIN employees emp ON emp.id = cs.instructor_employee_id
    WHERE e.student_id = :studentId AND e.term_id = :termId AND e.status IN ('registered', 'completed') ORDER BY ts.day_of_week, ts.start_time`, { studentId, termId });
}
