import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { publicId } from '../src/modules/identity/crypto.js';
import { insert, query, run, startApi } from './support/people.js';

/** Letters ST21–ST25 (docs/13 §8.0), support tickets TK1–TK6 (§13.2) and notifications NT1–NT3 (§13.3). Own people and letter types; removed afterwards. */
let api; const w = { types: [0], students: [0] };
const CNIC = 'T-LT';
async function student(key, status = 'active') {
  const userId = await api.person(key, 'student'); const [like] = await query('SELECT program_id, admission_term_id FROM students ORDER BY id LIMIT 1');
  w[key] = await insert("INSERT INTO students (public_id, user_id, registration_no, program_id, admission_term_id, full_name, father_name, status, cgpa) VALUES (:p, :userId, :no, :program, :term, :name, 'Test Father', :status, 3.21)",
    { p: publicId(), userId, no: `${CNIC}-${key}-${api.suffix}`, program: like.program_id, term: like.admission_term_id, name: `Letter ${key}`, status });
  w.students.push(w[key]);
}
const type = (over = {}) => ({ code: `T_${api.suffix}`, name: `Test letter ${api.suffix}`, body: 'This is to certify that {{name}}, {{registrationNo}}, studies here. Purpose: {{purpose}}.', feeAmount: 0, statuses: ['active'], holdBlock: null, cleanRecord: false, status: 'active', ...over });

before(async () => {
  api = await startApi('lt');
  await api.person('admin', 'admin', 'SUPER_ADMIN'); await api.person('affairs', 'admin', 'STUDENT_AFFAIRS'); await api.person('librarian', 'admin', 'LIBRARIAN'); await api.person('editor', 'admin', 'CONTENT_EDITOR');
  await student('a'); await student('b');
});
after(async () => {
  if (!api) return;
  const invoices = [0, ...(await query('SELECT invoice_id FROM student_letters WHERE student_id IN (:ids) AND invoice_id IS NOT NULL', { ids: w.students })).map((row) => row.invoice_id)];
  const entries = [0, ...(await query("SELECT id FROM journal_entries WHERE source_type IN ('invoice', 'invoice_cancel') AND source_id IN (:invoices)", { invoices })).map((row) => row.id)];
  await api.stop(['DELETE FROM student_letters WHERE student_id IN (:students)', 'DELETE FROM letter_types WHERE id IN (:types)', 'DELETE FROM journal_lines WHERE journal_entry_id IN (:entries)', 'DELETE FROM journal_entries WHERE id IN (:entries)',
    'DELETE FROM challans WHERE invoice_id IN (:invoices)', 'DELETE FROM invoice_lines WHERE invoice_id IN (:invoices)', 'DELETE FROM invoices WHERE id IN (:invoices)', 'DELETE FROM student_holds WHERE student_id IN (:students)',
    'DELETE FROM support_ticket_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE requester_id IN (:users))', 'DELETE FROM support_tickets WHERE requester_id IN (:users)', 'DELETE FROM notifications WHERE user_id IN (:users)',
    'DELETE FROM students WHERE id IN (:students)'], { students: w.students, types: w.types, invoices, entries });
});

