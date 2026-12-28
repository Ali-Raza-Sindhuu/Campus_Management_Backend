import { randomUUID } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { resolveStructure } from './setup.service.js';
import {
  INVOICE_STATUS, PAYER_COLUMNS, PAYER_JOIN, VOUCHER_STATUS, addDays, autoJournal, exec, fail, isoDay, lateFeeFor, nextConsumerNo,
  nextNumber, notFound, one, policies, round2, rows,
} from './shared.js';

/** Billing — docs/13 §10.0 F5–F10, F14, F19, F20, F23 (A-603 vouchers & invoices, term billing, print data, student statement). */

const headIds = async (transaction) => Object.fromEntries((await rows('SELECT id, code, gl_account_id FROM fee_heads', {}, transaction)).map((head) => [head.code, head]));

/** Statement wording, matching the receipts list in the portals. */
const PAYMENT_METHODS = { bank_challan: 'bank challan', online_gateway: '1Bill / Kuickpay', cash: 'cash', cheque: 'cheque', bank_transfer: 'bank transfer' };

/**
 * Issues an invoice inside `transaction`: lines, one voucher (F8) and the receivable journal (F14).
 * `lines` = [{ feeHeadId, description, amount (negative = concession), sourceType, sourceId }].
 */

export async function issueInvoice(data, actor, transaction) {
  const total = round2(data.lines.reduce((sum, line) => sum + Number(line.amount), 0));
  if (total <= 0) throw fail(422, 'VALIDATION_FAILED', 'An invoice total must be more than zero.');
  const issueDate = isoDay(data.issueDate ?? undefined);
  if (data.dueDate < issueDate) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'dueDate', message: 'The due date cannot be before the issue date' }]);
  const invoiceNo = await nextNumber('INV', issueDate, transaction);
  const invoiceId = await insertRow('invoices', {
    publicId: randomUUID(), invoiceNo, payerType: data.payerType, payerId: data.payerId, termId: data.termId ?? null, sourceType: data.sourceType ?? 'adhoc',
    feeStructureId: data.feeStructureId ?? null, issueDate, dueDate: data.dueDate, total, paid: 0, balance: total, status: 'issued', notes: data.notes ?? null, createdBy: actor.userId,
  }, transaction);
  for (const line of data.lines) await insertRow('invoice_lines', { invoiceId, feeHeadId: line.feeHeadId, description: line.description.slice(0, 240), amount: round2(line.amount), sourceType: line.sourceType ?? null, sourceId: line.sourceId ?? null }, transaction);
  const voucher = await createVoucher({ invoiceId, amount: total, issueDate, dueDate: data.dueDate, sequence: 1, installments: 1 }, transaction);
  await postInvoiceJournal(invoiceId, invoiceNo, issueDate, actor, transaction);
  return { id: invoiceId, invoiceNo, total, voucher };
}

async function createVoucher({ invoiceId, amount, issueDate, dueDate, sequence, installments }, transaction) {
  const { validityDays } = await policies(transaction);
  const bank = await one("SELECT id FROM bank_accounts WHERE status = 'active' AND is_collection = 1 ORDER BY sort_order, id LIMIT 1", {}, transaction);
  const challanNo = await nextConsumerNo(issueDate, transaction);
  const id = await insertRow('challans', { invoiceId, challanNo, sequence, installments, amount: round2(amount), paid: 0, issueDate, dueDate, validUntil: addDays(dueDate, Number(validityDays)), bankAccountId: bank?.id ?? null, status: 'unpaid' }, transaction);
  return { id, challanNo, amount: round2(amount), dueDate, sequence, installments };
}

/** F14: Dr Student receivable (net) + Dr concessions / Cr each head's account. */
async function postInvoiceJournal(invoiceId, invoiceNo, date, actor, transaction) {
  const lines = await rows(`SELECT l.amount, h.code, h.gl_account_id, COALESCE(a.code, '4140') AS account_code
    FROM invoice_lines l JOIN fee_heads h ON h.id = l.fee_head_id LEFT JOIN chart_of_accounts a ON a.id = h.gl_account_id WHERE l.invoice_id = :invoiceId`, { invoiceId }, transaction);
  const total = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const byAccount = new Map();
  for (const line of lines) byAccount.set(line.accountCode, round2((byAccount.get(line.accountCode) ?? 0) + line.amount));
  const journalLines = [{ code: '1130', debit: total, memo: invoiceNo }];
  for (const [code, amount] of byAccount) journalLines.push(amount >= 0 ? { code, credit: amount, memo: invoiceNo } : { code, debit: -amount, memo: `${invoiceNo} concession` });
  return autoJournal({ sourceType: 'invoice', sourceId: invoiceId, date, narration: `Invoice ${invoiceNo} issued`, lines: journalLines, userId: actor.userId }, transaction);
}

// ── Term billing (F4–F7) ─────────────────────────────────────────────────────
async function termContext(termId, transaction) {
  const term = await one(`SELECT t.id, t.code, t.name, t.starts_on, t.classes_start_on, y.code AS year_label FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE t.id = :termId`, { termId }, transaction);
  if (!term) throw notFound('Term');
  return term;
}

