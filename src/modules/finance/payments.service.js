import { plural } from '../../shared/lib/plural.js';
import { randomUUID } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { amountInWords } from './billing.service.js';
import {
  PAYER_COLUMNS, PAYER_JOIN, assertSod, autoJournal, exec, fail, isoDay, lateFeeFor, nextNumber, notFound, one, policies, round2, rows,
} from './shared.js';

/** Payments — docs/13 §10.0 F11–F13, F15, F16, F19 (A-604 payments, A-605 reconciliation, defaulter holds, receipts). */

const PAYMENT_SELECT = `SELECT p.id, p.receipt_no, p.payer_type, p.payer_id, p.amount, p.late_fee, p.method, p.bank_reference, p.paid_on, p.status, p.notes,
    p.created_by, p.verified_by, p.verified_at, p.reversed_at, p.reversal_reason, p.created_at, ru.full_name AS recorded_by_name, ru.username AS recorded_by_username, vu.full_name AS verified_by_name,
    ${PAYER_COLUMNS}, ba.bank_name
  FROM payments p JOIN invoices i ON i.id = (SELECT invoice_id FROM payment_allocations WHERE payment_id = p.id ORDER BY id LIMIT 1) ${PAYER_JOIN}
  LEFT JOIN users ru ON ru.id = p.created_by LEFT JOIN users vu ON vu.id = p.verified_by LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id`;

export async function listPayments(filters = {}) {
  const where = ['1=1'];
  if (filters.status) where.push('p.status = :status');
  if (filters.method) where.push('p.method = :method');
  if (filters.from) where.push('p.paid_on >= :from');
  if (filters.to) where.push('p.paid_on <= :to');
  if (filters.search) where.push('(p.receipt_no LIKE :like OR p.bank_reference LIKE :like OR s.registration_no LIKE :like OR s.full_name LIKE :like OR a.application_no LIKE :like)');
  return rows(`${PAYMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.paid_on DESC, p.id DESC LIMIT 1000`, { ...filters, like: `%${filters.search ?? ''}%` });
}

export async function getPayment(id) {
  const payment = await one(`${PAYMENT_SELECT} WHERE p.id = :id`, { id });
  if (!payment) throw notFound('Payment');
  payment.allocations = await rows(`SELECT pa.amount, pa.invoice_id, i.invoice_no, c.challan_no, c.sequence, c.installments, t.code AS term_code
    FROM payment_allocations pa JOIN invoices i ON i.id = pa.invoice_id LEFT JOIN challans c ON c.id = pa.challan_id LEFT JOIN terms t ON t.id = i.term_id WHERE pa.payment_id = :id`, { id });
  payment.journals = await rows("SELECT id, entry_no, source_type, status FROM journal_entries WHERE source_type IN ('payment','payment_reversal') AND source_id = :id", { id });
  return payment;
}

/** Validates allocations against open vouchers of one payer; returns them with the late fee (F11, F12). */
async function checkAllocations(data, transaction) {
  const settings = await policies(transaction);
  const checked = [];
  let payer = null;
  for (const item of data.allocations) {
    const voucher = await one(`SELECT c.id, c.invoice_id, c.challan_no, c.amount, c.paid, c.due_date, c.status, i.payer_type, i.payer_id, i.status AS invoice_status
      FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE c.id = :id FOR UPDATE`, { id: item.challanId }, transaction);
    if (!voucher || !['unpaid', 'partially_paid'].includes(voucher.status) || !['issued', 'partially_paid'].includes(voucher.invoiceStatus)) throw fail(409, 'INVALID_STATE', `Voucher ${voucher?.challanNo ?? item.challanId} is not open for payment.`);
    if (payer && (payer.type !== voucher.payerType || Number(payer.id) !== Number(voucher.payerId))) throw fail(422, 'VALIDATION_FAILED', 'One payment can only settle vouchers of the same student or applicant.');
    payer = { type: voucher.payerType, id: voucher.payerId };
    const open = round2(voucher.amount - voucher.paid);
    if (item.amount > open + 0.005) throw fail(422, 'VALIDATION_FAILED', `PKR ${item.amount} is more than the PKR ${open} open on voucher ${voucher.challanNo}.`, [{ path: 'allocations', message: 'Amount exceeds the voucher balance' }]);
    const lateFee = voucher.payerType === 'student' && !data.waiveLateFee ? lateFeeFor(voucher.dueDate, data.paidOn, settings.lateFee) : 0;
    checked.push({ ...item, invoiceId: voucher.invoiceId, voucher, lateFee });
  }
  return { payer, allocations: checked, lateFee: round2(checked.reduce((sum, item) => sum + item.lateFee, 0)) };
}

