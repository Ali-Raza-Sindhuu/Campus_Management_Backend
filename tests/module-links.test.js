import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { publicId } from '../src/modules/identity/crypto.js';
import { insert, query, startApi } from './support/people.js';

/** Rules that join two modules: convocation and entry-test rooms (EX15, AD8, CA6), final projects (ST20), self-assessment (HR18), complaints (AD15). */
let api; const w = {};
const post = (path, body = {}, as) => api.call(path, { method: 'POST', body, as });
const YEAR = new Date().getFullYear() + 3;

before(async () => {
  api = await startApi('lnk');
  await api.person('admin', 'admin', 'SUPER_ADMIN'); await api.person('librarian', 'admin', 'LIBRARIAN'); await api.person('registrar', 'admin', 'REGISTRAR'); const teacher = await api.person('teacher', 'teacher'); const student = await api.person('student', 'student');
  const [like] = await query('SELECT department_id, designation_id FROM employees WHERE is_faculty = 1 LIMIT 1'); const [batch] = await query('SELECT id, program_id, intake_term_id FROM batches ORDER BY id LIMIT 1');
  const employee = (no, userId) => insert("INSERT INTO employees (public_id, employee_no, user_id, full_name, department_id, designation_id, employment_type, is_faculty, joining_date, status) VALUES (:p, :no, :userId, 'Link Test Teacher', :dep, :des, 'permanent', 1, '2020-01-01', 'active')", { p: publicId(), no: `T-${no}-${api.suffix}`, userId, dep: like.department_id, des: like.designation_id });
  w.teacher = await employee('A', teacher); w.second = await employee('B', null); w.employees = [w.teacher, w.second];
  w.student = await insert("INSERT INTO students (public_id, user_id, registration_no, program_id, batch_id, admission_term_id, full_name, status) VALUES (:p, :userId, :no, :program, :batch, :term, 'Link Test Student', 'active')", { p: publicId(), userId: student, no: `T-LNK-${api.suffix}`, program: batch.program_id, batch: batch.id, term: batch.intake_term_id });
  [w.hall] = (await query("SELECT id FROM rooms WHERE room_type = 'auditorium' AND status = 'active' AND is_bookable = 1 LIMIT 1")).map((row) => row.id);
  w.cycle = await insert("INSERT INTO appraisal_cycles (code, name, year, starts_on, ends_on, status) VALUES (:code, 'Link test cycle', :year, CURRENT_DATE, DATE_ADD(CURRENT_DATE, INTERVAL 20 DAY), 'open')", { code: `T-${api.suffix}`, year: YEAR });
  w.application = (await query("SELECT id, application_no, JSON_UNQUOTE(JSON_EXTRACT(personal, '$.cnic')) AS cnic FROM admission_applications a WHERE JSON_EXTRACT(personal, '$.cnic') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM admission_grievances g WHERE g.application_id = a.id) LIMIT 1"))[0];
});
after(() => api.stop([
  'DELETE FROM appraisal_self_assessments WHERE cycle_id = :cycle', 'DELETE FROM appraisals WHERE cycle_id = :cycle', 'DELETE FROM appraisal_cycles WHERE id = :cycle', 'DELETE FROM thesis_supervisions WHERE student_id = :student',
  'DELETE i FROM clearance_items i JOIN clearance_requests r ON r.id = i.request_id WHERE r.student_id = :student', 'DELETE FROM clearance_requests WHERE student_id = :student',
  'DELETE FROM students WHERE id = :student', 'DELETE FROM employees WHERE id IN (:employees)', 'DELETE FROM room_bookings WHERE booked_by IN (:users)', 'DELETE FROM convocations WHERE title LIKE :title', 'DELETE FROM admission_grievances WHERE application_id = :applicationId',
  "DELETE FROM audit_logs WHERE entity_type = 'admission_grievance' AND actor_user_id IS NULL AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)",
], { ...w, title: `%${api.suffix}`, applicationId: w.application.id }));

