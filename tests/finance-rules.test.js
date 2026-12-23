import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { hashPassword, publicId } from '../src/modules/identity/crypto.js';
import { amountInWords } from '../src/modules/finance/billing.service.js';
import { lateFeeFor } from '../src/modules/finance/shared.js';

/**
 * Finance rules F1–F24 (docs/13 §10.0) through the API with three staff users, so segregation of duties is real:
 * a finance officer (maker) and two finance managers (checker, payer). Invoices go to one existing student; the fee
 * structure uses the fictional year 2090-91 so no real structure is retired. Every row the test creates is removed afterwards.
 */
const suffix = Date.now().toString(36).slice(-5).toLowerCase();
const PASSWORD = 'Finance-Rules-Test-2026';
const users = { officer: { role: 'FINANCE_OFFICER' }, manager: { role: 'FINANCE_MANAGER' }, manager2: { role: 'FINANCE_MANAGER' } };
const ids = {};
let server;
let base;

const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
async function call(path, { method = 'GET', body, as = 'manager', headers = {} } = {}) {
  const response = await fetch(`${base}/admin/finance${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: users[as].cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
const day = (offset = 0) => { const date = new Date(); date.setDate(date.getDate() + offset); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const key = () => `t-${suffix}-${Math.random().toString(36).slice(2)}`;

async function invoice(amount, { dueDate = day(14), issueDate = day(0), as = 'officer', head = 'library', termId = null } = {}) {
  const response = await call('/invoices', { method: 'POST', as, body: { payerType: 'student', payerId: ids.student, termId, issueDate, dueDate, notes: `Finance rules test ${suffix}`, lines: [{ feeHeadId: ids[head], description: `Test charge ${suffix}`, amount }] } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data;
}
async function pay(voucher, amount, { paidOn = day(0), as = 'officer', waiveLateFee = false, method = 'bank_challan' } = {}) {
  return call('/payments', { method: 'POST', as, headers: { 'Idempotency-Key': key() }, body: { allocations: [{ challanId: voucher.id, amount }], method, bankReference: `TEST-${suffix}`, paidOn, waiveLateFee } });
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const [name, user] of Object.entries(users)) {
    user.username = `t_fin_${name}_${suffix}`;
    const [id] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :name, :hash, 0, 'active')`,
      { publicId: publicId(), username: user.username, email: `${user.username}@test.local`, name: `Finance Tester ${name}`, hash: await hashPassword(PASSWORD) }, QueryTypes.INSERT);
    user.id = id;
    await query("INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE code = :role", { id, role: user.role }, QueryTypes.INSERT);
    const response = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: user.username, password: PASSWORD, portal: 'admin' }) });
    assert.equal(response.status, 200, `login ${name}`);
    user.cookie = response.headers.get('set-cookie').split(';')[0];
  }
  const [student] = await query("SELECT id FROM students WHERE status = 'active' ORDER BY id LIMIT 1");
  const [library] = await query("SELECT id FROM fee_heads WHERE code = 'LIBRARY'");
  const [tuition] = await query("SELECT id FROM fee_heads WHERE code = 'TUITION'");
  const [program] = await query("SELECT id FROM programs WHERE code = 'BSCS'");
  const [term] = await query('SELECT id FROM terms WHERE classes_start_on > CURRENT_DATE ORDER BY classes_start_on LIMIT 1');
  Object.assign(ids, { student: student.id, library: library.id, tuition: tuition.id, program: program.id, futureTerm: term?.id ?? null });
});

