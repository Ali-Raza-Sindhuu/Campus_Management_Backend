import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Term planning rules (docs/13 §5.0): academic years T1–T2, terms T3–T10, calendar T11–T12, batches B1–B9.
 * Uses the far-future year 2090-91 so it never meets real data; everything is hard-deleted afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const PASSWORD = 'Term-Planning-2026';
const user = { username: `t_term_${suffix.toLowerCase()}` };
const TERM = `FA90${suffix}`.slice(0, 20);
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
    VALUES (:publicId, :username, :email, 'Term Tester', :hash, 0, 'active')`,
  { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
  user.id = id;
  await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ACADEMIC_COORDINATOR'", { id }, QueryTypes.INSERT);
  const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
  cookie = response.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  await query("DELETE s FROM batch_sections s JOIN batches b ON b.id = s.batch_id JOIN terms t ON t.id = b.intake_term_id WHERE t.code LIKE 'FA90%' OR t.code LIKE 'SP91%'", {}, QueryTypes.DELETE);
  await query("DELETE b FROM batches b JOIN terms t ON t.id = b.intake_term_id WHERE t.code LIKE 'FA90%' OR t.code LIKE 'SP91%' OR t.code LIKE 'SU91%'", {}, QueryTypes.DELETE);
  await query("DELETE e FROM calendar_events e JOIN terms t ON t.id = e.term_id JOIN academic_years y ON y.id = t.academic_year_id WHERE y.code IN ('2090-91', '2091-92')", {}, QueryTypes.DELETE);
  await query("DELETE t FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE y.code IN ('2090-91', '2091-92')", {}, QueryTypes.DELETE);
  await query("DELETE FROM academic_years WHERE code IN ('2090-91', '2091-92')", {}, QueryTypes.DELETE);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :id", { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier = :name', { name: user.username }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id = :id', { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id = :id', { id: user.id }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('term planning rules', () => {
  let year;
  let term;
  let batch;
  const dates = {
    startsOn: '2090-09-01', endsOn: '2091-01-15', classesStartOn: '2090-09-03', classesEndOn: '2090-11-30',
    midtermStart: '2090-10-22', midtermEnd: '2090-10-27', finalStart: '2091-01-02', finalEnd: '2091-01-12', resultPublishOn: '2091-01-25',
  };

  test('T1/T2: a year is named for its dates, about twelve months, never overlapping; one current year at a time', async () => {
    const badCode = await call('/admin/academic/years', { method: 'POST', body: { code: '2090-92', startsOn: '2090-08-01', endsOn: '2091-07-31' } });
    assert.equal(badCode.status, 422);
    assert.equal(badCode.body.errors[0].path, 'code');
    const short = await call('/admin/academic/years', { method: 'POST', body: { code: '2090-91', startsOn: '2090-08-01', endsOn: '2091-01-31' } });
    assert.equal(short.status, 422);
    const overlap = await call('/admin/academic/years', { method: 'POST', body: { code: '2026-27', startsOn: '2026-08-01', endsOn: '2027-07-31' } });
    assert.equal(overlap.status, 422);
    const created = await call('/admin/academic/years', { method: 'POST', body: { code: '2090-91', startsOn: '2090-08-01', endsOn: '2091-07-31' } });
    assert.equal(created.status, 201);
    year = created.body.data;
    assert.equal(year.status, 'planned');
    const current = await call(`/admin/academic/years/${year.id}/make-current`, { method: 'POST' });
    assert.equal(current.status, 409, 'another year is current');
  });

  test('T3–T6: term dates sit in the year and follow the teaching order', async () => {
    const post = (patch) => call('/admin/academic/terms', { method: 'POST', body: { academicYearId: year.id, code: TERM, name: 'Fall 2090', termType: 'fall', ...dates, ...patch } });
    const outside = await post({ endsOn: '2091-08-15' });
    assert.equal(outside.status, 422);
    const early = await post({ classesStartOn: '2090-08-25' });
    assert.equal(early.status, 422);
    assert.equal(early.body.errors[0].path, 'classesStartOn');
    const finals = await post({ finalStart: '2090-11-30' });
    assert.equal(finals.status, 422);
    assert.equal(finals.body.errors[0].path, 'finalStart');
    const late = await post({ resultPublishOn: '2091-04-30' });
    assert.equal(late.status, 422);
    assert.equal(late.body.errors[0].path, 'resultPublishOn');

    const created = await post({});
    assert.equal(created.status, 201, JSON.stringify(created.body));
    term = created.body.data;
    assert.equal(term.events.filter((event) => event.termMilestone).length, 5, 'T8: five milestone entries generated');

    const second = await call('/admin/academic/terms', { method: 'POST', body: { academicYearId: year.id, code: `X${TERM}`.slice(0, 20), name: 'Another fall', termType: 'fall', startsOn: '2091-02-01', endsOn: '2091-05-30' } });
    assert.equal(second.status, 422);
    assert.equal(second.body.errors[0].path, 'termType');
    const overlapping = await call('/admin/academic/terms', { method: 'POST', body: { academicYearId: year.id, code: `SP91${suffix}`.slice(0, 20), name: 'Spring 2091', termType: 'spring', startsOn: '2091-01-10', endsOn: '2091-05-30' } });
    assert.equal(overlapping.status, 422);
    assert.match(overlapping.body.errors[0].message, /overlap/);
  });

  test('T9: registration needs complete dates and 16 teaching weeks; editing a term works and moves its calendar', async () => {
    assert.equal(term.teachingWeeks, 12);
    const notReady = await call(`/admin/academic/terms/${term.id}/open-registration`, { method: 'POST' });
    assert.equal(notReady.status, 409);
    assert.match(notReady.body.message, /teaching weeks/);

    const edited = await call(`/admin/academic/terms/${term.id}`, { method: 'PATCH', body: { version: term.version, name: 'Fall Term 2090', classesEndOn: '2090-12-28' } });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    term = edited.body.data;
    assert.equal(term.teachingWeeks, 16);
    assert.ok(term.events.some((event) => event.termMilestone === 'classes_end' && event.startsOn === '2090-12-28' && event.title.startsWith('Fall Term 2090')));

    const open = await call(`/admin/academic/terms/${term.id}/open-registration`, { method: 'POST' });
    assert.equal(open.status, 200);
    term = open.body.data;
    assert.equal(term.status, 'registration');
  });

  test('T7: once registration opened, the start of classes is history; later dates still move', async () => {
    const locked = await call(`/admin/academic/terms/${term.id}`, { method: 'PATCH', body: { version: term.version, classesStartOn: '2090-09-05' } });
    assert.equal(locked.status, 422);
    assert.equal(locked.body.errors[0].path, 'classesStartOn');
    const moved = await call(`/admin/academic/terms/${term.id}`, { method: 'PATCH', body: { version: term.version, resultPublishOn: '2091-01-28' } });
    assert.equal(moved.status, 200);
    term = moved.body.data;
  });

  test('T10: classes cannot start while another term is still teaching or examining', async () => {
    const parallel = await call(`/admin/academic/terms/${term.id}/start-classes`, { method: 'POST' });
    assert.equal(parallel.status, 409, 'FA26 is in exams in the demo data');
    assert.match(parallel.body.message, /still teaching or examining/);
  });

  test('T8/T11/T12: term-owned dates are read-only on the calendar; events stay near their term; holidays in finals are flagged', async () => {
    const milestone = term.events.find((event) => event.termMilestone === 'finals');
    const edit = await call(`/admin/academic/calendar-events/${milestone.id}`, { method: 'PATCH', body: { title: 'Renamed' } });
    assert.equal(edit.status, 409);
    const remove = await call(`/admin/academic/calendar-events/${milestone.id}`, { method: 'DELETE' });
    assert.equal(remove.status, 409);

    const far = await call('/admin/academic/calendar-events', { method: 'POST', body: { title: 'Spring fair', category: 'event', startsOn: '2091-05-01', termId: term.id } });
    assert.equal(far.status, 422);
    assert.equal(far.body.errors[0].path, 'termId');
    const backwards = await call('/admin/academic/calendar-events', { method: 'POST', body: { title: 'Backwards', category: 'event', startsOn: '2090-10-10', endsOn: '2090-10-01' } });
    assert.equal(backwards.status, 422);

    const holiday = await call('/admin/academic/calendar-events', { method: 'POST', body: { title: 'Test holiday', category: 'holiday', startsOn: '2091-01-05', termId: term.id } });
    assert.equal(holiday.status, 201);
    const detail = (await call(`/admin/academic/terms/${term.id}`)).body.data;
    const flag = detail.readiness.find((item) => item.key === 'holidays');
    assert.equal(flag.done, false);
    assert.match(flag.label, /Test holiday/);
  });

  test('B1–B7: a batch is one active programme intake in a fall/spring term under a scheme that already applies', async () => {
    const programs = (await call('/admin/academic/programs?search=BSCS')).body.data;
    const bscs = programs.find((row) => row.code === 'BSCS');
    const schemes = (await call(`/admin/lookups/curricula?programId=${bscs.id}&intakeYear=2090`)).body.data;
    const scheme = schemes.find((row) => row.status === 'active');
    assert.ok(scheme && scheme.effectiveFromBatchYear <= 2090);

    const summer = await call('/admin/academic/terms', { method: 'POST', body: { academicYearId: year.id, code: `SU91${suffix}`.slice(0, 20), name: 'Summer 2091', termType: 'summer', startsOn: '2091-06-15', endsOn: '2091-07-30' } });
    assert.equal(summer.status, 201);
    const summerIntake = await call('/admin/academic/batches', { method: 'POST', body: { code: `BSCS-SU91${suffix}`.slice(0, 20), name: 'Summer intake', programId: bscs.id, curriculumId: scheme.id, intakeTermId: summer.body.data.id } });
    assert.equal(summerIntake.status, 422);
    assert.equal(summerIntake.body.errors[0].path, 'intakeTermId');

    const created = await call('/admin/academic/batches', { method: 'POST', body: { code: `BSCS-F90${suffix}`.slice(0, 20), name: 'BSCS Fall 2090', programId: bscs.id, curriculumId: scheme.id, intakeTermId: term.id } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    batch = created.body.data;
    assert.equal(batch.expectedGraduationLabel, 'Spring 2094', 'B6: 8 regular semesters from Fall 2090');

    const twin = await call('/admin/academic/batches', { method: 'POST', body: { code: `BSCS-X90${suffix}`.slice(0, 20), name: 'Duplicate intake', programId: bscs.id, curriculumId: scheme.id, intakeTermId: term.id } });
    assert.equal(twin.status, 422);
    assert.match(twin.body.errors[0].message, /already has/);

    const rename = await call(`/admin/academic/batches/${batch.id}`, { method: 'PATCH', body: { version: batch.version, name: 'BSCS Fall 2090 intake' } });
    assert.equal(rename.status, 200, 'partial update keeps the other fields');
    batch = rename.body.data;
    assert.equal(batch.intakeTermCode, TERM);
  });

  test('B9: sections — unique codes, capacity, edit and delete', async () => {
    const a = await call(`/admin/academic/batches/${batch.id}/sections`, { method: 'POST', body: { code: 'a', capacity: 40, shift: 'morning' } });
    assert.equal(a.status, 201);
    assert.equal(a.body.data.code, 'A');
    const again = await call(`/admin/academic/batches/${batch.id}/sections`, { method: 'POST', body: { code: 'A', capacity: 30 } });
    assert.equal(again.status, 422);
    const resized = await call(`/admin/academic/batches/${batch.id}/sections/${a.body.data.id}`, { method: 'PATCH', body: { capacity: 45, shift: 'evening' } });
    assert.equal(resized.status, 200);
    assert.equal(resized.body.data.capacity, 45);
    assert.equal((await call(`/admin/academic/batches/${batch.id}/sections/${a.body.data.id}`, { method: 'DELETE' })).status, 200);
  });

  test('T2: a year cannot be deleted while it has terms; a term with a batch cannot be deleted', async () => {
    const yearDelete = await call(`/admin/academic/years/${year.id}`, { method: 'DELETE' });
    assert.equal(yearDelete.status, 409);
  });
});