describe('Student letters', () => {
  test('ST21 a letter text knows only the words of the record, and only the Registrar changes it', async () => {
    assert.equal((await api.call('/admin/students/letter-types', { method: 'POST', body: type(), as: 'affairs' })).status, 403);
    assert.deepEqual((await api.call('/admin/students/letter-types', { method: 'POST', body: type({ body: `${type().body} {{salary}}` }) })).paths, ['body']);
    w.free = await api.good('/admin/students/letter-types', { method: 'POST', body: type() }, 201); w.types.push(w.free.id);
    w.paid = await api.good('/admin/students/letter-types', { method: 'POST', body: type({ code: `P_${api.suffix}`, name: `Paid letter ${api.suffix}`, feeAmount: 400, body: `${type().body} CGPA {{cgpa}}.`, cleanRecord: true }) }, 201); w.types.push(w.paid.id);
    w.old = await api.good('/admin/students/letter-types', { method: 'POST', body: type({ code: `G_${api.suffix}`, name: `Graduate letter ${api.suffix}`, statuses: ['graduated'] }) }, 201); w.types.push(w.old.id);
  });
  test('ST22 only for the right students, never against an open hold on results', async () => {
    const { types } = await api.good('/student/letters', { as: 'a' });
    assert.ok(types.some((row) => row.id === w.free.id)); assert.ok(!types.some((row) => row.id === w.old.id));
    assert.equal((await api.call('/student/letters', { method: 'POST', body: { typeId: w.old.id, purpose: 'Visa' }, as: 'a' })).code, 'LETTER_REFUSED');
    const hold = await insert("INSERT INTO student_holds (student_id, hold_type, blocks, reason, placed_by) VALUES (:id, 'ACADEMIC', '[\"results\"]', 'Test hold', :user)", { id: w.a, user: api.people.admin.id });
    assert.equal((await api.call('/student/letters', { method: 'POST', body: { typeId: w.paid.id, purpose: 'Visa' }, as: 'a' })).code, 'LETTER_REFUSED');
    await run('DELETE FROM student_holds WHERE id = :hold', { hold });
  });
  test('ST23 a fee makes a voucher at once; without the payment there is no letter', async () => {
    const mine = await api.good('/student/letters', { method: 'POST', body: { typeId: w.paid.id, purpose: 'Visa application' }, as: 'a' }, 201);
    const [letter] = mine.letters; assert.match(letter.letterNo, /^LTR-\d\d-\d{5}$/); assert.equal(letter.fee.amount, 400); assert.equal(letter.fee.isPaid, false); assert.ok(letter.voucherNo);
    assert.equal((await api.call('/student/letters', { method: 'POST', body: { typeId: w.paid.id, purpose: 'Again' }, as: 'a' })).code, 'DUPLICATE');
    const [office] = (await api.good(`/admin/students/letters?search=${letter.letterNo}`, { as: 'affairs' })); const detail = await api.good(`/admin/students/letters/${office.id}`, { as: 'affairs' });
    assert.match(detail.refusal, /not paid/); assert.match(detail.text, /CGPA 3.21/);
    assert.equal((await api.call(`/admin/students/letters/${office.id}/issue`, { method: 'POST', body: { version: office.version }, as: 'affairs' })).code, 'FEE_UNPAID');
    await run('UPDATE invoices SET paid = total, balance = 0, status = \'paid\' WHERE id = :id', { id: office.invoiceId });
    assert.equal((await api.call(`/admin/students/letters/${office.id}/reject`, { method: 'POST', body: { version: office.version, note: 'Wrong purpose' }, as: 'affairs' })).code, 'FEE_PAID');
    w.issued = await api.good(`/admin/students/letters/${office.id}/issue`, { method: 'POST', body: { version: office.version }, as: 'affairs' });
    assert.equal(w.issued.status, 'issued'); w.letter = letter;
  });
  test('ST24 the text is frozen, and the student is told', async () => {
    await run('UPDATE students SET cgpa = 2.00 WHERE id = :id', { id: w.a });
    const paper = await api.good(`/student/letters/${w.letter.publicId}/print`, { as: 'a' });
    assert.match(paper.text, /CGPA 3.21/); assert.match(paper.verifyCode, /^[A-Z2-9]{8}$/);
    assert.equal((await api.call(`/student/letters/${w.letter.publicId}/print`, { as: 'b' })).status, 404);
    const news = await api.good('/student/notifications', { as: 'a' }); assert.equal(news.unread, 1); assert.equal(news.items[0].link, '/student/letters');
    assert.equal((await api.good('/student/notifications/read', { method: 'POST', body: {}, as: 'a' })).unread, 0);
    assert.equal((await api.good('/student/notifications', { as: 'b' })).items.length, 0);
    w.paper = paper;
  });
  test('ST25 the number and the code together prove a letter', async () => {
    assert.equal((await api.good('/public/letters/verify', { method: 'POST', body: { letterNo: w.paper.letterNo, code: w.paper.verifyCode.toLowerCase() }, as: null })).fullName, 'Letter a');
    assert.equal((await api.call('/public/letters/verify', { method: 'POST', body: { letterNo: w.paper.letterNo, code: 'AAAAAAAA' }, as: null })).status, 404);
  });
  test('ST23 a request taken back or rejected cancels its voucher', async () => {
    const mine = await api.good('/student/letters', { method: 'POST', body: { typeId: w.paid.id, purpose: 'Bank account' }, as: 'b' }, 201);
    const after = await api.good(`/student/letters/${mine.letters[0].publicId}/cancel`, { method: 'POST', body: {}, as: 'b' });
    assert.equal(after.letters[0].status, 'cancelled'); assert.equal(after.letters[0].fee.isCancelled, true);
    const counter = await api.good('/admin/students/letters', { method: 'POST', body: { studentId: w.b, typeId: w.free.id, purpose: 'Library of another city' }, as: 'affairs' }, 201);
    assert.equal((await api.good(`/admin/students/letters/${counter.id}/reject`, { method: 'POST', body: { version: counter.version, note: 'Ask your department' }, as: 'affairs' })).status, 'rejected');
  });
});

