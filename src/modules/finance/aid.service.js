import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { issueInvoice } from './billing.service.js';
import { assertSod, autoJournal, daysBetween, exec, fail, isoDay, nextNumber, notFound, one, policies, round2, rows } from './shared.js';

/** Student aid — docs/13 §10.0 F6, F17, F18, F21 (A-606 scholarships, A-607 fines, A-608 refunds). */

// ── Scholarship schemes, applications, awards ───────────────────────────────
export const listSchemes = () => rows(`SELECT s.id, s.code, s.name, s.scheme_type, s.funding_source, s.value_type, s.value, s.summary, s.eligibility, s.how_to_apply, s.renewal_min_cgpa, s.is_public, s.status, s.version,
  (SELECT COUNT(*) FROM scholarship_awards w WHERE w.scheme_id = s.id AND w.status = 'active') AS active_awards FROM scholarship_schemes s ORDER BY s.name`, {}, undefined, ['value', 'renewalMinCgpa']);

export async function saveScheme(data, actor, id) {
  if (data.valueType === 'percent' && data.value > 100) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'value', message: 'A percentage cannot exceed 100' }]);
  const values = { name: data.name, schemeType: data.type, fundingSource: data.funding ?? null, valueType: data.valueType, value: data.value, summary: data.summary ?? null, eligibility: data.eligibility ?? null,
    howToApply: data.howToApply ?? null, renewalMinCgpa: data.renewalMinCgpa ?? null, isPublic: data.isPublic ? 1 : 0, status: data.status ?? 'active' };
  if (id) {
    const row = await one('SELECT version FROM scholarship_schemes WHERE id = :id', { id }, undefined, []);
    if (!row) throw notFound('Scholarship scheme');
    if (Number(row.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This scheme changed. Reload and try again.');
    await exec(`UPDATE scholarship_schemes SET name=:name, scheme_type=:schemeType, funding_source=:fundingSource, value_type=:valueType, value=:value, summary=:summary, eligibility=:eligibility,
      how_to_apply=:howToApply, renewal_min_cgpa=:renewalMinCgpa, is_public=:isPublic, status=:status, version=version+1 WHERE id=:id`, { ...values, id });
  } else {
    if (await one('SELECT id FROM scholarship_schemes WHERE code = :code', { code: data.code })) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This code is already used' }]);
    id = await insertRow('scholarship_schemes', { code: data.code, ...values, version: 1 });
  }
  await audit({ userId: actor.userId, action: 'save', entityType: 'scholarship_scheme', entityId: id, after: data, context: actor.context });
  return one('SELECT id, code, name, version FROM scholarship_schemes WHERE id = :id', { id }, undefined, []);
}

export const listApplications = () => rows(`SELECT a.id, a.scheme_id, a.student_id, a.status, a.statement, a.version, a.created_at, a.reviewed_at, s.code AS scheme_code, s.name AS scheme_name, s.scheme_type,
    s.value_type, s.value, st.registration_no, st.full_name, st.cgpa, p.code AS program_code, u.full_name AS reviewed_by_name
  FROM scholarship_applications a JOIN scholarship_schemes s ON s.id = a.scheme_id LEFT JOIN students st ON st.id = a.student_id LEFT JOIN programs p ON p.id = st.program_id
  LEFT JOIN users u ON u.id = a.reviewed_by ORDER BY a.status = 'submitted' DESC, a.created_at DESC`, {}, undefined, ['value', 'cgpa']);

export const listAwards = () => rows(`SELECT w.id, w.scheme_id, w.student_id, w.employee_id, w.value, w.value_type, w.status, w.ended_reason, w.term_from_id, w.term_to_id, tf.code AS term_from, tt.code AS term_to,
    s.code AS scheme_code, s.name AS scheme_name, s.scheme_type, st.registration_no, st.full_name, p.code AS program_code, e.employee_no, e.full_name AS employee_name, u.full_name AS approved_by_name, w.created_at
  FROM scholarship_awards w JOIN scholarship_schemes s ON s.id = w.scheme_id JOIN students st ON st.id = w.student_id JOIN programs p ON p.id = st.program_id
  JOIN terms tf ON tf.id = w.term_from_id JOIN terms tt ON tt.id = w.term_to_id LEFT JOIN employees e ON e.id = w.employee_id LEFT JOIN users u ON u.id = w.approved_by
  ORDER BY w.status = 'active' DESC, w.created_at DESC`);

async function checkAward(data, scheme, transaction) {
  const [from, to] = await Promise.all([
    one('SELECT id, starts_on FROM terms WHERE id = :id', { id: data.termFromId }, transaction, []),
    one('SELECT id, starts_on FROM terms WHERE id = :id', { id: data.termToId }, transaction, []),
  ]);
  if (!from || !to || isoDay(from.startsOn) > isoDay(to.startsOn)) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'termToId', message: 'The last term must be on or after the first term' }]);
  if (scheme.schemeType === 'employee_ward') {
    if (!data.employeeId) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'employeeId', message: 'An employee ward concession needs the parent employee' }]);
    const employee = await one("SELECT id, status FROM employees WHERE id = :id", { id: data.employeeId }, transaction, []);
    if (!employee || !['active', 'on_leave'].includes(employee.status)) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'employeeId', message: 'The employee must be active (HR)' }]);
  }
  const overlap = await one(`SELECT w.id FROM scholarship_awards w JOIN terms tf ON tf.id = w.term_from_id JOIN terms tt ON tt.id = w.term_to_id
    WHERE w.student_id = :studentId AND w.scheme_id = :schemeId AND w.status = 'active' AND tf.starts_on <= :toStart AND tt.starts_on >= :fromStart`,
  { studentId: data.studentId, schemeId: scheme.id, toStart: isoDay(to.startsOn), fromStart: isoDay(from.startsOn) }, transaction, []);
  if (overlap) throw fail(409, 'DUPLICATE_AWARD', 'This student already holds this scholarship for an overlapping term range.');
}