/** One student's bill for a term — the same calculation for preview and generate. */
async function billFor(student, term, settings, heads, transaction) {
  const existing = await one("SELECT id, invoice_no FROM invoices WHERE payer_type = 'student' AND payer_id = :id AND term_id = :termId AND source_type = 'term_billing' AND status <> 'cancelled'", { id: student.id, termId: term.id }, transaction);
  if (existing) return { skip: `Already billed (${existing.invoiceNo})`, existingInvoiceId: existing.id };
  const structure = await resolveStructure({ programId: student.programId, batchId: student.batchId, yearLabel: term.yearLabel }, transaction);
  if (!structure) return { skip: `No approved ${term.yearLabel} fee structure for ${student.programCode}` };
  const lines = [];
  let credits = null;
  if (structure.basis === 'per_credit_hour') {
    credits = Number((await one(`SELECT COALESCE(SUM(c.credit_hours_theory + c.credit_hours_lab), 0) AS credits FROM student_enrollments e
      JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
      WHERE e.student_id = :id AND e.term_id = :termId AND e.status = 'registered'`, { id: student.id, termId: term.id }, transaction, ['credits'])).credits);
    if (!credits) return { skip: 'Per-credit structure, but no registered credit hours this term' };
  }
  for (const line of structure.lines) {
    if (line.isOneTime) {
      const billed = await one(`SELECT l.id FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.fee_head_id = :head AND i.status <> 'cancelled'
        AND ((i.payer_type = 'student' AND i.payer_id = :studentId) OR (i.payer_type = 'applicant' AND i.payer_id = :applicationId)) LIMIT 1`,
      { head: line.feeHeadId, studentId: student.id, applicationId: student.applicationId }, transaction);
      if (billed) continue;
    }
    const perCredit = structure.basis === 'per_credit_hour' && line.code === 'TUITION';
    lines.push({ feeHeadId: line.feeHeadId, code: line.code, refundable: line.isRefundable, description: perCredit ? `${line.name} — ${credits} cr × PKR ${line.amount}` : line.name, amount: perCredit ? round2(line.amount * credits) : line.amount, sourceType: 'fee_structure', sourceId: structure.id });
  }
  // F6 concessions from active awards covering this term.
  const tuition = lines.filter((line) => line.code === 'TUITION').reduce((sum, line) => sum + line.amount, 0);
  const awards = await rows(`SELECT w.id, w.value, w.value_type, s.code, s.name FROM scholarship_awards w JOIN scholarship_schemes s ON s.id = w.scheme_id
    JOIN terms tf ON tf.id = w.term_from_id JOIN terms tt ON tt.id = w.term_to_id
    WHERE w.student_id = :id AND w.status = 'active' AND :starts BETWEEN tf.starts_on AND tt.starts_on`, { id: student.id, starts: term.startsOn }, transaction);
  let concessionLeft = tuition;
  for (const award of awards) {
    const amount = round2(Math.min(concessionLeft, award.valueType === 'percent' ? tuition * award.value / 100 : award.value));
    if (amount <= 0) continue;
    concessionLeft = round2(concessionLeft - amount);
    lines.push({ feeHeadId: heads.CONCESSION.id, code: 'CONCESSION', description: `${award.name}${award.valueType === 'percent' ? ` (${award.value}% of tuition)` : ''}`, amount: -amount, sourceType: 'scholarship_award', sourceId: award.id });
  }
  // F7 advance tax u/s 236I.
  if (settings.tax236i.enabled && !student.guardianAtl) {
    const taxable = round2(lines.filter((line) => !line.refundable).reduce((sum, line) => sum + line.amount, 0));
    if (taxable * 2 > Number(settings.tax236i.threshold)) lines.push({ feeHeadId: heads.TAX_236I.id, code: 'TAX_236I', description: `Advance tax u/s 236I (${settings.tax236i.rate}%) — guardian not on ATL`, amount: round2(taxable * settings.tax236i.rate / 100), sourceType: 'tax_236i', sourceId: null });
  }
  if (!lines.length) return { skip: 'Nothing to bill' };
  return { structure: { id: structure.id, name: structure.name, basis: structure.basis }, credits, lines, total: round2(lines.reduce((sum, line) => sum + line.amount, 0)) };
}

async function studentsFor({ batchIds, studentIds }, transaction) {
  return rows(`SELECT s.id, s.registration_no, s.full_name, s.program_id, s.batch_id, s.application_id, p.code AS program_code, b.code AS batch_code,
      COALESCE(f.guardian_atl, 0) AS guardian_atl
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN student_finance_profiles f ON f.student_id = s.id
    WHERE s.status = 'active' AND ${studentIds?.length ? 's.id IN (:studentIds)' : 's.batch_id IN (:batchIds)'} ORDER BY b.code, s.registration_no`,
  { batchIds: batchIds?.length ? batchIds : [0], studentIds }, transaction, []);
}

export async function previewTermBilling(data) {
  const [term, settings, heads] = await Promise.all([termContext(data.termId), policies(), headIds()]);
  const students = await studentsFor(data);
  const result = [];
  for (const student of students) {
    const bill = await billFor({ ...student, guardianAtl: Number(student.guardianAtl) === 1 }, term, settings, heads);
    result.push({ studentId: student.id, registrationNo: student.registrationNo, fullName: student.fullName, batchCode: student.batchCode, programCode: student.programCode, ...bill });
  }
  const billable = result.filter((row) => !row.skip);
  return { term, students: result, billable: billable.length, skipped: result.length - billable.length, total: round2(billable.reduce((sum, row) => sum + row.total, 0)),
    concessions: round2(billable.flatMap((row) => row.lines).filter((line) => line.amount < 0).reduce((sum, line) => sum - line.amount, 0)) };
}

