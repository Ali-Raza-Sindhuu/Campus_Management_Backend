import { QueryTypes } from 'sequelize';

/**
 * Teacher portal rehearsal data (docs/14 TR1–TR10) for FA26.
 *   • The FA26 timetable, taken from the weekday and time at which attendance was already held, with a free classroom for each slot.
 *   • An advisor for every demo batch section that has none.
 *   • Section notices and materials, and three pending student leave requests.
 * Deterministic; each part is skipped when its data exists.
 */
export const productionSafe = false;

const POSTS = [
  ['notice', 'Final exam pattern', 'The final covers every unit after the midterm. Section A has short questions, Section B two long questions. Bring your roll-number slip and student ID card.', null, 1],
  ['material', 'Course outline and reading list', 'Week-by-week outline with the reading for each topic.', 'https://ocw.mit.edu/', 0],
  ['notice', 'Consultation hours before the finals', 'I am available in my office on Tuesday and Thursday from 2:00 PM to 4:00 PM until the finals start.', null, 0],
];

export async function run(sequelize) {
  const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  const exec = (sql, replacements = {}) => sequelize.query(sql, { replacements });
  const [term] = await rows("SELECT id FROM terms WHERE code = 'FA26'");
  if (!term) return;

  const [existing] = await rows('SELECT ts.id FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId LIMIT 1', { termId: term.id });
  if (!existing) {
    const slots = await rows(`SELECT a.class_section_id, WEEKDAY(a.session_date) + 1 AS day, a.start_time, a.end_time FROM attendance_sessions a JOIN class_sections cs ON cs.id = a.class_section_id
      JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId AND a.start_time IS NOT NULL GROUP BY a.class_section_id, day, a.start_time, a.end_time HAVING COUNT(*) >= 3 ORDER BY day, a.start_time, a.class_section_id`, { termId: term.id });
    const rooms = await rows("SELECT id FROM rooms WHERE room_type IN ('classroom', 'lecture_hall') AND status = 'active' AND deleted_at IS NULL AND capacity >= 30 ORDER BY code");
    const used = new Map();
    for (const slot of slots) {
      const key = `${slot.day}|${slot.start_time}`;
      const taken = used.get(key) ?? new Set();
      const room = rooms.find((row) => !taken.has(row.id));
      if (!room) continue;
      taken.add(room.id); used.set(key, taken);
      await exec("INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) VALUES (:section, :day, :start, :end, :room, 'lecture')", { section: slot.class_section_id, day: slot.day, start: slot.start_time, end: slot.end_time, room: room.id });
    }
    if (slots.length) await exec('UPDATE terms SET timetable_published = 1 WHERE id = :termId', { termId: term.id });
  }

  const faculty = await rows("SELECT id FROM employees WHERE is_faculty = 1 AND status = 'active' AND user_id IS NOT NULL AND full_name IN ('Dr. Usman Tariq', 'Dr. Hina Javed', 'Prof. Dr. Saima Qureshi') ORDER BY FIELD(full_name, 'Dr. Usman Tariq', 'Dr. Hina Javed', 'Prof. Dr. Saima Qureshi')");
  const open = await rows('SELECT id FROM batch_sections WHERE advisor_employee_id IS NULL ORDER BY id');
  if (faculty.length) for (const [index, section] of open.entries()) await exec('UPDATE batch_sections SET advisor_employee_id = :advisor WHERE id = :id', { advisor: faculty[index % faculty.length].id, id: section.id });

  const [post] = await rows('SELECT id FROM section_posts LIMIT 1');
  const sections = await rows(`SELECT cs.id, e.user_id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN employees e ON e.id = cs.instructor_employee_id
    WHERE o.term_id = :termId AND e.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM student_enrollments x WHERE x.class_section_id = cs.id) ORDER BY cs.id`, { termId: term.id });
  if (!post) {
    for (const [index, section] of sections.entries()) for (const [kind, title, body, link, pinned] of POSTS.slice(0, index % 2 ? 2 : 3)) {
      await exec('INSERT INTO section_posts (class_section_id, kind, title, body, link_url, is_pinned, posted_by) VALUES (:section, :kind, :title, :body, :link, :pinned, :user)', { section: section.id, kind, title, body, link, pinned, user: section.user_id });
    }
  }
  const [leave] = await rows('SELECT id FROM attendance_leave_requests LIMIT 1');
  if (!leave) {
    const absences = await rows(`SELECT e.student_id, a.class_section_id, MAX(a.session_date) AS day FROM attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id JOIN student_enrollments e ON e.id = m.student_enrollment_id
      JOIN class_sections cs ON cs.id = a.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId AND m.status = 'absent' AND e.status = 'registered' GROUP BY e.student_id, a.class_section_id ORDER BY a.class_section_id, e.student_id LIMIT 40`, { termId: term.id });
    const reasons = ['Fever and flu, medical certificate submitted at the department office.', 'Attended my sister’s wedding in Multan.', 'Represented the university in the inter-varsity programming contest.'];
    for (const [index, row] of [absences[0], absences[9], absences[19]].filter(Boolean).entries()) {
      await exec("INSERT INTO attendance_leave_requests (student_id, class_section_id, from_date, to_date, reason, status) VALUES (:student, :section, :day, :day, :reason, 'pending')", { student: row.student_id, section: row.class_section_id, day: row.day, reason: reasons[index] });
    }
  }
}