describe('Support tickets', () => {
  const ask = (body, as = 'a') => api.call('/student/tickets', { method: 'POST', body, as });
  test('TK1, TK2 a ticket reaches only the office it is for', async () => {
    const created = await ask({ category: 'library', subject: 'Book is not renewed', body: 'The renewal button does nothing for me.' });
    assert.equal(created.status, 201); assert.match(created.data.ticketNo, /^TKT-/); w.ticket = created.data;
    const list = await api.good(`/admin/comms/tickets?search=${created.data.ticketNo}`, { as: 'librarian' }); assert.equal(list.tickets.length, 1); assert.deepEqual(list.offices.map((row) => row.value), ['library']); w.ticketId = list.tickets[0].id;
    assert.equal((await api.good(`/admin/comms/tickets?search=${created.data.ticketNo}`, { as: 'affairs' })).tickets.length, 0);
    assert.equal((await api.call(`/admin/comms/tickets/${w.ticketId}`, { as: 'affairs' })).status, 404);
    assert.equal((await api.call('/admin/comms/tickets', { as: 'editor' })).status, 403);
    assert.equal((await api.call(`/student/tickets/${w.ticket.publicId}`, { as: 'b' })).status, 404);
  });
  test('TK4 a note stays inside; the answer reaches the student', async () => {
    await api.good(`/admin/comms/tickets/${w.ticketId}/messages`, { method: 'POST', body: { body: 'The copy has a reservation.', internal: true }, as: 'librarian' }, 201);
    assert.equal((await api.good(`/student/tickets/${w.ticket.publicId}`, { as: 'a' })).messages.length, 1);
    const answered = await api.good(`/admin/comms/tickets/${w.ticketId}/messages`, { method: 'POST', body: { body: 'Someone reserved this book, please bring it back.' }, as: 'librarian' }, 201);
    assert.equal(answered.status, 'answered'); assert.equal(Number(answered.assignedTo), Number(api.people.librarian.id));
    const mine = await api.good(`/student/tickets/${w.ticket.publicId}`, { as: 'a' }); assert.deepEqual(mine.messages.map((row) => row.kind), ['question', 'answer']);
    assert.ok((await api.good('/student/notifications', { as: 'a' })).items.some((row) => row.category === 'ticket'));
  });
  test('TK3, TK5 closed, opened again by the student, and given to another office', async () => {
    assert.equal((await api.good(`/admin/comms/tickets/${w.ticketId}/change`, { method: 'POST', body: { action: 'close' }, as: 'librarian' })).status, 'closed');
    assert.equal((await api.good(`/student/tickets/${w.ticket.publicId}/messages`, { method: 'POST', body: { body: 'I still have a question.' }, as: 'a' }, 201)).status, 'open');
    assert.equal((await api.good('/admin/notifications', { as: 'librarian' })).unread, 1);
    assert.equal((await api.good(`/admin/comms/tickets/${w.ticketId}/change`, { method: 'POST', body: { action: 'move', category: 'fees' }, as: 'librarian' })).moved, true);
    assert.equal((await api.call(`/admin/comms/tickets/${w.ticketId}`, { as: 'librarian' })).status, 404);
    assert.equal((await api.good(`/admin/comms/tickets/${w.ticketId}`)).assignedTo, null);
  });
  test('TK6 at most five open tickets', async () => {
    for (let n = 0; n < 4; n += 1) assert.equal((await ask({ category: 'it', subject: `Question ${n}`, body: 'Please help me with the portal.' })).status, 201);
    assert.equal((await ask({ category: 'it', subject: 'One too many', body: 'Please help me with the portal.' })).code, 'TOO_MANY_OPEN');
  });
});

test('a JS date is stored as the same moment, whatever the clock of the server', async () => {
  const now = new Date(); const [row] = await query('SELECT CAST(:now AS DATETIME(3)) AS stored, TIMESTAMPDIFF(SECOND, :now, NOW(3)) AS age', { now });
  assert.equal(new Date(row.stored).getTime(), now.getTime()); assert.ok(Math.abs(Number(row.age)) < 60);
});