/** F12: record a payment against vouchers; it waits for a second person to verify. */
export async function recordPayment(data, idempotencyKey, actor) {
  if (!idempotencyKey || idempotencyKey.length > 100) throw fail(422, 'VALIDATION_FAILED', 'A valid Idempotency-Key header is required.');
  const existing = await one('SELECT id FROM payments WHERE idempotency_key = :key', { key: idempotencyKey });
  if (existing) return getPayment(existing.id);
  if (data.waiveLateFee && !actor.canWaive) throw fail(403, 'FORBIDDEN', 'Only a user who may waive fines can waive the late fee.');
  if (data.paidOn > isoDay()) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'paidOn', message: 'The payment date cannot be in the future' }]);
  const id = await sequelize.transaction(async (transaction) => {
    const { payer, allocations, lateFee } = await checkAllocations(data, transaction);
    const allocated = round2(allocations.reduce((sum, item) => sum + item.amount, 0));
    const amount = round2(allocated + lateFee);
    if (data.amount !== undefined && Math.abs(data.amount - amount) > 0.005) throw fail(422, 'VALIDATION_FAILED', `The amount received must be PKR ${amount} (vouchers PKR ${allocated}${lateFee ? ` + late fee PKR ${lateFee}` : ''}).`, [{ path: 'amount', message: `Expected PKR ${amount}` }]);
    const receiptNo = await nextNumber('RCP', data.paidOn, transaction);
    const paymentId = await insertRow('payments', { receiptNo, payerType: payer.type, payerId: payer.id, amount, lateFee, method: data.method, bankReference: data.bankReference ?? null,
      bankAccountId: data.bankAccountId ?? null, paidOn: data.paidOn, status: 'pending_verification', notes: data.notes ?? null, idempotencyKey, createdBy: actor.userId }, transaction);
    for (const item of allocations) await insertRow('payment_allocations', { paymentId, invoiceId: item.invoiceId, challanId: item.challanId, amount: item.amount }, transaction);
    if (payer.type === 'applicant') await exec("UPDATE admission_applications SET fee_status = 'pending' WHERE id = :id AND fee_status = 'unpaid'", { id: payer.id }, transaction);
    return paymentId;
  });
  await audit({ userId: actor.userId, action: 'record', entityType: 'payment', entityId: id, after: data, context: actor.context });
  return getPayment(id);
}

/**
 * Applies a verified payment: vouchers and invoices, late-fee line, Dr Bank / Cr Receivable (+ Cr Late fee) journal,
 * Admissions sync (F19) and FINANCE hold release (F16). Runs inside the caller's transaction.
 */
