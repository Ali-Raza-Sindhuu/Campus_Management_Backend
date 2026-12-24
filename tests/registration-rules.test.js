import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Registration rules RG1–RG16 (docs/13 §6.0) through the API, in a world of its own: two terms in 2093, test courses with
 * prerequisites, a test curriculum and batch, six students with different standing / holds / history, and timetabled sections.
 * Everything is removed afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const PASSWORD = 'Registration-Rules-Test-2026';
const users = { registrar: { role: 'REGISTRAR' } };
const w = { courses: {}, sections: {}, students: {}, terms: {}, ids: { courses: [], sections: [], offerings: [], windows: [], users: [], students: [] } };
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
async function call(path, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie ?? users.registrar.cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const admin = (path, options) => call(`/admin/registration${path}`, options);
async function studentCookie(key) {
  const student = w.students[key];
  if (student.cookie) return student.cookie;
  const token = randomBytes(32).toString('base64url');
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :userId, :hash, 'student', DATE_ADD(NOW(3), INTERVAL 1 HOUR))",
    { userId: student.userId, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  student.cookie = `cms_session=${token}`;
  return student.cookie;
}
const register = (student, sections, extra = {}) => admin('/enrollments', { method: 'POST', body: { studentId: w.students[student].id, termId: w.terms.now, sectionIds: sections.map((key) => w.sections[key]), ...extra } });
const enrolled = async (student) => (await query("SELECT COUNT(*) AS n FROM student_enrollments WHERE student_id = :id AND term_id = :termId AND status = 'registered'", { id: w.students[student].id, termId: w.terms.now }))[0].n;
const isoNow = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const dateNow = (days) => isoNow(days).slice(0, 10);

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [name, user] of Object.entries(users)) {
    user.username = `t_reg_${name}_${suffix}`;
    user.id = await insert(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :name, :hash, 0, 'active')`,
      { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, name: `Registration Tester ${name}`, hash: await hashPassword(PASSWORD) });
    await query('INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role', { id: user.id, role: user.role }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
    assert.equal(response.status, 200, `login ${name}`);
    user.cookie = response.headers.get('set-cookie').split(';')[0];
  }
  const [program] = await query("SELECT id, department_id FROM programs WHERE code = 'BSCS'");
  const [year] = await query('SELECT id FROM academic_years ORDER BY id LIMIT 1');
  // Terms: `past` (history) and `now` (the term being registered; classes start in 30 days so changes are drops).
  w.terms.past = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, status) VALUES (:year, :code, 'Test past', 'fall', '2093-01-10', '2093-05-10', '2093-01-10', 'closed')", { year: year.id, code: `RP${suffix}` });
  w.terms.now = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, status) VALUES (:year, :code, 'Test now', 'spring', '2093-08-10', '2093-12-10', :start, 'planned')", { year: year.id, code: `RN${suffix}`, start: dateNow(30) });
  // Courses (3 credits each). B needs A at C or better. C needs A or X (one group). Fillers F1–F5 for the credit limit.
  for (const key of ['A', 'B', 'C', 'X', 'D', 'E', 'G', 'K', 'H', 'I', 'FULL', 'OUT', 'F1', 'F2', 'F3', 'F4', 'F5']) {
    w.courses[key] = await insert("INSERT INTO courses (code, title, department_id, credit_hours_theory, credit_hours_lab, course_type, status) VALUES (:code, :title, :dept, 3, 0, 'core', 'active')",
      { code: `T${key}${suffix}`.slice(0, 20), title: `Registration test ${key}`, dept: program.department_id });
    w.ids.courses.push(w.courses[key]);
  }
  await query("INSERT INTO course_prerequisites (course_id, prerequisite_course_id, min_grade, rule_group) VALUES (:b, :a, 'C', 1), (:c, :a, NULL, 1), (:c, :x, NULL, 1)", { a: w.courses.A, b: w.courses.B, c: w.courses.C, x: w.courses.X }, QueryTypes.INSERT);
  w.curriculum = await insert("INSERT INTO curricula (program_id, code, name, effective_from_batch_year, total_credit_hours, status) VALUES (:program, :code, 'Registration test scheme', 2093, 130, 'active')", { program: program.id, code: `TC${suffix}` });
  for (const key of Object.keys(w.courses).filter((key) => key !== 'OUT')) {
    await query('INSERT INTO curriculum_courses (curriculum_id, course_id, semester_number) VALUES (:curriculum, :course, :semester)', { curriculum: w.curriculum, course: w.courses[key], semester: ['A', 'D', 'E', 'G', 'K', 'X'].includes(key) ? 1 : ['B', 'C'].includes(key) ? 2 : 4 }, QueryTypes.INSERT);
  }
  w.batch = await insert("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:program, :curriculum, :term, :code, 'Registration test batch', 'active')", { program: program.id, curriculum: w.curriculum, term: w.terms.past, code: `TB${suffix}` });
  w.batchSection = await insert("INSERT INTO batch_sections (batch_id, code, capacity) VALUES (:batch, 'A', 40)", { batch: w.batch });
  const [room] = await query("SELECT id FROM rooms WHERE code = 'CSB-3-308'");
  const [otherBatch] = await query('SELECT id FROM batches WHERE id <> :batch ORDER BY id LIMIT 1', { batch: w.batch });

  // Sections. Past term: history. Now term: what is registered.
  async function section(term, courseKey, { batchId = w.batch, seats = 40, slots = [], offeringId = null, code = 'A' } = {}) {
    const offering = offeringId ?? await insert("INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:term, :course, :dept, :batchId, 'open')", { term, course: w.courses[courseKey], dept: program.department_id, batchId });
    if (!offeringId) w.ids.offerings.push(offering);
    const id = await insert("INSERT INTO class_sections (course_offering_id, code, max_seats, enrolled_count, grading_scheme_id, status) VALUES (:offering, :code, :seats, 0, 1, 'active')", { offering, seats, code });
    for (const [day, start, end] of slots) await query("INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) VALUES (:id, :day, :start, :end, :room, 'lecture')", { id, day, start, end, room: room.id }, QueryTypes.INSERT);
    w.ids.sections.push(id);
    return id;
  }
  const past = {};
  for (const key of ['A', 'D', 'E', 'G', 'K']) past[key] = await section(w.terms.past, key);
  const [{ course_offering_id: kOffering }] = await query('SELECT course_offering_id FROM class_sections WHERE id = :id', { id: past.K });
  past.Kn = [past.K, await section(w.terms.past, 'K', { offeringId: kOffering, code: 'B' }), await section(w.terms.past, 'K', { offeringId: kOffering, code: 'C' })];
  const times = ['08:00', '09:30', '11:00', '12:30', '14:00', '15:30'];
  let slot = 0;
  const nextSlot = () => { const n = slot++; const start = times[n % 6]; const [h, m] = start.split(':').map(Number); const end = `${String(h + 1).padStart(2, '0')}:${String(m + 20).padStart(2, '0')}`; return [[1 + Math.floor(n / 6), start, end]]; };
  for (const key of ['A', 'B', 'C', 'D', 'E', 'G', 'K', 'F1', 'F2', 'F3', 'F4', 'F5']) w.sections[key] = await section(w.terms.now, key, { slots: nextSlot() });
  w.sections.H = await section(w.terms.now, 'H', { slots: [[5, '08:00', '09:20']] });
  w.sections.I = await section(w.terms.now, 'I', { slots: [[5, '08:30', '09:50']] });
  w.sections.FULL = await section(w.terms.now, 'FULL', { seats: 1, slots: [[5, '14:00', '15:20']] });
  await query('UPDATE class_sections SET enrolled_count = 1 WHERE id = :id', { id: w.sections.FULL }, QueryTypes.UPDATE);
  w.sections.OUT = await section(w.terms.now, 'OUT', { batchId: otherBatch.id, slots: [[5, '11:00', '12:20']] });
  const [{ course_offering_id: bOffering }] = await query('SELECT course_offering_id FROM class_sections WHERE id = :id', { id: w.sections.B });
  w.sections.B2 = await section(w.terms.now, 'B', { slots: [[5, '15:30', '16:50']], offeringId: bOffering, code: 'B' }); // second section of B (swap target)

  // Students: key → [cgpa, standing, activated, hold]
  const spec = { good: [3.0, 'good', true], strong: [3.8, 'good', true], probation: [1.8, 'probation', true], inactive: [3.0, 'good', false], held: [3.0, 'good', true, true], dismiss: [1.4, 'dismissal_recommended', true] };
  for (const [key, [cgpa, standing, activated, hold]] of Object.entries(spec)) {
    const reg = `TR-${suffix}-${key}`.slice(0, 30);
    const userId = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :reg, :email, :name, '!test', 0, 'active')",
      { publicId: publicId(), reg, email: `${reg}@test.local`, name: `Reg Test ${key}` });
    const id = await insert(`INSERT INTO students (public_id, user_id, registration_no, admission_source, program_id, batch_id, batch_section_id, admission_term_id, full_name, status, academic_standing, cgpa)
      VALUES (:publicId, :userId, :reg, 'import', :program, :batch, :section, :term, :name, 'active', :standing, :cgpa)`,
      { publicId: publicId(), userId, reg, program: program.id, batch: w.batch, section: w.batchSection, term: w.terms.past, name: `Reg Test ${key}`, standing, cgpa });
    w.students[key] = { id, userId };
    w.ids.users.push(userId); w.ids.students.push(id);
    if (activated) await query("INSERT INTO student_terms (student_id, term_id, semester_no, status) VALUES (:id, :term, 2, 'activated')", { id, term: w.terms.now }, QueryTypes.INSERT);
    if (hold) await query(`INSERT INTO student_holds (student_id, hold_type, blocks, reason) VALUES (:id, 'FINANCE', '["registration"]', 'Fee overdue (test)')`, { id }, QueryTypes.INSERT);
  }
  // History for `good`: A = B (pass), D = F (repeat), E = D (improvement), G = A (passed for good), K = F three times (limit).
  // `probation`: A = D (below the C needed for B). `strong`: A registered in the past term without a result (provisional).
  async function result(studentKey, courseKey, letter, gp, passed) {
    const enrollment = await insert("INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status) VALUES (:student, :section, :term, 'regular', 'completed')",
      { student: w.students[studentKey].id, section: past[courseKey], term: w.terms.past });
    await query("INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status) VALUES (:enrollment, 60, :letter, :gp, :qp, 3, :passed, 'published')",
      { enrollment, letter, gp, qp: gp * 3, passed }, QueryTypes.INSERT);
  }
  await result('good', 'A', 'B', 3, 1);
  await result('good', 'D', 'F', 0, 0);
  await result('good', 'E', 'D', 1, 1);
  await result('good', 'G', 'A', 4, 1);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const enrollment = await insert("INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status) VALUES (:student, :section, :term, 'repeat', 'completed')", { student: w.students.good.id, section: past.Kn[attempt], term: w.terms.past });
    await query("INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status) VALUES (:enrollment, 30, 'F', 0, 0, 3, 0, 'published')", { enrollment }, QueryTypes.INSERT);
  }
  await result('probation', 'A', 'D', 1, 1);
  await query("INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status) VALUES (:student, :section, :term, 'regular', 'registered')", { student: w.students.strong.id, section: past.A, term: w.terms.past }, QueryTypes.INSERT);
});

after(async () => {
  const students = w.ids.students.length ? w.ids.students : [0];
  await query('DELETE m FROM attendance_marks m JOIN student_enrollments e ON e.id = m.student_enrollment_id WHERE e.student_id IN (:students)', { students }, QueryTypes.DELETE);
  await query('DELETE r FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.student_id IN (:students)', { students }, QueryTypes.DELETE);
  for (const table of ['student_enrollments', 'add_drop_requests', 'student_terms', 'student_holds', 'fines']) await query(`DELETE FROM ${table} WHERE student_id IN (:students)`, { students }, QueryTypes.DELETE);
  await query('DELETE FROM students WHERE id IN (:students)', { students }, QueryTypes.DELETE);
  const sections = w.ids.sections.length ? w.ids.sections : [0];
  await query('DELETE FROM attendance_sessions WHERE class_section_id IN (:sections)', { sections }, QueryTypes.DELETE);
  await query('DELETE FROM timetable_slots WHERE class_section_id IN (:sections)', { sections }, QueryTypes.DELETE);
  await query('DELETE FROM class_sections WHERE id IN (:sections)', { sections }, QueryTypes.DELETE);
  if (w.ids.offerings.length) await query('DELETE FROM course_offerings WHERE id IN (:ids)', { ids: w.ids.offerings }, QueryTypes.DELETE);
  await query('DELETE FROM registration_windows WHERE term_id IN (:terms)', { terms: [w.terms.past ?? 0, w.terms.now ?? 0] }, QueryTypes.DELETE);
  if (w.batch) { await query('DELETE FROM batch_sections WHERE batch_id = :batch', { batch: w.batch }, QueryTypes.DELETE); await query('DELETE FROM batches WHERE id = :batch', { batch: w.batch }, QueryTypes.DELETE); }
  if (w.curriculum) { await query('DELETE FROM curriculum_courses WHERE curriculum_id = :id', { id: w.curriculum }, QueryTypes.DELETE); await query('DELETE FROM curricula WHERE id = :id', { id: w.curriculum }, QueryTypes.DELETE); }
  if (w.ids.courses.length) { await query('DELETE FROM course_prerequisites WHERE course_id IN (:ids) OR prerequisite_course_id IN (:ids)', { ids: w.ids.courses }, QueryTypes.DELETE); await query('DELETE FROM courses WHERE id IN (:ids)', { ids: w.ids.courses }, QueryTypes.DELETE); }
  await query('DELETE FROM terms WHERE id IN (:terms)', { terms: [w.terms.past ?? 0, w.terms.now ?? 0] }, QueryTypes.DELETE);
  const userIds = [...w.ids.users, ...Object.values(users).map((user) => user.id)].filter(Boolean);
  if (userIds.length) {
    await query('DELETE FROM auth_sessions WHERE subject_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id IN (:userIds)', { userIds }, QueryTypes.DELETE);
  }
  server?.close();
  await sequelize.close();
});

describe('Registration rules (docs/13 §6.0)', () => {
  test('RG2 who may register: activation, holds and standing cannot be overridden', async () => {
    const inactive = await register('inactive', ['A']);
    assert.equal(inactive.status, 423); assert.equal(inactive.body.code, 'NOT_ACTIVATED');
    const held = await register('held', ['A'], { override: { prerequisite: true, creditLoad: true, reason: 'Trying to override a hold' } });
    assert.equal(held.status, 423); assert.equal(held.body.code, 'HOLD_BLOCKS');
    const dismiss = await register('dismiss', ['A']);
    assert.equal(dismiss.status, 423); assert.equal(dismiss.body.code, 'STANDING_BLOCK');
  });

  test('RG3 a course outside the batch and curriculum is refused', async () => {
    const response = await register('good', ['OUT']);
    assert.equal(response.status, 422); assert.equal(response.body.code, 'NOT_OFFERED');
  });

  test('RG4 prerequisites: grade minimum, OR groups, provisional in-progress, Registrar waiver', async () => {
    const low = await register('probation', ['B']);
    assert.equal(low.body.code, 'PREREQUISITE_MISSING', 'A = D is below the C needed');
    const strong = await admin('/check', { method: 'POST', body: { studentId: w.students.strong.id, termId: w.terms.now, sectionIds: [w.sections.C] } });
    assert.equal(strong.status, 200);
    const prerequisite = strong.body.data.sections[0].checks.find((item) => item.rule === 'RG4');
    assert.equal(prerequisite.ok, true); assert.equal(prerequisite.provisional, true, 'A still in progress counts provisionally');
    const waived = await register('probation', ['B'], { override: { prerequisite: true, creditLoad: false, reason: 'Department chair approved the waiver in writing' } });
    assert.equal(waived.status, 201, JSON.stringify(waived.body));
    const [row] = await query('SELECT override_reason, override_by FROM student_enrollments WHERE student_id = :id AND class_section_id = :section', { id: w.students.probation.id, section: w.sections.B });
    assert.match(row.override_reason, /chair/); assert.equal(row.override_by, users.registrar.id);
  });

  test('RG5 / RG6 once per course, repeat limit, type set by the system', async () => {
    assert.equal((await register('good', ['G'])).body.code, 'ALREADY_PASSED');
    assert.equal((await register('good', ['K'])).body.code, 'REPEAT_LIMIT');
    const ok = await register('good', ['B', 'D', 'E']);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const types = Object.fromEntries(ok.body.data.registered.map((row) => [row.sectionId, row.type]));
    assert.deepEqual([types[w.sections.B], types[w.sections.D], types[w.sections.E]], ['regular', 'repeat', 'improvement']);
    assert.equal((await register('good', ['B2'])).body.code, 'ALREADY_REGISTERED', 'a second section of the same course');
  });

  test('RG7 credit load: normal 18, overload 21 at CGPA ≥ 3.5, probation 15, Registrar override', async () => {
    // good has 9 credits; +F1..F4 = 21 > 18
    const over = await register('good', ['F1', 'F2', 'F3', 'F4']);
    assert.equal(over.status, 422); assert.equal(over.body.code, 'CREDIT_LIMIT');
    const strong = await register('strong', ['A', 'D', 'F1', 'F2', 'F3', 'F4', 'F5']);
    assert.equal(strong.status, 201, `21 credits allowed at CGPA 3.8: ${JSON.stringify(strong.body)}`);
    // probation holds B (3, waived prerequisite): + 5 fillers = 18 > 15; + 4 fillers = 15 is the limit
    assert.equal((await register('probation', ['F1', 'F2', 'F3', 'F4', 'F5'])).body.code, 'CREDIT_LIMIT');
    assert.equal((await register('probation', ['F1', 'F2', 'F3', 'F4'])).status, 201);
    const forced = await register('good', ['F1', 'F2', 'F3', 'F4'], { override: { prerequisite: false, creditLoad: true, reason: 'Final-year student allowed one extra course' } });
    assert.equal(forced.status, 201, JSON.stringify(forced.body));
    const [row] = await query('SELECT override_reason FROM student_enrollments WHERE student_id = :id AND class_section_id = :section', { id: w.students.good.id, section: w.sections.F4 });
    assert.match(row.override_reason, /Final-year/);
    await query("UPDATE student_enrollments SET status = 'dropped' WHERE student_id = :id AND class_section_id IN (:sections)", { id: w.students.good.id, sections: [w.sections.F1, w.sections.F2, w.sections.F3, w.sections.F4] }, QueryTypes.UPDATE);
  });

  test('RG8 / RG9 / RG10 clashes and seats, all or nothing', async () => {
    const before = await enrolled('good');
    const clash = await register('good', ['H', 'I']);
    assert.equal(clash.status, 409); assert.equal(clash.body.code, 'SCHEDULE_CONFLICT');
    const full = await register('good', ['F1', 'FULL']);
    assert.equal(full.status, 409); assert.equal(full.body.code, 'CAPACITY_EXCEEDED');
    assert.ok(full.body.errors.length >= 1);
    assert.equal(await enrolled('good'), before, 'nothing saved when one section fails');
  });

  test('RG1 student channel needs a window; a late window raises one fine', async () => {
    const cookie = await studentCookie('good');
    const closed = await call('/student/registration/enrollments', { method: 'POST', cookie, body: { termId: w.terms.now, sectionIds: [w.sections.F1] } });
    assert.equal(closed.status, 423); assert.equal(closed.body.code, 'WINDOW_CLOSED');
    const window = await admin('/windows', { method: 'POST', body: { termId: w.terms.now, windowType: 'late', opensAt: isoNow(-1), closesAt: isoNow(2), status: 'scheduled' } });
    assert.equal(window.status, 201);
    const late = await call('/student/registration/enrollments', { method: 'POST', cookie, body: { termId: w.terms.now, sectionIds: [w.sections.F1] } });
    assert.equal(late.status, 201, JSON.stringify(late.body));
    assert.equal(late.body.data.lateFine.amount, 1000);
    const again = await call('/student/registration/enrollments', { method: 'POST', cookie, body: { termId: w.terms.now, sectionIds: [w.sections.F2] } });
    assert.equal(again.status, 201); assert.equal(again.body.data.lateFine, null, 'one fine per term');
    // RG11a: while the window is open the student removes an own course directly; someone else's is not found.
    const [own] = await query("SELECT id FROM student_enrollments WHERE student_id = :id AND class_section_id = :section AND status = 'registered'", { id: w.students.good.id, section: w.sections.F2 });
    const removed = await call(`/student/registration/enrollments/${own.id}`, { method: 'DELETE', cookie });
    assert.equal(removed.status, 200, JSON.stringify(removed.body)); assert.equal(removed.body.data.status, 'dropped');
    assert.equal((await call(`/student/registration/enrollments/${own.id}`, { method: 'DELETE', cookie: await studentCookie('strong') })).status, 404);
    const readd = await call('/student/registration/enrollments', { method: 'POST', cookie, body: { termId: w.terms.now, sectionIds: [w.sections.F2] } });
    assert.equal(readd.status, 201, JSON.stringify(readd.body));
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM fines WHERE student_id = :id AND fine_type = 'late_registration'", { id: w.students.good.id });
    assert.equal(Number(n), 1);
    const offer = await call(`/student/registration/offerings?termId=${w.terms.now}`, { cookie });
    assert.equal(offer.status, 200);
    assert.ok(offer.body.data.registered.length >= 5);
  });

  test('RG11 swap needs the add/drop window; approval re-runs the rules', async () => {
    const cookie = await studentCookie('good');
    const body = { termId: w.terms.now, action: 'swap', classSectionId: w.sections.B, toClassSectionId: w.sections.B2, reason: 'Morning section clashes with my job' };
    assert.equal((await call('/student/add-drop-requests', { method: 'POST', cookie, body })).body.code, 'WINDOW_CLOSED');
    await admin('/windows', { method: 'POST', body: { termId: w.terms.now, windowType: 'add_drop', opensAt: isoNow(-1), closesAt: isoNow(2), status: 'scheduled' } });
    const created = await call('/student/add-drop-requests', { method: 'POST', cookie, body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal((await admin(`/add-drop-requests/${created.body.data.id}/reject`, { method: 'POST', body: {} })).status, 422, 'a rejection needs a note');
    const approved = await admin(`/add-drop-requests/${created.body.data.id}/approve`, { method: 'POST', body: { note: 'OK' } });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const [row] = await query('SELECT class_section_id FROM student_enrollments WHERE student_id = :id AND term_id = :term AND status = \'registered\' AND class_section_id IN (:b, :b2)', { id: w.students.good.id, term: w.terms.now, b: w.sections.B, b2: w.sections.B2 });
    assert.equal(row.class_section_id, w.sections.B2);
    // A course is added the same way: nothing is registered before the approval.
    const has = async () => (await query("SELECT id FROM student_enrollments WHERE student_id = :id AND class_section_id = :section AND status = 'registered'", { id: w.students.good.id, section: w.sections.F3 })).length;
    const add = await call('/student/add-drop-requests', { method: 'POST', cookie, body: { termId: w.terms.now, action: 'add', classSectionId: w.sections.F3, reason: 'I have room for one more course' } });
    assert.equal(add.status, 201, JSON.stringify(add.body)); assert.equal(await has(), 0);
    const added = await admin(`/add-drop-requests/${add.body.data.id}/approve`, { method: 'POST', body: {} });
    assert.equal(added.status, 200, JSON.stringify(added.body)); assert.equal(await has(), 1);
  });

  test('RG12 drop before classes, withdraw (W) until week 10, then closed', async () => {
    const [enrollment] = await query("SELECT id FROM student_enrollments WHERE student_id = :id AND class_section_id = :section AND status = 'registered'", { id: w.students.strong.id, section: w.sections.F5 });
    assert.equal((await admin(`/enrollments/${enrollment.id}/withdraw`, { method: 'POST', body: { reason: 'Test' } })).status, 409, 'before classes: drop, not withdraw');
    await query("DELETE FROM registration_windows WHERE term_id = :term AND window_type = 'add_drop'", { term: w.terms.now }, QueryTypes.DELETE);
    await query('UPDATE terms SET classes_start_on = :start WHERE id = :id', { start: dateNow(-21), id: w.terms.now }, QueryTypes.UPDATE);
    assert.equal((await admin(`/enrollments/${enrollment.id}/drop`, { method: 'POST', body: { reason: 'Test' } })).status, 409, 'week 3: only withdraw');
    const withdrawn = await admin(`/enrollments/${enrollment.id}/withdraw`, { method: 'POST', body: { reason: 'Medical reasons' } });
    assert.equal(withdrawn.status, 200); assert.equal(withdrawn.body.data.status, 'withdrawn');
    const [still] = await query("SELECT id FROM student_enrollments WHERE student_id = :id AND class_section_id = :section AND status = 'registered'", { id: w.students.strong.id, section: w.sections.F4 });
    const selfDrop = await call(`/student/registration/enrollments/${still.id}`, { method: 'DELETE', cookie: await studentCookie('strong') });
    assert.equal(selfDrop.status, 409, 'RG11a: classes started, no self-drop'); assert.equal(selfDrop.body.code, 'INVALID_STATE');
    await query('UPDATE terms SET classes_start_on = :start WHERE id = :id', { start: dateNow(-80), id: w.terms.now }, QueryTypes.UPDATE);
    const cookie = await studentCookie('strong');
    const late = await call('/student/add-drop-requests', { method: 'POST', cookie, body: { termId: w.terms.now, action: 'withdraw', classSectionId: w.sections.F4, reason: 'Too late to withdraw now' } });
    assert.equal(late.status, 423); assert.equal(late.body.code, 'WITHDRAW_CLOSED');
  });

  test('RG13 / RG14 attendance eligibility and condonation', async () => {
    const section = w.sections.F3;
    assert.equal((await register('good', ['F3'])).status, 201, 'good: 15 + 3 = 18');
    const enrollments = await query("SELECT id, student_id FROM student_enrollments WHERE class_section_id = :section AND status = 'registered'", { section });
    const good = enrollments.find((row) => row.student_id === w.students.good.id);
    const strong = enrollments.find((row) => row.student_id === w.students.strong.id);
    assert.ok(good && strong, 'both registered in F3');
    for (let n = 0; n < 10; n += 1) {
      const sessionId = await insert("INSERT INTO attendance_sessions (class_section_id, session_date, status) VALUES (:section, :day, 'submitted')", { section, day: dateNow(-20 + n) });
      await query('INSERT INTO attendance_marks (attendance_session_id, student_enrollment_id, status) VALUES (:s, :g, :gs), (:s, :t, :ts)',
        { s: sessionId, g: good.id, gs: n < 7 ? 'present' : n === 7 ? 'late' : 'absent', t: strong.id, ts: n < 6 ? 'present' : 'absent' }, QueryTypes.INSERT);
    }
    const list = await admin(`/eligibility?termId=${w.terms.now}`);
    const mine = Object.fromEntries(list.body.data.rows.filter((row) => Number(row.classSectionId) === section).map((row) => [row.studentId, row]));
    assert.equal(mine[w.students.good.id].attendancePercent, 80); assert.equal(mine[w.students.good.id].eligibility, 'eligible');
    assert.equal(mine[w.students.strong.id].eligibility, 'short', '60 % is below the condonable floor');
    assert.equal((await admin(`/eligibility/${strong.id}/condone`, { method: 'POST', body: { note: 'Trying to condone 60 percent' } })).body.code, 'NOT_CONDONABLE');
    await query("UPDATE attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id SET m.status = 'absent' WHERE m.student_enrollment_id = :id AND a.session_date = :day", { id: good.id, day: dateNow(-14) }, QueryTypes.UPDATE);
    const condoned = await admin(`/eligibility/${good.id}/condone`, { method: 'POST', body: { note: 'Hospital admission certificate verified' } });
    assert.equal(condoned.status, 200, `70 % is condonable: ${JSON.stringify(condoned.body)}`);
    assert.equal((await admin(`/eligibility/${good.id}/condone`, { method: 'POST', body: { note: 'Hospital admission certificate verified' } })).status, 409, 'once only');
  });

  test('RG15 bulk preview: each student ready or skipped with reasons', async () => {
    const response = await admin('/enrollments/bulk-preview', { method: 'POST', body: { termId: w.terms.now, batchSectionId: w.batchSection, sectionIds: [w.sections.H] } });
    assert.equal(response.status, 200);
    const byReg = Object.fromEntries(response.body.data.results.map((row) => [row.registrationNo.split('-').pop(), row]));
    assert.equal(byReg.inactive.outcome, 'skipped'); assert.match(byReg.inactive.reasons.join(' '), /not activated/);
    assert.equal(byReg.held.outcome, 'skipped');
    assert.equal(byReg.dismiss.outcome, 'skipped');
    assert.equal(byReg.good.outcome, 'skipped', 'good is already at 18 credits');
    assert.match(byReg.good.reasons.join(' '), /above your limit/);
    assert.equal(byReg.strong.outcome, 'ready', 'strong may overload to 21');
  });
});