/** F5: one invoice per student per term; re-running skips existing invoices. */
export async function generateTermBilling(data, actor) {
  const created = [];
  await sequelize.transaction(async (transaction) => {
    const [term, settings, heads] = await Promise.all([termContext(data.termId, transaction), policies(transaction), headIds(transaction)]);
    for (const student of await studentsFor(data, transaction)) {
      const bill = await billFor({ ...student, guardianAtl: Number(student.guardianAtl) === 1 }, term, settings, heads, transaction);
      if (bill.skip) continue;
      const invoice = await issueInvoice({ payerType: 'student', payerId: student.id, termId: term.id, sourceType: 'term_billing', feeStructureId: bill.structure.id,
        issueDate: data.issueDate, dueDate: data.dueDate, lines: bill.lines, notes: `${term.name} fee` }, actor, transaction);
      await notifyStudent(student.id, { category: 'fees', title: `${term.name} fee voucher`, body: `PKR ${Number(invoice.total).toLocaleString('en-PK')}, due ${isoDay(data.dueDate)}`, link: '/student/fees' }, transaction);
      created.push({ invoiceId: invoice.id, invoiceNo: invoice.invoiceNo, studentId: student.id, total: invoice.total, voucherNo: invoice.voucher.challanNo });
    }
  });
  await audit({ userId: actor.userId, action: 'generate', entityType: 'term_billing', entityId: data.termId, after: { created: created.length, batchIds: data.batchIds, studentIds: data.studentIds }, context: actor.context });
  return { created: created.length, invoices: created, total: round2(created.reduce((sum, row) => sum + row.total, 0)) };
}

/** Ad-hoc invoice (A-603 New invoice). */
export async function createAdhocInvoice(data, actor) {
  if (data.payerType === 'student' && !await one('SELECT id FROM students WHERE id = :id', { id: data.payerId })) throw notFound('Student');
  if (data.payerType === 'applicant' && !await one('SELECT id FROM admission_applications WHERE id = :id', { id: data.payerId })) throw notFound('Admission application');
  const heads = await rows('SELECT id, code FROM fee_heads WHERE id IN (:ids)', { ids: data.lines.map((line) => line.feeHeadId) });
  if (heads.length !== new Set(data.lines.map((line) => line.feeHeadId)).size) throw fail(422, 'VALIDATION_FAILED', 'Unknown fee head in the lines.');
  const invoice = await sequelize.transaction((transaction) => issueInvoice({ ...data, sourceType: 'adhoc', lines: data.lines.map((line) => ({ ...line, sourceType: 'adhoc' })) }, actor, transaction));
  await audit({ userId: actor.userId, action: 'issue', entityType: 'invoice', entityId: invoice.id, after: { payerType: data.payerType, payerId: data.payerId, total: invoice.total }, context: actor.context });
  return getInvoice(invoice.id);
}

/**
 * F19: applicant invoice for an Admissions PF / AF challan (inside the Admissions transaction).
 * Returns the Finance voucher so Admissions can link it.
 */
export async function createApplicantInvoice({ applicationId, kind, amount, dueOn, challanNo, termId = null, issueDate: issuedOn = null }, actor, transaction) {
  if (Number(amount) <= 0) return null;
  const heads = await headIds(transaction);
  const head = kind === 'processing' ? heads.PROCESSING : heads.ADMISSION;
  const issueDate = issuedOn ? isoDay(issuedOn) : isoDay();
  const dueDate = isoDay(dueOn) < issueDate ? issueDate : isoDay(dueOn);
  return issueInvoice({ payerType: 'applicant', payerId: applicationId, termId, sourceType: kind === 'processing' ? 'admission_processing' : 'admission_offer', issueDate, dueDate,
    lines: [{ feeHeadId: head.id, description: `${kind === 'processing' ? 'Admission processing fee' : 'Admission fee'} — challan ${challanNo}`, amount: Number(amount), sourceType: 'admission_fee_challan', sourceId: null }],
    notes: `Admissions challan ${challanNo}` }, { userId: actor.userId ?? null }, transaction);
}

// ── Lists and detail ────────────────────────────────────────────────────────
export async function listVouchers(filters = {}) {
  const where = ["i.status <> 'cancelled'", "c.status <> 'void'"];
  if (filters.termId) where.push('i.term_id = :termId');
  if (filters.payerType) where.push('i.payer_type = :payerType');
  if (filters.programId) where.push('s.program_id = :programId');
  if (filters.search) where.push('(c.challan_no LIKE :like OR i.invoice_no LIKE :like OR s.registration_no LIKE :like OR s.full_name LIKE :like OR a.application_no LIKE :like)');
  const status = filters.status ? `WHERE x.status = :status` : '';
  return rows(`SELECT * FROM (SELECT c.id, c.challan_no, c.sequence, c.installments, c.amount, c.paid, c.issue_date, c.due_date, c.valid_until, ${VOUCHER_STATUS} AS status,
      i.id AS invoice_id, i.invoice_no, i.payer_type, i.payer_id, i.term_id, t.code AS term_code, i.source_type, ${PAYER_COLUMNS}, p.code AS program_code
    FROM challans c JOIN invoices i ON i.id = c.invoice_id ${PAYER_JOIN} LEFT JOIN terms t ON t.id = i.term_id LEFT JOIN programs p ON p.id = s.program_id
    WHERE ${where.join(' AND ')}) x ${status} ORDER BY x.issue_date DESC, x.id DESC LIMIT 1000`, { ...filters, like: `%${filters.search ?? ''}%` });
}