async function applyVerified(paymentId, actor, transaction, { syncAdmissions = true } = {}) {
  const payment = await one('SELECT id, receipt_no, payer_type, payer_id, amount, late_fee, method, bank_account_id, bank_reference, paid_on FROM payments WHERE id = :paymentId', { paymentId }, transaction);
  const allocations = await rows('SELECT invoice_id, challan_id, amount FROM payment_allocations WHERE payment_id = :paymentId ORDER BY id', { paymentId }, transaction);
  if (payment.lateFee > 0) {
    const first = allocations[0];
    const head = await one("SELECT id FROM fee_heads WHERE code = 'LATE_FEE'", {}, transaction);
    await insertRow('invoice_lines', { invoiceId: first.invoiceId, feeHeadId: head.id, description: `Late payment fine (receipt ${payment.receiptNo})`, amount: payment.lateFee, sourceType: 'payment', sourceId: paymentId }, transaction);
    await exec('UPDATE invoices SET total = total + :fee, paid = paid + :fee, version = version + 1 WHERE id = :id', { fee: payment.lateFee, id: first.invoiceId }, transaction);
    if (first.challanId) await exec('UPDATE challans SET amount = amount + :fee, paid = paid + :fee WHERE id = :id', { fee: payment.lateFee, id: first.challanId }, transaction);
  }
  for (const item of allocations) {
    if (item.challanId) await exec("UPDATE challans SET paid = paid + :amount, status = IF(paid + 0.004 >= amount, 'paid', 'partially_paid') WHERE id = :id", { amount: item.amount, id: item.challanId }, transaction);
    await exec(`UPDATE invoices SET paid = paid + :amount, balance = GREATEST(0, balance - :amount), status = IF(GREATEST(0, balance) <= 0.004, 'paid', 'partially_paid'), version = version + 1 WHERE id = :id`,
      { amount: item.amount, id: item.invoiceId }, transaction);
  }
  const bankGl = payment.bankAccountId ? (await one('SELECT gl_account_id FROM bank_accounts WHERE id = :id', { id: payment.bankAccountId }, transaction))?.glAccountId : null;
  const allocated = round2(allocations.reduce((sum, item) => sum + item.amount, 0));
  await autoJournal({ sourceType: 'payment', sourceId: paymentId, date: payment.paidOn, narration: `Receipt ${payment.receiptNo} (${payment.method.replace(/_/g, ' ')}${payment.bankReference ? `, ref ${payment.bankReference}` : ''})`,
    lines: [bankGl ? { accountId: bankGl, debit: payment.amount } : { code: payment.method === 'cash' ? '1110' : '1120', debit: payment.amount },
      { code: '1130', credit: allocated, memo: payment.receiptNo }, { code: '4150', credit: payment.lateFee, memo: 'Late fee' }], userId: actor.userId }, transaction);
  if (payment.payerType === 'applicant' && syncAdmissions) {
    const { settleChallanFromFinance } = await import('../admissions/fees.service.js');
    for (const item of allocations) {
      const invoice = await one('SELECT balance FROM invoices WHERE id = :id', { id: item.invoiceId }, transaction);
      if (invoice.balance <= 0.004) await settleChallanFromFinance(item.invoiceId, { paidOn: isoDay(payment.paidOn), paidVia: payment.method === 'cash' ? 'counter' : 'bank (Finance)', reference: payment.bankReference || payment.receiptNo }, actor, transaction);
    }
  }
  if (payment.payerType === 'student') await releaseHoldsIfClear(payment.payerId, actor, transaction);
}