describe('Links between modules', () => {
  test('EX15 a convocation books its venue, moves with its date, and frees it when cancelled', async () => {
    const plan = { title: `Convocation ${api.suffix}`, heldOn: `${YEAR}-03-14`, venueRoomId: w.hall }; const booked = () => query("SELECT starts_at FROM room_bookings WHERE source_type = 'convocation' AND source_id = :id AND status = 'confirmed'", { id: w.convocation });
    const { data } = await post('/admin/exams/convocations', plan); w.convocation = data.id; assert.equal((await booked()).length, 1);
    const clash = await post('/admin/exams/convocations', { ...plan, title: `Second ${api.suffix}` }); assert.equal(clash.code, 'SCHEDULE_CONFLICT'); assert.deepEqual(clash.paths, ['venueRoomId']);
    assert.equal((await query('SELECT COUNT(*) AS n FROM convocations WHERE title = :title', { title: `Second ${api.suffix}` }))[0].n, 0);
    await api.good(`/admin/exams/convocations/${w.convocation}`, { method: 'PUT', body: { ...plan, heldOn: `${YEAR}-03-21` } }); assert.equal((await booked()).length, 1);
    assert.equal((await post(`/admin/exams/convocations/${w.convocation}/complete`)).code, 'INVALID_STATE');
    await api.good(`/admin/exams/convocations/${w.convocation}/cancel`, { method: 'POST' }); assert.equal((await booked()).length, 0);
    assert.equal((await post(`/admin/exams/convocations/${w.convocation}/cancel`)).code, 'INVALID_STATE');
  });
  test('ST20 one running project, two different teachers, visible in both portals', async () => {
    const project = { studentId: w.student, title: `Rainfall maps ${api.suffix}`, supervisorId: w.teacher, coSupervisorId: w.teacher };
    assert.deepEqual((await post('/admin/students/projects', project)).paths, ['coSupervisorId']);
    const { id } = await api.good('/admin/students/projects', { method: 'POST', body: { ...project, coSupervisorId: w.second } }, 201);
    assert.equal((await post('/admin/students/projects', { ...project, coSupervisorId: null })).code, 'PROJECT_RUNNING');
    assert.equal((await post(`/admin/students/projects/${id}/complete`)).code, 'INVALID_STATE');
    await api.good(`/admin/students/projects/${id}/approve`, { method: 'POST' });
    assert.equal((await api.good('/teacher/supervisions', { as: 'teacher' }))[0].title, project.title);
    assert.equal((await api.good('/student/project', { as: 'student' })).supervisorName, 'Link Test Teacher');
    await api.good(`/admin/students/projects/${id}/complete`, { method: 'POST' });
    assert.equal((await api.call(`/admin/students/projects/${id}`, { method: 'PUT', body: { title: 'Another title', supervisorId: w.teacher } })).code, 'INVALID_STATE');
  });
  test('HR18 the teacher writes first, sees the review after approval, and the cycle closes after that', async () => {
    const self = { achievements: 'Taught four sections and one new lab course.', plans: 'Publish the lab manual.' };
    const [open] = await query("SELECT id FROM appraisal_cycles WHERE status = 'open' AND CURRENT_DATE BETWEEN starts_on AND ends_on ORDER BY starts_on DESC LIMIT 1"); assert.equal(open.id, w.cycle);
    assert.equal((await api.good('/teacher/appraisal', { method: 'PUT', body: self, as: 'teacher' })).self.plans, self.plans);
    assert.ok((await api.good('/admin/hr/growth')).selfAssessments.some((row) => row.employeeId === w.teacher));
    const review = await api.good('/admin/hr/appraisals', { method: 'POST', body: { cycleId: w.cycle, employeeId: w.teacher, reviewerEmployeeId: w.second, scores: [{ criterion: 'Teaching', rating: 4 }, { criterion: 'Conduct', rating: 5 }] } }, 201);
    assert.equal((await api.call('/teacher/appraisal', { method: 'PUT', body: self, as: 'teacher' })).code, 'INVALID_STATE');
    assert.equal((await api.good('/teacher/appraisal', { as: 'teacher' })).reviews.length, 0); assert.equal((await post(`/admin/hr/appraisal-cycles/${w.cycle}/close`)).code, 'INVALID_STATE');
    await api.good(`/admin/hr/appraisals/${review.id}/approve`, { method: 'POST', body: { version: review.version } });
    assert.equal((await api.good('/teacher/appraisal', { as: 'teacher' })).reviews[0].totalRating, 4.5);
    assert.equal((await api.good(`/admin/hr/appraisal-cycles/${w.cycle}/close`, { method: 'POST' })).status, 'closed');
  });
  test('AD15 a complaint from the tracking page is answered, and the staff note stays inside', async () => {
    const { application_no: applicationNo, cnic } = w.application; const complaint = { applicationNo, cnic, category: 'fee', description: 'The fee was paid twice by mistake.' };
    assert.equal((await post('/public/admissions/applications/complaints', { ...complaint, cnic: '11111-1111111-1' }, null)).status, 404);
    for (let n = 0; n < 3; n += 1) assert.equal((await post('/public/admissions/applications/complaints', complaint, null)).status, 201);
    assert.equal((await post('/public/admissions/applications/complaints', complaint, null)).code, 'TOO_MANY_OPEN');
    const [first] = (await api.good('/admin/admissions/grievances')).filter((row) => row.applicationNo === applicationNo);
    const answer = (body) => api.call(`/admin/admissions/grievances/${first.id}`, { method: 'PATCH', body: { version: first.version, ...body } });
    assert.deepEqual((await answer({ resolve: true })).paths, ['response']);
    assert.equal((await answer({ resolve: true, response: 'The money will be returned.', internalNote: 'Ask Finance' })).status, 200);
    const seen = (await post('/public/admissions/applications/track', { applicationNo, cnic }, null)).data.grievances;
    assert.equal(seen.filter((row) => row.status === 'resolved' && row.response === 'The money will be returned.').length, 1); assert.ok(!JSON.stringify(seen).includes('Ask Finance'));
    assert.deepEqual((await post('/admin/admissions/grievances', { applicationNo: 'APP-NONE-00000', category: 'fee', description: complaint.description })).paths, ['applicationNo']);
    assert.equal((await post('/admin/admissions/grievances', { applicationNo, category: 'fee', description: complaint.description })).status, 201);
  });
  test('ST14 an office marks only its own clearance item; the Registrar marks any', async () => {
    const { id } = await api.good(`/admin/students/${w.student}/clearance`, { method: 'POST', body: { purpose: 'graduation' } }, 201); const seen = await api.good(`/admin/students/clearance/${id}`, { as: 'librarian' });
    const item = Object.fromEntries(seen.items.map((row) => [row.office, row])); assert.deepEqual(seen.items.filter((row) => row.canMark).map((row) => row.office), ['library']);
    const mark = (office, as) => api.call(`/admin/students/clearance/items/${item[office].id}`, { method: 'PATCH', body: { status: 'cleared' }, as });
    assert.equal((await mark('hostel', 'librarian')).code, 'FORBIDDEN'); assert.equal((await mark('library', 'librarian')).status, 200);
    assert.equal((await mark('department', 'registrar')).status, 200); assert.equal((await mark('hostel', 'registrar')).status, 200);
  });
  test('CA6 an entry test cannot take a room while a class meets there', async () => {
    const [slot] = await query(`SELECT s.room_id, s.day_of_week, s.start_time, DATE_FORMAT(t.classes_start_on, '%Y-%m-%d') AS starts, r.exam_capacity FROM timetable_slots s JOIN rooms r ON r.id = s.room_id AND r.exam_capacity > 0 AND r.is_bookable = 1 AND r.status = 'active' JOIN class_sections cs ON cs.id = s.class_section_id
      JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms t ON t.id = o.term_id WHERE t.classes_start_on IS NOT NULL ORDER BY t.starts_on DESC LIMIT 1`);
    const [cycle] = await query('SELECT id FROM admission_cycles ORDER BY id LIMIT 1'); const at = new Date(`${slot.starts}T${slot.start_time}+05:00`);
    while ((new Date(at.getTime() + 18_000_000).getUTCDay() + 6) % 7 + 1 !== slot.day_of_week) at.setUTCDate(at.getUTCDate() + 1);
    const result = await post('/admin/admissions/test-sessions', { cycleId: cycle.id, testName: `Test ${api.suffix}`, startsAt: at.toISOString(), durationMin: 60, rooms: [{ roomId: slot.room_id, seatCapacity: 1 }] });
    assert.equal(result.code, 'SCHEDULE_CONFLICT', result.message);
    assert.equal((await query('SELECT COUNT(*) AS n FROM admission_test_sessions WHERE test_name = :name', { name: `Test ${api.suffix}` }))[0].n, 0);
  });
});