export async function listInvoices(filters = {}) {
  const where = ['1=1'];
  if (filters.termId) where.push('i.term_id = :termId');
  if (filters.payerType) where.push('i.payer_type = :payerType');
  if (filters.studentId) where.push("i.payer_type = 'student' AND i.payer_id = :studentId");
  const status = filters.status ? 'WHERE x.status = :status' : '';
  return rows(`SELECT * FROM (SELECT i.id, i.public_id, i.invoice_no, i.payer_type, i.payer_id, i.term_id, t.code AS term_code, i.source_type, i.issue_date, i.due_date,
      i.total, i.paid, i.balance, ${INVOICE_STATUS} AS status, ${PAYER_COLUMNS}
    FROM invoices i ${PAYER_JOIN} LEFT JOIN terms t ON t.id = i.term_id WHERE ${where.join(' AND ')}) x ${status} ORDER BY x.issue_date DESC, x.id DESC LIMIT 1000`, filters);
}

export async function getInvoice(id) {
  const invoice = await one(`SELECT i.id, i.public_id, i.invoice_no, i.payer_type, i.payer_id, i.term_id, t.code AS term_code, t.name AS term_name, i.source_type, i.fee_structure_id,
      fs.name AS fee_structure_name, i.issue_date, i.due_date, i.total, i.paid, i.balance, i.status AS stored_status, ${INVOICE_STATUS} AS status, i.notes, i.cancel_reason, i.version,
      ${PAYER_COLUMNS}, s.program_id, p.code AS program_code, b.code AS batch_code, u.full_name AS created_by_name, i.created_at
    FROM invoices i ${PAYER_JOIN} LEFT JOIN terms t ON t.id = i.term_id LEFT JOIN fee_structures fs ON fs.id = i.fee_structure_id
    LEFT JOIN programs p ON p.id = COALESCE(s.program_id, NULL) LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN users u ON u.id = i.created_by WHERE i.id = :id`, { id });
  if (!invoice) throw notFound('Invoice');
  const [lines, vouchers, payments, journals, refunds] = await Promise.all([
    rows('SELECT l.id, l.fee_head_id, h.code AS fee_head_code, l.description, l.amount, l.source_type, l.source_id FROM invoice_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.invoice_id = :id ORDER BY l.amount < 0, h.sort_order, l.id', { id }),
    rows(`SELECT c.id, c.challan_no, c.sequence, c.installments, c.amount, c.paid, c.issue_date, c.due_date, c.valid_until, ${VOUCHER_STATUS} AS status, c.status AS stored_status, c.replaced_by_id
      FROM challans c WHERE c.invoice_id = :id ORDER BY c.status = 'void', c.sequence, c.id`, { id }),
    rows(`SELECT p.id, p.receipt_no, p.amount, p.late_fee, p.method, p.bank_reference, p.paid_on, p.status, pa.amount AS allocated, c.challan_no, ru.full_name AS recorded_by_name, vu.full_name AS verified_by_name
      FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id LEFT JOIN challans c ON c.id = pa.challan_id LEFT JOIN users ru ON ru.id = p.created_by LEFT JOIN users vu ON vu.id = p.verified_by
      WHERE pa.invoice_id = :id ORDER BY p.paid_on, p.id`, { id }, undefined, ['amount', 'lateFee', 'allocated']),
    rows(`SELECT j.id, j.entry_no, j.entry_date, j.source_type, j.status, j.narration FROM journal_entries j
      WHERE (j.source_type IN ('invoice','invoice_cancel') AND j.source_id = :id)
         OR (j.source_type IN ('payment','payment_reversal') AND j.source_id IN (SELECT payment_id FROM payment_allocations WHERE invoice_id = :id))
         OR (j.source_type = 'refund' AND j.source_id IN (SELECT id FROM refunds WHERE invoice_id = :id)) ORDER BY j.entry_date, j.id`, { id }),
    rows('SELECT id, refund_no, amount, status, created_at FROM refunds WHERE invoice_id = :id ORDER BY id', { id }),
  ]);
  const activity = await rows(`SELECT l.action, l.created_at, u.full_name AS user_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id
    WHERE (l.entity_type = 'invoice' AND l.entity_id = :id) OR (l.entity_type = 'payment' AND l.entity_id IN (SELECT payment_id FROM payment_allocations WHERE invoice_id = :id))
    ORDER BY l.created_at DESC LIMIT 50`, { id }).catch(() => []);
  const admission = invoice.payerType === 'applicant' ? await one('SELECT c.id, c.challan_no, c.kind, c.status FROM admission_fee_challans c WHERE c.invoice_id = :id', { id }) : null;
  return { ...invoice, lines, vouchers, payments, journals, refunds, activity, admissionChallan: admission };
}