/** Direct award (e.g. employee ward from HR, HEC list) — approved by the person who records it. */
export async function createAward(data, actor) {
  const scheme = await one("SELECT id, scheme_type, value_type, value FROM scholarship_schemes WHERE id = :id AND status = 'active'", { id: data.schemeId });
  if (!scheme) throw notFound('Scholarship scheme');
  if (!await one("SELECT id FROM students WHERE id = :id AND status = 'active'", { id: data.studentId }, undefined, [])) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'studentId', message: 'Choose an active student' }]);
  await checkAward(data, scheme);
  const id = await insertRow('scholarship_awards', { schemeId: scheme.id, studentId: data.studentId, employeeId: data.employeeId ?? null, termFromId: data.termFromId, termToId: data.termToId,
    value: data.value ?? scheme.value, valueType: scheme.valueType, status: 'active', approvedBy: actor.userId });
  await audit({ userId: actor.userId, action: 'award', entityType: 'scholarship_award', entityId: id, after: data, context: actor.context });
  return { id };
}

export async function reviewApplication(id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const application = await one('SELECT id, scheme_id, student_id, status, version FROM scholarship_applications WHERE id = :id FOR UPDATE', { id }, transaction, []);
    if (!application) throw notFound('Scholarship application');
    if (application.status !== 'submitted') throw fail(409, 'INVALID_STATE', 'Only a submitted application can be reviewed.');
    if (Number(application.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This application changed. Reload and try again.');
    if (data.decision === 'approve') {
      const scheme = await one('SELECT id, scheme_type, value_type, value FROM scholarship_schemes WHERE id = :id', { id: application.schemeId }, transaction);
      await checkAward({ ...data, studentId: application.studentId }, scheme, transaction);
      await insertRow('scholarship_awards', { schemeId: scheme.id, studentId: application.studentId, employeeId: data.employeeId ?? null, applicationId: id, termFromId: data.termFromId, termToId: data.termToId,
        value: data.value ?? scheme.value, valueType: scheme.valueType, status: 'active', approvedBy: actor.userId }, transaction);
    }
    await exec("UPDATE scholarship_applications SET status = :status, reviewed_by = :userId, reviewed_at = NOW(3), version = version + 1 WHERE id = :id",
      { id, status: data.decision === 'approve' ? 'approved' : 'rejected', userId: actor.userId }, transaction);
    await notifyStudent(application.studentId, { category: 'fees', title: `Scholarship ${data.decision === 'approve' ? 'approved' : 'not approved'}`, link: '/student/fees' }, transaction);
  });
  await audit({ userId: actor.userId, action: data.decision, entityType: 'scholarship_application', entityId: id, after: data, context: actor.context });
  return { id, status: data.decision === 'approve' ? 'approved' : 'rejected' };
}

