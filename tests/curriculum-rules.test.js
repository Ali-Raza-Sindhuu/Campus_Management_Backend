import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Curriculum rules (docs/13 §4.1): course catalogue K1–K5, schemes of study C1–C14, grading G1–G6 and policies P1–P4.
 * Throw-away programme, courses, schemes and users; hard-deleted afterwards. Live policies are snapshotted and restored.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const PASSWORD = 'Curriculum-Rules-2026';
const P = `CP${suffix}`;
const C = (n) => `CR${suffix}-${n}`;
const users = { maker: { username: `t_cmk_${suffix.toLowerCase()}` }, checker: { username: `t_cck_${suffix.toLowerCase()}` } };
const cookies = {};
let server;
let base;
let policySnapshot;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, as = 'maker' } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookies[as] },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  policySnapshot = await query('SELECT code, value, effective_from FROM academic_policies');
  for (const [key, user] of Object.entries(users)) {
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
      VALUES (:publicId, :username, :email, :name, :hash, 0, 'active')`,
    { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, name: `Curriculum ${key}`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
    user.id = id;
    await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ACADEMIC_COORDINATOR'", { id }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }),
    });
    cookies[key] = response.headers.get('set-cookie').split(';')[0];
  }
});

after(async () => {
  const ids = Object.values(users).map((user) => user.id);
  await query('UPDATE curricula SET cloned_from_id = NULL WHERE code LIKE :code', { code: `${P}%` }, QueryTypes.BULKUPDATE);
  await query('DELETE FROM curricula WHERE code LIKE :code', { code: `${P}%` }, QueryTypes.DELETE);
  await query('DELETE FROM clo_plo_mappings WHERE clo_id IN (SELECT o.id FROM course_learning_outcomes o JOIN courses c ON c.id = o.course_id WHERE c.code LIKE :code)', { code: `CR${suffix}%` }, QueryTypes.DELETE);
  await query('DELETE FROM course_prerequisites WHERE course_id IN (SELECT id FROM courses WHERE code LIKE :code)', { code: `CR${suffix}%` }, QueryTypes.DELETE);
  await query('DELETE FROM courses WHERE code LIKE :code', { code: `CR${suffix}%` }, QueryTypes.DELETE);
  await query('DELETE FROM program_learning_outcomes WHERE program_id IN (SELECT id FROM programs WHERE code = :code)', { code: P }, QueryTypes.DELETE);
  await query('DELETE FROM programs WHERE code = :code', { code: P }, QueryTypes.DELETE);
  await query('DELETE FROM grading_schemes WHERE code = :code', { code: `GS${suffix}` }, QueryTypes.DELETE);
  await query('DELETE FROM academic_policies', {}, QueryTypes.DELETE);
  for (const row of policySnapshot) {
    await query('INSERT INTO academic_policies (code, value, effective_from) VALUES (:code, :value, :from)',
      { code: row.code, value: typeof row.value === 'string' ? row.value : JSON.stringify(row.value), from: row.effective_from }, QueryTypes.INSERT);
  }
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier IN (:names)', { names: Object.values(users).map((user) => user.username) }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id IN (:ids)', { ids }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('curriculum rules', () => {
  const course = {};
  let program;
  let scheme;
  // MS programme: 2 years, 4 semesters, 30 credit hours. Plan: A 9 (S1), B 6 (S2), C 6 (S3, needs A or B), D 6 (S4), electives E/F 3 each (S4, pick 3).
  const plan = (overrides = {}) => ({
    version: scheme.version,
    electiveGroups: [{ name: 'Research electives', minCredits: 3, minCourses: 1 }],
    courses: [
      { courseId: course.A.id, semesterNumber: 1, courseCategory: 'core', electiveGroupIndex: null },
      { courseId: course.B.id, semesterNumber: 2, courseCategory: 'core', electiveGroupIndex: null },
      { courseId: course.C.id, semesterNumber: 3, courseCategory: 'core', electiveGroupIndex: null },
      { courseId: course.D.id, semesterNumber: 4, courseCategory: 'core', electiveGroupIndex: null },
      { courseId: course.E.id, semesterNumber: 4, courseCategory: 'major_elective', electiveGroupIndex: 0 },
      { courseId: course.F.id, semesterNumber: 4, courseCategory: 'major_elective', electiveGroupIndex: 0 },
    ],
    ...overrides,
  });

  test('setup: MS programme with a PLO and six courses', async () => {
    const levels = (await call('/admin/academic/degree-levels')).body.data;
    const cs = (await call('/admin/academic/departments/CS')).body.data;
    const created = await call('/admin/academic/programs', { method: 'POST', body: {
      code: P, name: 'MS Curriculum Testing', shortName: 'MCT', departmentId: cs.id, degreeLevelId: levels.find((level) => level.code === 'MS').id,
      durationYears: 2, totalSemesters: 4, totalCreditHours: 30, plos: [{ code: 'PLO1', statement: 'Conduct independent research.' }],
    } });
    assert.equal(created.status, 201);
    program = created.body.data;
    for (const [key, credits] of [['A', 9], ['B', 6], ['C', 6], ['D', 6], ['E', 3], ['F', 3]]) {
      const response = await call('/admin/academic/courses', { method: 'POST', body: { code: C(key), title: `Rules course ${key}`, departmentId: cs.id, creditHoursTheory: credits, courseType: 'core' } });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      course[key] = response.body.data;
    }
  });

  test('K1/K2: prerequisites — either-or groups, and no loops', async () => {
    const orGroup = await call(`/admin/academic/courses/${course.C.id}`, { method: 'PATCH', body: { version: course.C.version, prerequisites: [{ courseId: course.A.id, ruleGroup: 1 }, { courseId: course.B.id, ruleGroup: 1, minGrade: 'c' }] } });
    assert.equal(orGroup.status, 200);
    course.C = orGroup.body.data;
    assert.equal(course.C.prerequisites.find((row) => row.courseId === course.B.id).minGrade, 'C');

    const badGrade = await call(`/admin/academic/courses/${course.D.id}`, { method: 'PATCH', body: { version: course.D.version, prerequisites: [{ courseId: course.C.id, minGrade: 'Z' }] } });
    assert.equal(badGrade.status, 422);

    const loop = await call(`/admin/academic/courses/${course.A.id}`, { method: 'PATCH', body: { version: course.A.version, prerequisites: [{ courseId: course.C.id }] } });
    assert.equal(loop.status, 422);
    assert.match(loop.body.errors[0].message, /loop/);
  });

  test('K5: CLO edits keep their ids; duplicate codes refused', async () => {
    const withClos = await call(`/admin/academic/courses/${course.A.id}`, { method: 'PATCH', body: { version: course.A.version,
      clos: [{ code: 'CLO1', statement: 'Explain research methods.', mappedPlos: [program.plos[0].id] }, { code: 'CLO2', statement: 'Write a proposal.' }] } });
    assert.equal(withClos.status, 200);
    const firstId = withClos.body.data.clos[0].id;
    const reworded = await call(`/admin/academic/courses/${course.A.id}`, { method: 'PATCH', body: { version: withClos.body.data.version,
      clos: withClos.body.data.clos.map((clo) => ({ id: clo.id, code: clo.code, statement: `${clo.statement} (v2)`, mappedPlos: clo.mappedPlos.map((plo) => plo.id) })) } });
    assert.equal(reworded.status, 200);
    assert.equal(reworded.body.data.clos[0].id, firstId);
    assert.equal(reworded.body.data.clos[0].mappedPlos.length, 1);
    course.A = reworded.body.data;
    const twice = await call(`/admin/academic/courses/${course.A.id}`, { method: 'PATCH', body: { version: course.A.version, clos: [{ code: 'CLO1', statement: 'x one' }, { code: 'clo1', statement: 'x two' }] } });
    assert.equal(twice.status, 422);
  });

  test('C2/C3: a scheme must carry the level minimum; total defaults to the programme', async () => {
    const thin = await call('/admin/academic/curricula', { method: 'POST', body: { code: `${P}-X`, name: 'Too thin', programId: program.id, effectiveFromBatchYear: 2026, totalCreditHours: 20 } });
    assert.equal(thin.status, 422);
    assert.equal(thin.body.errors[0].path, 'totalCreditHours');
    const created = await call('/admin/academic/curricula', { method: 'POST', body: { code: `${P}-2026`, name: 'MCT Scheme 2026', programId: program.id, effectiveFromBatchYear: 2026 } });
    assert.equal(created.status, 201);
    scheme = created.body.data;
    assert.equal(scheme.totalCreditHours, 30);
    assert.deepEqual(scheme.nextActions, ['submit']);
    assert.equal(scheme.canSubmit, false, 'empty semesters block submit');
  });

  test('C4–C7: electives count their minimum, not every option; checks catch empty, missing and misordered', async () => {
    const saved = await call(`/admin/academic/curricula/${scheme.id}/courses`, { method: 'PUT', body: plan() });
    assert.equal(saved.status, 200);
    scheme = saved.body.data;
    assert.equal(scheme.plannedCreditHours, 30, '9+6+6+6 + group minimum 3 (not 6)');
    assert.equal(scheme.canSubmit, true, JSON.stringify(scheme.checks));

    const misordered = await call(`/admin/academic/curricula/${scheme.id}/courses`, { method: 'PUT', body: plan({
      courses: plan().courses.map((item) => (item.courseId === course.C.id ? { ...item, semesterNumber: 1 } : item.courseId === course.A.id ? { ...item, semesterNumber: 3 } : item)),
    }) });
    scheme = misordered.body.data;
    const codes = scheme.checks.filter((check) => check.level === 'error').map((check) => check.code);
    assert.ok(codes.includes('prerequisite_order'), 'C in S1 before A/B');

    const thinGroup = await call(`/admin/academic/curricula/${scheme.id}/courses`, { method: 'PUT', body: plan({
      version: scheme.version, electiveGroups: [{ name: 'Research electives', minCredits: 9, minCourses: 3 }],
    }) });
    scheme = thinGroup.body.data;
    assert.ok(scheme.checks.some((check) => check.code === 'group_credits'));
    assert.ok(scheme.checks.some((check) => check.code === 'group_courses'));

    const submit = await call(`/admin/academic/curricula/${scheme.id}/submit`, { method: 'POST' });
    assert.equal(submit.status, 422);

    scheme = (await call(`/admin/academic/curricula/${scheme.id}/courses`, { method: 'PUT', body: plan({ version: scheme.version }) })).body.data;
    assert.equal(scheme.canSubmit, true);
  });

  test('C9/C10: maker–checker — the submitter cannot approve; a return needs a note', async () => {
    assert.equal((await call(`/admin/academic/curricula/${scheme.id}/submit`, { method: 'POST' })).status, 200);
    const self = await call(`/admin/academic/curricula/${scheme.id}/approve`, { method: 'POST' });
    assert.equal(self.status, 409);
    assert.match(self.body.message, /someone else/);

    const silent = await call(`/admin/academic/curricula/${scheme.id}/return`, { method: 'POST', as: 'checker' });
    assert.equal(silent.status, 422);
    const returned = await call(`/admin/academic/curricula/${scheme.id}/return`, { method: 'POST', as: 'checker', body: { note: 'Add a methods course in semester 1.' } });
    assert.equal(returned.status, 200);
    assert.equal(returned.body.data.status, 'draft');
    assert.equal(returned.body.data.reviewNote, 'Add a methods course in semester 1.');

    assert.equal((await call(`/admin/academic/curricula/${scheme.id}/submit`, { method: 'POST' })).status, 200);
    const approved = await call(`/admin/academic/curricula/${scheme.id}/approve`, { method: 'POST', as: 'checker' });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.approvedByName, 'Curriculum checker');
    assert.equal(approved.body.data.reviewNote, null);
    assert.equal((await call(`/admin/academic/curricula/${scheme.id}/activate`, { method: 'POST' })).status, 200);
  });

  test('K3/K4: a course in an approved scheme keeps its credits and cannot be deactivated', async () => {
    const fresh = (await call(`/admin/academic/courses/${course.D.id}`)).body.data;
    const credits = await call(`/admin/academic/courses/${course.D.id}`, { method: 'PATCH', body: { version: fresh.version, creditHoursTheory: 4 } });
    assert.equal(credits.status, 422);
    assert.match(credits.body.errors[0].message, new RegExp(`${P}-2026`));
    const off = await call(`/admin/academic/courses/${course.D.id}/deactivate`, { method: 'POST' });
    assert.equal(off.status, 409);
    const remove = await call(`/admin/academic/courses/${course.A.id}`, { method: 'DELETE' });
    assert.equal(remove.status, 409);
  });

  test('C11/C12: clone keeps the plan and its origin; one active scheme per intake year; compare shows the changes', async () => {
    const clone = await call(`/admin/academic/curricula/${scheme.id}/clone`, { method: 'POST', body: { code: `${P}-2026B`, name: 'MCT Scheme 2026 rev B', effectiveFromBatchYear: 2026 } });
    assert.equal(clone.status, 201);
    let copy = clone.body.data;
    assert.equal(copy.clonedFromCode, `${P}-2026`);
    assert.equal(copy.plannedCreditHours, 30);

    copy = (await call(`/admin/academic/curricula/${copy.id}/courses`, { method: 'PUT', body: plan({
      version: copy.version, courses: plan().courses.map((item) => (item.courseId === course.D.id ? { ...item, semesterNumber: 3 } : item)),
    }) })).body.data;
    const diff = await call(`/admin/academic/curricula/${copy.id}/compare/${scheme.id}`);
    assert.equal(diff.status, 200);
    assert.deepEqual(diff.body.data.moved.map((row) => [row.code, row.fromSemester, row.semesterNumber]), [[C('D'), 4, 3]]);

    assert.equal((await call(`/admin/academic/curricula/${copy.id}/submit`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/academic/curricula/${copy.id}/approve`, { method: 'POST', as: 'checker' })).status, 200);
    const twin = await call(`/admin/academic/curricula/${copy.id}/activate`, { method: 'POST' });
    assert.equal(twin.status, 409);
    assert.match(twin.body.message, /Retire it first/);
    const edit = await call(`/admin/academic/curricula/${scheme.id}/courses`, { method: 'PUT', body: plan({ version: scheme.version }) });
    assert.equal(edit.status, 409, 'an active scheme is read-only');
  });

  test('G1–G4: grading bands tile 0–100 with falling grade points; one default always', async () => {
    const good = [
      { letter: 'A', minPercent: 80, maxPercent: 100, gradePoint: 4, isPassing: true },
      { letter: 'B', minPercent: 60, maxPercent: 79, gradePoint: 3, isPassing: true },
      { letter: 'F', minPercent: 0, maxPercent: 59, gradePoint: 0, isPassing: false },
    ];
    const post = (bands) => call('/admin/academic/grading-schemes', { method: 'POST', body: { code: `GS${suffix}`, name: 'Test scale', bands } });
    const overlap = await post(good.map((band) => (band.letter === 'B' ? { ...band, maxPercent: 85 } : band)));
    assert.equal(overlap.status, 422);
    const gap = await post(good.map((band) => (band.letter === 'B' ? { ...band, maxPercent: 70 } : band)));
    assert.equal(gap.status, 422);
    assert.match(gap.body.errors[0].message, /no grade/);
    const flat = await post(good.map((band) => (band.letter === 'B' ? { ...band, gradePoint: 4 } : band)));
    assert.equal(flat.status, 422);
    const passingF = await post(good.map((band) => (band.letter === 'F' ? { ...band, isPassing: true } : band)));
    assert.equal(passingF.status, 422);
    const created = await post(good);
    assert.equal(created.status, 201);

    const schemes = (await call('/admin/academic/grading-schemes')).body.data;
    const current = schemes.find((item) => item.isDefault);
    const undefault = await call(`/admin/academic/grading-schemes/${current.id}`, { method: 'PATCH', body: {
      code: current.code, name: current.name, isDefault: false, version: current.version,
      bands: current.bands.map(({ letter, minPercent, maxPercent, gradePoint, isPassing }) => ({ letter, minPercent, maxPercent, gradePoint, isPassing })),
    } });
    assert.equal(undefault.status, 422);
  });

  test('P1–P4: policy values are typed and consistent', async () => {
    const day = '2026-09-01';
    const bad = await call('/admin/academic/policies', { method: 'PUT', body: [{ code: 'PROBATION_CGPA', value: 2, effectiveFrom: day }, { code: 'DISMISSAL_CGPA', value: 2.5, effectiveFrom: day }] });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.errors[0].path, 'DISMISSAL_CGPA');
    const credits = await call('/admin/academic/policies', { method: 'PUT', body: [{ code: 'MIN_CREDITS_PER_TERM', value: 24, effectiveFrom: day }, { code: 'MAX_CREDITS_PER_TERM', value: 21, effectiveFrom: day }] });
    assert.equal(credits.status, 422);
    const repeat = await call('/admin/academic/policies', { method: 'PUT', body: [{ code: 'REPEAT_RULES', value: 'twice', effectiveFrom: day }] });
    assert.equal(repeat.status, 422);
    const ok = await call('/admin/academic/policies', { method: 'PUT', body: [
      { code: 'PROBATION_CGPA', value: 2, effectiveFrom: day }, { code: 'DISMISSAL_CGPA', value: 1.5, effectiveFrom: day },
      { code: 'MAX_CREDITS_PER_TERM', value: 21, effectiveFrom: day }, { code: 'MIN_CREDITS_PER_TERM', value: 12, effectiveFrom: day },
      { code: 'MIN_ATTENDANCE_PERCENT', value: 75, effectiveFrom: day },
      { code: 'REPEAT_RULES', value: { maxAttempts: 3, repeatBelowGrade: 'C', gradeCounted: 'best' }, effectiveFrom: day },
    ] });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.length, 6);
  });
});