// ── Instalments, reissue, cancel (F9, F10, F14) ─────────────────────────────
export async function splitInstallments(invoiceId, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const invoice = await one('SELECT id, status, version, balance, paid, issue_date FROM invoices WHERE id = :invoiceId FOR UPDATE', { invoiceId }, transaction);
    if (!invoice) throw notFound('Invoice');
    if (Number(invoice.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This invoice changed. Reload and try again.');
    if (invoice.status !== 'issued' || invoice.paid > 0) throw fail(409, 'INVALID_STATE', 'Instalments can be set only before any payment is received.');
    const parts = data.installments;
    const sum = round2(parts.reduce((total, part) => total + part.amount, 0));
    if (Math.abs(sum - invoice.balance) > 0.005) throw fail(422, 'VALIDATION_FAILED', `Instalments must add up to the balance (PKR ${invoice.balance}); they add up to PKR ${sum}.`, [{ path: 'installments', message: 'Amounts must total the balance' }]);
    if (parts.some((part, index) => index > 0 && part.dueDate <= parts[index - 1].dueDate)) throw fail(422, 'VALIDATION_FAILED', 'Each instalment must be due after the previous one.', [{ path: 'installments', message: 'Due dates must go up' }]);
    if (parts[0].dueDate < isoDay(invoice.issueDate)) throw fail(422, 'VALIDATION_FAILED', 'The first instalment cannot be due before the issue date.');
    await exec("UPDATE challans SET status = 'void' WHERE invoice_id = :invoiceId AND status IN ('unpaid','partially_paid')", { invoiceId }, transaction);
    const issueDate = isoDay();
    for (const [index, part] of parts.entries()) await createVoucher({ invoiceId, amount: part.amount, issueDate, dueDate: part.dueDate, sequence: index + 1, installments: parts.length }, transaction);
    await exec('UPDATE invoices SET due_date = :due, version = version + 1 WHERE id = :invoiceId', { invoiceId, due: parts[parts.length - 1].dueDate }, transaction);
  });
  await audit({ userId: actor.userId, action: 'split', entityType: 'invoice', entityId: invoiceId, after: data, context: actor.context });
  return getInvoice(invoiceId);
}

/** F10: a voucher past validity (or any unpaid one) is replaced by a new number; the old one becomes void. */
export async function reissueVoucher(voucherId, data, actor) {
  let invoiceId;
  await sequelize.transaction(async (transaction) => {
    const voucher = await one('SELECT c.*, i.status AS invoice_status FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE c.id = :voucherId FOR UPDATE', { voucherId }, transaction);
    if (!voucher) throw notFound('Voucher');
    invoiceId = voucher.invoiceId;
    if (voucher.status !== 'unpaid' || voucher.paid > 0 || voucher.invoiceStatus === 'cancelled') throw fail(409, 'INVALID_STATE', 'Only an unpaid voucher can be reissued.');
    if (data.dueDate < isoDay()) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'dueDate', message: 'The new due date cannot be in the past' }]);
    const fresh = await createVoucher({ invoiceId: voucher.invoiceId, amount: voucher.amount, issueDate: isoDay(), dueDate: data.dueDate, sequence: voucher.sequence, installments: voucher.installments }, transaction);
    await exec("UPDATE challans SET status = 'void', replaced_by_id = :freshId WHERE id = :voucherId", { voucherId, freshId: fresh.id }, transaction);
    const latest = await one("SELECT MAX(due_date) AS due FROM challans WHERE invoice_id = :invoiceId AND status <> 'void'", { invoiceId: voucher.invoiceId }, transaction, []);
    await exec('UPDATE invoices SET due_date = :due, version = version + 1 WHERE id = :invoiceId', { invoiceId: voucher.invoiceId, due: isoDay(latest.due) }, transaction);
  });
  await audit({ userId: actor.userId, action: 'reissue', entityType: 'invoice', entityId: invoiceId, after: { voucherId, dueDate: data.dueDate }, context: actor.context });
  return getInvoice(invoiceId);
}

/** F14: cancel an unpaid invoice (reason) — vouchers void, receivable journal reversed, fines back to pending. */
export async function cancelInvoice(id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const invoice = await one('SELECT id, invoice_no, status, paid, version, payer_type FROM invoices WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!invoice) throw notFound('Invoice');
    if (Number(invoice.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This invoice changed. Reload and try again.');
    if (invoice.status === 'cancelled') throw fail(409, 'INVALID_STATE', 'This invoice is already cancelled.');
    if (invoice.paid > 0) throw fail(409, 'INVALID_STATE', 'An invoice with payments cannot be cancelled. Reverse the payments or raise a refund.');
    const pending = await one("SELECT p.receipt_no FROM payments p JOIN payment_allocations a ON a.payment_id = p.id WHERE a.invoice_id = :id AND p.status = 'pending_verification' LIMIT 1", { id }, transaction);
    if (pending) throw fail(409, 'INVALID_STATE', `Payment ${pending.receiptNo} is waiting for verification on this invoice; reject it first.`);
    if (invoice.payerType === 'applicant' && await one("SELECT id FROM admission_fee_challans WHERE invoice_id = :id AND status = 'unpaid'", { id }, transaction)) throw fail(409, 'INVALID_STATE', 'This invoice belongs to an Admissions challan; withdraw the application or revoke the offer in Admissions instead.');
    await exec("UPDATE invoices SET status = 'cancelled', balance = 0, cancel_reason = :reason, version = version + 1 WHERE id = :id", { id, reason: data.reason }, transaction);
    await exec("UPDATE challans SET status = 'void' WHERE invoice_id = :id AND status <> 'paid'", { id }, transaction);
    await exec("UPDATE fines f JOIN invoice_lines l ON l.id = f.invoice_line_id SET f.status = 'pending', f.invoice_line_id = NULL WHERE l.invoice_id = :id", { id }, transaction);
    const original = await one("SELECT id FROM journal_entries WHERE source_type = 'invoice' AND source_id = :id", { id }, transaction);
    if (original) {
      const lines = await rows('SELECT account_id, debit, credit FROM journal_lines WHERE journal_entry_id = :journalId', { journalId: original.id }, transaction);
      await autoJournal({ sourceType: 'invoice_cancel', sourceId: id, date: isoDay(), narration: `Invoice ${invoice.invoiceNo} cancelled: ${data.reason}`, lines: lines.map((line) => ({ accountId: line.accountId, debit: line.credit, credit: line.debit })), userId: actor.userId }, transaction);
    }
  });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'invoice', entityId: id, after: { reason: data.reason }, context: actor.context });
  return getInvoice(id);
}