export async function endAward(id, reason, actor, transaction) {
  const affected = await exec("UPDATE scholarship_awards SET status = 'ended', ended_reason = :reason WHERE id = :id AND status = 'active'", { id, reason }, transaction);
  if (!affected) throw fail(409, 'INVALID_STATE', 'Only an active award can be ended.');
  await audit({ userId: actor.userId, action: 'end', entityType: 'scholarship_award', entityId: id, after: { reason }, context: actor.context });
  return { id, status: 'ended' };
}

/** F21: an employee's separation ends the ward concessions linked to them. */
export async function endWardAwardsForEmployee(employeeId, actor, transaction) {
  return exec("UPDATE scholarship_awards SET status = 'ended', ended_reason = 'Parent employee separated (HR)' WHERE employee_id = :employeeId AND status = 'active'", { employeeId }, transaction);
}

// ── Fines (F18) ─────────────────────────────────────────────────────────────
export const listFines = () => rows(`SELECT f.id, f.student_id, f.fine_type, f.amount, f.reason, f.source_type, f.status, f.created_at, s.registration_no, s.full_name, p.code AS program_code,
    cu.full_name AS created_by_name, wu.full_name AS waived_by_name, i.id AS invoice_id, i.invoice_no
  FROM fines f JOIN students s ON s.id = f.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN users cu ON cu.id = f.created_by LEFT JOIN users wu ON wu.id = f.waived_by
  LEFT JOIN invoice_lines l ON l.id = f.invoice_line_id LEFT JOIN invoices i ON i.id = l.invoice_id ORDER BY f.created_at DESC`);

/** Also called by Students (discipline penalties, ID card reissue — docs/13 ST12, ST13) inside their transaction. */
export async function createFine(data, actor, transaction) {
  if (!await one('SELECT id FROM students WHERE id = :id', { id: data.studentId }, transaction, [])) throw notFound('Student');
  const id = await insertRow('fines', { studentId: data.studentId, fineType: data.type, amount: data.amount, reason: data.reason, sourceType: data.sourceType ?? null, sourceId: data.sourceId ?? null, status: 'pending', createdBy: actor.userId }, transaction);
  await audit({ userId: actor.userId, action: 'create', entityType: 'fine', entityId: id, after: data, context: actor.context });
  return { id, status: 'pending' };
}

export async function waiveFine(id, reason, actor) {
  const fine = await one('SELECT status, created_by FROM fines WHERE id = :id', { id }, undefined, []);
  if (!fine) throw notFound('Fine');
  if (fine.status !== 'pending') throw fail(409, 'INVALID_STATE', 'Only a pending fine can be waived.');
  assertSod(fine.createdBy, actor, 'You recorded this fine, so someone else must waive it.');
  await exec("UPDATE fines SET status = 'waived', reason = CONCAT(reason, ' — Waived: ', :reason), waived_by = :userId WHERE id = :id", { id, reason, userId: actor.userId });
  await audit({ userId: actor.userId, action: 'waive', entityType: 'fine', entityId: id, after: { reason }, context: actor.context });
  return { id, status: 'waived' };
}