/** F13: verify or reject by a different user than the recorder. */
export async function verifyPayment(id, decision, actor, note) {
  await sequelize.transaction(async (transaction) => {
    const payment = await one('SELECT id, amount, status, created_by, payer_type, payer_id FROM payments WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!payment) throw notFound('Payment');
    if (payment.status !== 'pending_verification') throw fail(409, 'INVALID_STATE', 'Only a payment waiting for verification can be verified or rejected.');
    assertSod(payment.createdBy, actor, 'You recorded this payment, so someone else must verify it.');
    await exec(`UPDATE payments SET status = :status, verified_by = :userId, verified_at = NOW(3), notes = COALESCE(:note, notes) WHERE id = :id AND status = 'pending_verification'`,
      { id, status: decision, userId: actor.userId, note: note ?? null }, transaction);
    if (payment.payerType === 'student') await notifyStudent(payment.payerId, { category: 'fees', title: decision === 'verified' ? 'Payment received' : 'Payment not accepted', body: `PKR ${Number(payment.amount).toLocaleString('en-PK')}${decision !== 'verified' && note ? `. ${note}` : ''}`, link: '/student/fees' }, transaction);
    if (decision === 'verified') await applyVerified(id, actor, transaction);
    else if (payment.payerType === 'applicant') await exec("UPDATE admission_applications SET fee_status = 'unpaid' WHERE id = :id AND fee_status = 'pending'", { id: payment.payerId }, transaction);
  });
  await audit({ userId: actor.userId, action: decision === 'verified' ? 'verify' : 'reject', entityType: 'payment', entityId: id, after: { note }, context: actor.context });
  return getPayment(id);
}

/**
 * F19: a payment already settled at source (Admissions counter / bank mark-paid) — recorded and verified at once,
 * inside the Admissions transaction. Finance reconciles it later against the bank file.
 */
export async function recordSettledPayment({ invoiceId, paidOn, paidVia, reference }, actor, transaction) {
  const invoice = await one('SELECT id, payer_type, payer_id, balance FROM invoices WHERE id = :invoiceId FOR UPDATE', { invoiceId }, transaction);
  if (!invoice || invoice.balance <= 0) return null;
  const vouchers = await rows("SELECT id, amount, paid FROM challans WHERE invoice_id = :invoiceId AND status IN ('unpaid','partially_paid') ORDER BY sequence, id", { invoiceId }, transaction);
  const day = isoDay(paidOn ?? undefined);
  const receiptNo = await nextNumber('RCP', day, transaction);
  const method = paidVia === 'counter' ? 'cash' : 'bank_challan';
  const paymentId = await insertRow('payments', { receiptNo, payerType: invoice.payerType, payerId: invoice.payerId, amount: invoice.balance, lateFee: 0, method, bankReference: reference ?? null, paidOn: day,
    status: 'verified', notes: `Recorded by the Admissions office (${paidVia})`, idempotencyKey: `admissions-${invoiceId}-${randomUUID()}`, createdBy: actor.userId, verifiedBy: actor.userId, verifiedAt: new Date() }, transaction);
  let left = invoice.balance;
  for (const voucher of vouchers) {
    const amount = round2(Math.min(left, voucher.amount - voucher.paid));
    if (amount <= 0) continue;
    await insertRow('payment_allocations', { paymentId, invoiceId, challanId: voucher.id, amount }, transaction);
    left = round2(left - amount);
  }
  await applyVerified(paymentId, actor, transaction, { syncAdmissions: false });
  return { id: paymentId, receiptNo };
}

/** F13: reverse a verified payment (bounced cheque, wrong posting). */
export async function reversePayment(id, reason, actor) {
  await sequelize.transaction(async (transaction) => {
    const payment = await one('SELECT id, receipt_no, status, payer_type, payer_id, amount, late_fee, created_by FROM payments WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!payment) throw notFound('Payment');
    if (payment.status !== 'verified') throw fail(409, 'INVALID_STATE', 'Only a verified payment can be reversed.');
    if (await one("SELECT id FROM refunds WHERE payer_type = :type AND payer_id = :payer AND status IN ('requested','approved','paid') AND invoice_id IN (SELECT invoice_id FROM payment_allocations WHERE payment_id = :id)", { id, type: payment.payerType, payer: payment.payerId }, transaction)) throw fail(409, 'INVALID_STATE', 'A refund exists on this invoice; settle the refund first.');
    const allocations = await rows('SELECT invoice_id, challan_id, amount FROM payment_allocations WHERE payment_id = :id ORDER BY id', { id }, transaction);
    for (const [index, item] of allocations.entries()) {
      const extra = index === 0 ? payment.lateFee : 0;
      if (item.challanId) await exec("UPDATE challans SET paid = GREATEST(0, paid - :amount), status = IF(GREATEST(0, paid) <= 0.004, 'unpaid', 'partially_paid') WHERE id = :id", { amount: item.amount + extra, id: item.challanId }, transaction);
      await exec(`UPDATE invoices SET paid = GREATEST(0, paid - :amount), balance = balance + :amount, status = IF(paid <= 0.004, 'issued', 'partially_paid'), version = version + 1 WHERE id = :id`,
        { amount: item.amount + extra, id: item.invoiceId }, transaction);
    }
    await exec("UPDATE payments SET status = 'reversed', reversed_by = :userId, reversed_at = NOW(3), reversal_reason = :reason WHERE id = :id", { id, userId: actor.userId, reason }, transaction);
    const original = await one("SELECT id FROM journal_entries WHERE source_type = 'payment' AND source_id = :id", { id }, transaction);
    if (original) {
      const lines = await rows('SELECT account_id, debit, credit FROM journal_lines WHERE journal_entry_id = :journalId', { journalId: original.id }, transaction);
      // The late fee stays charged: its reversal goes to the receivable instead of revenue.
      const lateFeeAccount = (await one("SELECT id FROM chart_of_accounts WHERE code = '4150'", {}, transaction)).id;
      const receivable = (await one("SELECT id FROM chart_of_accounts WHERE code = '1130'", {}, transaction)).id;
      await autoJournal({ sourceType: 'payment_reversal', sourceId: id, date: isoDay(), narration: `Reversal of receipt ${payment.receiptNo}: ${reason}`,
        lines: lines.map((line) => ({ accountId: Number(line.accountId) === Number(lateFeeAccount) ? receivable : line.accountId, debit: line.credit, credit: line.debit })), userId: actor.userId }, transaction);
    }
  });
  await audit({ userId: actor.userId, action: 'reverse', entityType: 'payment', entityId: id, after: { reason }, context: actor.context });
  return getPayment(id);
}

/** Receipt template data (A5 / thermal). */
export async function receiptData(id, scope = {}) {
  const payment = await getPayment(id);
  if (scope.studentUserId) {
    const owner = await one("SELECT user_id FROM students WHERE id = :id", { id: payment.payerId }, undefined, []);
    if (payment.payerType !== 'student' || Number(owner?.userId) !== Number(scope.studentUserId)) throw notFound('Payment');
  }
  if (!['verified', 'reversed'].includes(payment.status) && scope.studentUserId) throw notFound('Payment');
  const institution = await one('SELECT name, short_name, address, city, phone, email, website FROM institution_profile ORDER BY id LIMIT 1', {}, undefined, []);
  return { payment, institution, inWords: amountInWords(payment.amount) };
}

// ── Reconciliation (F15) ─────────────────────────────────────────────────────
export async function importStatement(data, actor) {
  const summary = { matched: 0, suggested: 0, unmatched: 0, duplicate: 0 };
  const importId = await sequelize.transaction(async (transaction) => {
    const id = await insertRow('bank_statement_imports', { bankAccountId: data.bankAccountId ?? null, fileName: data.fileName, importedBy: actor.userId, lineCount: data.lines.length, status: 'imported' }, transaction);
    const seen = new Set();
    for (const line of data.lines) {
      const reference = line.reference?.trim() || null;
      let status = 'unmatched'; let paymentId = null;
      if (reference && seen.has(reference)) status = 'duplicate';
      else if (reference && await one("SELECT id FROM bank_statement_lines WHERE bank_reference = :reference AND match_status = 'matched'", { reference }, transaction)) status = 'duplicate';
      else if (reference) {
        const pending = await one("SELECT id, created_by FROM payments WHERE bank_reference = :reference AND ABS(amount - :amount) < 0.005 AND status = 'pending_verification' ORDER BY id LIMIT 1", { reference, amount: line.amount }, transaction);
        const verified = pending ? null : await one("SELECT p.id FROM payments p WHERE p.bank_reference = :reference AND ABS(p.amount - :amount) < 0.005 AND p.status = 'verified' AND NOT EXISTS (SELECT 1 FROM bank_statement_lines l WHERE l.payment_id = p.id) LIMIT 1", { reference, amount: line.amount }, transaction);
        const voucher = pending || verified ? null : await one(`SELECT c.id, c.amount, c.paid, c.due_date, i.payer_type FROM challans c JOIN invoices i ON i.id = c.invoice_id
          WHERE c.challan_no = :reference AND c.status IN ('unpaid','partially_paid') AND i.status IN ('issued','partially_paid')`, { reference }, transaction);
        if (pending) {
          if (Number(pending.createdBy) === Number(actor.userId)) { status = 'suggested'; paymentId = pending.id; }
          else {
            await exec("UPDATE payments SET status = 'verified', verified_by = :userId, verified_at = NOW(3), notes = CONCAT(COALESCE(notes, ''), ' Verified by bank statement.') WHERE id = :id", { id: pending.id, userId: actor.userId }, transaction);
            await applyVerified(pending.id, actor, transaction);
            status = 'matched'; paymentId = pending.id;
          }
        } else if (verified) { status = 'matched'; paymentId = verified.id; }
        else if (voucher) {
          const settings = await policies(transaction);
          const open = round2(voucher.amount - voucher.paid);
          const lateFee = voucher.payerType === 'student' ? lateFeeFor(voucher.dueDate, line.date, settings.lateFee) : 0;
          const lateFeeApplies = Math.abs(line.amount - (open + lateFee)) < 0.005 && lateFee > 0;
          if (Math.abs(line.amount - open) < 0.005 || lateFeeApplies) {
            paymentId = await createBankPayment({ voucherId: voucher.id, open, lateFee: lateFeeApplies ? lateFee : 0, date: line.date, reference, method: data.channel ?? 'bank_challan', bankAccountId: data.bankAccountId }, actor, transaction);
            status = 'matched';
          } else status = 'suggested';
        }
      }
      if (reference) seen.add(reference);
      summary[status] += 1;
      await insertRow('bank_statement_lines', { importId: id, transactionDate: line.date, bankReference: status === 'duplicate' ? null : reference, description: line.description ?? null, amount: line.amount, paymentId, matchStatus: status }, transaction);
    }
    return id;
  });
  await audit({ userId: actor.userId, action: 'import', entityType: 'bank_statement', entityId: importId, after: { fileName: data.fileName, ...summary }, context: actor.context });
  return { importId, lineCount: data.lines.length, ...summary };
}

/** A bank-confirmed voucher payment (statement line): recorded and verified by the importer — the bank is the evidence. */
async function createBankPayment({ voucherId, open, lateFee, date, reference, method, bankAccountId }, actor, transaction) {
  const voucher = await one('SELECT c.id, c.invoice_id, i.payer_type, i.payer_id FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE c.id = :voucherId', { voucherId }, transaction);
  const receiptNo = await nextNumber('RCP', date, transaction);
  const paymentId = await insertRow('payments', { receiptNo, payerType: voucher.payerType, payerId: voucher.payerId, amount: round2(open + lateFee), lateFee, method, bankReference: reference, bankAccountId: bankAccountId ?? null,
    paidOn: isoDay(date), status: 'verified', notes: 'Created from the bank settlement file', idempotencyKey: `statement-${voucherId}-${randomUUID()}`, createdBy: actor.userId, verifiedBy: actor.userId, verifiedAt: new Date() }, transaction);
  await insertRow('payment_allocations', { paymentId, invoiceId: voucher.invoiceId, challanId: voucherId, amount: open }, transaction);
  await applyVerified(paymentId, actor, transaction);
  return paymentId;
}

export const listStatementLines = (filters = {}) => rows(`SELECT l.id, l.import_id, l.transaction_date, l.bank_reference, l.description, l.amount, l.payment_id, l.match_status, p.receipt_no, p.status AS payment_status,
    si.file_name, si.imported_at, u.full_name AS imported_by_name
  FROM bank_statement_lines l JOIN bank_statement_imports si ON si.id = l.import_id LEFT JOIN payments p ON p.id = l.payment_id LEFT JOIN users u ON u.id = si.imported_by
  WHERE (:status IS NULL OR l.match_status = :status) ORDER BY l.id DESC LIMIT 1000`, { status: filters.status ?? null });

export async function matchStatementLine(id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const line = await one('SELECT id, amount, bank_reference, transaction_date, match_status FROM bank_statement_lines WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!line) throw notFound('Statement line');
    if (line.matchStatus === 'matched') throw fail(409, 'INVALID_STATE', 'This line is already matched.');
    let paymentId;
    if (data.paymentId) {
      const payment = await one('SELECT id, amount, status, created_by FROM payments WHERE id = :paymentId FOR UPDATE', { paymentId: data.paymentId }, transaction);
      if (!payment || Math.abs(payment.amount - line.amount) > 0.005) throw fail(422, 'VALIDATION_FAILED', 'The payment amount must equal the statement amount.');
      if (await one('SELECT id FROM bank_statement_lines WHERE payment_id = :paymentId', { paymentId: payment.id }, transaction)) throw fail(409, 'INVALID_STATE', 'That payment is already matched to another statement line.');
      if (payment.status === 'pending_verification') {
        assertSod(payment.createdBy, actor, 'You recorded this payment, so someone else must match it.');
        await exec("UPDATE payments SET status = 'verified', verified_by = :userId, verified_at = NOW(3) WHERE id = :id", { id: payment.id, userId: actor.userId }, transaction);
        await applyVerified(payment.id, actor, transaction);
      } else if (payment.status !== 'verified') throw fail(409, 'INVALID_STATE', 'Only a pending or verified payment can be matched.');
      paymentId = payment.id;
    } else {
      const voucher = await one(`SELECT c.id, c.amount, c.paid FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE c.id = :voucherId AND c.status IN ('unpaid','partially_paid')`, { voucherId: data.voucherId }, transaction);
      if (!voucher) throw fail(409, 'INVALID_STATE', 'That voucher is not open.');
      const open = round2(voucher.amount - voucher.paid);
      if (line.amount < open - 0.005) throw fail(422, 'VALIDATION_FAILED', `The statement amount PKR ${line.amount} is less than the PKR ${open} open on the voucher.`);
      paymentId = await createBankPayment({ voucherId: voucher.id, open, lateFee: round2(line.amount - open), date: line.transactionDate, reference: line.bankReference ?? `STMT-${id}`, method: 'bank_challan' }, actor, transaction);
    }
    await exec("UPDATE bank_statement_lines SET payment_id = :paymentId, match_status = 'matched' WHERE id = :id", { id, paymentId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'match', entityType: 'bank_statement_line', entityId: id, after: data, context: actor.context });
  return { id, matchStatus: 'matched' };
}

// ── Defaulters and holds (F16) ──────────────────────────────────────────────
export async function listDefaulters() {
  const { holdGraceDays } = await policies();
  return rows(`SELECT s.id AS student_id, s.registration_no, s.full_name, p.code AS program_code, b.code AS batch_code, COUNT(i.id) AS invoices, SUM(i.balance) AS overdue,
      MIN(i.due_date) AS oldest_due, DATEDIFF(CURRENT_DATE, MIN(i.due_date)) AS days_overdue,
      (SELECT COUNT(*) FROM student_holds h WHERE h.student_id = s.id AND h.hold_type = 'FINANCE' AND h.released_at IS NULL) AS has_hold
    FROM invoices i JOIN students s ON s.id = i.payer_id JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id
    WHERE i.payer_type = 'student' AND i.status IN ('issued','partially_paid') AND i.balance > 0 AND DATE_ADD(i.due_date, INTERVAL :grace DAY) < CURRENT_DATE
    GROUP BY s.id ORDER BY days_overdue DESC`, { grace: Number(holdGraceDays) }, undefined, ['overdue']);
}

export async function placeFinanceHolds(studentIds, actor) {
  const defaulters = new Map((await listDefaulters()).map((row) => [Number(row.studentId), row]));
  const placed = [];
  for (const studentId of studentIds) {
    const row = defaulters.get(Number(studentId));
    if (!row) throw fail(422, 'VALIDATION_FAILED', 'Holds can only be placed on students with overdue fees.', [{ path: 'studentIds', message: `Student ${studentId} has nothing overdue` }]);
    if (Number(row.hasHold)) continue;
    const id = await insertRow('student_holds', { studentId, holdType: 'FINANCE', blocks: ['registration', 'exams', 'results', 'transcript'], reason: `Overdue fee PKR ${row.overdue} since ${isoDay(row.oldestDue)} (${plural(row.invoices, 'invoice')}).`, placedBy: actor.userId });
    placed.push(id);
    await audit({ userId: actor.userId, action: 'place_hold', entityType: 'student', entityId: studentId, after: { holdId: id, overdue: row.overdue }, context: actor.context });
  }
  return { placed: placed.length };
}

/** Released automatically once nothing is overdue beyond the grace days. */
export async function releaseHoldsIfClear(studentId, actor, transaction) {
  const { holdGraceDays } = await policies(transaction);
  const overdue = await one(`SELECT COUNT(*) AS n FROM invoices WHERE payer_type = 'student' AND payer_id = :studentId AND status IN ('issued','partially_paid') AND balance > 0
    AND DATE_ADD(due_date, INTERVAL :grace DAY) < CURRENT_DATE`, { studentId, grace: Number(holdGraceDays) }, transaction, ['n']);
  if (overdue.n > 0) return 0;
  return exec("UPDATE student_holds SET released_by = :userId, released_at = NOW(3) WHERE student_id = :studentId AND hold_type = 'FINANCE' AND released_at IS NULL", { studentId, userId: actor.userId ?? null }, transaction);
}