// ── Voucher print data (F23 + templates) ─────────────────────────────────────
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
  for (const [size, name] of [[10_000_000, 'Crore'], [100_000, 'Lakh'], [1000, 'Thousand']]) if (n >= size) return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ''}`;
  return '';
}
/** Pakistani style: "Rupees Two Lakh Twenty One Thousand Five Hundred Only". */
export const amountInWords = (amount) => `Rupees ${words(Math.round(Number(amount))) || 'Zero'} Only`;

/**
 * Everything a voucher template prints. `scope` limits who may read it: { studentUserId } for the student portal,
 * { applicationId } for the applicant tracker, nothing for admins.
 */
export async function voucherPrintData(challanNo, scope = {}) {
  const voucher = await one(`SELECT c.id, c.challan_no, c.sequence, c.installments, c.amount, c.paid, c.issue_date, c.due_date, c.valid_until, ${VOUCHER_STATUS} AS status,
      c.invoice_id, i.invoice_no, i.payer_type, i.payer_id, i.term_id, i.total AS invoice_total, i.balance AS invoice_balance, i.source_type, t.name AS term_name, t.code AS term_code,
      ${PAYER_COLUMNS}, s.father_name, s.user_id AS student_user_id, p.name AS program_name, p.code AS program_code, b.code AS batch_code, bs.code AS section_code,
      a.application_no, a.id AS application_id, JSON_UNQUOTE(JSON_EXTRACT(a.guardian, '$.name')) AS applicant_father
    FROM challans c JOIN invoices i ON i.id = c.invoice_id ${PAYER_JOIN} LEFT JOIN terms t ON t.id = i.term_id
    LEFT JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id
    WHERE c.challan_no = :challanNo AND i.status <> 'cancelled'`, { challanNo });
  if (!voucher) throw notFound('Voucher');
  if (scope.studentUserId && Number(voucher.studentUserId) !== Number(scope.studentUserId)) throw notFound('Voucher');
  if (scope.applicationId && (voucher.payerType !== 'applicant' || Number(voucher.payerId) !== Number(scope.applicationId))) throw notFound('Voucher');
  const [settings, institution, banks, lines, schedule, previous] = await Promise.all([
    policies(),
    one('SELECT name, short_name, address, city, phone, email, website FROM institution_profile ORDER BY id LIMIT 1', {}, undefined, []),
    rows("SELECT bank_name, branch_name, branch_code, account_title, account_no, iban FROM bank_accounts WHERE status = 'active' AND show_on_voucher = 1 ORDER BY sort_order, id", {}, undefined, []),
    rows('SELECT h.code, l.description, l.amount FROM invoice_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.invoice_id = :id ORDER BY l.amount < 0, h.sort_order, l.id', { id: voucher.invoiceId }),
    rows("SELECT challan_no, sequence, amount, paid, due_date, status FROM challans WHERE invoice_id = :id AND status <> 'void' ORDER BY sequence", { id: voucher.invoiceId }),
    voucher.payerType === 'student' ? one(`SELECT COALESCE(SUM(balance), 0) AS amount FROM invoices WHERE payer_type = 'student' AND payer_id = :payerId AND id <> :id AND status IN ('issued','partially_paid') AND due_date < :issue`,
      { payerId: voucher.payerId, id: voucher.invoiceId, issue: isoDay(voucher.issueDate) }) : null,
  ]);
  const payable = round2(voucher.amount - voucher.paid);
  const surcharge = voucher.payerType === 'student' && payable > 0 ? lateFeeFor(voucher.dueDate, voucher.validUntil, settings.lateFee) : 0;
  const admission = voucher.payerType === 'applicant' ? await one('SELECT challan_no, kind FROM admission_fee_challans WHERE invoice_id = :id', { id: voucher.invoiceId }, undefined, []) : null;
  return {
    template: settings.voucherTemplate, notes: settings.voucherNotes, lateFeeRule: settings.lateFee, institution: institution ?? { name: 'University' }, banks,
    voucher: { ...voucher, studentUserId: undefined, fatherName: voucher.fatherName ?? voucher.applicantFather, applicantFather: undefined },
    admissionChallan: admission, lines, schedule, previousArrears: previous?.amount ?? 0,
    amounts: { payable, payableAfterDue: round2(payable + surcharge), surcharge, inWords: amountInWords(payable), afterDueInWords: amountInWords(payable + surcharge) },
    consumer: { oneBill: voucher.challanNo, kuickpay: voucher.challanNo },
  };
}

// ── Student account (A-614) ─────────────────────────────────────────────────
export async function studentAccount(studentId) {
  const student = await one(`SELECT s.id, s.registration_no, s.full_name, s.father_name, s.status, s.application_id, s.user_id, p.code AS program_code, p.name AS program_name, b.code AS batch_code,
      COALESCE(f.guardian_atl, 0) AS guardian_atl, f.guardian_ntn, f.notes AS finance_notes
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN student_finance_profiles f ON f.student_id = s.id WHERE s.id = :studentId`, { studentId }, undefined, []);
  if (!student) throw notFound('Student');
  const payer = `((i.payer_type = 'student' AND i.payer_id = :studentId) OR (i.payer_type = 'applicant' AND i.payer_id = :applicationId))`;
  const params = { studentId, applicationId: student.applicationId };
  const [invoices, payments, refunds, holds, awards, vouchers] = await Promise.all([
    rows(`SELECT i.id, i.invoice_no, i.issue_date, i.due_date, i.total, i.paid, i.balance, ${INVOICE_STATUS} AS status, i.source_type, t.code AS term_code, i.notes
      FROM invoices i LEFT JOIN terms t ON t.id = i.term_id WHERE ${payer} AND i.status <> 'cancelled' ORDER BY i.issue_date, i.id`, params),
    rows(`SELECT DISTINCT p.id, p.receipt_no, p.amount, p.late_fee, p.method, p.bank_reference, p.paid_on, p.status FROM payments p JOIN payment_allocations pa ON pa.payment_id = p.id JOIN invoices i ON i.id = pa.invoice_id
      WHERE ${payer} ORDER BY p.paid_on, p.id`, params),
    rows(`SELECT r.id, r.refund_no, r.amount, r.status, r.paid_on, r.created_at FROM refunds r JOIN invoices i ON i.id = r.invoice_id WHERE ${payer} ORDER BY r.id`, params),
    rows("SELECT id, hold_type, reason, placed_at, released_at FROM student_holds WHERE student_id = :studentId ORDER BY placed_at DESC", params, undefined, []),
    rows(`SELECT w.id, s.code AS scheme_code, s.name AS scheme_name, w.value, w.value_type, w.status, tf.code AS term_from, tt.code AS term_to, e.full_name AS employee_name
      FROM scholarship_awards w JOIN scholarship_schemes s ON s.id = w.scheme_id JOIN terms tf ON tf.id = w.term_from_id JOIN terms tt ON tt.id = w.term_to_id LEFT JOIN employees e ON e.id = w.employee_id
      WHERE w.student_id = :studentId ORDER BY w.id DESC`, params),
    rows(`SELECT c.id, c.challan_no, c.sequence, c.installments, c.amount, c.paid, c.due_date, c.valid_until, ${VOUCHER_STATUS} AS status, i.invoice_no, t.code AS term_code
      FROM challans c JOIN invoices i ON i.id = c.invoice_id LEFT JOIN terms t ON t.id = i.term_id WHERE ${payer} AND i.status <> 'cancelled' AND c.status IN ('unpaid','partially_paid') ORDER BY c.due_date`, params),
  ]);
  // Statement: charges (debit) and verified receipts (credit) with a running balance.
  const entries = [
    ...invoices.map((row) => ({ date: isoDay(row.issueDate), kind: 'invoice', reference: row.invoiceNo, description: row.notes ?? row.sourceType.replace(/_/g, ' '), debit: row.total, credit: 0, id: row.id })),
    ...payments.filter((row) => ['verified', 'reversed'].includes(row.status)).map((row) => ({ date: isoDay(row.paidOn), kind: 'payment', reference: row.receiptNo, description: `Payment (${PAYMENT_METHODS[row.method] ?? row.method})`, debit: 0, credit: row.amount, id: row.id })),
    ...payments.filter((row) => row.status === 'reversed').map((row) => ({ date: isoDay(row.paidOn), kind: 'reversal', reference: row.receiptNo, description: 'Payment reversed', debit: row.amount, credit: 0, id: row.id })),
    ...refunds.filter((row) => row.status === 'paid').flatMap((row) => [
      { date: isoDay(row.paidOn ?? row.createdAt), kind: 'refund', reference: row.refundNo, description: 'Fee reversed under the refund policy', debit: 0, credit: row.amount, id: row.id },
      { date: isoDay(row.paidOn ?? row.createdAt), kind: 'refund', reference: row.refundNo, description: 'Refund paid out', debit: row.amount, credit: 0, id: row.id },
    ]),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'invoice' ? -1 : 1));
  let running = 0;
  const statement = entries.map((entry) => { running = round2(running + entry.debit - entry.credit); return { ...entry, balance: running }; });
  const outstanding = round2(invoices.reduce((sum, row) => sum + row.balance, 0));
  const overdue = round2(invoices.filter((row) => row.status === 'overdue').reduce((sum, row) => sum + row.balance, 0));
  const institution = await one('SELECT name, short_name, address, city, phone, email, website FROM institution_profile ORDER BY id LIMIT 1', {}, undefined, []);
  return { institution, student: { ...student, guardianAtl: Number(student.guardianAtl) === 1 }, statement, invoices, payments, refunds, holds, awards, vouchers, outstanding, overdue,
    billed: round2(invoices.reduce((sum, row) => sum + row.total, 0)), received: round2(payments.filter((row) => row.status === 'verified').reduce((sum, row) => sum + row.amount, 0)) };
}

export async function searchPayers(term) {
  const like = `%${term}%`;
  const [students, applicants] = await Promise.all([
    rows(`SELECT s.id, s.registration_no AS reference, s.full_name AS name, p.code AS program_code, b.code AS batch_code FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id
      WHERE s.registration_no LIKE :like OR s.full_name LIKE :like ORDER BY s.full_name LIMIT 10`, { like }, undefined, []),
    rows(`SELECT a.id, a.application_no AS reference, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')) AS name FROM admission_applications a
      WHERE a.application_no LIKE :like OR JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')) LIKE :like ORDER BY a.id DESC LIMIT 10`, { like }, undefined, []),
  ]);
  return [...students.map((row) => ({ ...row, payerType: 'student' })), ...applicants.map((row) => ({ ...row, payerType: 'applicant' }))];
}