export async function invoiceFine(id, data, actor) {
  const invoice = await sequelize.transaction(async (transaction) => {
    const fine = await one("SELECT f.id, f.student_id, f.fine_type, f.amount, f.reason, f.status FROM fines f WHERE f.id = :id FOR UPDATE", { id }, transaction);
    if (!fine) throw notFound('Fine');
    if (fine.status !== 'pending') throw fail(409, 'INVALID_STATE', 'Only a pending fine can be invoiced.');
    const head = await one("SELECT id FROM fee_heads WHERE code = 'FINE'", {}, transaction, []);
    const issued = await issueInvoice({ payerType: 'student', payerId: fine.studentId, termId: data.termId ?? null, sourceType: 'fine', issueDate: isoDay(), dueDate: data.dueDate,
      lines: [{ feeHeadId: head.id, description: `${fine.fineType.replace(/_/g, ' ')} fine — ${fine.reason}`.slice(0, 240), amount: fine.amount, sourceType: 'fine', sourceId: fine.id }], notes: `Fine ${fine.id}` }, actor, transaction);
    await exec("UPDATE fines SET status = 'invoiced', invoice_line_id = (SELECT id FROM invoice_lines WHERE invoice_id = :invoiceId ORDER BY id LIMIT 1) WHERE id = :id", { id, invoiceId: issued.id }, transaction);
    return issued;
  });
  await audit({ userId: actor.userId, action: 'invoice', entityType: 'fine', entityId: id, after: { invoiceId: invoice.id }, context: actor.context });
  return invoice;
}

// ── Refunds (F17) ───────────────────────────────────────────────────────────
/** Refundable amount of an invoice on a date, by the HEC schedule (tuition) + refundable heads (security). */
export async function refundQuote(invoiceId, onDate = isoDay(), transaction) {
  const invoice = await one(`SELECT i.id, i.invoice_no, i.payer_type, i.payer_id, i.paid, i.status, t.code AS term_code, t.classes_start_on FROM invoices i LEFT JOIN terms t ON t.id = i.term_id WHERE i.id = :invoiceId`, { invoiceId }, transaction);
  if (!invoice) throw notFound('Invoice');
  const lines = await rows('SELECT h.code, h.is_refundable, l.amount FROM invoice_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.invoice_id = :invoiceId', { invoiceId }, transaction);
  const { refundSchedule } = await policies(transaction);
  const deposit = round2(lines.filter((line) => line.isRefundable).reduce((sum, line) => sum + line.amount, 0));
  const tuition = round2(Math.max(0, lines.filter((line) => ['TUITION', 'CONCESSION'].includes(line.code)).reduce((sum, line) => sum + line.amount, 0)));
  let percent = 0; let note = 'No term on this invoice: only refundable deposits';
  if (invoice.classesStartOn) {
    const day = daysBetween(invoice.classesStartOn, onDate) + 1;
    if (day < 1) { percent = 100; note = 'Before classes begin: full tuition'; } else {
      const band = refundSchedule.find((row) => day <= row.uptoDay);
      percent = band ? band.percent : 0;
      note = band ? `Day ${day} of classes: ${band.percent}% of tuition (up to day ${band.uptoDay})` : `Day ${day} of classes: past the last refund band`;
    }
  }
  const used = await one("SELECT COALESCE(SUM(amount), 0) AS amount FROM refunds WHERE invoice_id = :invoiceId AND status IN ('requested','approved','paid')", { invoiceId }, transaction);
  const refundable = round2(Math.max(0, Math.min(invoice.paid, deposit + tuition * percent / 100) - used.amount));
  return { invoiceId, invoiceNo: invoice.invoiceNo, payerType: invoice.payerType, payerId: invoice.payerId, paid: invoice.paid, deposit, tuition, percent, note, alreadyRequested: used.amount, refundable };
}

export const listRefunds = () => rows(`SELECT r.id, r.refund_no, r.payer_type, r.payer_id, r.invoice_id, r.amount, r.refund_percent, r.schedule_note, r.reason, r.status, r.version, r.paid_on, r.payment_reference, r.created_at,
    i.invoice_no, ${'COALESCE(s.registration_no, a.application_no)'} AS payer_reference, COALESCE(s.full_name, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName'))) AS payer_name,
    ru.full_name AS requested_by_name, au.full_name AS approved_by_name, pu.full_name AS paid_by_name, r.requested_by, r.approved_by
  FROM refunds r JOIN invoices i ON i.id = r.invoice_id LEFT JOIN students s ON r.payer_type = 'student' AND s.id = r.payer_id LEFT JOIN admission_applications a ON r.payer_type = 'applicant' AND a.id = r.payer_id
  LEFT JOIN users ru ON ru.id = r.requested_by LEFT JOIN users au ON au.id = r.approved_by LEFT JOIN users pu ON pu.id = r.paid_by ORDER BY r.created_at DESC`, {}, undefined, ['amount', 'refundPercent']);

