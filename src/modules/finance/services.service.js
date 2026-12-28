import { audit } from '../identity/index.js';
import { insertRow } from '../../shared/db/query.js';
import { issueInvoice } from './billing.service.js';
import { sequelize } from '../../db/connection.js';
import { fail, notFound, one, rows } from './shared.js';

/**
 * Term bills of campus services (hostel, transport) — docs/13 §12.2 HS6, §12.3 TP6.
 * `people` = [{ studentId, amount, description, sourceId }]. One bill per student, service and term; running it again bills only the new ones.
 */
const HEADS = { hostel: 'HOSTEL', transport: 'TRANSPORT' };

/** One charge for one student from another module (a letter): an invoice with its voucher, inside the caller's transaction. */
export async function billStudent({ studentId, head, description, amount, sourceType, sourceId, dueDate }, actor, transaction) {
  const feeHead = await one('SELECT id FROM fee_heads WHERE code = :head', { head }, transaction, []);
  if (!feeHead) throw fail(409, 'FEE_HEAD_MISSING', `Add the fee head ${head} in Finance, Fee setup first.`);
  return issueInvoice({ payerType: 'student', payerId: studentId, sourceType, dueDate, notes: description, lines: [{ feeHeadId: feeHead.id, description, amount, sourceType, sourceId }] }, actor, transaction);
}
export async function billedStudents(service, termId, transaction) {
  return new Map((await rows("SELECT b.student_id, i.id, i.invoice_no, i.total, i.balance FROM service_bills b JOIN invoices i ON i.id = b.invoice_id WHERE b.service = :service AND b.term_id = :termId AND i.status <> 'cancelled'", { service, termId }, transaction)).map((row) => [Number(row.studentId), row]));
}
export async function billService({ service, termId, dueDate, people }, actor) {
  const result = await sequelize.transaction(async (transaction) => {
    // The term row is the lock: two people pressing the button together never bill a student twice.
    const term = await one('SELECT id, code FROM terms WHERE id = :termId FOR UPDATE', { termId }, transaction, []);
    if (!term) throw notFound('Term');
    const head = await one('SELECT id FROM fee_heads WHERE code = :code', { code: HEADS[service] }, transaction, []);
    const done = await billedStudents(service, termId, transaction); const open = people.filter((person) => !done.has(Number(person.studentId)) && Number(person.amount) > 0);
    if (!open.length) throw fail(409, 'NOTHING_TO_BILL', 'Everyone is already billed for this term.');
    let total = 0;
    for (const person of open) {
      const invoice = await issueInvoice({ payerType: 'student', payerId: person.studentId, termId, sourceType: service, dueDate, notes: person.description.slice(0, 240), lines: [{ feeHeadId: head.id, description: person.description, amount: person.amount, sourceType: service, sourceId: person.sourceId }] }, actor, transaction);
      await insertRow('service_bills', { service, studentId: person.studentId, termId, invoiceId: invoice.id }, transaction);
      total += invoice.total;
    }
    return { term: term.code, count: open.length, total };
  });
  await audit({ userId: actor.userId, action: 'bill_term', entityType: service, entityId: termId, after: { ...result, dueDate }, context: actor.context });
  return result;
}