/** Open vouchers of a payer (Record payment dialog), with the late fee if paid on `paidOn`. */
export async function openVouchers({ payerType, payerId, search, paidOn }) {
  const settings = await policies();
  const where = search ? 'c.challan_no = :search' : 'i.payer_type = :payerType AND i.payer_id = :payerId';
  const list = await rows(`SELECT c.id, c.challan_no, c.sequence, c.installments, c.amount, c.paid, c.due_date, c.valid_until, ${VOUCHER_STATUS} AS status, i.id AS invoice_id, i.invoice_no,
      i.payer_type, i.payer_id, t.code AS term_code, ${PAYER_COLUMNS}
    FROM challans c JOIN invoices i ON i.id = c.invoice_id ${PAYER_JOIN} LEFT JOIN terms t ON t.id = i.term_id
    WHERE ${where} AND i.status IN ('issued','partially_paid') AND c.status IN ('unpaid','partially_paid') ORDER BY c.due_date, c.sequence`, { payerType, payerId, search });
  const day = paidOn ?? isoDay();
  return list.map((row) => ({ ...row, open: round2(row.amount - row.paid), lateFee: row.payerType === 'student' ? lateFeeFor(row.dueDate, day, settings.lateFee) : 0 }));
}

/**
 * F19: keeps Finance in step with Admissions after an offer is revoked, declined, expired or extended, or an application
 * withdrawn: invoices of voided challans are cancelled (journal reversed), and unpaid vouchers follow the challan due date.
 */
