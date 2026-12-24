import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';

/**
 * Portal rules TR1–TR13 (docs/14) through the API, in a world of its own: one term that is teaching now, two teachers,
 * three students, one course with a section for each teacher. Everything is removed afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const w = { teachers: {}, students: {}, sections: {}, enrollments: {}, ids: { users: [], employees: [], students: [], sections: [], offerings: [] } };
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
const day = (offset) => new Date(Date.now() + 5 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const weekday = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

async function person(key, portal) {
  const username = `t_teach_${key}_${suffix}`;
  const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :name, '!test', 0, 'active')", { publicId: publicId(), username, email: `${username}@test.local`, name: `Teach Test ${key}` });
  const token = randomBytes(32).toString('base64url');
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, hash: createHash('sha256').update(token).digest('hex'), portal }, QueryTypes.INSERT);
  w.ids.users.push(id);
  return { userId: id, cookie: `cms_session=${token}` };
}
async function call(as, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: (w.teachers[as] ?? w.students[as]).cookie }, body: body ? JSON.stringify(body) : undefined });
  const json = await response.json();
  return { status: response.status, data: json.data, message: json.message };
}
const open = (as, section, body) => call(as, `/teacher/my-sections/${w.sections[section]}/attendance`, { method: 'POST', body });

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const [program] = await query("SELECT id, department_id FROM programs WHERE code = 'BSCS'");
  const [year] = await query('SELECT id FROM academic_years ORDER BY id LIMIT 1');
  const [designation] = await query('SELECT id FROM designations ORDER BY id LIMIT 1');
  const [curriculum] = await query('SELECT id FROM curricula WHERE program_id = :id ORDER BY id LIMIT 1', { id: program.id });
  w.term = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, classes_end_on, status) VALUES (:year, :code, 'Teaching test', 'fall', :from, :to, :from, :to, 'in_progress')", { year: year.id, code: `TT${suffix}`, from: day(-20), to: day(20) });
  w.course = await insert("INSERT INTO courses (code, title, department_id, credit_hours_theory, credit_hours_lab, course_type, status) VALUES (:code, 'Teaching test', :dept, 3, 0, 'core', 'active')", { code: `XT${suffix}`, dept: program.department_id });
  w.batch = await insert("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:program, :curriculum, :term, :code, 'Teaching test batch', 'active')", { program: program.id, curriculum: curriculum.id, term: w.term, code: `XTB${suffix}` });
  for (const key of ['mine', 'other']) {
    const teacher = await person(key, 'teacher');
    teacher.id = await insert("INSERT INTO employees (public_id, employee_no, user_id, full_name, department_id, designation_id, employment_type, is_faculty, joining_date, status) VALUES (:p, :no, :user, :name, :dept, :designation, 'permanent', 1, '2020-01-01', 'active')", { p: publicId(), no: `XT-${suffix}-${key}`, user: teacher.userId, name: `Teach Test ${key}`, dept: program.department_id, designation: designation.id });
    w.teachers[key] = teacher; w.ids.employees.push(teacher.id);
    const offering = await insert("INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:term, :course, :dept, NULL, 'open')", { term: w.term, course: w.course, dept: program.department_id }).catch(() => w.ids.offerings[0]);
    if (!w.ids.offerings.includes(offering)) w.ids.offerings.push(offering);
    w.sections[key] = await insert("INSERT INTO class_sections (course_offering_id, code, max_seats, enrolled_count, grading_scheme_id, instructor_employee_id, status) VALUES (:offering, :code, 40, 0, 1, :teacher, 'active')", { offering, code: key === 'mine' ? 'A' : 'B', teacher: teacher.id });
    w.ids.sections.push(w.sections[key]);
  }
  w.batchSection = await insert("INSERT INTO batch_sections (batch_id, code, advisor_employee_id) VALUES (:batch, 'A', :advisor)", { batch: w.batch, advisor: w.teachers.mine.id });
  for (const [key, section] of [['a', 'mine'], ['b', 'mine'], ['c', 'other']]) {
    const student = await person(key, 'student');
    student.id = await insert("INSERT INTO students (public_id, user_id, registration_no, admission_source, program_id, batch_id, batch_section_id, admission_term_id, full_name, status, academic_standing, cgpa) VALUES (:p, :user, :reg, 'import', :program, :batch, :bs, :term, :name, 'active', 'good', 0)", { p: publicId(), user: student.userId, reg: `XT-${suffix}-${key}`, program: program.id, batch: w.batch, bs: w.batchSection, term: w.term, name: `Teach Student ${key}` });
    w.students[key] = student; w.ids.students.push(student.id);
    w.enrollments[key] = await insert("INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status) VALUES (:student, :section, :term, 'regular', 'registered')", { student: student.id, section: w.sections[section], term: w.term });
  }
});

after(async () => {
  const ids = (list) => (list.length ? list : [0]);
  const remove = (sql, replacements) => query(sql, replacements, QueryTypes.DELETE);
  const sections = ids(w.ids.sections); const students = ids(w.ids.students); const users = ids(w.ids.users); const employees = ids(w.ids.employees);
  await remove('DELETE m FROM attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id WHERE a.class_section_id IN (:sections)', { sections });
  for (const table of ['attendance_sessions', 'attendance_leave_requests', 'section_posts', 'timetable_slots', 'section_results', 'add_drop_requests']) await remove(`DELETE FROM ${table} WHERE class_section_id IN (:sections)`, { sections });
  await remove("DELETE FROM room_bookings WHERE source_type = 'employee' AND source_id IN (:employees)", { employees });
  if (w.payslip) await remove('DELETE FROM payslips WHERE id = :id', { id: w.payslip });
  for (const table of ['term_results', 'student_holds']) await remove(`DELETE FROM ${table} WHERE student_id IN (:students)`, { students });
  await remove('DELETE FROM student_enrollments WHERE student_id IN (:students)', { students });
  await remove('DELETE FROM students WHERE id IN (:students)', { students });
  await remove('DELETE FROM class_sections WHERE id IN (:sections)', { sections });
  await remove('DELETE FROM course_offerings WHERE id IN (:ids)', { ids: ids(w.ids.offerings) });
  await remove('DELETE FROM batch_sections WHERE id = :id', { id: w.batchSection ?? 0 });
  await remove('DELETE FROM batches WHERE id = :id', { id: w.batch ?? 0 });
  await remove('DELETE FROM courses WHERE id = :id', { id: w.course ?? 0 });
  await remove('DELETE FROM terms WHERE id = :id', { id: w.term ?? 0 });
  await remove('DELETE FROM employees WHERE id IN (:employees)', { employees });
  await remove('DELETE FROM audit_logs WHERE actor_user_id IN (:users)', { users }).catch(() => {});
  await remove("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", { users });
  await remove('DELETE FROM users WHERE id IN (:users)', { users });
  server.close();
  await sequelize.close();
});

describe('Teacher portal', { concurrency: false }, () => {
  test('TR1 a teacher reads and changes only their own sections', async () => {
    const list = await call('mine', '/teacher/my-sections');
    assert.deepEqual(list.data.sections.map((row) => row.id), [w.sections.mine]);
    for (const path of ['', '/attendance', '/results', '/posts']) assert.equal((await call('mine', `/teacher/my-sections/${w.sections.other}${path}`)).status, 403, path);
    assert.equal((await open('mine', 'other', { sessionDate: day(-1) })).status, 403);
    assert.equal((await call('other', `/teacher/students/${w.students.a.id}/photo`)).status, 403);
    assert.equal((await call('a', '/teacher/dashboard')).status, 403);
  });

  test('TR2 no future class, none outside the teaching dates, one per date and time', async () => {
    assert.equal((await open('mine', 'mine', { sessionDate: day(1) })).status, 422);
    assert.equal((await open('mine', 'mine', { sessionDate: day(-30) })).status, 422);
    assert.equal((await open('mine', 'mine', { sessionDate: day(-3), startTime: '10:00', endTime: '09:00' })).status, 422);
    const first = await open('mine', 'mine', { sessionDate: day(-3), startTime: '09:00', endTime: '10:00' });
    assert.equal(first.status, 201);
    w.session = first.data.id;
    assert.equal((await open('mine', 'mine', { sessionDate: day(-3), startTime: '09:00', endTime: '10:00' })).status, 409);
  });

  test('TR3, TR4 everyone starts present; submitting locks the class; it reopens within 48 hours only', async () => {
    const path = `/teacher/attendance/${w.session}`;
    const sheet = await call('mine', path);
    assert.ok(sheet.data.marks.every((mark) => mark.status === 'present'));
    assert.equal((await call('other', path)).status, 403);
    assert.equal((await call('mine', path, { method: 'PUT', body: { marks: [{ enrollmentId: w.enrollments.c, status: 'absent' }] } })).status, 422);
    const marks = [{ enrollmentId: w.enrollments.a, status: 'present' }, { enrollmentId: w.enrollments.b, status: 'absent' }];
    assert.equal((await call('mine', path, { method: 'PUT', body: { submit: true, topic: 'Intro', marks } })).data.status, 'submitted');
    assert.equal((await call('mine', path, { method: 'PUT', body: { marks } })).status, 409);
    assert.equal((await call('mine', `${path}/reopen`, { method: 'POST' })).status, 200);
    assert.equal((await call('mine', path, { method: 'DELETE' })).status, 409);
    await call('mine', path, { method: 'PUT', body: { submit: true, marks } });
    await query('UPDATE attendance_sessions SET submitted_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 49 HOUR) WHERE id = :id', { id: w.session }, QueryTypes.UPDATE);
    assert.equal((await call('mine', `${path}/reopen`, { method: 'POST' })).status, 423);
  });

  test('TR5 approved leave turns the absence into leave, presets later sheets, and the student sees the decision', async () => {
    const id = await insert("INSERT INTO attendance_leave_requests (student_id, class_section_id, from_date, to_date, reason, status) VALUES (:student, :section, :from, :to, 'Medical', 'pending')", { student: w.students.b.id, section: w.sections.mine, from: day(-3), to: day(-2) });
    assert.notEqual((await call('other', `/teacher/student-leave/${id}/review`, { method: 'POST', body: { decision: 'approved' } })).status, 200);
    assert.equal((await call('mine', `/teacher/student-leave/${id}/review`, { method: 'POST', body: { decision: 'approved' } })).status, 200);
    const sheet = await call('mine', `/teacher/attendance/${w.session}`);
    assert.equal(sheet.data.marks.find((mark) => Number(mark.enrollmentId) === Number(w.enrollments.b)).status, 'leave');
    const next = await open('mine', 'mine', { sessionDate: day(-2), startTime: '09:00', endTime: '10:00' });
    assert.equal(next.data.marks.find((mark) => Number(mark.enrollmentId) === Number(w.enrollments.b)).status, 'leave');
    assert.equal((await call('mine', `/teacher/attendance/${next.data.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await call('b', '/student/attendance-leave')).data[0].status, 'approved');
    assert.equal((await call('a', '/student/attendance-leave')).data.length, 0);
    assert.equal((await call('mine', `/teacher/student-leave/${id}/review`, { method: 'POST', body: { decision: 'rejected', note: 'Late' } })).status, 409);
  });

  test('TR6, TR9 the advisor recommends once, with a reason when against; the request stays pending for the Registrar', async () => {
    assert.equal((await call('mine', '/teacher/advisees')).data.length, 3);
    assert.equal((await call('other', '/teacher/advisees')).data.length, 0);
    assert.equal((await call('other', `/teacher/advisees/${w.students.a.id}`)).status, 403);
    const id = await insert("INSERT INTO add_drop_requests (student_id, term_id, class_section_id, action, reason, status, advisor_status) VALUES (:student, :term, :section, 'drop', 'Too much load', 'pending', 'pending')", { student: w.students.a.id, term: w.term, section: w.sections.mine });
    const recommend = (as, body) => call(as, `/teacher/advising-requests/${id}/recommend`, { method: 'POST', body });
    assert.equal((await recommend('other', { decision: 'recommended' })).status, 403);
    assert.equal((await recommend('mine', { decision: 'not_recommended' })).status, 422);
    assert.equal((await recommend('mine', { decision: 'recommended' })).status, 200);
    assert.equal((await recommend('mine', { decision: 'recommended' })).status, 409);
    const [row] = await query('SELECT status, advisor_status FROM add_drop_requests WHERE id = :id', { id });
    assert.deepEqual([row.status, row.advisor_status], ['pending', 'recommended']);
  });

  test('TR7 a room is offered and booked only when free of bookings and classes', async () => {
    const date = day(3); const slot = { date, startTime: '18:00', endTime: '19:00' };
    const free = await call('mine', `/teacher/rooms/free?${new URLSearchParams(slot)}`);
    const room = free.data[0];
    const book = (as, body) => call(as, '/teacher/room-bookings', { method: 'POST', body: { roomId: room.id, purpose: 'makeup', title: 'Makeup class', ...slot, ...body } });
    const booked = await book('mine');
    assert.equal(booked.status, 201);
    assert.equal((await book('other', { startTime: '18:30', endTime: '19:30' })).status, 409);
    assert.equal((await book('mine', { startTime: '06:00', endTime: '07:00' })).status, 422);
    assert.equal((await book('mine', { date: day(61) })).status, 422);
    assert.equal((await call('other', `/teacher/room-bookings/${booked.data.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await call('mine', `/teacher/room-bookings/${booked.data.id}`, { method: 'DELETE' })).status, 200);
    await query("INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) VALUES (:section, :day, '18:00', '19:00', :room, 'lecture')", { section: w.sections.other, day: weekday(date), room: room.id }, QueryTypes.INSERT);
    assert.equal((await book('mine')).status, 409);
  });

  test('TR8 only the owner sees a payslip, and only after it is posted', async () => {
    const [run] = await query('SELECT id FROM payroll_runs ORDER BY id LIMIT 1');
    if (!run) return;
    w.payslip = await insert("INSERT INTO payslips (payroll_run_id, employee_id, payslip_no, paid_days, absent_days, gross, deductions, tax, net, status) VALUES (:run, :employee, :no, 30, 0, 100, 0, 0, 100, 'draft')", { run: run.id, employee: w.teachers.mine.id, no: `XT-${suffix}` });
    assert.equal((await call('mine', '/teacher/payslips')).data.length, 0);
    await query("UPDATE payslips SET status = 'posted' WHERE id = :id", { id: w.payslip }, QueryTypes.UPDATE);
    assert.equal((await call('mine', `/teacher/payslips/${w.payslip}`)).status, 200);
    assert.equal((await call('other', `/teacher/payslips/${w.payslip}`)).status, 404);
  });

  test('TR10 posts reach the students of that section only; links must be http(s)', async () => {
    const path = `/teacher/my-sections/${w.sections.mine}/posts`;
    assert.equal((await call('mine', path, { method: 'POST', body: { kind: 'material', title: 'Slides', linkUrl: 'javascript:alert(1)' } })).status, 422);
    assert.equal((await call('mine', path, { method: 'POST', body: { kind: 'material', title: 'Slides' } })).status, 422);
    const post = await call('mine', path, { method: 'POST', body: { kind: 'notice', title: 'Quiz on Monday', body: 'Units 1 to 3' } });
    assert.equal(post.status, 201);
    assert.equal((await call('a', '/student/course-posts')).data.length, 1);
    assert.equal((await call('c', '/student/course-posts')).data.length, 0);
    assert.equal((await call('other', `/teacher/posts/${post.data.id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await call('mine', `/teacher/posts/${post.data.id}`, { method: 'DELETE' })).status, 200);
  });

  test('TR11 leave stays inside the teaching dates and is asked once for the same days', async () => {
    const ask = (from, to, section = 'mine') => call('a', '/student/attendance/leave-requests', { method: 'POST', body: { classSectionId: w.sections[section], fromDate: day(from), toDate: day(to), reason: 'Family wedding' } });
    assert.equal((await ask(-400, 1)).status, 422);
    assert.equal((await ask(1, 4000)).status, 422);
    assert.equal((await ask(2, 1)).status, 422);
    assert.equal((await ask(1, 2, 'other')).status, 422);
    const both = await Promise.all([ask(1, 3), ask(1, 3)]); // a double click
    assert.deepEqual(both.map((row) => row.status).sort(), [201, 409]);
    assert.equal((await ask(3, 4)).status, 409);
    await query("UPDATE attendance_leave_requests SET status = 'rejected' WHERE student_id = :id", { id: w.students.a.id }, QueryTypes.UPDATE);
    assert.equal((await ask(3, 4)).status, 201);
  });

  test('TR12 a student sees a class only after the teacher has submitted it', async () => {
    const seen = async () => (await call('a', `/student/attendance/${w.sections.mine}`)).data.length;
    const before = await seen();
    const sheet = await open('mine', 'mine', { sessionDate: day(-1), startTime: '14:00', endTime: '15:00' });
    assert.equal(await seen(), before);
    await call('mine', `/teacher/attendance/${sheet.data.id}`, { method: 'PUT', body: { submit: true, marks: [{ enrollmentId: w.enrollments.a, status: 'present' }] } });
    assert.equal(await seen(), before + 1);
    await call('mine', `/teacher/attendance/${sheet.data.id}/reopen`, { method: 'POST' });
    assert.equal(await seen(), before);
    await call('mine', `/teacher/attendance/${sheet.data.id}`, { method: 'PUT', body: { submit: true, marks: [{ enrollmentId: w.enrollments.a, status: 'present' }] } });
  });

  test('TR13 the class average needs five results and a results hold hides it', async () => {
    const result = (student, sgpa) => insert('INSERT INTO term_results (student_id, term_id, attempted_credits, earned_credits, sgpa, cgpa) VALUES (:student, :term, 3, 3, :sgpa, :sgpa)', { student, term: w.term, sgpa });
    for (const [key, sgpa] of [['a', 4], ['b', 3], ['c', 2]]) await result(w.students[key].id, sgpa);
    const [few] = (await call('a', '/student/results/trend')).data;
    assert.deepEqual([few.sgpa, few.classSgpa, few.classCgpa], [4, null, null]);
    for (const n of [1, 2]) {
      const mate = await person(`mate${n}`, 'student');
      const id = await insert(`INSERT INTO students (public_id, user_id, registration_no, admission_source, program_id, batch_id, admission_term_id, full_name, status)
        SELECT :p, :user, :reg, 'import', program_id, batch_id, admission_term_id, 'Batch mate', 'active' FROM students WHERE id = :like`, { p: publicId(), user: mate.userId, reg: `T-MATE${n}-${suffix}`, like: w.students.a.id });
      w.ids.students.push(id); await result(id, 1);
    }
    const [row] = (await call('a', '/student/results/trend')).data;
    assert.deepEqual([row.sgpa, row.classSgpa], [4, 2.2]);
    await query("INSERT INTO student_holds (student_id, hold_type, blocks, reason, placed_at) VALUES (:id, 'FINANCE', JSON_ARRAY('results'), 'Test', NOW(3))", { id: w.students.a.id }, QueryTypes.INSERT);
    assert.equal((await call('a', '/student/results/trend')).status, 423);
  });

  test('TR16 a results hold hides the CGPA on every student page; without it the CGPA is back', async () => {
    const seen = async () => {
      const home = (await call('a', '/student/dashboard')).data; const profile = (await call('a', '/student/profile')).data;
      assert.equal(profile.terms, undefined); assert.equal(profile.standingHistory, undefined);
      const offer = (await call('a', `/student/registration/offerings?termId=${w.term}`)).data;
      return [home.kpis.cgpa, home.student.academicStanding, profile.cgpa, profile.academicStanding, offer.student.cgpa, offer.student.standing];
    };
    assert.deepEqual(await seen(), [null, null, null, null, null, null]);
    await query('UPDATE student_holds SET released_at = NOW(3) WHERE student_id = :id', { id: w.students.a.id }, QueryTypes.UPDATE);
    assert.ok((await seen()).every((value) => value !== null));
  });

  test('TR15 a sheet that was opened but not submitted stays on the list of classes to mark', async () => {
    const waiting = async () => (await call('mine', '/teacher/attendance/unmarked')).data.filter((row) => row.date === day(-2) && row.startTime === '16:00');
    const sheet = await open('mine', 'mine', { sessionDate: day(-2), startTime: '16:00', endTime: '17:00' });
    const marks = [{ enrollmentId: w.enrollments.a, status: 'absent' }];
    await call('mine', `/teacher/attendance/${sheet.data.id}`, { method: 'PUT', body: { marks } });
    const [row, ...more] = await waiting();
    assert.equal(Number(row.sessionId), Number(sheet.data.id)); assert.equal(more.length, 0);
    assert.equal((await call('other', '/teacher/attendance/unmarked')).data.some((item) => Number(item.sessionId) === Number(sheet.data.id)), false);
    await call('mine', `/teacher/attendance/${sheet.data.id}`, { method: 'PUT', body: { submit: true, marks } });
    assert.equal((await waiting()).length, 0);
  });

  test('Attendance is read-only once the result is submitted, and the class is no longer listed as unmarked', async () => {
    await query("INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) SELECT :section, :day, '11:00', '12:00', MIN(id), 'lecture' FROM rooms", { section: w.sections.mine, day: weekday(day(-4)) }, QueryTypes.INSERT);
    assert.ok((await call('mine', '/teacher/attendance/unmarked')).data.length > 0);
    await query("INSERT INTO section_results (class_section_id, status) VALUES (:section, 'submitted') ON DUPLICATE KEY UPDATE status = 'submitted'", { section: w.sections.mine }, QueryTypes.INSERT);
    assert.equal((await call('mine', '/teacher/attendance/unmarked')).data.length, 0);
    assert.equal((await open('mine', 'mine', { sessionDate: day(-1), startTime: '09:00', endTime: '10:00' })).status, 423);
  });
});
