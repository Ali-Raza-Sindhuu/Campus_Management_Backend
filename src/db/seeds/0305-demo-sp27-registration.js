import { QueryTypes } from 'sequelize';

/**
 * Spring 2027 registration demo (docs/13 §6.0 data-entry rehearsal), after 0300-demo-senior-students.
 *   • Open SP27 offerings for the senior batches' next semester (BSCS-FA24 → 6, BSCS-FA25 and BSSE-FA25 → 4), section A,
 *     timetabled on the bell periods (P1–P6) in one home room per batch, with no room or instructor clash.
 *   • An open-to-all section of every course a senior failed and has not repeated (repeat registration, RG3 / RG6).
 *   • SP27 late window (after the regular window) and add/drop window (first two teaching weeks).
 * Seniors are NOT activated for SP27, so Term activation (A-412) comes first in the rehearsal. Skipped when already present.
 */
export const productionSafe = false;

const rows = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const exec = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements });
const insert = async (sequelize, sql, replacements) => (await sequelize.query(sql, { replacements, type: QueryTypes.INSERT }))[0];

const PLAN = [{ batch: 'BSCS-FA24', semester: 6, room: 'CSB-0-005' }, { batch: 'BSCS-FA25', semester: 4, room: 'CSB-1-106' }, { batch: 'BSSE-FA25', semester: 4, room: 'CSB-2-207' }];

export async function run(sequelize) {
  const [term] = await rows(sequelize, "SELECT id FROM terms WHERE code = 'SP27'");
  const [first] = await rows(sequelize, "SELECT id FROM batches WHERE code = 'BSCS-FA24'");
  if (!term || !first) { console.log('  SP27 registration demo: needs SP27 and the senior batches'); return; }
  if ((await rows(sequelize, 'SELECT id FROM course_offerings WHERE term_id = :termId AND offered_for_batch_id = :batchId', { termId: term.id, batchId: first.id })).length) { console.log('  SP27 registration demo: already present'); return; }

  const periods = await rows(sequelize, 'SELECT start_time, end_time FROM teaching_periods ORDER BY start_time');
  const faculty = await rows(sequelize, "SELECT id, department_id FROM employees WHERE is_faculty = 1 AND status = 'active' ORDER BY id");
  const busy = new Map(); // `${employeeId}` → Set of `${day}-${period}`
  const roomBusy = new Set((await rows(sequelize, 'SELECT ts.room_id, ts.day_of_week, ts.start_time FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId', { termId: term.id }))
    .map((row) => `${row.room_id}-${row.day_of_week}-${String(row.start_time).slice(0, 5)}`));
  const pickTeacher = (departmentId, keys) => {
    const free = (row) => keys.every((key) => !busy.get(row.id)?.has(key));
    const teacher = faculty.find((row) => Number(row.department_id) === Number(departmentId) && free(row)) ?? faculty.find(free);
    if (teacher) busy.set(teacher.id, new Set([...(busy.get(teacher.id) ?? []), ...keys]));
    return teacher?.id ?? null;
  };

  async function offer(course, { batchId = null, batchSectionId = null, roomId, slots }) {
    const offeringId = await insert(sequelize, "INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:termId, :courseId, :departmentId, :batchId, 'open')",
      { termId: term.id, courseId: course.id, departmentId: course.department_id, batchId });
    const keys = slots.map(([day, period]) => `${day}-${period}`);
    const sectionId = await insert(sequelize, `INSERT INTO class_sections (course_offering_id, code, batch_section_id, max_seats, enrolled_count, instructor_employee_id, grading_scheme_id, delivery, status)
      VALUES (:offeringId, :code, :batchSectionId, 40, 0, :teacher, 1, 'in_person', 'active')`, { offeringId, code: batchId ? 'A' : 'R', batchSectionId, teacher: pickTeacher(course.department_id, keys) });
    for (const [day, period] of slots) {
      const { start_time: start, end_time: end } = periods[period];
      if (roomBusy.has(`${roomId}-${day}-${String(start).slice(0, 5)}`)) throw new Error(`Room clash ${roomId} day ${day} ${start}`);
      roomBusy.add(`${roomId}-${day}-${String(start).slice(0, 5)}`);
      await exec(sequelize, "INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) VALUES (:sectionId, :day, :start, :end, :roomId, 'lecture')", { sectionId, day, start, end, roomId });
    }
    return sectionId;
  }

  let sections = 0;
  for (const [index, plan] of PLAN.entries()) {
    const [batch] = await rows(sequelize, 'SELECT b.id, b.curriculum_id, bs.id AS batch_section_id FROM batches b JOIN batch_sections bs ON bs.batch_id = b.id WHERE b.code = :code ORDER BY bs.id LIMIT 1', { code: plan.batch });
    const [room] = await rows(sequelize, 'SELECT id FROM rooms WHERE code = :code', { code: plan.room });
    const courses = await rows(sequelize, `SELECT c.id, c.code, c.department_id FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id
      WHERE cc.curriculum_id = :curriculumId AND cc.semester_number = :semester AND cc.elective_group_id IS NULL ORDER BY cc.sort_order, c.code`, { curriculumId: batch.curriculum_id, semester: plan.semester });
    for (const [k, course] of courses.entries()) {
      const days = k % 2 === 0 ? [1, 3] : [2, 4];
      const period = (Math.floor(k / 2) + index * 2) % periods.length;
      await offer(course, { batchId: batch.id, batchSectionId: batch.batch_section_id, roomId: room.id, slots: days.map((day) => [day, period]) });
      sections += 1;
    }
  }

  // Repeat sections: courses failed (best attempt F) by a senior and not yet passed — open to all, Friday mornings.
  const failed = await rows(sequelize, `SELECT DISTINCT c.id, c.code, c.department_id FROM student_enrollments e JOIN student_course_results r ON r.student_enrollment_id = e.id
      JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
      JOIN students s ON s.id = e.student_id JOIN batches b ON b.id = s.batch_id
    WHERE b.code IN (:codes) AND r.letter_grade = 'F' AND NOT EXISTS (
      SELECT 1 FROM student_enrollments e2 JOIN student_course_results r2 ON r2.student_enrollment_id = e2.id JOIN class_sections cs2 ON cs2.id = e2.class_section_id
      JOIN course_offerings o2 ON o2.id = cs2.course_offering_id WHERE e2.student_id = e.student_id AND o2.course_id = o.course_id AND r2.is_passed = 1)`, { codes: PLAN.map((plan) => plan.batch) });
  const [repeatRoom] = await rows(sequelize, "SELECT id FROM rooms WHERE code = 'CSB-3-308'");
  for (const [k, course] of failed.entries()) { await offer(course, { roomId: repeatRoom.id, slots: [[5, k % periods.length], [5, (k + 3) % periods.length]] }); sections += 1; }

  // Windows: late registration (after the regular window) and add/drop (first two teaching weeks).
  for (const [type, opens, closes] of [['late', '2027-01-31 09:00:00', '2027-02-07 17:00:00'], ['add_drop', '2027-02-08 09:00:00', '2027-02-21 17:00:00']]) {
    if (!(await rows(sequelize, 'SELECT id FROM registration_windows WHERE term_id = :termId AND window_type = :type', { termId: term.id, type })).length) {
      await exec(sequelize, "INSERT INTO registration_windows (term_id, window_type, opens_at, closes_at, applies_to, status) VALUES (:termId, :type, :opens, :closes, NULL, 'scheduled')", { termId: term.id, type, opens, closes });
    }
  }
  console.log(`  SP27 registration demo: ${sections} open sections (${failed.length} repeat), late and add/drop windows`);
}
