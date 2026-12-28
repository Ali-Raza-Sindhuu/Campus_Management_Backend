import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';

/**
 * Exams & results rules EX1–EX15 (docs/13 §9.0) through the API, in a world of its own: a closed term and a term in exams
 * in 2094, four test courses in a test curriculum, four students (good, short attendance, fee hold, other section) and three staff:
 * two exam controllers and a HOD, so every approval is made by someone other than the submitter. Everything is removed afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const staff = { ctrlA: 'EXAM_CONTROLLER', ctrlB: 'EXAM_CONTROLLER', hod: 'HOD' };
const w = { users: {}, students: {}, courses: {}, sections: {}, enrollments: {}, sessions: {}, terms: {}, ids: { courses: [], sections: [], offerings: [], users: [], students: [] } };
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
async function session(userId, portal) {
  const token = randomBytes(32).toString('base64url');
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :userId, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))",
    { userId, hash: createHash('sha256').update(token).digest('hex'), portal }, QueryTypes.INSERT);
  return `cms_session=${token}`;
}
async function call(path, { method = 'GET', body, as = 'ctrlA' } = {}) {
  const cookie = w.users[as]?.cookie ?? w.students[as]?.cookie;
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const admin = (path, options) => call(`/admin/exams${path}`, options);
const one = async (sql, replacements) => (await query(sql, replacements))[0];

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [key, role] of Object.entries(staff)) {
    const username = `t_exam_${key}_${suffix}`.toLowerCase();
    const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :name, '!test', 0, 'active')",
      { publicId: publicId(), username, email: `${username}@test.local`, name: `Exam Tester ${key}` });
    // RS1: a HOD is given for a department; the test courses belong to the one of BSCS.
    await query(`INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, ${role === 'HOD' ? "'department', (SELECT department_id FROM programs WHERE code = 'BSCS')" : "'global', 0"} FROM roles WHERE code = :role`, { id, role }, QueryTypes.INSERT);
    w.users[key] = { id, cookie: await session(id, 'admin') };
    w.ids.users.push(id);
  }
  const [program] = await query("SELECT id, code, department_id FROM programs WHERE code = 'BSCS'");
  w.programCode = program.code;
  const [year] = await query('SELECT id FROM academic_years ORDER BY id LIMIT 1');
  w.terms.past = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, status) VALUES (:year, :code, 'Exam test past', 'fall', '2094-01-10', '2094-05-10', '2094-01-10', 'closed')", { year: year.id, code: `XP${suffix}` });
  w.terms.now = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, status) VALUES (:year, :code, 'Exam test now', 'spring', '2094-08-10', '2094-12-20', '2094-08-10', 'exams')", { year: year.id, code: `XN${suffix}` });
  for (const key of ['P', 'C1', 'C2', 'C3']) {
    w.courses[key] = await insert("INSERT INTO courses (code, title, department_id, credit_hours_theory, credit_hours_lab, course_type, status) VALUES (:code, :title, :dept, 3, 0, 'core', 'active')",
      { code: `X${key}${suffix}`.slice(0, 20), title: `Exam test ${key}`, dept: program.department_id });
    w.ids.courses.push(w.courses[key]);
  }
  // Degree requirement: P, C1, C2 (9 credits).
  w.curriculum = await insert("INSERT INTO curricula (program_id, code, name, effective_from_batch_year, total_credit_hours, status) VALUES (:program, :code, 'Exam test scheme', 2094, 9, 'active')", { program: program.id, code: `XC${suffix}` });
  for (const [semester, key] of [[1, 'P'], [2, 'C1'], [2, 'C2']]) await query('INSERT INTO curriculum_courses (curriculum_id, course_id, semester_number) VALUES (:c, :course, :semester)', { c: w.curriculum, course: w.courses[key], semester }, QueryTypes.INSERT);
  w.batch = await insert("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:program, :curriculum, :term, :code, 'Exam test batch', 'active')", { program: program.id, curriculum: w.curriculum, term: w.terms.past, code: `XB${suffix}` });
  async function section(term, key, code = 'A') {
    const offering = await insert("INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:term, :course, :dept, :batch, 'open')", { term, course: w.courses[key], dept: program.department_id, batch: w.batch });
    w.ids.offerings.push(offering);
    const id = await insert("INSERT INTO class_sections (course_offering_id, code, max_seats, enrolled_count, grading_scheme_id, status) VALUES (:offering, :code, 40, 0, 1, 'active')", { offering, code });
    w.ids.sections.push(id);
    return id;
  }
  w.sections.Ppast = await section(w.terms.past, 'P');
  for (const key of ['P', 'C1', 'C2', 'C3']) w.sections[key] = await section(w.terms.now, key);

  for (const key of ['good', 'short', 'held', 'other']) {
    const reg = `XR-${suffix}-${key}`;
    const userId = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :reg, :email, :name, '!test', 0, 'active')", { publicId: publicId(), reg, email: `${reg}@test.local`, name: `Exam Test ${key}` });
    const id = await insert(`INSERT INTO students (public_id, user_id, registration_no, admission_source, program_id, batch_id, admission_term_id, full_name, status, academic_standing, cgpa)
      VALUES (:publicId, :userId, :reg, 'import', :program, :batch, :term, :name, 'active', 'good', 0)`, { publicId: publicId(), userId, reg, program: program.id, batch: w.batch, term: w.terms.past, name: `Exam Test ${key}` });
    w.students[key] = { id, userId, cookie: await session(userId, 'student') };
    w.ids.users.push(userId); w.ids.students.push(id);
  }
  await query("INSERT INTO student_holds (student_id, hold_type, blocks, reason) VALUES (:id, 'FINANCE', '[\"exams\",\"results\",\"transcript\"]', 'Fee overdue (test)')", { id: w.students.held.id }, QueryTypes.INSERT);
  const enrol = async (student, sectionKey, status = 'registered', term = w.terms.now) => {
    const id = await insert("INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status) VALUES (:student, :section, :term, 'regular', :status)",
      { student: w.students[student].id, section: w.sections[sectionKey], term, status });
    w.enrollments[`${student}.${sectionKey}`] = id;
    return id;
  };
  // History: `good` failed P last term (F) and repeats it now.
  const failed = await enrol('good', 'Ppast', 'completed', w.terms.past);
  await query("INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status) VALUES (:e, 40, 'F', 0, 0, 3, 0, 'published')", { e: failed }, QueryTypes.INSERT);
  for (const [student, key, status] of [['good', 'P'], ['good', 'C1'], ['good', 'C2'], ['short', 'C1'], ['held', 'C1'], ['held', 'C2', 'withdrawn'], ['other', 'C3']]) await enrol(student, key, status);
  // Attendance in C1: 10 sessions; `short` attends 6 (60 % → short, not condonable).
  for (let n = 0; n < 10; n += 1) {
    const sessionId = await insert("INSERT INTO attendance_sessions (class_section_id, session_date, status) VALUES (:section, :day, 'submitted')", { section: w.sections.C1, day: `2094-09-${String(n + 1).padStart(2, '0')}` });
    for (const student of ['good', 'short', 'held']) {
      await query('INSERT INTO attendance_marks (attendance_session_id, student_enrollment_id, status) VALUES (:sessionId, :e, :status)',
        { sessionId, e: w.enrollments[`${student}.C1`], status: student === 'short' && n >= 6 ? 'absent' : 'present' }, QueryTypes.INSERT);
    }
  }
  [w.rooms] = [await query("SELECT id FROM rooms WHERE exam_capacity >= 5 AND status = 'active' AND deleted_at IS NULL ORDER BY id LIMIT 2")];
});

after(async () => {
  const students = w.ids.students.length ? w.ids.students : [0];
  const sections = w.ids.sections.length ? w.ids.sections : [0];
  const sessions = (await query('SELECT id FROM exam_sessions WHERE class_section_id IN (:sections)', { sections })).map((row) => row.id);
  if (sessions.length) {
    await query('DELETE z FROM exam_seats z JOIN exam_room_allocations a ON a.id = z.exam_room_allocation_id WHERE a.exam_session_id IN (:sessions)', { sessions }, QueryTypes.DELETE);
    await query('DELETE d FROM invigilation_duties d JOIN exam_room_allocations a ON a.id = d.exam_room_allocation_id WHERE a.exam_session_id IN (:sessions)', { sessions }, QueryTypes.DELETE);
    await query('DELETE FROM exam_room_allocations WHERE exam_session_id IN (:sessions)', { sessions }, QueryTypes.DELETE);
    await query("DELETE FROM room_bookings WHERE source_type = 'exam_session' AND source_id IN (:sessions)", { sessions }, QueryTypes.DELETE);
    await query('DELETE FROM exam_sessions WHERE id IN (:sessions)', { sessions }, QueryTypes.DELETE);
  }
  await query('DELETE g FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.student_id IN (:students)', { students }, QueryTypes.DELETE);
  await query('DELETE m FROM assessment_marks m JOIN student_enrollments e ON e.id = m.student_enrollment_id WHERE e.student_id IN (:students)', { students }, QueryTypes.DELETE);
  await query('DELETE c FROM assessment_components c JOIN assessment_schemes s ON s.id = c.scheme_id WHERE s.class_section_id IN (:sections)', { sections }, QueryTypes.DELETE);
  for (const table of ['assessment_schemes', 'section_results', 'attendance_marks']) {
    if (table === 'attendance_marks') await query('DELETE m FROM attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id WHERE a.class_section_id IN (:sections)', { sections }, QueryTypes.DELETE);
    else await query(`DELETE FROM ${table} WHERE class_section_id IN (:sections)`, { sections }, QueryTypes.DELETE);
  }
  await query('DELETE FROM attendance_sessions WHERE class_section_id IN (:sections)', { sections }, QueryTypes.DELETE);
  await query('DELETE r FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.student_id IN (:students)', { students }, QueryTypes.DELETE);
  const conferrals = await query('SELECT convocation_id FROM degree_conferrals WHERE student_id IN (:students)', { students });
  for (const table of ['degree_conferrals', 'transcripts', 'degree_audits', 'clearance_requests', 'term_results', 'academic_standing_history', 'student_enrollments', 'student_holds']) {
    await query(`DELETE FROM ${table} WHERE student_id IN (:students)`, { students }, QueryTypes.DELETE);
  }
  if (w.convocation) await query('DELETE FROM convocations WHERE id = :id', { id: w.convocation }, QueryTypes.DELETE);
  void conferrals;
  await query('DELETE FROM students WHERE id IN (:students)', { students }, QueryTypes.DELETE);
  await query('DELETE FROM class_sections WHERE id IN (:sections)', { sections }, QueryTypes.DELETE);
  if (w.ids.offerings.length) await query('DELETE FROM course_offerings WHERE id IN (:ids)', { ids: w.ids.offerings }, QueryTypes.DELETE);
  if (w.batch) await query('DELETE FROM batches WHERE id = :id', { id: w.batch }, QueryTypes.DELETE);
  if (w.curriculum) { await query('DELETE FROM curriculum_courses WHERE curriculum_id = :id', { id: w.curriculum }, QueryTypes.DELETE); await query('DELETE FROM curricula WHERE id = :id', { id: w.curriculum }, QueryTypes.DELETE); }
  if (w.ids.courses.length) await query('DELETE FROM courses WHERE id IN (:ids)', { ids: w.ids.courses }, QueryTypes.DELETE);
  await query('DELETE FROM terms WHERE id IN (:terms)', { terms: [w.terms.past ?? 0, w.terms.now ?? 0] }, QueryTypes.DELETE);
  if (w.ids.users.length) {
    await query('DELETE FROM room_bookings WHERE booked_by IN (:ids)', { ids: w.ids.users }, QueryTypes.DELETE); // the venue of the convocation (EX15)
    await query('DELETE FROM auth_sessions WHERE subject_id IN (:ids)', { ids: w.ids.users }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id IN (:ids)', { ids: w.ids.users }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id IN (:ids)', { ids: w.ids.users }, QueryTypes.DELETE);
  }
  server?.close();
  await sequelize.close();
});

/** Sets up a locked scheme, enters marks and publishes every component (EX5). marks: { student: [per component] }. */
async function gradeSection(key, components, marks) {
  const sectionId = w.sections[key];
  let response = await admin(`/sections/${sectionId}/assessment-scheme`, { method: 'PUT', body: { components } });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  response = await admin(`/sections/${sectionId}/assessment-scheme/lock`, { method: 'POST' });
  assert.equal(response.status, 200);
  for (const [index, component] of response.body.data.components.entries()) {
    const list = Object.entries(marks).map(([student, values]) => ({ studentEnrollmentId: w.enrollments[`${student}.${key}`], obtainedMarks: values[index] }));
    const saved = await admin(`/assessment-components/${component.id}/marks`, { method: 'PUT', body: { marks: list } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const published = await admin(`/assessment-components/${component.id}/publish`, { method: 'POST' });
    assert.equal(published.status, 200, JSON.stringify(published.body));
  }
}
/** Submit (ctrlA) → HOD approve → Controller approve and publish (ctrlB). */
async function approveAndPublish(key) {
  const sectionId = w.sections[key];
  assert.equal((await admin(`/sections/${sectionId}/results/submit`, { method: 'POST' })).status, 201);
  assert.equal((await admin(`/section-results/${sectionId}/approve`, { method: 'POST', body: {}, as: 'hod' })).status, 200);
  assert.equal((await admin(`/section-results/${sectionId}/controller-approve`, { method: 'POST', body: {}, as: 'ctrlB' })).status, 200);
  const published = await admin(`/section-results/${sectionId}/publish`, { method: 'POST', body: {}, as: 'ctrlB' });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  return published.body.data;
}
const resultOf = (enrollmentKey) => one('SELECT letter_grade, grade_point, remark, in_gpa, is_passed FROM student_course_results WHERE student_enrollment_id = :e', { e: w.enrollments[enrollmentKey] });

describe('Exams & results rules (docs/13 §9.0)', () => {
  test('EX1 date sheet: one paper per section, no student clash, generate and publish', async () => {
    const at = (date, time) => `${date}T${time}:00+05:00`;
    const c1 = await admin('/sessions', { method: 'POST', body: { termId: w.terms.now, examType: 'final', classSectionId: w.sections.C1, startsAt: at('2094-12-01', '09:00'), durationMin: 180 } });
    assert.equal(c1.status, 201, JSON.stringify(c1.body));
    w.sessions.C1 = c1.body.data.id;
    const again = await admin('/sessions', { method: 'POST', body: { termId: w.terms.now, examType: 'final', classSectionId: w.sections.C1, startsAt: at('2094-12-03', '09:00'), durationMin: 180 } });
    assert.equal(again.status, 409); assert.equal(again.body.code, 'INVALID_STATE');
    const clash = await admin('/sessions', { method: 'POST', body: { termId: w.terms.now, examType: 'final', classSectionId: w.sections.C2, startsAt: at('2094-12-01', '10:00'), durationMin: 120 } });
    assert.equal(clash.status, 409); assert.equal(clash.body.code, 'SCHEDULE_CONFLICT');
    // C3 has nobody in common with C1, so the same time is fine.
    const c3 = await admin('/sessions', { method: 'POST', body: { termId: w.terms.now, examType: 'final', classSectionId: w.sections.C3, startsAt: at('2094-12-01', '09:00'), durationMin: 180 } });
    assert.equal(c3.status, 201);
    w.sessions.C3 = c3.body.data.id;
    const body = { termId: w.terms.now, examType: 'final', dates: ['2094-12-01', '2094-12-02'], slots: ['09:00', '14:00'], durationMin: 180 };
    const preview = await admin('/sessions/generate', { method: 'POST', body });
    assert.equal(preview.status, 200);
    const placed = preview.body.data.preview;
    assert.deepEqual(placed.map((row) => Number(row.classSectionId)).sort(), [w.sections.P, w.sections.C2].sort());
    assert.notEqual(`${placed[0].date} ${placed[0].time}`, `${placed[1].date} ${placed[1].time}`, '`good` sits both: different slots');
    assert.ok(placed.every((row) => `${row.date} ${row.time}` !== '2094-12-01 09:00'), 'not at the same time as C1');
    assert.equal((await one('SELECT COUNT(*) AS n FROM exam_sessions WHERE term_id = :t', { t: w.terms.now })).n, 2, 'preview saves nothing');
    const saved = await admin('/sessions/generate', { method: 'POST', body: { ...body, save: true } });
    assert.equal(saved.body.data.saved, 2);
    const published = await admin('/sessions/publish-all', { method: 'POST', body: { termId: w.terms.now, examType: 'final' } });
    assert.equal(published.body.data.published, 4);
    const list = await admin(`/sessions?termId=${w.terms.now}&examType=final`);
    assert.equal(list.body.data.sessions.length, 4);
    assert.equal(list.body.data.unscheduled.length, 0);
  });

  test('EX2 / EX3 eligibility and roll-number slip: attendance and fee hold bar the final', async () => {
    const list = await admin(`/eligibility?termId=${w.terms.now}`);
    assert.equal(list.status, 200);
    const row = (student, key) => list.body.data.rows.find((item) => Number(item.enrollmentId) === w.enrollments[`${student}.${key}`]);
    assert.equal(row('good', 'C1').allowed, true);
    assert.equal(row('short', 'C1').allowed, false); assert.equal(row('short', 'C1').barredBy, 'attendance');
    assert.equal(row('held', 'C1').allowed, false); assert.equal(row('held', 'C1').barredBy, 'hold');
    const slip = await call(`/student/exams/slip?termId=${w.terms.now}`, { as: 'held' });
    assert.equal(slip.status, 200);
    assert.equal(slip.body.data.courses.length, 1, 'the withdrawn course is not on the slip');
    assert.equal(slip.body.data.courses[0].allowed, false);
    assert.match(slip.body.data.courses[0].reasons[0], /Finance hold/);
    const good = await call(`/student/exams/slip?termId=${w.terms.now}`, { as: 'good' });
    assert.equal(good.body.data.published, true);
    assert.equal(good.body.data.courses.length, 3);
    assert.ok(good.body.data.courses.every((course) => course.allowed && course.final));
    const slips = await admin(`/slips?termId=${w.terms.now}`);
    assert.equal(slips.status, 200, JSON.stringify(slips.body));
    const printed = slips.body.data.find((item) => Number(item.student.id) === Number(w.students.held.id));
    assert.deepEqual(printed.courses, slip.body.data.courses, 'the exam office prints the same slip the student sees');
    assert.equal((await admin('/lookups/terms', { as: 'hod' })).status, 200, 'a HOD can choose the term of the results to review');
    assert.equal((await admin('/slips?termId=1', { as: 'hod' })).status, 403);
  });

  test('EX4 seating only for students allowed to sit; invigilators cannot be in two rooms at once', async () => {
    const [roomA, roomB] = w.rooms;
    const allocation = await admin(`/sessions/${w.sessions.C1}/rooms`, { method: 'POST', body: { roomId: roomA.id, seatsAllocated: 1 } });
    assert.equal(allocation.status, 201, JSON.stringify(allocation.body));
    const seats = await admin(`/sessions/${w.sessions.C1}/seats/generate`, { method: 'POST', body: { allocationIds: [allocation.body.data.id] } });
    assert.equal(seats.status, 200, JSON.stringify(seats.body));
    assert.equal(seats.body.data.seated, 1); assert.equal(seats.body.data.barred, 2);
    assert.equal(seats.body.data.seats[0].seatNo, 'A-001');
    const other = await admin(`/sessions/${w.sessions.C3}/rooms`, { method: 'POST', body: { roomId: roomB.id } });
    assert.equal(other.status, 201);
    assert.equal((await admin('/invigilation', { method: 'POST', body: { allocationId: allocation.body.data.id, userId: w.users.hod.id } })).status, 201);
    const twice = await admin('/invigilation', { method: 'POST', body: { allocationId: other.body.data.id, userId: w.users.hod.id } });
    assert.equal(twice.status, 409); assert.equal(twice.body.code, 'SCHEDULE_CONFLICT');
    // Releasing the first room removes its seats and duties and frees the invigilator and the room.
    assert.equal((await admin(`/allocations/${allocation.body.data.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await admin(`/sessions/${w.sessions.C1}/seats`)).body.data.length, 0);
    const duty = await admin('/invigilation', { method: 'POST', body: { allocationId: other.body.data.id, userId: w.users.hod.id } });
    assert.equal(duty.status, 201);
    assert.equal((await admin(`/invigilation/${duty.body.data.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await admin(`/sessions/${w.sessions.C1}/rooms`, { method: 'POST', body: { roomId: roomA.id, seatsAllocated: 1 } })).status, 201, 'the released room can be booked again');
    // EX2: a midterm checks holds only, so short attendance sits and the fee hold does not.
    const midterm = await admin('/sessions', { method: 'POST', body: { termId: w.terms.now, examType: 'midterm', classSectionId: w.sections.C1, startsAt: '2094-10-10T09:00:00+05:00', durationMin: 90 } });
    assert.equal(midterm.status, 201, JSON.stringify(midterm.body));
    const room = await admin(`/sessions/${midterm.body.data.id}/rooms`, { method: 'POST', body: { roomId: roomA.id } });
    const midSeats = await admin(`/sessions/${midterm.body.data.id}/seats/generate`, { method: 'POST', body: { allocationIds: [room.body.data.id] } });
    assert.equal(midSeats.body.data.seated, 2); assert.equal(midSeats.body.data.barred, 1);
  });

  test('EX5 – EX7 marks, submission and the approval chain with return and no self-approval', async () => {
    const sectionId = w.sections.C1;
    let response = await admin(`/sections/${sectionId}/assessment-scheme`, { method: 'PUT', body: { components: [
      { name: 'Midterm', componentType: 'midterm', totalMarks: 40, weightPercent: 40 }, { name: 'Final', componentType: 'final', totalMarks: 60, weightPercent: 60 }] } });
    assert.equal(response.status, 200);
    response = await admin(`/sections/${sectionId}/assessment-scheme/lock`, { method: 'POST' });
    const [mid, fin] = response.body.data.components;
    const e = (student) => w.enrollments[`${student}.C1`];
    const tooHigh = await admin(`/assessment-components/${mid.id}/marks`, { method: 'PUT', body: { marks: [{ studentEnrollmentId: e('good'), obtainedMarks: 41 }] } });
    assert.equal(tooHigh.status, 422);
    await admin(`/assessment-components/${mid.id}/marks`, { method: 'PUT', body: { marks: [{ studentEnrollmentId: e('good'), obtainedMarks: 36 }, { studentEnrollmentId: e('short'), obtainedMarks: 20 }, { studentEnrollmentId: e('held'), obtainedMarks: 30 }] } });
    const ahead = await admin(`/assessment-components/${fin.id}/marks`, { method: 'PUT', body: { marks: [{ studentEnrollmentId: e('good'), obtainedMarks: 54 }] } });
    assert.equal(ahead.body.code, 'PAPER_AHEAD', 'no final marks before the paper is over (EX6)');
    await query("UPDATE exam_sessions SET starts_at = DATE_SUB(NOW(), INTERVAL 2 DAY) WHERE exam_type = 'final' AND class_section_id IN (:sections)", { sections: w.ids.sections }, QueryTypes.UPDATE);
    // The final of a student barred by short attendance is recorded absent whatever is typed.
    await admin(`/assessment-components/${fin.id}/marks`, { method: 'PUT', body: { marks: [{ studentEnrollmentId: e('good'), obtainedMarks: 54 }, { studentEnrollmentId: e('short'), obtainedMarks: 55 }, { studentEnrollmentId: e('held'), obtainedMarks: 50 }] } });
    const finMarks = await admin(`/assessment-components/${fin.id}/marks`);
    const shortRow = finMarks.body.data.marks.find((row) => Number(row.studentEnrollmentId) === e('short'));
    assert.equal(shortRow.isBarred, true); assert.equal(shortRow.isAbsent, true);
    assert.equal((await admin(`/assessment-components/${mid.id}/publish`, { method: 'POST' })).status, 200);
    const early = await admin(`/sections/${sectionId}/results/submit`, { method: 'POST' });
    assert.equal(early.status, 409, 'final not published yet (EX6)');
    assert.equal((await admin(`/assessment-components/${fin.id}/publish`, { method: 'POST' })).status, 200);
    assert.equal((await admin(`/sections/${sectionId}/results/submit`, { method: 'POST' })).status, 201);
    const self = await admin(`/section-results/${sectionId}/approve`, { method: 'POST', body: {}, as: 'ctrlA' });
    assert.equal(self.status, 403); assert.equal(self.body.code, 'FORBIDDEN', 'the first approval belongs to the HOD, not to the Controller (RS8)');
    const noNote = await admin(`/section-results/${sectionId}/return`, { method: 'POST', body: {}, as: 'hod' });
    assert.equal(noNote.status, 422);
    const returned = await admin(`/section-results/${sectionId}/return`, { method: 'POST', body: { note: 'Recheck the midterm totals' }, as: 'hod' });
    assert.equal(returned.status, 200); assert.equal(returned.body.data.status, 'draft');
    assert.equal((await one('SELECT SUM(is_published) AS n FROM assessment_components WHERE id IN (:ids)', { ids: [mid.id, fin.id] })).n, '0', 'return unpublishes the marks');
    for (const component of [mid, fin]) assert.equal((await admin(`/assessment-components/${component.id}/publish`, { method: 'POST' })).status, 200);
    const detail = await admin(`/section-results/${sectionId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.students.find((row) => Number(row.enrollmentId) === e('short')).remark, 'SA');
    assert.ok(detail.body.data.anomalies.some((text) => /short attendance/.test(text)));
    await approveAndPublish('C1');
  });

  test('EX8 – EX10 grades (SA, W), best-attempt CGPA and standing after the last course is published', async () => {
    assert.deepEqual(await resultOf('good.C1'), { letter_grade: 'A', grade_point: '4.00', remark: null, in_gpa: 1, is_passed: 1 });
    const sa = await resultOf('short.C1');
    assert.equal(sa.letter_grade, 'F'); assert.equal(sa.remark, 'SA'); assert.equal(sa.is_passed, 0);
    assert.equal((await resultOf('held.C1')).letter_grade, 'A-');
    // `short` has no other course: standing applied at once (CGPA 0 → probation).
    assert.equal((await one('SELECT academic_standing FROM students WHERE id = :id', { id: w.students.short.id })).academic_standing, 'probation');
    // `good` still has P and C2 open: no standing yet for this term.
    assert.equal(await one('SELECT id FROM academic_standing_history WHERE student_id = :id AND term_id = :t', { id: w.students.good.id, t: w.terms.now }), undefined);
    await gradeSection('C2', [{ name: 'Final', componentType: 'final', totalMarks: 100, weightPercent: 100 }], { good: [70] });
    await approveAndPublish('C2');
    const withdrawn = await resultOf('held.C2');
    assert.equal(withdrawn.letter_grade, 'W'); assert.equal(withdrawn.in_gpa, 0);
    assert.equal((await resultOf('good.C2')).letter_grade, 'B-');
    await gradeSection('P', [{ name: 'Final', componentType: 'final', totalMarks: 100, weightPercent: 100 }], { good: [80] });
    const published = await approveAndPublish('P');
    assert.ok(published.standing.applied[w.students.good.id], 'standing applied once every course is published');
    const old = await one("SELECT r.in_gpa FROM student_course_results r WHERE r.student_enrollment_id = :e", { e: w.enrollments['good.Ppast'] });
    assert.equal(old.in_gpa, 0, 'the failed attempt is superseded');
    // (A- 3.66 + A 4.00 + B- 2.66) × 3 / 9 = 3.44
    const good = await one('SELECT cgpa, earned_credits FROM students WHERE id = :id', { id: w.students.good.id });
    assert.equal(Number(good.cgpa), 3.44); assert.equal(Number(good.earned_credits), 9);
    const term = await one('SELECT sgpa, cgpa FROM term_results WHERE student_id = :id AND term_id = :t', { id: w.students.good.id, t: w.terms.now });
    assert.equal(Number(term.sgpa), 3.44); assert.equal(Number(term.cgpa), 3.44);
    assert.equal(Number((await one('SELECT cgpa FROM term_results WHERE student_id = :id AND term_id = :t', { id: w.students.good.id, t: w.terms.past })).cgpa), 0, 'past term CGPA unchanged');
  });

  test('EX11 results are hidden by a results hold', async () => {
    const held = await call('/student/results', { as: 'held' });
    assert.equal(held.status, 423); assert.equal(held.body.code, 'HOLD_BLOCKS');
    const good = await call('/student/results', { as: 'good' });
    assert.equal(good.status, 200);
    assert.ok(good.body.data.some((row) => row.letterGrade === 'F' && Number(row.inGpa) === 0), 'old attempt listed, not counted');
  });

  test('EX12 grade change: valid grade, window, HOD then Controller, no self-approval, GPA recomputed', async () => {
    const result = await one('SELECT id FROM student_course_results WHERE student_enrollment_id = :e', { e: w.enrollments['good.C2'] });
    const bad = await admin('/grade-changes', { method: 'POST', body: { studentCourseResultId: result.id, newGrade: 'Z', reason: 'Totalling error in the final paper' } });
    assert.equal(bad.status, 422);
    const created = await admin('/grade-changes', { method: 'POST', body: { studentCourseResultId: result.id, newGrade: 'B', reason: 'Totalling error in the final paper' } });
    assert.equal(created.status, 201);
    const id = created.body.data.id;
    const self = await admin(`/grade-changes/${id}/review`, { method: 'POST', body: { decision: 'approve', version: 1 } });
    assert.equal(self.status, 403); assert.equal(self.body.code, 'FORBIDDEN', 'the first approval belongs to the HOD, not to the Controller (RS8)');
    assert.equal((await admin(`/grade-changes/${id}/review`, { method: 'POST', body: { decision: 'approve', version: 1 }, as: 'hod' })).status, 200);
    const done = await admin(`/grade-changes/${id}/controller-approve`, { method: 'POST', body: { version: 2 }, as: 'ctrlB' });
    assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.data.status, 'approved');
    assert.equal((await resultOf('good.C2')).letter_grade, 'B');
    // (3.66 + 4.00 + 3.00) × 3 / 9 = 3.55
    assert.equal(Number((await one('SELECT cgpa FROM students WHERE id = :id', { id: w.students.good.id })).cgpa), 3.55);
    await query('UPDATE section_results SET published_at = DATE_SUB(NOW(), INTERVAL 40 DAY) WHERE class_section_id = :s', { s: w.sections.C1 }, QueryTypes.UPDATE);
    const c1 = await one('SELECT id FROM student_course_results WHERE student_enrollment_id = :e', { e: w.enrollments['held.C1'] });
    const late = await admin('/grade-changes', { method: 'POST', body: { studentCourseResultId: c1.id, newGrade: 'A', reason: 'Asked after the window closed' } });
    assert.equal(late.status, 409);
  });

  test('EX13 – EX15 transcript, degree audit and conferral', async () => {
    const held = await admin('/transcripts/issue', { method: 'POST', body: { studentId: w.students.held.id, transcriptType: 'provisional' } });
    assert.equal(held.status, 423); assert.equal(held.body.code, 'HOLD_BLOCKS');
    const early = await admin('/transcripts/issue', { method: 'POST', body: { studentId: w.students.good.id, transcriptType: 'final' } });
    assert.equal(early.status, 409, 'final transcript only after conferral');
    const provisional = await admin('/transcripts/issue', { method: 'POST', body: { studentId: w.students.good.id, transcriptType: 'provisional' } });
    assert.equal(provisional.status, 201);
    assert.match(provisional.body.data.transcriptNo, /^TR-\d{4}-\d{8}$/);
    const terms = provisional.body.data.snapshot.terms;
    assert.equal(terms.length, 2);
    assert.equal(terms[0].courses[0].mark, 'R', 'superseded attempt marked R');

    const weak = await admin('/degree-audits/run', { method: 'POST', body: { studentId: w.students.short.id } });
    assert.equal(weak.body.data.eligible, false);
    assert.ok(weak.body.data.outstanding.some((item) => item.type === 'cgpa'));
    const audit = await admin('/degree-audits/run', { method: 'POST', body: { studentId: w.students.good.id } });
    assert.equal(audit.status, 201); assert.equal(audit.body.data.eligible, true, JSON.stringify(audit.body.data.outstanding));

    const convocation = await admin('/convocations', { method: 'POST', body: { title: `Test convocation ${suffix}`, heldOn: '2094-12-28', venueRoomId: w.rooms[0].id, status: 'open' } });
    w.convocation = convocation.body.data.id;
    const uncleared = await admin('/degree-conferrals', { method: 'POST', body: { convocationId: w.convocation, studentId: w.students.good.id } });
    assert.equal(uncleared.status, 409, 'graduation clearance required');
    await query("INSERT INTO clearance_requests (public_id, student_id, purpose, status, completed_at) VALUES (:p, :id, 'graduation', 'completed', NOW())", { p: publicId(), id: w.students.good.id }, QueryTypes.INSERT);
    const conferred = await admin('/degree-conferrals', { method: 'POST', body: { convocationId: w.convocation, studentId: w.students.good.id } });
    assert.equal(conferred.status, 201, JSON.stringify(conferred.body));
    assert.match(conferred.body.data.degreeNo, new RegExp(`^NBU-${w.programCode}-2094-\\d{4}$`));
    assert.equal((await one('SELECT status FROM students WHERE id = :id', { id: w.students.good.id })).status, 'graduated');
    const final = await admin('/transcripts/issue', { method: 'POST', body: { studentId: w.students.good.id, transcriptType: 'final' } });
    assert.equal(final.status, 201);
    assert.equal(final.body.data.snapshot.student.degreeNo, conferred.body.data.degreeNo);
  });
});
