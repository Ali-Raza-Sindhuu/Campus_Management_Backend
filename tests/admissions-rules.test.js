import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';

/**
 * Admission rules AD1–AD14 (docs/13 §7.0) — the full chain on a private test cycle:
 * walk-in + online intake → fee challans → scrutiny → test → merit rounds → offers → admission fee → enrollment (Students).
 * Intake term SP27 (it has the BSCS-SP27 batch; `bsai` is a programme with no SP27 batch, BSAI by preference — AD2). Test venue bookings use 2091 dates.
 * Every row it creates is hard-deleted afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const digits = String(Date.now()).slice(-5);
const PASSWORD = 'Admissions-Rules-2026';
const user = { username: `t_adm_${suffix.toLowerCase()}` };
const CYCLE = `TA${suffix}`.slice(0, 20);
const SLOT = (hour) => `2091-${String(1 + (Number(digits) % 12)).padStart(2, '0')}-${String(1 + (Number(digits) % 27)).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
let cookie;
let server;
let base;
const ids = {};

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, auth = true } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const cnic = (n) => `35202-${digits}${n}${n}-${n}`;
const form = (n, name, { matric = 85, inter = 80, prefs, ...extra } = {}) => ({
  cycleId: ids.cycle,
  personal: { fullName: name, cnic: cnic(n), dateOfBirth: '2007-03-14', gender: n % 2 ? 'male' : 'female', email: `adm.${suffix.toLowerCase()}.${n}@test.local`, phone: '0300-1234567', address: 'House 12, Street 4, Model Town', city: 'Lahore' },
  guardian: { name: `Guardian ${n}`, relation: 'Father', phone: '0301-7654321', occupation: 'Teacher' },
  preferences: prefs ?? [{ cycleProgramId: ids.cpBscs, quotaTypeId: ids.open }],
  qualifications: [
    { level: 'matric', boardUniversity: 'BISE Lahore', institution: 'Govt. High School', passingYear: 2023, totalMarks: 1100, obtainedMarks: Math.round(1100 * matric / 100) },
    { level: 'intermediate', boardUniversity: 'BISE Lahore', institution: 'Govt. College', passingYear: 2025, totalMarks: 1100, obtainedMarks: Math.round(1100 * inter / 100) },
  ],
  ...extra,
});
const walkIn = async (n, name, options) => call('/admin/admissions/applications/walk-in', { method: 'POST', body: form(n, name, options) });
const act = (id, action, body = {}) => call(`/admin/admissions/applications/${id}/${action}`, { method: 'POST', body });
const application = async (id) => (await call(`/admin/admissions/applications/${id}`)).body.data;
const verifyAll = async (id) => {
  for (const doc of (await application(id)).documents.filter((row) => row.isMandatory && row.status !== 'verified')) {
    const result = await call(`/admin/admissions/applications/${id}/documents/${doc.id}/verify`, { method: 'POST', body: { status: 'verified', version: doc.version } });
    assert.equal(result.status, 200);
  }
};
const payProcessing = async (id) => {
  const challan = (await application(id)).challans.find((row) => row.kind === 'processing');
  return call(`/admin/admissions/challans/${challan.id}/pay`, { method: 'POST', body: { paidOn: new Date().toISOString().slice(0, 10), paidVia: 'HBL Model Town', reference: `TRX-${suffix}-${id}` } });
};

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
    VALUES (:publicId, :username, :email, 'Admissions Tester', :hash, 0, 'active')`,
  { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
  user.id = id;
  await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = 'ADMISSIONS_MANAGER'", { id }, QueryTypes.INSERT);
  const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
  cookie = response.headers.get('set-cookie').split(';')[0];
  const [term] = await query("SELECT id FROM terms WHERE code='SP27'");
  const programs = await query("SELECT id, code FROM programs WHERE code = 'BSCS'");
  // A second programme with no SP27 intake batch (AD2); BSAI by preference, but real data may have given it one.
  const [noBatch] = await query(`SELECT p.id, p.code FROM programs p WHERE p.status = 'active' AND p.code <> 'BSCS' AND p.deleted_at IS NULL AND p.degree_level_id = (SELECT degree_level_id FROM programs WHERE code = 'BSCS')
    AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.program_id = p.id AND b.intake_term_id = :term) ORDER BY p.code = 'BSAI' DESC, p.id LIMIT 1`, { term: term.id });
  programs.push({ id: noBatch.id, code: 'BSAI' });
  const [open] = await query("SELECT id FROM quota_types WHERE code='OPEN'");
  const [rules] = await query("SELECT id FROM eligibility_rule_sets WHERE name LIKE 'Undergraduate — science%'");
  const [formula] = await query('SELECT id FROM merit_formulas ORDER BY id LIMIT 1');
  const [room] = await query("SELECT id FROM rooms WHERE exam_capacity >= 10 AND is_bookable=1 AND status='active' ORDER BY id LIMIT 1");
  Object.assign(ids, { term: term.id, bscs: programs.find((p) => p.code === 'BSCS').id, bsai: programs.find((p) => p.code === 'BSAI').id, open: open.id, rules: rules.id, formula: formula.id, room: room.id });
  // Leftovers of an interrupted earlier run (test cycles are coded TA…, real ones never are).
  for (const stale of await query("SELECT id FROM admission_cycles WHERE code LIKE 'TA%' AND name='Rules test cycle'")) await removeCycle(stale.id);
  // Applicant invoices whose application no longer exists (an interrupted run before Finance clean-up existed).
  await removeFinance("SELECT i.id FROM invoices i LEFT JOIN admission_applications a ON a.id = i.payer_id WHERE i.payer_type = 'applicant' AND a.id IS NULL");
  ids.documents = (await query("SELECT id FROM admission_document_types WHERE status='active' AND is_mandatory=1")).map((row) => row.id);
});

/** F19: every Admissions challan is backed by a Finance invoice — remove those (and their vouchers, receipts, journals) with the test data. */
async function removeFinance(source) {
  const invoices = (typeof source === 'string' ? await query(source) : source).map((row) => row.invoice_id ?? row.invoiceId ?? row.id);
  if (!invoices.length) return;
  const payments = (await query('SELECT DISTINCT payment_id FROM payment_allocations WHERE invoice_id IN (:invoices)', { invoices })).map((row) => row.payment_id ?? row.paymentId);
  const journals = (await query(`SELECT id FROM journal_entries WHERE (source_type IN ('invoice','invoice_cancel') AND source_id IN (:invoices))${payments.length ? " OR (source_type IN ('payment','payment_reversal') AND source_id IN (:payments))" : ''}`, { invoices, payments })).map((row) => row.id);
  if (journals.length) {
    await query('DELETE FROM journal_lines WHERE journal_entry_id IN (:journals)', { journals }, QueryTypes.DELETE);
    await query('DELETE FROM journal_entries WHERE id IN (:journals)', { journals }, QueryTypes.DELETE);
  }
  await query('DELETE FROM payment_allocations WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.DELETE);
  if (payments.length) await query('DELETE FROM payments WHERE id IN (:payments)', { payments }, QueryTypes.DELETE);
  await query('UPDATE challans SET replaced_by_id = NULL WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.UPDATE);
  await query('DELETE FROM challans WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.DELETE);
  await query('DELETE FROM invoice_lines WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.DELETE);
  await query('DELETE FROM invoices WHERE id IN (:invoices)', { invoices }, QueryTypes.DELETE);
}

async function removeCycle(cycle) {
  const apps = `SELECT id FROM admission_applications WHERE cycle_id=${Number(cycle)}`;
  const students = await query(`SELECT id, user_id FROM students WHERE application_id IN (${apps})`);
  await query(`DELETE FROM admission_enrollment_handoffs WHERE application_id IN (${apps})`, {}, QueryTypes.DELETE);
  for (const student of students) {
    const guardians = await query('SELECT guardian_id FROM student_guardians WHERE student_id=:id', { id: student.id });
    await query('DELETE FROM student_guardians WHERE student_id=:id', { id: student.id }, QueryTypes.DELETE);
    for (const guardian of guardians) await query('DELETE FROM guardians WHERE id=:id', { id: guardian.guardianId ?? guardian.guardian_id }, QueryTypes.DELETE);
    await query('DELETE FROM student_status_history WHERE student_id=:id', { id: student.id }, QueryTypes.DELETE);
    await query('DELETE FROM students WHERE id=:id', { id: student.id }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id=:id', { id: student.user_id }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id=:id', { id: student.user_id }, QueryTypes.DELETE);
  }
  const financeInvoices = await query(`SELECT invoice_id FROM admission_fee_challans WHERE application_id IN (${apps}) AND invoice_id IS NOT NULL`);
  await query(`DELETE FROM admission_fee_challans WHERE application_id IN (${apps})`, {}, QueryTypes.DELETE);
  await removeFinance(financeInvoices);
  await query(`DELETE l FROM admission_seat_ledger l JOIN admission_cycle_programs cp ON cp.id=l.cycle_program_id WHERE cp.cycle_id=${Number(cycle)}`, {}, QueryTypes.DELETE);
  await query(`DELETE FROM admission_offers WHERE application_id IN (${apps})`, {}, QueryTypes.DELETE);
  await query(`DELETE mr FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id WHERE cp.cycle_id=${Number(cycle)}`, {}, QueryTypes.DELETE);
  const sessions = (await query(`SELECT id FROM admission_test_sessions WHERE cycle_id=${Number(cycle)}`)).map((row) => row.id);
  if (sessions.length) {
    await query("DELETE FROM room_bookings WHERE source_type='admission_test_session' AND source_id IN (:sessions)", { sessions }, QueryTypes.DELETE);
    await query('DELETE FROM admission_test_sessions WHERE id IN (:sessions)', { sessions }, QueryTypes.DELETE);
  }
  const accounts = (await query(`SELECT applicant_account_id AS id FROM admission_applications WHERE cycle_id=${Number(cycle)}`)).map((row) => row.id);
  await query(`DELETE FROM admission_applications WHERE cycle_id=${Number(cycle)}`, {}, QueryTypes.DELETE);
  if (accounts.length) await query('DELETE FROM applicant_accounts WHERE id IN (:accounts)', { accounts }, QueryTypes.DELETE);
  await query(`DELETE FROM admission_cycle_programs WHERE cycle_id=${Number(cycle)}`, {}, QueryTypes.DELETE);
  await query(`DELETE FROM admission_cycles WHERE id=${Number(cycle)}`, {}, QueryTypes.DELETE);
}

after(async () => {
  if (ids.cycle) await removeCycle(ids.cycle);
  await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :id", { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM login_attempts WHERE identifier = :name', { name: user.username }, QueryTypes.DELETE);
  await query('DELETE FROM audit_logs WHERE actor_user_id = :id', { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM user_roles WHERE user_id = :id', { id: user.id }, QueryTypes.DELETE);
  await query('DELETE FROM users WHERE id = :id', { id: user.id }, QueryTypes.DELETE);
  server.close();
  await sequelize.close();
});

describe('admission rules', () => {
  const apps = {};

  test('AD1: the intake term and the programmes come from Academics', async () => {
    const window = { opensAt: new Date(Date.now() - 86400000).toISOString(), closesAt: new Date(Date.now() + 30 * 86400000).toISOString() };
    const badTerm = await call('/admin/admissions/cycles', { method: 'POST', body: { code: CYCLE, name: 'Rules test cycle', intakeTermId: 999999, ...window, applicationFee: 2500, admissionFee: 30000 } });
    assert.equal(badTerm.status, 422);
    assert.equal(badTerm.body.errors[0].path, 'intakeTermId');
    const created = await call('/admin/admissions/cycles', { method: 'POST', body: { code: CYCLE, name: 'Rules test cycle', intakeTermId: ids.term, ...window, applicationFee: 2500, admissionFee: 30000 } });
    assert.equal(created.status, 201);
    ids.cycle = created.body.data.id;
    assert.equal(created.body.data.admissionFee, 30000);
    const seats = await call(`/admin/admissions/cycles/${ids.cycle}/programs`, { method: 'PUT', body: { programs: [
      { programId: ids.bscs, totalSeats: 2, requiresTest: true, requiresInterview: false, eligibilityRuleSetId: ids.rules, meritFormulaId: ids.formula, quotas: [{ quotaTypeId: ids.open, seats: 2 }] },
      { programId: ids.bsai, totalSeats: 1, requiresTest: false, requiresInterview: false, eligibilityRuleSetId: ids.rules, meritFormulaId: ids.formula, quotas: [{ quotaTypeId: ids.open, seats: 1 }] },
    ] } });
    assert.equal(seats.status, 200);
    const tooMany = await call(`/admin/admissions/cycles/${ids.cycle}/programs`, { method: 'PUT', body: { programs: [
      { programId: ids.bscs, totalSeats: 2, requiresTest: true, requiresInterview: false, quotas: [{ quotaTypeId: ids.open, seats: 3 }] },
    ] } });
    assert.equal(tooMany.status, 422);
    assert.equal((await call(`/admin/admissions/cycles/${ids.cycle}/open`, { method: 'POST' })).status, 200);
  });

  test('AD2: each cycle programme shows its intake batch (BSCS has one, BSAI has none)', async () => {
    const cycle = (await call(`/admin/admissions/cycles/${ids.cycle}`)).body.data;
    const bscs = cycle.programs.find((p) => p.programId === ids.bscs);
    const bsai = cycle.programs.find((p) => p.programId === ids.bsai);
    ids.cpBscs = bscs.id;
    ids.cpBsai = bsai.id;
    assert.ok(bscs.intakeBatch?.code);
    assert.equal(bsai.intakeBatch, null);
  });

  test('AD3/AD4: walk-in creates a processing challan; counter payment and originals seen are recorded at once', async () => {
    const a = await walkIn(1, 'Ahmad Counter', { matric: 92, inter: 88, feeStatus: 'paid', feeReference: `RCPT-${suffix}`, documentsSeen: ids.documents });
    assert.equal(a.status, 201);
    apps.a = a.body.data.id;
    const challan = a.body.data.challans[0];
    assert.match(challan.challanNo, new RegExp(`^PF-${CYCLE}-\\d{5}$`));
    assert.equal(challan.status, 'paid');
    assert.equal(challan.amount, 2500);
    assert.equal(a.body.data.feeStatus, 'paid');
    assert.ok(a.body.data.documents.filter((d) => d.isMandatory).every((d) => d.status === 'verified'));
    const duplicate = await walkIn(1, 'Ahmad Again');
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'DUPLICATE_APPLICATION');
    const twice = await walkIn(2, 'Bushra Twice', { prefs: [{ cycleProgramId: ids.cpBscs, quotaTypeId: ids.open }, { cycleProgramId: ids.cpBscs, quotaTypeId: ids.open }] });
    assert.equal(twice.status, 422);
  });

  test('AD5/AD6: eligibility needs the fee, the documents and a preference that meets its rules', async () => {
    const b = await walkIn(2, 'Bushra Bank', { matric: 86, inter: 82 });
    apps.b = b.body.data.id;
    assert.equal(b.body.data.challans[0].status, 'unpaid');
    await verifyAll(apps.b);
    const noFee = await act(apps.b, 'mark-eligible');
    assert.equal(noFee.status, 409);
    assert.match(noFee.body.message, /processing-fee/);
    assert.equal((await payProcessing(apps.b)).status, 200);
    assert.equal((await payProcessing(apps.b)).status, 409);
    assert.equal((await application(apps.b)).feeStatus, 'paid');
    const low = await walkIn(4, 'Daud Low', { matric: 55, inter: 44, feeStatus: 'paid', feeReference: 'R-4', documentsSeen: ids.documents });
    apps.d = low.body.data.id;
    const check = (await application(apps.d)).preferences[0];
    assert.equal(check.eligible, false);
    assert.ok(check.eligibility.some((rule) => rule.level === 'intermediate' && rule.met === false && rule.actual === 44));
    assert.equal((await act(apps.d, 'mark-eligible')).status, 409);
    assert.equal((await act(apps.d, 'mark-ineligible', { note: 'Intermediate below 50%' })).status, 200);
    assert.equal((await act(apps.a, 'mark-eligible')).status, 200);
    assert.equal((await act(apps.b, 'start-scrutiny')).status, 200);
    assert.equal((await act(apps.b, 'mark-eligible')).status, 200);
  });

  test('AD7: correction → resubmit loop, and withdrawal', async () => {
    const c = await walkIn(3, 'Chand Correct', { matric: 80, inter: 76, feeStatus: 'paid', feeReference: 'R-3', documentsSeen: ids.documents });
    apps.c = c.body.data.id;
    assert.equal((await act(apps.c, 'resubmit')).status, 409);
    assert.equal((await act(apps.c, 'request-correction', { note: 'Bring the original Inter result card.' })).status, 200);
    assert.equal((await act(apps.c, 'resubmit')).status, 200);
    assert.equal((await application(apps.c)).status, 'submitted');
    assert.equal((await act(apps.c, 'mark-eligible')).status, 200);
    assert.equal((await act(apps.d, 'withdraw', { note: 'Applicant withdrew at the counter' })).status, 200);
    assert.equal((await application(apps.d)).status, 'withdrawn');
    const e = await walkIn(5, 'Eman NoBatch', { matric: 90, inter: 87, feeStatus: 'paid', feeReference: 'R-5', documentsSeen: ids.documents, prefs: [{ cycleProgramId: ids.cpBsai, quotaTypeId: ids.open }] });
    apps.e = e.body.data.id;
    assert.equal((await act(apps.e, 'mark-eligible')).status, 200);
  });

  test('AD8/AD9: merit waits for published test results; the test books its venue', async () => {
    const early = await call('/admin/admissions/merit-runs/run', { method: 'POST', body: { cycleProgramId: ids.cpBscs, quotaTypeId: ids.open } });
    assert.equal(early.status, 409);
    const session = await call('/admin/admissions/test-sessions', { method: 'POST', body: { cycleId: ids.cycle, testName: `Rules test ${suffix}`, startsAt: SLOT(4), durationMin: 90, rooms: [{ roomId: ids.room, seatCapacity: 10 }] } });
    assert.equal(session.status, 201);
    ids.session = session.body.data.id;
    const clash = await call('/admin/admissions/test-sessions', { method: 'POST', body: { cycleId: ids.cycle, testName: 'Clash', startsAt: SLOT(5), durationMin: 60, rooms: [{ roomId: ids.room, seatCapacity: 10 }] } });
    assert.equal(clash.status, 409);
    const allocated = (await call(`/admin/admissions/test-sessions/${ids.session}/allocate`, { method: 'POST' })).body.data;
    assert.deepEqual(allocated.candidates.map((row) => row.applicationId).sort(), [apps.a, apps.b, apps.c].sort());
    const marks = { [apps.a]: 81, [apps.b]: 74, [apps.c]: 69 };
    const rows = allocated.candidates.map((row) => ({ id: row.id, attendance: 'present', marks: marks[row.applicationId] }));
    assert.equal((await call(`/admin/admissions/test-sessions/${ids.session}/marks`, { method: 'PUT', body: { rows } })).status, 200);
    assert.equal((await call(`/admin/admissions/test-sessions/${ids.session}/verify-marks`, { method: 'POST' })).status, 200);
    assert.equal((await call(`/admin/admissions/test-sessions/${ids.session}/publish-results`, { method: 'POST' })).status, 200);
  });

  test('AD10/AD11: list 1 fills the free seats and offers carry an admission challan', async () => {
    const run = await call('/admin/admissions/merit-runs/run', { method: 'POST', body: { cycleProgramId: ids.cpBscs, quotaTypeId: ids.open } });
    assert.equal(run.status, 201);
    assert.equal(run.body.data.label, 'Merit list 1');
    assert.deepEqual(run.body.data.entries.map((row) => [row.applicationId, row.decision]), [[apps.a, 'offer'], [apps.b, 'offer'], [apps.c, 'waitlist']]);
    assert.equal((await call(`/admin/admissions/merit-runs/${run.body.data.id}/publish`, { method: 'POST' })).status, 200);
    const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
    assert.equal((await call('/admin/admissions/offers/issue', { method: 'POST', body: { meritRunId: run.body.data.id, expiresAt } })).status, 201);
    const offers = (await call(`/admin/admissions/offers?cycleId=${ids.cycle}`)).body.data;
    ids.offerA = offers.find((o) => o.applicationId === apps.a);
    ids.offerB = offers.find((o) => o.applicationId === apps.b);
    assert.match(ids.offerA.challanNo, new RegExp(`^AF-${CYCLE}-`));
    assert.equal(ids.offerA.challanAmount, 30000);
    const full = await call('/admin/admissions/merit-runs/run', { method: 'POST', body: { cycleProgramId: ids.cpBscs, quotaTypeId: ids.open } });
    assert.equal(full.status, 409);
  });

  test('AD13: accept + paid admission challan → enrollment hands the student to the Students module', async () => {
    const early = await call(`/admin/admissions/offers/${ids.offerA.id}/confirm-enrollment`, { method: 'POST', body: {} });
    assert.equal(early.status, 409);
    assert.equal((await call(`/admin/admissions/offers/${ids.offerA.id}/accept`, { method: 'POST', body: {} })).status, 200);
    const pay = await call(`/admin/admissions/challans/${ids.offerA.challanId}/pay`, { method: 'POST', body: { paidOn: new Date().toISOString().slice(0, 10), paidVia: 'Meezan Bank', reference: `AF-TRX-${suffix}` } });
    assert.equal(pay.status, 200);
    const confirmed = await call(`/admin/admissions/offers/${ids.offerA.id}/confirm-enrollment`, { method: 'POST', body: {} });
    assert.equal(confirmed.status, 200);
    const [student] = await query('SELECT s.registration_no, s.batch_id, s.batch_section_id, b.code FROM students s JOIN batches b ON b.id=s.batch_id WHERE s.application_id=:id', { id: apps.a });
    assert.ok(student.registration_no);
    assert.match(student.code, /^BSCS/);
    const ledger = await query('SELECT movement FROM admission_seat_ledger WHERE offer_id=:id', { id: ids.offerA.id });
    assert.deepEqual(ledger.map((row) => row.movement), ['confirm']);
  });

  test('AD10 round 2: a decline frees one seat and list 2 offers it to the next applicant', async () => {
    assert.equal((await call(`/admin/admissions/offers/${ids.offerB.id}/decline`, { method: 'POST', body: { reason: 'Joined another university' } })).status, 200);
    const run = await call('/admin/admissions/merit-runs/run', { method: 'POST', body: { cycleProgramId: ids.cpBscs, quotaTypeId: ids.open } });
    assert.equal(run.status, 201);
    assert.equal(run.body.data.label, 'Merit list 2');
    assert.equal(run.body.data.seats.free, 1);
    assert.deepEqual(run.body.data.entries.map((row) => [row.applicationId, row.decision]), [[apps.c, 'offer']]);
    await call(`/admin/admissions/merit-runs/${run.body.data.id}/publish`, { method: 'POST' });
    await call('/admin/admissions/offers/issue', { method: 'POST', body: { meritRunId: run.body.data.id, expiresAt: new Date(Date.now() + 86400000).toISOString() } });
  });

  test('AD12: an offer past its expiry becomes expired and releases the seat', async () => {
    await query("UPDATE admission_offers SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE application_id=:id AND status='issued'", { id: apps.c }, QueryTypes.UPDATE);
    const offers = (await call(`/admin/admissions/offers?cycleId=${ids.cycle}`)).body.data;
    const offerC = offers.find((o) => o.applicationId === apps.c);
    assert.equal(offerC.status, 'expired');
    assert.equal((await application(apps.c)).status, 'offer_expired');
    const [{ held }] = await query("SELECT COUNT(*) AS held FROM admission_seat_ledger WHERE offer_id=:id AND movement='hold'", { id: offerC.id });
    assert.equal(Number(held), 0);
  });

  test('AD2/AD13: enrollment is refused while the programme has no intake batch', async () => {
    const run = await call('/admin/admissions/merit-runs/run', { method: 'POST', body: { cycleProgramId: ids.cpBsai, quotaTypeId: ids.open } });
    assert.equal(run.status, 201);
    await call(`/admin/admissions/merit-runs/${run.body.data.id}/publish`, { method: 'POST' });
    await call('/admin/admissions/offers/issue', { method: 'POST', body: { meritRunId: run.body.data.id, expiresAt: new Date(Date.now() + 86400000).toISOString() } });
    const offer = (await call(`/admin/admissions/offers?cycleId=${ids.cycle}`)).body.data.find((o) => o.applicationId === apps.e);
    await call(`/admin/admissions/challans/${offer.challanId}/pay`, { method: 'POST', body: { paidOn: new Date().toISOString().slice(0, 10), paidVia: 'counter', reference: 'R-AF-5' } });
    const accepted = await call(`/admin/admissions/offers/${offer.id}/accept`, { method: 'POST', body: {} });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.data.find((o) => o.id === offer.id).status, 'fee_paid');
    const refused = await call(`/admin/admissions/offers/${offer.id}/confirm-enrollment`, { method: 'POST', body: {} });
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /intake batch/);
  });

  test('AD14: the public tracker needs number + CNIC and hides internal notes', async () => {
    const { applicationNo } = await application(apps.b);
    const wrong = await call('/public/admissions/applications/track', { method: 'POST', body: { applicationNo, cnic: cnic(9) }, auth: false });
    assert.equal(wrong.status, 404);
    const track = await call('/public/admissions/applications/track', { method: 'POST', body: { applicationNo, cnic: cnic(2) }, auth: false });
    assert.equal(track.status, 200);
    assert.equal(track.body.data.status, 'offer_declined');
    assert.ok(track.body.data.challans.some((row) => row.kind === 'processing' && row.status === 'paid'));
    assert.ok(track.body.data.events.every((event) => !('actorName' in event)));
  });
});