after(async () => {
  const userIds = Object.values(users).map((user) => user.id).filter(Boolean);
  if (userIds.length) {
    const invoices = (await query('SELECT id FROM invoices WHERE created_by IN (:userIds)', { userIds })).map((row) => row.id);
    const payments = (await query(`SELECT DISTINCT p.id FROM payments p LEFT JOIN payment_allocations pa ON pa.payment_id = p.id WHERE p.created_by IN (:userIds) ${invoices.length ? 'OR pa.invoice_id IN (:invoices)' : ''}`, { userIds, invoices })).map((row) => row.id);
    const refunds = (await query('SELECT id FROM refunds WHERE requested_by IN (:userIds)', { userIds })).map((row) => row.id);
    await query('DELETE l FROM bank_statement_lines l JOIN bank_statement_imports i ON i.id = l.import_id WHERE i.imported_by IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM bank_statement_imports WHERE imported_by IN (:userIds)', { userIds }, QueryTypes.DELETE);
    const sources = [['invoice', invoices], ['invoice_cancel', invoices], ['payment', payments], ['payment_reversal', payments], ['refund', refunds]].filter(([, list]) => list.length);
    const journalIds = new Set((await query('SELECT id FROM journal_entries WHERE created_by IN (:userIds)', { userIds })).map((row) => row.id));
    for (const [type, list] of sources) for (const row of await query('SELECT id FROM journal_entries WHERE source_type = :type AND source_id IN (:list)', { type, list })) journalIds.add(row.id);
    const journals = [...journalIds];
    if (journals.length) {
      await query('UPDATE journal_entries SET reversal_of_id = NULL WHERE reversal_of_id IN (:journals)', { journals }, QueryTypes.UPDATE).catch(() => {});
      await query('DELETE FROM journal_lines WHERE journal_entry_id IN (:journals)', { journals }, QueryTypes.DELETE);
      await query('DELETE FROM journal_entries WHERE id IN (:journals)', { journals }, QueryTypes.DELETE);
    }
    if (refunds.length) await query('DELETE FROM refunds WHERE id IN (:refunds)', { refunds }, QueryTypes.DELETE);
    if (payments.length) {
      await query('DELETE FROM payment_allocations WHERE payment_id IN (:payments)', { payments }, QueryTypes.DELETE);
      await query('DELETE FROM payments WHERE id IN (:payments)', { payments }, QueryTypes.DELETE);
    }
    await query('UPDATE fines SET invoice_line_id = NULL WHERE created_by IN (:userIds)', { userIds }, QueryTypes.UPDATE);
    await query('DELETE FROM fines WHERE created_by IN (:userIds)', { userIds }, QueryTypes.DELETE);
    if (invoices.length) {
      await query('UPDATE challans SET replaced_by_id = NULL WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.UPDATE);
      await query('DELETE FROM challans WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.DELETE);
      await query('DELETE FROM invoice_lines WHERE invoice_id IN (:invoices)', { invoices }, QueryTypes.DELETE);
      await query('DELETE FROM invoices WHERE id IN (:invoices)', { invoices }, QueryTypes.DELETE);
    }
    await query('DELETE FROM student_holds WHERE placed_by IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query("DELETE l FROM fee_structure_lines l JOIN fee_structures s ON s.id = l.fee_structure_id WHERE s.academic_year_label = '2090-91'", {}, QueryTypes.DELETE);
    await query("DELETE FROM fee_structures WHERE academic_year_label = '2090-91'", {}, QueryTypes.DELETE);
    await query('DELETE FROM audit_logs WHERE actor_user_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:userIds)", { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM login_attempts WHERE identifier LIKE :like', { like: `t_fin_%_${suffix}` }, QueryTypes.DELETE);
    await query('DELETE FROM user_roles WHERE user_id IN (:userIds)', { userIds }, QueryTypes.DELETE);
    await query('DELETE FROM users WHERE id IN (:userIds)', { userIds }, QueryTypes.DELETE);
  }
  server?.close();
  await sequelize.close();
});

describe('Finance rules', () => {
  test('open vouchers need a payer or a voucher number', async () => {
    assert.equal((await call('/open-vouchers')).status, 422);
    assert.equal((await call('/open-vouchers?payerType=student')).status, 422);
    assert.equal((await call(`/open-vouchers?payerType=student&payerId=${ids.student}`)).status, 200);
  });

  test('pure helpers: Pakistani amount in words and the capped daily late fee (F10)', () => {
    assert.equal(amountInWords(155650), 'Rupees One Lakh Fifty Five Thousand Six Hundred Fifty Only');
    assert.equal(amountInWords(12500000), 'Rupees One Crore Twenty Five Lakh Only');
    const rule = { graceDays: 2, perDay: 100, cap: 500 };
    assert.equal(lateFeeFor('2026-12-05', '2026-12-05', rule), 0);
    assert.equal(lateFeeFor('2026-12-05', '2026-12-07', rule), 0, 'inside grace');
    assert.equal(lateFeeFor('2026-12-05', '2026-12-09', rule), 200);
    assert.equal(lateFeeFor('2026-12-05', '2027-01-30', rule), 500, 'capped');
  });

  test('F1–F3 fee structure: draft → creator cannot approve → second person approves; officer lacks approval', async () => {
    const body = { programId: ids.program, name: `Rules test ${suffix}`, basis: 'per_term', academicYearLabel: '2090-91', lines: [{ feeHeadId: ids.tuition, amount: 100000 }, { feeHeadId: ids.library, amount: 3000 }] };
    const created = await call('/fee-structures', { method: 'POST', body, as: 'manager' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.status, 'draft');
    const officer = await call(`/fee-structures/${created.body.data.id}/approve`, { method: 'POST', as: 'officer', body: { version: created.body.data.version } });
    assert.equal(officer.status, 403);
    const own = await call(`/fee-structures/${created.body.data.id}/approve`, { method: 'POST', as: 'manager', body: { version: created.body.data.version } });
    assert.equal(own.status, 403);
    assert.equal(own.body.code, 'SOD_VIOLATION');
    const approved = await call(`/fee-structures/${created.body.data.id}/approve`, { method: 'POST', as: 'manager2', body: { version: created.body.data.version } });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.status, 'approved');
    const edit = await call(`/fee-structures/${created.body.data.id}`, { method: 'PUT', as: 'manager', body: { ...body, version: approved.body.data.version } });
    assert.equal(edit.status, 409, 'approved structures are read-only');
  });

  test('F5/F8 invoice: one voucher with a 12-digit consumer number and a balanced receivable journal', async () => {
    const created = await invoice(2500);
    assert.match(created.invoiceNo, /^INV-\d{2}-\d{6}$/);
    assert.equal(created.vouchers.length, 1);
    assert.match(created.vouchers[0].challanNo, /^\d{12}$/);
    const [journal] = created.journals;
    assert.equal(journal.status, 'posted');
    const [{ debit, credit }] = await query('SELECT SUM(debit) AS debit, SUM(credit) AS credit FROM journal_lines WHERE journal_entry_id = :id', { id: journal.id });
    assert.equal(Number(debit), 2500);
    assert.equal(Number(credit), 2500);
    const print = await call(`/vouchers/${created.vouchers[0].challanNo}/print`);
    assert.equal(print.status, 200);
    assert.equal(print.body.data.amounts.payable, 2500);
    assert.equal(print.body.data.amounts.inWords, 'Rupees Two Thousand Five Hundred Only');
  });

  test('F11–F13 payment: late fee from the paid-on date, maker cannot verify, checker posts; idempotent; no overpayment', async () => {
    const created = await invoice(4000, { issueDate: day(-20), dueDate: day(-10) });
    const voucher = created.vouchers[0];
    const tooMuch = await pay(voucher, 4500);
    assert.equal(tooMuch.status, 422);
    const idempotencyKey = key();
    const body = { allocations: [{ challanId: voucher.id, amount: 4000 }], method: 'bank_challan', bankReference: `TEST-${suffix}`, paidOn: day(-6) };
    const first = await call('/payments', { method: 'POST', as: 'manager', headers: { 'Idempotency-Key': idempotencyKey }, body });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.status, 'pending_verification');
    assert.equal(first.body.data.lateFee, 400, '4 days late × Rs 100');
    assert.equal(first.body.data.amount, 4400);
    const repeat = await call('/payments', { method: 'POST', as: 'manager', headers: { 'Idempotency-Key': idempotencyKey }, body });
    assert.equal(repeat.body.data.id, first.body.data.id, 'same key → same payment');
    const own = await call(`/payments/${first.body.data.id}/verify`, { method: 'POST', as: 'manager', body: {} });
    assert.equal(own.status, 403);
    assert.equal(own.body.code, 'SOD_VIOLATION');
    const officer = await call(`/payments/${first.body.data.id}/verify`, { method: 'POST', as: 'officer', body: {} });
    assert.equal(officer.status, 403, 'officers record, they do not verify');
    const verified = await call(`/payments/${first.body.data.id}/verify`, { method: 'POST', as: 'manager2', body: {} });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const after = await call(`/invoices/${created.id}`);
    assert.equal(after.body.data.status, 'paid');
    assert.equal(after.body.data.total, 4400, 'late fee line added to the invoice');
    assert.ok(after.body.data.lines.some((line) => line.feeHeadCode === 'LATE_FEE' && line.amount === 400));
    const waive = await pay(after.body.data.vouchers[0], 1, { as: 'officer', waiveLateFee: true });
    assert.equal(waive.status, 403, 'officers cannot waive the late fee');
  });

  test('F9 instalments: split only before payment and only when the parts add up', async () => {
    const created = await invoice(9000);
    const wrong = await call(`/invoices/${created.id}/installments`, { method: 'POST', as: 'officer', body: { version: created.version, installments: [{ amount: 5000, dueDate: day(10) }, { amount: 3000, dueDate: day(40) }] } });
    assert.equal(wrong.status, 422);
    const split = await call(`/invoices/${created.id}/installments`, { method: 'POST', as: 'officer', body: { version: created.version, installments: [{ amount: 6000, dueDate: day(10) }, { amount: 3000, dueDate: day(40) }] } });
    assert.equal(split.status, 200, JSON.stringify(split.body));
    const live = split.body.data.vouchers.filter((row) => row.status !== 'void');
    assert.deepEqual(live.map((row) => [row.sequence, row.installments, row.amount]), [[1, 2, 6000], [2, 2, 3000]]);
    const paid = await pay(live[0], 6000, { as: 'officer' });
    await call(`/payments/${paid.body.data.id}/verify`, { method: 'POST', as: 'manager', body: {} });
    const again = await call(`/invoices/${created.id}/installments`, { method: 'POST', as: 'officer', body: { version: split.body.data.version + 5, installments: [{ amount: 1500, dueDate: day(50) }, { amount: 1500, dueDate: day(60) }] } });
    assert.ok([409, 422].includes(again.status), 'no re-split after a payment');
    const cancel = await call(`/invoices/${created.id}/cancel`, { method: 'POST', as: 'manager', body: { version: split.body.data.version, reason: 'Testing the cancel guard' } });
    assert.equal(cancel.status, 409, 'cannot cancel an invoice with payments');
  });

  test('F15 reconciliation: settlement line with consumer number pays the voucher; the same line again is a duplicate', async () => {
    const created = await invoice(3100);
    const line = { date: day(0), reference: created.vouchers[0].challanNo, amount: 3100, description: `KUICKPAY ${suffix}` };
    const imported = await call('/reconciliation/import', { method: 'POST', as: 'manager', body: { fileName: `test-${suffix}.csv`, channel: 'online_gateway', lines: [line] } });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    assert.equal(imported.body.data.matched, 1);
    assert.equal((await call(`/invoices/${created.id}`)).body.data.status, 'paid');
    const again = await call('/reconciliation/import', { method: 'POST', as: 'manager', body: { fileName: `test-${suffix}-again.csv`, channel: 'online_gateway', lines: [line] } });
    assert.equal(again.body.data.duplicate, 1);
  });

  test('F14 reversal reopens the invoice; F17 refund needs three different people', async () => {
    const created = await invoice(2000);
    const paid = await pay(created.vouchers[0], 2000, { as: 'officer' });
    await call(`/payments/${paid.body.data.id}/verify`, { method: 'POST', as: 'manager', body: {} });
    const reversed = await call(`/payments/${paid.body.data.id}/reverse`, { method: 'POST', as: 'manager2', body: { reason: 'Cheque returned unpaid' } });
    assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
    assert.equal((await call(`/invoices/${created.id}`)).body.data.balance, 2000);

    assert.ok(ids.futureTerm, 'needs a term whose classes have not started (seeded SP27)');
    const second = await invoice(5000, { head: 'tuition', termId: ids.futureTerm });
    const pay2 = await pay(second.vouchers[0], 5000, { as: 'officer' });
    await call(`/payments/${pay2.body.data.id}/verify`, { method: 'POST', as: 'manager', body: {} });
    const quote = await call(`/refunds/quote?invoiceId=${second.id}`);
    assert.equal(quote.body.data.percent, 100, 'before classes start: full tuition');
    assert.equal(quote.body.data.refundable, 5000);
    const tooMuch = await call('/refunds', { method: 'POST', as: 'officer', body: { invoiceId: second.id, amount: 5001, reason: 'More than refundable' } });
    assert.equal(tooMuch.status, 422);
    const requested = await call('/refunds', { method: 'POST', as: 'officer', body: { invoiceId: second.id, amount: 5000, reason: 'Testing the refund chain' } });
    assert.equal(requested.status, 201, JSON.stringify(requested.body));
    const refund = requested.body.data;
    const approved = await call(`/refunds/${refund.id}/approve`, { method: 'POST', as: 'manager', body: { version: refund.version } });
    // the officer requested, so manager may approve; manager approved, so only manager2 may pay
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const samePerson = await call(`/refunds/${refund.id}/pay`, { method: 'POST', as: 'manager', body: { version: approved.body.data.version, paidOn: day(0), reference: 'IBFT-1' } });
    assert.equal(samePerson.status, 403);
    const paidOut = await call(`/refunds/${refund.id}/pay`, { method: 'POST', as: 'manager2', body: { version: approved.body.data.version, paidOn: day(0), reference: 'IBFT-1' } });
    assert.equal(paidOut.status, 200, JSON.stringify(paidOut.body));
    const reverseAfterRefund = await call(`/payments/${pay2.body.data.id}/reverse`, { method: 'POST', as: 'manager2', body: { reason: 'Should be blocked' } });
    assert.equal(reverseAfterRefund.status, 409);
  });

  test('F16 fines: recorder cannot waive; F22 ledger stays balanced', async () => {
    const fine = await call('/fines', { method: 'POST', as: 'manager', body: { studentId: ids.student, type: 'library', amount: 300, reason: `Late book ${suffix}` } });
    assert.equal(fine.status, 201, JSON.stringify(fine.body));
    const own = await call(`/fines/${fine.body.data.id}/waive`, { method: 'POST', as: 'manager', body: { reason: 'Testing SoD on waivers' } });
    assert.equal(own.status, 403);
    const waived = await call(`/fines/${fine.body.data.id}/waive`, { method: 'POST', as: 'manager2', body: { reason: 'First offence' } });
    assert.equal(waived.status, 200, JSON.stringify(waived.body));
    const trial = await call('/reports/trial-balance');
    const debit = trial.body.data.reduce((sum, row) => sum + Number(row.debit), 0);
    const credit = trial.body.data.reduce((sum, row) => sum + Number(row.credit), 0);
    assert.ok(Math.abs(debit - credit) < 0.01, `trial balance out by ${debit - credit}`);
  });
});
