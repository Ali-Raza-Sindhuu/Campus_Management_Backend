import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Academic module end to end (docs/13 §4–§5): one chain built only through the API, the way an office would —
 *   Faculty → Department → Programme → Courses → Scheme (maker + checker) → Year → Term → Batch → Offerings → Sections → Timetable
 * — then every cross-part link is pulled on to prove it holds. Year 2094-95; everything is hard-deleted afterwards.
 */
const sfx = Date.now().toString(36).slice(-4).toUpperCase();
const PASSWORD = 'Academic-E2E-2026';
const users = { maker: { username: `t_e2e_m_${sfx.toLowerCase()}` }, checker: { username: `t_e2e_c_${sfx.toLowerCase()}` } };
const cookies = {};
const F = `EF${sfx}`;
const D = `ED${sfx}`;
const P = `EP${sfx}`;
const C = (n) => `EC${sfx}-${n}`;
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, as = 'maker' } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookies[as] }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const ok = (response, status = 200) => { assert.equal(response.status, status, JSON.stringify(response.body)); return response.body.data; };

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [key, user] of Object.entries(users)) {
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
      VALUES (:publicId, :username, :email, :name, :hash, 0, 'active')`, { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, name: `E2E ${key}`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
    user.id = id;
    await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ACADEMIC_COORDINATOR'", { id }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
    cookies[key] = response.headers.get('set-cookie').split(';')[0];
  }
});

after(async () => {
  const termIds = (await query("SELECT t.id FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE y.code = '2094-95'")).map((row) => row.id);
  if (termIds.length) {
    await query('DELETE ts FROM timetable_slots ts JOIN class_sections s ON s.id = ts.class_section_id JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE s FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE o.term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM course_offerings WHERE term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE bs FROM batch_sections bs JOIN batches b ON b.id = bs.batch_id WHERE b.intake_term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM batches WHERE intake_term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM calendar_events WHERE term_id IN (:termIds)', { termIds }, QueryTypes.DELETE);
    await query('DELETE FROM terms WHERE id IN (:termIds)', { termIds }, QueryTypes.DELETE);
  }
  await query("DELETE FROM academic_years WHERE code = '2094-95'", {}, QueryTypes.DELETE);
  await query('DELETE FROM curricula WHERE program_id IN (SELECT id FROM programs WHERE code = :code)', { code: P }, QueryTypes.DELETE);
  await query('DELETE m FROM clo_plo_mappings m JOIN course_learning_outcomes o ON o.id = m.clo_id JOIN courses c ON c.id = o.course_id WHERE c.code LIKE :code', { code: `EC${sfx}%` }, QueryTypes.DELETE);
  await query('DELETE FROM course_prerequisites WHERE course_id IN (SELECT id FROM courses WHERE code LIKE :code)', { code: `EC${sfx}%` }, QueryTypes.DELETE);
  await query('DELETE FROM courses WHERE code LIKE :code', { code: `EC${sfx}%` }, QueryTypes.DELETE);
  await query('DELETE FROM program_learning_outcomes WHERE program_id IN (SELECT id FROM programs WHERE code = :code)', { code: P }, QueryTypes.DELETE);
  await query('DELETE FROM programs WHERE code = :code', { code: P }, QueryTypes.DELETE);
  await query('DELETE FROM departments WHERE code = :code', { code: D }, QueryTypes.DELETE);
  await query('DELETE FROM faculties WHERE code = :code', { code: F }, QueryTypes.DELETE);
  const ids = Object.values(users).map((user) => user.id);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier IN (:names)', { names: Object.values(users).map((user) => user.username) }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id IN (:ids)', { ids }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('academic module end to end', () => {
  const s = {};

  test('1 Structure: faculty → department → draft programme with PLOs → active', async () => {
    s.faculty = ok(await call('/admin/academic/faculties', { method: 'POST', body: { code: F, name: 'Faculty of End-to-End', deanName: 'Dr. Chain' } }), 201);
    s.department = ok(await call('/admin/academic/departments', { method: 'POST', body: { code: D, name: 'Department of Chains', facultyId: s.faculty.id, hodName: 'Dr. Link' } }), 201);
    const levels = ok(await call('/admin/academic/degree-levels'));
    s.program = ok(await call('/admin/academic/programs', { method: 'POST', body: {
      code: P, name: 'MS Chain Studies', shortName: 'MCS', departmentId: s.department.id, degreeLevelId: levels.find((level) => level.code === 'MS').id,
      durationYears: 2, totalSemesters: 4, totalCreditHours: 30, plos: [{ code: 'PLO1', statement: 'Trace a system end to end.' }],
    } }), 201);
    assert.equal(s.program.status, 'draft');
    s.program = ok(await call(`/admin/academic/programs/${s.program.id}/activate`, { method: 'POST' }));
    const tree = ok(await call('/admin/academic/structure'));
    assert.deepEqual(tree.faculties.find((row) => row.code === F).departments[0].programs.map((row) => row.code), [P], 'Hierarchy shows the chain');
  });

  test('2 Curriculum: courses with a prerequisite and a CLO→PLO map, a scheme approved by someone else', async () => {
    for (const [key, credits] of [['A', 9], ['B', 9], ['C', 6], ['D', 6]]) {
      s[key] = ok(await call('/admin/academic/courses', { method: 'POST', body: { code: C(key), title: `Chain course ${key}`, departmentId: s.department.id, creditHoursTheory: credits, courseType: 'core',
        clos: key === 'A' ? [{ code: 'CLO1', statement: 'Explain links.', mappedPlos: [s.program.plos[0].id] }] : undefined } }), 201);
    }
    ok(await call(`/admin/academic/courses/${s.B.id}`, { method: 'PATCH', body: { version: s.B.version, prerequisites: [{ courseId: s.A.id }] } }));
    s.scheme = ok(await call('/admin/academic/curricula', { method: 'POST', body: { code: `${P}-2094`, name: 'Chain scheme 2094', programId: s.program.id, effectiveFromBatchYear: 2094 } }), 201);
    s.scheme = ok(await call(`/admin/academic/curricula/${s.scheme.id}/courses`, { method: 'PUT', body: { version: s.scheme.version, electiveGroups: [], courses: [
      { courseId: s.A.id, semesterNumber: 1, courseCategory: 'core', electiveGroupIndex: null }, { courseId: s.B.id, semesterNumber: 2, courseCategory: 'core', electiveGroupIndex: null },
      { courseId: s.C.id, semesterNumber: 3, courseCategory: 'core', electiveGroupIndex: null }, { courseId: s.D.id, semesterNumber: 4, courseCategory: 'core', electiveGroupIndex: null },
    ] } }));
    assert.equal(s.scheme.canSubmit, true, JSON.stringify(s.scheme.checks));
    ok(await call(`/admin/academic/curricula/${s.scheme.id}/submit`, { method: 'POST' }));
    assert.equal((await call(`/admin/academic/curricula/${s.scheme.id}/approve`, { method: 'POST' })).status, 409, 'maker cannot approve');
    ok(await call(`/admin/academic/curricula/${s.scheme.id}/approve`, { method: 'POST', as: 'checker' }));
    s.scheme = ok(await call(`/admin/academic/curricula/${s.scheme.id}/activate`, { method: 'POST' }));
    assert.equal(s.scheme.status, 'active');
  });

  test('3 Term planning: year, a term whose dates reach the calendar, a batch under the scheme', async () => {
    s.year = ok(await call('/admin/academic/years', { method: 'POST', body: { code: '2094-95', startsOn: '2094-08-01', endsOn: '2095-07-31' } }), 201);
    s.term = ok(await call('/admin/academic/terms', { method: 'POST', body: { academicYearId: s.year.id, code: `FA94${sfx}`.slice(0, 20), name: 'Fall 2094', termType: 'fall', startsOn: '2094-09-01', endsOn: '2095-01-15',
      classesStartOn: '2094-09-01', classesEndOn: '2094-12-21', midtermStart: '2094-10-20', midtermEnd: '2094-10-25', finalStart: '2095-01-02', finalEnd: '2095-01-12', resultPublishOn: '2095-01-25' } }), 201);
    assert.equal(s.term.events.filter((event) => event.termMilestone).length, 5);
    const schemes = ok(await call(`/admin/lookups/curricula?programId=${s.program.id}&intakeYear=2094`));
    assert.deepEqual(schemes.map((row) => row.id), [s.scheme.id], 'the new scheme is the one that applies');
    s.batch = ok(await call('/admin/academic/batches', { method: 'POST', body: { code: `${P}-F94`.slice(0, 20), name: 'Chain Fall 2094', programId: s.program.id, curriculumId: s.scheme.id, intakeTermId: s.term.id } }), 201);
    assert.equal(s.batch.expectedGraduationLabel, 'Spring 2096');
    ok(await call(`/admin/academic/batches/${s.batch.id}/sections`, { method: 'POST', body: { code: 'A', capacity: 35 } }), 201);
  });

  test('4 Scheduling: semester-1 offerings with sections, opened, placed on the timetable', async () => {
    const generated = ok(await call('/admin/academic/course-offerings/generate', { method: 'POST', body: { termId: s.term.id, batchIds: [s.batch.id], createSections: true } }), 201);
    assert.equal(generated.created, 1, 'only semester 1 (course A) for a first-term batch');
    assert.equal(generated.sections, 1);
    const offering = ok(await call(`/admin/academic/course-offerings?termId=${s.term.id}`))[0];
    assert.equal(offering.courseCode, C('A'));
    ok(await call(`/admin/academic/course-offerings/${offering.id}/open`, { method: 'POST' }));
    s.section = ok(await call(`/admin/academic/class-sections?filter[termId]=${s.term.id}`))[0];
    assert.equal(s.section.status, 'active');
    assert.equal(s.section.maxSeats, 35, 'seats come from the batch section');
    const room = (await query("SELECT id FROM rooms WHERE room_type = 'classroom' AND capacity >= 35 AND status = 'active' AND deleted_at IS NULL LIMIT 1"))[0];
    const free = ok(await call(`/admin/academic/timetable/free-rooms?classSectionId=${s.section.id}&dayOfWeek=2&startTime=09:30&endTime=10:50`));
    assert.ok(free.some((row) => row.id === room.id));
    ok(await call('/admin/academic/timetable-slots', { method: 'POST', body: { classSectionId: s.section.id, dayOfWeek: 2, startTime: '09:30', endTime: '10:50', roomId: room.id } }), 201);
    const after = ok(await call(`/admin/academic/timetable/free-rooms?classSectionId=${s.section.id}&dayOfWeek=2&startTime=09:30&endTime=10:50`));
    assert.ok(!after.some((row) => row.id === room.id), 'the room is no longer free');
    const report = ok(await call(`/admin/academic/timetable/validate?termId=${s.term.id}`));
    assert.equal(report.valid, true);
    assert.equal(report.underScheduled[0].requiredHours, 7.5, 'a 9-credit course needs 9 x 50 minutes; 80 placed');
    const detail = ok(await call(`/admin/academic/terms/${s.term.id}`));
    assert.ok(detail.readiness.find((item) => item.key === 'offerings').done, 'term readiness sees the offering');
    assert.deepEqual(detail.intakeBatches.map((row) => row.code), [s.batch.code]);
  });

  test('5 Links hold: each part refuses to break what the next part relies on', async () => {
    const deptOff = await call(`/admin/academic/departments/${s.department.id}/deactivate`, { method: 'POST' });
    assert.equal(deptOff.status, 409, 'department runs an active programme');
    const progDelete = await call(`/admin/academic/programs/${s.program.id}`, { method: 'DELETE' });
    assert.equal(progDelete.status, 409, 'a live programme stays on record');
    const fresh = ok(await call(`/admin/academic/courses/${s.A.id}`));
    const credits = await call(`/admin/academic/courses/${s.A.id}`, { method: 'PATCH', body: { version: fresh.version, creditHoursTheory: 3 } });
    assert.equal(credits.status, 422, 'course credits are frozen by the active scheme');
    const retireDelete = await call(`/admin/academic/curricula/${s.scheme.id}`, { method: 'DELETE' });
    assert.equal(retireDelete.status, 409, 'an active scheme cannot be deleted');
    const termDelete = await call(`/admin/academic/terms/${s.term.id}`, { method: 'DELETE' });
    assert.equal(termDelete.status, 409, 'the term has a batch and offerings');
    const batchDelete = await call(`/admin/academic/batches/${s.batch.id}`, { method: 'DELETE' });
    assert.equal(batchDelete.status, 409, 'the batch has sections and offerings');
    const yearClose = await call(`/admin/academic/years/${s.year.id}/close`, { method: 'POST' });
    assert.equal(yearClose.status, 409, 'the year is not current and its term is open');
    const milestone = (ok(await call(`/admin/academic/terms/${s.term.id}`))).events.find((event) => event.termMilestone === 'finals');
    assert.equal((await call(`/admin/academic/calendar-events/${milestone.id}`, { method: 'DELETE' })).status, 409, 'term dates are owned by the term');
    const section = ok(await call(`/admin/academic/class-sections/${s.section.id}`));
    const seats = await call(`/admin/academic/class-sections/${s.section.id}`, { method: 'PATCH', body: { version: section.version, maxSeats: 999 } });
    assert.equal(seats.status, 422, 'seats cannot outgrow the scheduled room');
    const overview = await call('/admin/academic/overview');
    assert.equal(overview.status, 200, 'the module overview still loads');
  });
});
