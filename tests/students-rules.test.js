import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';
import { applyTermStanding } from '../src/modules/students/index.js';

/**
 * Students rules ST1–ST18 (docs/13 §8.0) through the API. Two registrars make segregation of duties real.
 * Students are created by the test itself (import + manual entry) and removed afterwards with everything they touched.
 */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const PASSWORD = 'Students-Rules-Test-2026';
const users = { registrar: { role: 'REGISTRAR' }, registrar2: { role: 'REGISTRAR' } };
const ref = {};
const created = [];
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const cnic = () => `${String(10000 + Math.floor(Math.random() * 89999))}-${String(Math.floor(1e6 + Math.random() * 8.9e6))}-${Math.floor(Math.random() * 10)}`;
async function call(path, { method = 'GET', body, as = 'registrar', cookie } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie ?? users[as].cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const admin = (path, options) => call(`/admin${path}`, options);
async function studentCookie(studentId) {
  const [row] = await query('SELECT user_id FROM students WHERE id = :studentId', { studentId });
  const token = randomBytes(32).toString('base64url');
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :userId, :hash, 'student', DATE_ADD(NOW(3), INTERVAL 1 HOUR))",
    { userId: row.user_id, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  await query('UPDATE users SET must_change_password = 0 WHERE id = :userId', { userId: row.user_id }, QueryTypes.UPDATE);
  return `cms_session=${token}`;
}
const importRow = (overrides = {}) => ({
  fullName: `Test Senior ${suffix}`, fatherName: 'Test Father', cnic: cnic(), dob: '2004-05-01', gender: 'female', email: `t_stu_${suffix}_${Math.random().toString(36).slice(2, 7)}@test.local`,
  phone: '0300-1234567', programCode: ref.programCode, batchCode: ref.batchCode, currentTermCode: ref.termCode, currentSemester: '3', cgpa: '2.85', earnedCredits: '36',
  guardianName: 'Test Guardian', guardianPhone: '0301-7654321', ...overrides,
});

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [name, user] of Object.entries(users)) {
    user.username = `t_stu_${name}_${suffix}`;
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :name, :hash, 0, 'active')`,
      { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, name: `Students Tester ${name}`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
    user.id = id;
    await query('INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role', { id, role: user.role }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
    assert.equal(response.status, 200, `login ${name}`);
    user.cookie = response.headers.get('set-cookie').split(';')[0];
  }
  const [batch] = await query(`SELECT b.id, b.code, p.code AS program_code, p.id AS program_id, t.code AS term_code, t.id AS term_id FROM batches b JOIN programs p ON p.id = b.program_id
    JOIN terms t ON t.id = b.intake_term_id WHERE p.code = 'BSCS' ORDER BY t.starts_on DESC LIMIT 1`);
  const [other] = await query("SELECT b.id, b.program_id FROM batches b JOIN programs p ON p.id = b.program_id WHERE p.code <> 'BSCS' ORDER BY b.id DESC LIMIT 1");
  const [year] = await query('SELECT id FROM academic_years ORDER BY id LIMIT 1');
  const pastTerms = [];
  for (const [index, start] of ['2090-01-10', '2090-06-10', '2090-09-10'].entries()) {
    const [termId] = await query(`INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, status) VALUES (:year, :code, :name, 'regular', :start, DATE_ADD(:start, INTERVAL 4 MONTH), 'completed')`,
      { year: year.id, code: `T${index}${suffix}`.slice(0, 20), name: `Test term ${index} ${suffix}`, start }, QueryTypes.INSERT);
    pastTerms.push({ id: termId });
  }
  Object.assign(ref, { batchId: batch.id, batchCode: batch.code, programCode: batch.program_code, programId: batch.program_id, termCode: batch.term_code, termId: batch.term_id, otherBatch: other, pastTerms: pastTerms.map((row) => row.id) });
});

after(async () => {
  const studentIds = (await query('SELECT id FROM students WHERE registration_no IN (:regs)', { regs: created.length ? created : ['-'] })).map((row) => row.id);
  if (studentIds.length) {
    const studentUsers = (await query('SELECT user_id FROM students WHERE id IN (:studentIds)', { studentIds })).map((row) => row.user_id);
    const guardians = (await query('SELECT guardian_id FROM student_guardians WHERE student_id IN (:studentIds)', { studentIds })).map((row) => row.guardian_id);
    for (const table of ['student_guardians', 'student_status_history', 'student_holds', 'student_status_requests', 'student_program_transfers', 'disciplinary_cases', 'id_cards', 'fines', 'student_terms', 'academic_standing_history']) {
      await query(`DELETE FROM ${table} WHERE student_id IN (:studentIds)`, { studentIds }, QueryTypes.DELETE);
    }
    await query('DELETE i FROM clearance_items i JOIN clearance_requests r ON r.id = i.request_id WHERE r.student_id IN (:studentIds)', { studentIds }, QueryTypes.DELETE);
    await query('DELETE FROM clearance_requests WHERE student_id IN (:studentIds)', { studentIds }, QueryTypes.DELETE);
    if (guardians.length) await query('DELETE FROM guardians WHERE id IN (:guardians)', { guardians }, QueryTypes.DELETE);
    await query('DELETE FROM students WHERE id IN (:studentIds)', { studentIds }, QueryTypes.DELETE);
    await query('DELETE FROM auth_sessions WHERE subject_id IN (:studentUsers)', { studentUsers }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id IN (:studentUsers)', { studentUsers }, QueryTypes.DELETE);
  }
  if (ref.pastTerms?.length) await query('DELETE FROM terms WHERE id IN (:ids)', { ids: ref.pastTerms }, QueryTypes.DELETE);
  const userIds = Object.values(users).map((user) => user.id).filter(Boolean);
  if (userIds.length) {
    await query('DELETE FROM auth_sessions WHERE subject_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id IN (:userIds)', { userIds }, QueryTypes.DELETE);
  }
  server?.close();
  await sequelize.close();
});

describe('Students rules (docs/13 §8.0)', () => {
  const state = {};

  test('ST15 import is all-or-nothing, ST2 numbers, ST3 CNIC, ST6 activation at import', async () => {
    const good = importRow();
    const bad = await admin('/students/imports/validate', { method: 'POST', body: { rows: [good, importRow({ email: 'not-an-email', batchCode: 'NOPE', cnic: good.cnic })] } });
    assert.equal(bad.status, 200);
    assert.equal(bad.body.data.valid, false);
    const columns = bad.body.data.errors.map((error) => error.column);
    assert.ok(columns.includes('email') && columns.includes('batchCode') && columns.includes('cnic'), JSON.stringify(bad.body.data.errors));
    const refused = await admin('/students/imports', { method: 'POST', body: { rows: [good, importRow({ email: 'not-an-email' })] } });
    assert.equal(refused.status, 422);
    assert.equal((await query('SELECT COUNT(*) AS n FROM students WHERE personal_email = :email', { email: good.email }))[0].n, 0, 'nothing imported when one row fails');

    const done = await admin('/students/imports', { method: 'POST', body: { rows: [good, importRow()] } });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    assert.equal(done.body.data.imported, 2);
    for (const student of done.body.data.students) created.push(student.registrationNo);
    const [first] = done.body.data.students;
    assert.match(first.registrationNo, /^NBU-[A-Z0-9]+-5\d{5}$/);
    assert.ok(first.initialPassword?.length >= 12, 'one-time password returned');
    state.senior = first.id;
    state.senior2 = done.body.data.students[1].id;
    const [term] = await query('SELECT semester_no, status FROM student_terms WHERE student_id = :id', { id: first.id });
    assert.deepEqual([Number(term.semester_no), term.status], [3, 'activated']);
    const [row] = await query('SELECT cnic_ciphertext, cnic_masked, admission_source, cgpa FROM students WHERE id = :id', { id: first.id });
    assert.notEqual(row.cnic_ciphertext, good.cnic, 'CNIC stored encrypted');
    assert.match(row.cnic_masked, /\*/);
    assert.equal(row.admission_source, 'import');

    const detail = await admin(`/students/${first.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.cnicCiphertext, undefined, 'ciphertext never leaves the server');
    assert.equal(detail.body.data.currentSemester, 3);
  });

  test('ST1 manual entry and ST3 duplicate CNIC refused', async () => {
    const shared = cnic();
    const body = { fullName: `Test Manual ${suffix}`, fatherName: 'Manual Father', cnic: shared, email: `t_stu_m_${suffix}@test.local`, programId: ref.programId, batchId: ref.batchId, admissionTermId: ref.termId, guardianName: 'Manual Guardian', guardianPhone: '0302-1111111' };
    const first = await admin('/students', { method: 'POST', body });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    created.push(first.body.data.registrationNo);
    state.manual = first.body.data.id;
    const again = await admin('/students', { method: 'POST', body: { ...body, email: `t_stu_m2_${suffix}@test.local` } });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'DUPLICATE_CNIC');
  });

  test('ST16 edit needs the current version', async () => {
    const { body } = await admin(`/students/${state.manual}`);
    const stale = await admin(`/students/${state.manual}`, { method: 'PATCH', body: { phone: '0333-2222222', version: Number(body.data.version) + 5 } });
    assert.equal(stale.status, 409);
    const saved = await admin(`/students/${state.manual}`, { method: 'PATCH', body: { phone: '0333-2222222', version: body.data.version } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.phone, '0333-2222222');
  });

  test('ST4 transitions are checked and recorded', async () => {
    const suspend = await admin(`/students/${state.manual}/status`, { method: 'POST', body: { toStatus: 'suspended', reason: 'Test suspension' } });
    assert.equal(suspend.status, 200);
    const leave = await admin(`/students/${state.manual}/status`, { method: 'POST', body: { toStatus: 'on_leave', reason: 'Not allowed from suspended' } });
    assert.equal(leave.status, 409);
    assert.equal(leave.body.code, 'INVALID_TRANSITION');
    assert.equal((await admin(`/students/${state.manual}/status`, { method: 'POST', body: { toStatus: 'active', reason: 'Suspension lifted' } })).status, 200);
    const history = await query('SELECT to_status FROM student_status_history WHERE student_id = :id ORDER BY id', { id: state.manual });
    assert.deepEqual(history.map((row) => row.to_status), ['active', 'suspended', 'active']);
  });

  test('ST7 freeze request, limit and readmission; ST9 SoD', async () => {
    const cookie = await studentCookie(state.senior);
    const request = await call('/student/status-requests', { method: 'POST', cookie, body: { requestType: 'freeze_semester', termId: ref.termId, reason: 'Medical treatment abroad' } });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    const duplicate = await call('/student/status-requests', { method: 'POST', cookie, body: { requestType: 'freeze_semester', termId: ref.termId, reason: 'Medical treatment abroad' } });
    assert.equal(duplicate.status, 409);
    const [pending] = await query('SELECT id, version FROM student_status_requests WHERE id = :id', { id: request.body.data.id });
    const approve = await admin(`/students/status-requests/${pending.id}/review`, { method: 'POST', body: { decision: 'approve', note: 'Medical certificate seen', version: pending.version } });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));
    const [student] = await query('SELECT status FROM students WHERE id = :id', { id: state.senior });
    assert.equal(student.status, 'on_leave');
    const [term] = await query('SELECT status FROM student_terms WHERE student_id = :id AND term_id = :termId', { id: state.senior, termId: ref.termId });
    assert.equal(term.status, 'frozen');

    const readmit = await call('/student/status-requests', { method: 'POST', cookie, body: { requestType: 'readmit', reason: 'Treatment complete, returning' } });
    const [readmitRow] = await query('SELECT id, version FROM student_status_requests WHERE id = :id', { id: readmit.body.data.id });
    assert.equal((await admin(`/students/status-requests/${readmitRow.id}/review`, { method: 'POST', body: { decision: 'approve', version: readmitRow.version } })).status, 200);
    assert.equal((await query('SELECT status FROM students WHERE id = :id', { id: state.senior }))[0].status, 'active');

    // Limit: two frozen terms already → a third freeze is refused.
    await query("INSERT INTO student_terms (student_id, term_id, status) VALUES (:id, :termId, 'frozen')", { id: state.senior, termId: ref.pastTerms[0] }, QueryTypes.INSERT);
    await query('UPDATE student_terms SET status = \'activated\', semester_no = 3 WHERE student_id = :id AND term_id = :termId', { id: state.senior, termId: ref.termId }, QueryTypes.UPDATE);
    await query("INSERT INTO student_terms (student_id, term_id, status) VALUES (:id, :termId, 'frozen')", { id: state.senior, termId: ref.pastTerms[1] }, QueryTypes.INSERT);
    const third = await call('/student/status-requests', { method: 'POST', cookie, body: { requestType: 'freeze_semester', termId: ref.termId, reason: 'Another freeze request' } });
    const [thirdRow] = await query('SELECT id, version FROM student_status_requests WHERE id = :id', { id: third.body.data.id });
    const refused = await admin(`/students/status-requests/${thirdRow.id}/review`, { method: 'POST', body: { decision: 'approve', version: thirdRow.version } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'FREEZE_LIMIT');
  });

  test('ST10 programme transfer moves programme and batch', async () => {
    const cookie = await studentCookie(state.senior2);
    const request = await call('/student/transfers', { method: 'POST', cookie, body: { toProgramId: ref.otherBatch.program_id, reason: 'Prefer the other programme' } });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    const [row] = await query('SELECT id, version FROM student_program_transfers WHERE id = :id', { id: request.body.data.id });
    const missingBatch = await admin(`/students/transfers/${row.id}/review`, { method: 'POST', body: { decision: 'approve', version: row.version } });
    assert.equal(missingBatch.status, 422);
    const approve = await admin(`/students/transfers/${row.id}/review`, { method: 'POST', body: { decision: 'approve', toBatchId: ref.otherBatch.id, creditsTransferred: 30, version: row.version } });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));
    const [student] = await query('SELECT program_id, batch_id FROM students WHERE id = :id', { id: state.senior2 });
    assert.deepEqual([Number(student.program_id), Number(student.batch_id)], [Number(ref.otherBatch.program_id), Number(ref.otherBatch.id)]);
  });

  test('ST12 discipline: SoD, fine to Finance, suspension with hold, reinstate', async () => {
    const opened = await admin('/students/discipline-cases', { method: 'POST', body: { studentId: state.manual, incidentDate: '2026-12-01', description: 'Test incident in the library' } });
    assert.equal(opened.status, 201);
    const caseId = opened.body.data.id;
    const sameUser = await admin(`/students/discipline-cases/${caseId}/decide`, { method: 'POST', body: { decision: 'Found responsible', penalty: 'Fine', penaltyType: 'fine', fineAmount: 2000, version: 1 } });
    assert.equal(sameUser.status, 403);
    const fined = await admin(`/students/discipline-cases/${caseId}/decide`, { as: 'registrar2', method: 'POST', body: { decision: 'Found responsible', penalty: 'Fine of Rs 2,000', penaltyType: 'fine', fineAmount: 2000, version: 1 } });
    assert.equal(fined.status, 200, JSON.stringify(fined.body));
    const [fine] = await query('SELECT amount, status, fine_type FROM fines WHERE id = :id', { id: fined.body.data.fineId });
    assert.deepEqual([Number(fine.amount), fine.status, fine.fine_type], [2000, 'pending', 'discipline']);

    const second = await admin('/students/discipline-cases', { method: 'POST', body: { studentId: state.manual, incidentDate: '2026-12-05', description: 'Second test incident' } });
    const suspended = await admin(`/students/discipline-cases/${second.body.data.id}/decide`, { as: 'registrar2', method: 'POST', body: { decision: 'Suspended', penalty: 'Two weeks', penaltyType: 'suspension', suspensionUntil: '2027-01-15', version: 1 } });
    assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
    assert.equal((await query('SELECT status FROM students WHERE id = :id', { id: state.manual }))[0].status, 'suspended');
    const [hold] = await query('SELECT released_at FROM student_holds WHERE id = :id', { id: suspended.body.data.holdId });
    assert.equal(hold.released_at, null);
    assert.equal((await admin(`/students/discipline-cases/${second.body.data.id}/reinstate`, { method: 'POST', body: {} })).status, 200);
    assert.equal((await query('SELECT status FROM students WHERE id = :id', { id: state.manual }))[0].status, 'active');
    assert.notEqual((await query('SELECT released_at FROM student_holds WHERE id = :id', { id: suspended.body.data.holdId }))[0].released_at, null);
  });

  test('ST13 ID card: one valid card, reissue raises a fine', async () => {
    const issued = await admin(`/students/${state.manual}/id-card`, { method: 'POST', body: {} });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal((await admin(`/students/${state.manual}/id-card`, { method: 'POST', body: {} })).status, 409);
    const reissue = await admin(`/students/${state.manual}/id-card`, { method: 'POST', body: { reason: 'lost' } });
    assert.equal(reissue.status, 201);
    assert.ok(reissue.body.data.fineId);
    const cards = await query('SELECT status FROM id_cards WHERE student_id = :id ORDER BY id', { id: state.manual });
    assert.deepEqual(cards.map((card) => card.status), ['lost', 'issued']);
    assert.equal((await admin(`/students/${state.manual}/id-card/print`)).status, 200);
  });

  test('ST11 holds: one active hold per type, release', async () => {
    const placed = await admin(`/students/${state.manual}/holds`, { method: 'POST', body: { holdType: 'LIBRARY', blocks: ['transcript'], reason: 'Books not returned' } });
    assert.equal(placed.status, 201);
    assert.equal((await admin(`/students/${state.manual}/holds`, { method: 'POST', body: { holdType: 'LIBRARY', blocks: ['transcript'], reason: 'Again' } })).status, 409);
    assert.equal((await admin(`/students/holds/${placed.body.data.id}/release`, { method: 'POST', body: {} })).status, 200);
  });

  test('ST8 withdrawal opens clearance; ST14 clearance completes when every office clears', async () => {
    const withdrawn = await admin(`/students/${state.senior2}/status`, { method: 'POST', body: { toStatus: 'withdrawn', reason: 'Left the university' } });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    const [request] = await query("SELECT id FROM clearance_requests WHERE student_id = :id AND purpose = 'withdrawal'", { id: state.senior2 });
    assert.ok(request, 'withdrawal clearance opened');
    const detail = await admin(`/students/clearance/${request.id}`);
    let last;
    for (const item of detail.body.data.items) last = await admin(`/students/clearance/items/${item.id}`, { method: 'PATCH', body: { status: item.office === 'hostel' ? 'not_applicable' : 'cleared' } });
    assert.equal(last.status, 200, JSON.stringify(last.body));
    assert.equal(last.body.data.status, 'completed');
  });

  test('ST5 standing: probation, dismissal recommendation, Dean\'s list, override', async () => {
    const [termA, termB, termC] = ref.pastTerms;
    assert.equal(await applyTermStanding(state.manual, termA, { sgpa: 1.7, cgpa: 1.8, credits: 15, hasFail: true }), 'probation');
    assert.equal(await applyTermStanding(state.manual, termB, { sgpa: 1.6, cgpa: 1.75, credits: 15, hasFail: true }), 'dismissal_recommended');
    const preview = await admin(`/students/term-activation?termId=${termC}&batchId=${ref.batchId}`);
    assert.equal(preview.status, 200);
    const skipped = preview.body.data.skipped.find((row) => row.studentId === state.manual);
    assert.ok(skipped, 'a student with a dismissal recommendation is not activated');
    assert.equal((await admin(`/students/${state.manual}/standing`, { method: 'POST', body: { standing: 'probation', note: 'Committee allowed one more term' } })).status, 200);
    assert.equal(await applyTermStanding(state.senior, termA, { sgpa: 3.8, cgpa: 3.6, credits: 18, hasFail: false }), 'deans_list');
  });

  test('ST19 photo: private upload, staff and own view, refuses non-images, delete removes it', async () => {
    // 1×1 PNG
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201a5f9c6d80000000049454e44ae426082', 'hex');
    const send = (bytes, name, type) => { const form = new FormData(); form.append('photo', new Blob([bytes], { type }), name); return fetch(`${base}/admin/students/${state.senior}/photo`, { method: 'POST', headers: { Cookie: users.registrar.cookie }, body: form }); };
    assert.equal((await send(Buffer.from('not an image at all'), 'x.png', 'image/png')).status, 422, 'bytes are checked, not the extension');
    assert.equal((await send(png, 'face.png', 'image/png')).status, 200);
    const staff = await fetch(`${base}/admin/students/${state.senior}/photo`, { headers: { Cookie: users.registrar.cookie } });
    assert.equal(staff.status, 200);
    assert.equal(staff.headers.get('content-type'), 'image/png');
    assert.match(staff.headers.get('cache-control'), /no-store/);
    assert.equal((await fetch(`${base}/admin/students/${state.senior}/photo`)).status, 401, 'no session, no photo');
    assert.equal((await fetch(`${base}/student/photo`, { headers: { Cookie: await studentCookie(state.senior) } })).status, 200);
    const [file] = await query('SELECT f.path FROM students s JOIN files f ON f.id = s.photo_file_id WHERE s.id = :id', { id: state.senior });
    assert.doesNotMatch(file.path, /^faculties|media/);
    assert.equal((await admin(`/students/${state.senior}/photo`, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(`${base}/admin/students/${state.senior}/photo`, { headers: { Cookie: users.registrar.cookie } })).status, 404);
  });

  test('ST18 portal: profile, contact edit, requests', async () => {
    const cookie = await studentCookie(state.senior);
    const profile = await call('/student/profile', { cookie });
    assert.equal(profile.status, 200);
    assert.equal(profile.body.data.finance, undefined);
    const contact = await call('/student/profile/contact', { method: 'PATCH', cookie, body: { phone: '0345-9999999', personalEmail: `t_stu_p_${suffix}@test.local`, address: 'Test address, Lahore' } });
    assert.equal(contact.status, 200, JSON.stringify(contact.body));
    const requests = await call('/student/requests', { cookie });
    assert.ok(requests.body.data.requests.length >= 2);
    const dashboard = await call('/student/dashboard', { cookie });
    assert.equal(dashboard.status, 200);
    assert.ok(Array.isArray(dashboard.body.data.student.holds));
  });
});