export async function requestRefund(data, actor) {
  const created = await sequelize.transaction(async (transaction) => {
    const quote = await refundQuote(data.invoiceId, isoDay(), transaction);
    if (data.amount > quote.refundable + 0.005) throw fail(422, 'VALIDATION_FAILED', `At most PKR ${quote.refundable} can be refunded on this invoice (${quote.note}).`, [{ path: 'amount', message: `Maximum PKR ${quote.refundable}` }]);
    const refundNo = await nextNumber('REF', isoDay(), transaction);
    const id = await insertRow('refunds', { refundNo, payerType: quote.payerType, payerId: quote.payerId, invoiceId: data.invoiceId, amount: data.amount, refundPercent: quote.percent, scheduleNote: quote.note,
      reason: data.reason, status: 'requested', requestedBy: actor.userId, version: 1 }, transaction);
    return { id, refundNo };
  });
  await audit({ userId: actor.userId, action: 'request', entityType: 'refund', entityId: created.id, after: data, context: actor.context });
  return one('SELECT id, refund_no, status, version FROM refunds WHERE id = :id', { id: created.id });
}

/** requester ≠ approver ≠ payer. Paying posts Dr Refunds expense / deposits liability, Cr Bank. */
export async function transitionRefund(id, action, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const refund = await one('SELECT id, refund_no, invoice_id, amount, status, version, requested_by, approved_by FROM refunds WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!refund) throw notFound('Refund');
    if (Number(refund.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This refund changed. Reload and try again.');
    const from = { approve: 'requested', reject: 'requested', pay: 'approved' }[action];
    if (refund.status !== from) throw fail(409, 'INVALID_STATE', `A ${refund.status} refund cannot be ${action === 'pay' ? 'paid' : `${action}d`}.`);
    if (action !== 'reject') assertSod(refund.requestedBy, actor, 'You requested this refund, so someone else must approve and pay it.');
    if (action === 'pay') assertSod(refund.approvedBy, actor, 'You approved this refund, so someone else must pay it.');
    const status = { approve: 'approved', reject: 'rejected', pay: 'paid' }[action];
    await exec(`UPDATE refunds SET status = :status, ${action === 'approve' ? 'approved_by = :userId,' : ''} ${action === 'pay' ? 'paid_by = :userId, paid_on = :paidOn, payment_reference = :reference,' : ''}
      reason = IF(:note IS NULL, reason, CONCAT(reason, ' — ', :note)), version = version + 1 WHERE id = :id`,
    { id, status, userId: actor.userId, paidOn: data.paidOn ?? isoDay(), reference: data.reference ?? null, note: data.note ?? null }, transaction);
    if (action === 'pay') {
      const deposit = (await one('SELECT COALESCE(SUM(l.amount), 0) AS amount FROM invoice_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.invoice_id = :invoiceId AND h.is_refundable = 1', { invoiceId: refund.invoiceId }, transaction)).amount;
      const fromDeposit = round2(Math.min(deposit, refund.amount));
      await autoJournal({ sourceType: 'refund', sourceId: id, date: data.paidOn ?? isoDay(), narration: `Refund ${refund.refundNo} paid${data.reference ? ` (${data.reference})` : ''}`,
        lines: [{ code: '2120', debit: fromDeposit, memo: 'Security deposit returned' }, { code: '5130', debit: round2(refund.amount - fromDeposit), memo: 'Tuition refund' }, { code: '1120', credit: refund.amount }], userId: actor.userId }, transaction);
    }
  });
  await audit({ userId: actor.userId, action, entityType: 'refund', entityId: id, after: data, context: actor.context });
  return one('SELECT id, refund_no, status, version FROM refunds WHERE id = :id', { id });
}