export async function syncAdmissionInvoices(transaction) {
  const run = async (tx) => {
    const voided = await rows(`SELECT i.id, i.invoice_no FROM admission_fee_challans c JOIN invoices i ON i.id = c.invoice_id
      WHERE c.status = 'void' AND i.status = 'issued' AND i.paid = 0`, {}, tx);
    for (const invoice of voided) {
      await exec("UPDATE invoices SET status = 'cancelled', balance = 0, cancel_reason = 'Admissions challan voided', version = version + 1 WHERE id = :id", { id: invoice.id }, tx);
      await exec("UPDATE challans SET status = 'void' WHERE invoice_id = :id AND status <> 'paid'", { id: invoice.id }, tx);
      const original = await one("SELECT id FROM journal_entries WHERE source_type = 'invoice' AND source_id = :id", { id: invoice.id }, tx);
      if (original) {
        const lines = await rows('SELECT account_id, debit, credit FROM journal_lines WHERE journal_entry_id = :journalId', { journalId: original.id }, tx);
        await autoJournal({ sourceType: 'invoice_cancel', sourceId: invoice.id, date: isoDay(), narration: `Invoice ${invoice.invoiceNo} cancelled: Admissions challan voided`,
          lines: lines.map((line) => ({ accountId: line.accountId, debit: line.credit, credit: line.debit })), userId: null }, tx);
      }
    }
    const { validityDays } = await policies(tx);
    await exec(`UPDATE challans v JOIN admission_fee_challans c ON c.invoice_id = v.invoice_id JOIN invoices i ON i.id = v.invoice_id
      SET v.due_date = c.due_on, v.valid_until = DATE_ADD(c.due_on, INTERVAL :days DAY), i.due_date = c.due_on
      WHERE c.status = 'unpaid' AND v.status = 'unpaid' AND v.due_date <> c.due_on`, { days: Number(validityDays) }, tx);
  };
  return transaction ? run(transaction) : sequelize.transaction(run);
}

/** F19 backfill: Admissions challans created before Finance v3.1 get their invoice (and, when paid, the settled payment). Idempotent. */
export async function backfillAdmissionInvoices(actor) {
  const { recordSettledPayment } = await import('./payments.service.js');
  const pending = await rows(`SELECT c.id, c.challan_no, c.application_id, c.kind, c.amount, c.due_on, c.status, c.paid_on, c.paid_via, c.payment_reference, c.created_at
    FROM admission_fee_challans c WHERE c.invoice_id IS NULL AND c.amount > 0 AND c.status IN ('unpaid','paid') ORDER BY c.id`);
  for (const challan of pending) {
    await sequelize.transaction(async (transaction) => {
      const invoice = await createApplicantInvoice({ applicationId: challan.applicationId, kind: challan.kind, amount: challan.amount, dueOn: challan.dueOn, challanNo: challan.challanNo,
        issueDate: challan.paidOn && isoDay(challan.paidOn) < isoDay(challan.createdAt) ? challan.paidOn : challan.createdAt }, actor, transaction);
      await exec('UPDATE admission_fee_challans SET invoice_id = :invoiceId WHERE id = :id', { invoiceId: invoice.id, id: challan.id }, transaction);
      if (challan.status === 'paid') await recordSettledPayment({ invoiceId: invoice.id, paidOn: challan.paidOn ?? new Date(), paidVia: challan.paidVia ?? 'counter', reference: challan.paymentReference }, actor, transaction);
    });
  }
  return pending.length;
}
