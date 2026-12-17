import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Scheduling rules (docs/13 §5.1, S1–S20): offerings, class sections, bell schedule, timetable, workload.
 * Works in the far-future year 2092-93 with a throw-away BSCS intake; everything is hard-deleted afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const PASSWORD = 'Scheduling-Rules-2026';
const user = { username: `t_sched_${suffix.toLowerCase()}` };
const TERM = `FA92${suffix}`.slice(0, 20);
const BATCH = `BSCS-F92${suffix}`.slice(0, 20);
let cookie;
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
    VALUES (:publicId, :username, :email, 'Scheduling Tester', :hash, 0, 'active')`,
  { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
  user.id = id;
  await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ACADEMIC_COORDINATOR'", { id }, QueryTypes.INSERT);
  const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
  cookie = response.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  const termIds = (await query("SELECT t.id FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE y.code = '2092-93'")).map((row) => row.id);
  if (termIds.length) {
    await query('DELETE ts FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE s FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM course_offerings WHERE term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE bs FROM batch_sections bs JOIN batches b ON b.id = bs.batch_id WHERE b.intake_term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM batches WHERE intake_term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM calendar_events WHERE term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM terms WHERE id IN (:termIds)', { termIds }, QueryTypes.DELETE);
  }
  await query("DELETE FROM academic_years WHERE code = '2092-93'", {}, QueryTypes.DELETE);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :id", { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier = :name', { name: user.username }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id = :id', { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id = :id', { id: user.id }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('scheduling rules', () => {
  let term;
  let batch;
  let generated;
  let sectionA;
  const rooms = {};

  test('setup: 2092-93, FA92 with full dates, a BSCS intake split into A (40) and B (30)', async () => {
    const year = (await call('/admin/academic/years', { method: 'POST', body: { code: '2092-93', startsOn: '2092-08-01', endsOn: '2093-07-31' } })).body.data;
    const created = await call('/admin/academic/terms', { method: 'POST', body: {
      academicYearId: year.id, code: TERM, name: 'Fall 2092', termType: 'fall', startsOn: '2092-09-01', endsOn: '2093-01-15',
      classesStartOn: '2092-09-01', classesEndOn: '2092-12-21', midtermStart: '2092-10-20', midtermEnd: '2092-10-25', finalStart: '2093-01-02', finalEnd: '2093-01-12', resultPublishOn: '2093-01-25',
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    term = created.body.data;
    const bscs = (await call('/admin/academic/programs?search=BSCS')).body.data.find((row) => row.code === 'BSCS');
    const scheme = (await call(`/admin/lookups/curricula?programId=${bscs.id}&intakeYear=2092`)).body.data[0];
    batch = (await call('/admin/academic/batches', { method: 'POST', body: { code: BATCH, name: 'BSCS Fall 2092', programId: bscs.id, curriculumId: scheme.id, intakeTermId: term.id } })).body.data;
    for (const [code, capacity] of [['A', 40], ['B', 30]]) assert.equal((await call(`/admin/academic/batches/${batch.id}/sections`, { method: 'POST', body: { code, capacity } })).status, 201);
    const pick = async (sql) => (await query(sql))[0];
    rooms.classroom = await pick("SELECT id, code, capacity FROM rooms WHERE room_type = 'classroom' AND capacity >= 40 AND status = 'active' AND deleted_at IS NULL ORDER BY id LIMIT 1");
    rooms.classroom2 = await pick("SELECT id, code, capacity FROM rooms WHERE room_type = 'classroom' AND capacity >= 40 AND status = 'active' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1");
    rooms.small = await pick("SELECT id, code, capacity FROM rooms WHERE room_type = 'seminar_room' AND capacity < 40 AND deleted_at IS NULL LIMIT 1");
    rooms.office = await pick("SELECT id, code FROM rooms WHERE room_type = 'faculty_office' AND deleted_at IS NULL LIMIT 1");
    assert.ok(rooms.classroom && rooms.small && rooms.office);
  });

  test('S2/S3: generation works out the batch\'s semester and can create one section per batch section', async () => {
    const preview = await call('/admin/academic/course-offerings/generate/preview', { method: 'POST', body: { termId: term.id, batchIds: [batch.id] } });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.batches[0].semesterNumber, 1, 'Fall 2092 is semester 1 of a Fall 2092 intake');
    assert.ok(preview.body.data.candidates.some((row) => row.courseCode === 'CS-101'));

    const run = await call('/admin/academic/course-offerings/generate', { method: 'POST', body: { termId: term.id, batchIds: [batch.id], createSections: true } });
    assert.equal(run.status, 201);
    generated = run.body.data;
    assert.ok(generated.created > 0);
    assert.equal(generated.sections, generated.created * 2, 'A and B for every offering');
    const again = await call('/admin/academic/course-offerings/generate', { method: 'POST', body: { termId: term.id, batchIds: [batch.id], createSections: true } });
    assert.equal(again.body.data.created, 0);
    assert.equal(again.body.data.skipped, generated.created);
  });

  test('S1/S4/S5: offerings — no duplicates, batch offerings follow the scheme, no new offerings once teaching started', async () => {
    const cs101 = (await call('/admin/lookups/courses?search=CS-101')).body.data.find((row) => row.code === 'CS-101');
    const dup = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: term.id, courseId: cs101.id, offeredForBatchId: batch.id } });
    assert.equal(dup.status, 422);
    const foreign = (await call('/admin/lookups/courses?search=GE-106')).body.data[0];
    const notInSemester = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: term.id, courseId: foreign.id, offeredForBatchId: batch.id } });
    assert.equal(notInSemester.status, 201, 'GE-106 is in the BSCS scheme (a later semester) — allowed for the batch');
    const outsider = (await query("SELECT c.id FROM courses c WHERE c.status = 'active' AND c.deleted_at IS NULL AND c.id NOT IN (SELECT course_id FROM curriculum_courses WHERE curriculum_id = :cid) LIMIT 1", { cid: batch.curriculumId }))[0];
    const notInScheme = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: term.id, courseId: outsider.id, offeredForBatchId: batch.id } });
    assert.equal(notInScheme.status, 422);
    const open = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: term.id, courseId: outsider.id } });
    assert.equal(open.status, 201, 'an open offering needs no batch');
    const openTwice = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: term.id, courseId: outsider.id } });
    assert.equal(openTwice.status, 422, 'the unique key cannot see NULL batches; the rule does');
    const examsTerm = (await query("SELECT id FROM terms WHERE status IN ('exams','result_pending','closed') LIMIT 1"))[0];
    if (examsTerm) {
      const late = await call('/admin/academic/course-offerings', { method: 'POST', body: { termId: examsTerm.id, courseId: cs101.id } });
      assert.equal(late.status, 409);
    }
  });

  test('S6: an offering opens only with a section, and opening makes its sections registerable', async () => {
    const list = (await call(`/admin/academic/course-offerings?termId=${term.id}&pageSize=100`)).body.data;
    const empty = list.find((row) => row.sectionCount === 0);
    const noSection = await call(`/admin/academic/course-offerings/${empty.id}/open`, { method: 'POST' });
    assert.equal(noSection.status, 409);
    const cs101 = list.find((row) => row.courseCode === 'CS-101' && row.batchCode === BATCH);
    assert.equal((await call(`/admin/academic/course-offerings/${cs101.id}/open`, { method: 'POST' })).status, 200);
    const sections = (await call(`/admin/academic/class-sections?filter[termId]=${term.id}&pageSize=100&search=CS-101`)).body.data.filter((row) => row.offeringId === cs101.id);
    assert.deepEqual(sections.map((row) => row.status), ['active', 'active']);
    assert.ok(sections.every((row) => row.gradingSchemeCode), 'default grading scheme set');
    sectionA = sections.find((row) => row.code === 'A');
    assert.equal(sectionA.maxSeats, 40);
    assert.equal(sectionA.requiredMinutes, 300, 'CS-101 4(3-1): 3 x 50 + 1 x 150 minutes a week');
  });

  test('S8/S9: class sections — unique code, one per batch section, status not a form field', async () => {
    const twinCode = await call('/admin/academic/class-sections', { method: 'POST', body: { courseOfferingId: sectionA.offeringId, code: 'a', maxSeats: 20 } });
    assert.equal(twinCode.status, 422);
    const twinGroup = await call('/admin/academic/class-sections', { method: 'POST', body: { courseOfferingId: sectionA.offeringId, code: 'C', maxSeats: 20, batchSectionId: sectionA.batchSectionId } });
    assert.equal(twinGroup.status, 422);
    const status = await call(`/admin/academic/class-sections/${sectionA.id}`, { method: 'PATCH', body: { version: sectionA.version, status: 'cancelled' } });
    assert.equal(status.status, 200);
    assert.equal(status.body.data.status, 'active', 'status is ignored by PATCH');
    sectionA = status.body.data;
  });

  test('S14–S16: slots follow the bell schedule, use teaching rooms big enough, and never clash', async () => {
    const slot = (patch) => call('/admin/academic/timetable-slots', { method: 'POST', body: { classSectionId: sectionA.id, dayOfWeek: 1, startTime: '08:00', endTime: '09:20', roomId: rooms.classroom.id, slotType: 'lecture', ...patch } });
    assert.equal((await slot({ startTime: '08:15', endTime: '09:35' })).status, 422, 'off the bell schedule');
    assert.equal((await slot({ roomId: rooms.office.id })).status, 422, 'office is not a teaching room');
    assert.equal((await slot({ slotType: 'lab' })).status, 422, 'a lab slot needs a lab');
    assert.equal((await slot({ roomId: rooms.small.id })).status, 422, 'room smaller than the section');
    assert.equal((await slot({ dayOfWeek: 7 })).status, 422, 'no Sunday teaching');
    const ok = await slot({});
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const self = await slot({ roomId: rooms.classroom2.id });
    assert.equal(self.status, 409, 'the section already meets then');

    const other = (await call(`/admin/academic/class-sections?filter[termId]=${term.id}&pageSize=100`)).body.data.find((row) => row.batchSectionId === sectionA.batchSectionId && row.id !== sectionA.id);
    const batchClash = await call('/admin/academic/timetable-slots', { method: 'POST', body: { classSectionId: other.id, dayOfWeek: 1, startTime: '08:00', endTime: '09:20', roomId: rooms.classroom2.id } });
    assert.equal(batchClash.status, 409);
    assert.match(batchClash.body.message, /Batch section A/);
    const sectionB = (await call(`/admin/academic/class-sections?filter[termId]=${term.id}&pageSize=100`)).body.data.find((row) => row.offeringId === sectionA.offeringId && row.code === 'B');
    const roomClash = await call('/admin/academic/timetable-slots', { method: 'POST', body: { classSectionId: sectionB.id, dayOfWeek: 1, startTime: '08:00', endTime: '09:20', roomId: rooms.classroom.id } });
    assert.equal(roomClash.status, 409);
    assert.match(roomClash.body.message, /taken by/);
  });

  test('S10/S17/S18: seats stay within the room; validation reports gaps; publish needs every section scheduled', async () => {
    const tooMany = await call(`/admin/academic/class-sections/${sectionA.id}`, { method: 'PATCH', body: { version: sectionA.version, maxSeats: rooms.classroom.capacity + 10 } });
    assert.equal(tooMany.status, 422);
    const report = (await call(`/admin/academic/timetable/validate?termId=${term.id}`)).body.data;
    assert.equal(report.valid, false);
    assert.ok(report.unscheduled.length > 0);
    assert.ok(report.underScheduled.some((row) => row.courseCode === 'CS-101' && row.requiredHours === 5));
    const publish = await call('/admin/academic/timetable/publish', { method: 'POST', body: { termId: term.id } });
    assert.equal(publish.status, 409);
  });

  test('S6/S13: cancelling an offering cancels its sections and frees their slots; delete only untouched plans', async () => {
    const cancel = await call(`/admin/academic/course-offerings/${sectionA.offeringId}/cancel`, { method: 'POST' });
    assert.equal(cancel.status, 200);
    const [{ total }] = await query('SELECT COUNT(*) AS total FROM timetable_slots WHERE class_section_id = :id', { id: sectionA.id });
    assert.equal(Number(total), 0);
    const reopen = await call(`/admin/academic/course-offerings/${sectionA.offeringId}/open`, { method: 'POST' });
    assert.equal(reopen.status, 409, 'cancelled is final');
    const list = (await call(`/admin/academic/course-offerings?termId=${term.id}&pageSize=100`)).body.data;
    const withSections = list.find((row) => row.status === 'planned' && row.sectionCount > 0);
    assert.equal((await call(`/admin/academic/course-offerings/${withSections.id}`, { method: 'DELETE' })).status, 409);
    const bare = list.find((row) => row.status === 'planned' && row.sectionCount === 0);
    assert.equal((await call(`/admin/academic/course-offerings/${bare.id}`, { method: 'DELETE' })).status, 200);
  });

  test('S19/S20: workload shows the default load and the unstaffed count', async () => {
    const workload = (await call(`/admin/academic/workload?termId=${term.id}`)).body.data;
    assert.equal(workload.allowedLoad, 12);
    assert.ok(workload.unstaffedSections > 0);
  });
});
