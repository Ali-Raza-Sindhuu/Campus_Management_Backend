import { json } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { notify } from '../comms/index.js';
import { raiseStudentFine } from '../finance/index.js';
import { addDays, dateOnly, exec, fail, insertRow, invalid, notFound, one, rows, today, transaction } from '../teaching/shared.js';

/** Library catalogue and circulation — docs/13 §12.1, rules LB1–LB8. */
const DEFAULTS = { student: { loans: 4, days: 14 }, employee: { loans: 10, days: 30 }, renewals: 2, finePerDay: 20, blockFinesOver: 500, holdDays: 3 };
const log = (actor, action, entityType, entityId, change) => audit({ userId: actor.userId, action, entityType, entityId, after: change, context: actor.context });
const flat = (error) => { if (error?.original?.code === 'ER_DUP_ENTRY') throw fail(409, 'BOOK_ON_LOAN', 'This copy is already on loan.'); throw error; };

export async function policies(t) {
  const row = await one("SELECT value, version FROM settings WHERE `key` = 'library.policies'", {}, t, ['version']);
  const value = json(row?.value, {}) ?? {};
  return { ...DEFAULTS, ...value, version: row?.version ?? 0 };
}
export async function savePolicies({ version, ...value }, actor) {
  const changed = await exec("UPDATE settings SET value = :value, version = version + 1 WHERE `key` = 'library.policies' AND version = :version", { value: JSON.stringify(value), version });
  if (!changed) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed these limits. Reload and try again.');
  await log(actor, 'update', 'library_policies', 0, value);
  return policies();
}

/* ── Catalogue (A-801) ───────────────────────────────────────────────────── */

export const ITEM_TYPES = ['book', 'journal', 'thesis', 'ebook', 'dvd'];
export async function listItems({ q, type, state, page, pageSize }) {
  const where = ['1 = 1'];
  if (q) where.push('(i.title LIKE :like OR i.authors LIKE :like OR i.subjects LIKE :like OR i.isbn = :q OR i.call_number LIKE :like OR i.id IN (SELECT item_id FROM library_copies WHERE barcode = :q OR accession_no = :q))');
  if (type) where.push('i.item_type = :type');
  if (state === 'available') where.push("EXISTS (SELECT 1 FROM library_copies c WHERE c.item_id = i.id AND c.status = 'available')");
  if (state === 'none') where.push("NOT EXISTS (SELECT 1 FROM library_copies c WHERE c.item_id = i.id AND c.status = 'available')");
  if (state === 'waiting') where.push("EXISTS (SELECT 1 FROM library_reservations v WHERE v.item_id = i.id AND v.status = 'waiting')");
  const params = { q, like: `%${q ?? ''}%`, type, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, total, summary] = await Promise.all([
    rows(`SELECT i.id, i.item_type, i.isbn, i.title, i.authors, i.edition, i.year, i.call_number, i.is_public,
        (SELECT COUNT(*) FROM library_copies c WHERE c.item_id = i.id AND c.status <> 'withdrawn') AS copies, (SELECT COUNT(*) FROM library_copies c WHERE c.item_id = i.id AND c.status = 'available') AS available,
        (SELECT COUNT(*) FROM library_reservations v WHERE v.item_id = i.id AND v.status = 'waiting') AS waiting
      FROM library_items i WHERE ${where.join(' AND ')} ORDER BY i.title LIMIT :limit OFFSET :offset`, params, undefined, ['copies', 'available', 'waiting']),
    one(`SELECT COUNT(*) AS n FROM library_items i WHERE ${where.join(' AND ')}`, params, undefined, ['n']),
    one(`SELECT (SELECT COUNT(*) FROM library_items) AS titles, (SELECT COUNT(*) FROM library_copies WHERE status <> 'withdrawn') AS copies, (SELECT COUNT(*) FROM library_loans WHERE returned_on IS NULL) AS on_loan,
      (SELECT COUNT(*) FROM library_loans WHERE returned_on IS NULL AND due_on < :today) AS overdue`, { today: today() }, undefined, ['titles', 'copies', 'onLoan', 'overdue']),
  ]);
  return { rows: list, count: total.n, summary };
}

const WHO = "COALESCE(s.full_name, e.full_name) AS borrower_name, COALESCE(s.registration_no, e.employee_no) AS borrower_no, IF(l.student_id IS NULL, 'employee', 'student') AS borrower_type, COALESCE(l.student_id, l.employee_id) AS borrower_id";
export async function getItem(id) {
  await releaseExpired();
  const item = await one('SELECT * FROM library_items WHERE id = :id', { id }, undefined, ['price', 'version', 'year']);
  if (!item) throw notFound('Title');
  const [copies, history, waiting] = await Promise.all([
    rows(`SELECT c.id, c.accession_no, c.barcode, c.shelf, c.status, c.location_room_id, r.code AS room_code, r.name AS room_name, l.id AS loan_id, l.due_on, ${WHO}
      FROM library_copies c LEFT JOIN rooms r ON r.id = c.location_room_id LEFT JOIN library_loans l ON l.open_copy_id = c.id LEFT JOIN students s ON s.id = l.student_id LEFT JOIN employees e ON e.id = l.employee_id WHERE c.item_id = :id ORDER BY c.accession_no`, { id }),
    rows(`SELECT l.id, l.issued_on, l.due_on, l.returned_on, l.outcome, c.accession_no, ${WHO} FROM library_loans l JOIN library_copies c ON c.id = l.copy_id LEFT JOIN students s ON s.id = l.student_id LEFT JOIN employees e ON e.id = l.employee_id
      WHERE c.item_id = :id ORDER BY l.id DESC LIMIT 20`, { id }),
    rows(`SELECT l.id, l.status, l.ready_until, l.created_at, ${WHO} FROM library_reservations l LEFT JOIN students s ON s.id = l.student_id LEFT JOIN employees e ON e.id = l.employee_id WHERE l.item_id = :id AND l.status IN ('waiting', 'ready') ORDER BY l.id`, { id }),
  ]);
  return { ...item, isPublic: Boolean(item.isPublic), copies: copies.map((copy) => ({ ...copy, borrowerName: copy.loanId ? copy.borrowerName : null })), history, waiting };
}
const FIELDS = ['itemType', 'isbn', 'title', 'authors', 'publisher', 'edition', 'year', 'subjects', 'callNumber', 'language', 'price', 'isPublic'];
const itemRow = (input) => Object.fromEntries(FIELDS.map((key) => [key, key === 'isPublic' ? Number(input.isPublic) : input[key] ?? null]));
export async function createItem({ copies, roomId, shelf, ...input }, actor) {
  if (input.isbn && await one('SELECT id FROM library_items WHERE isbn = :isbn', { isbn: input.isbn })) throw invalid('isbn', 'This ISBN is already in the catalogue. Add copies to that title.');
  const id = await transaction(async (t) => { const itemId = await insertRow('library_items', itemRow(input), t); if (copies) await insertCopies(itemId, { count: copies, roomId, shelf: shelf ?? input.callNumber }, t); return itemId; });
  await log(actor, 'create', 'library_item', id, input);
  return getItem(id);
}
export async function saveItem(id, { version, ...input }, actor) {
  if (input.isbn && await one('SELECT id FROM library_items WHERE isbn = :isbn AND id <> :id', { isbn: input.isbn, id })) throw invalid('isbn', 'Another title has this ISBN.');
  const item = await one('SELECT version FROM library_items WHERE id = :id', { id }, undefined, ['version']);
  if (!item) throw notFound('Title');
  if (item.version !== version) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this title. Reload and try again.');
  await exec('UPDATE library_items SET item_type = :itemType, isbn = :isbn, title = :title, authors = :authors, publisher = :publisher, edition = :edition, year = :year, subjects = :subjects, call_number = :callNumber, language = :language, price = :price, is_public = :isPublic, version = version + 1 WHERE id = :id', { ...itemRow(input), id });
  await log(actor, 'update', 'library_item', id, input);
  return getItem(id);
}
/** LB7 — a title that was ever lent stays, so its history stays readable. */
export async function deleteItem(id, actor) {
  await transaction(async (t) => {
    const item = await one('SELECT id, title FROM library_items WHERE id = :id FOR UPDATE', { id }, t);
    if (!item) throw notFound('Title');
    if (await one('SELECT l.id FROM library_loans l JOIN library_copies c ON c.id = l.copy_id WHERE c.item_id = :id LIMIT 1', { id }, t) || await one('SELECT id FROM library_reservations WHERE item_id = :id LIMIT 1', { id }, t)) throw fail(409, 'IN_USE', 'This title has been lent or reserved, so it stays. Withdraw its copies and hide it from the website instead.');
    await exec('DELETE FROM library_copies WHERE item_id = :id', { id }, t); await exec('DELETE FROM library_items WHERE id = :id', { id }, t);
  });
  await log(actor, 'delete', 'library_item', id, {});
}

async function insertCopies(itemId, { count, roomId, shelf }, t) {
  if (roomId && !await one("SELECT r.id FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE r.id = :roomId AND b.building_type = 'library' AND r.deleted_at IS NULL", { roomId }, t)) throw invalid('roomId', 'Choose a room of the library.');
  // One series for all titles: the setting row is the lock, so two people adding at once never get the same number.
  await one("SELECT id FROM settings WHERE `key` = 'library.policies' FOR UPDATE", {}, t);
  const last = await one("SELECT COALESCE(MAX(CAST(SUBSTRING(accession_no, 5) AS UNSIGNED)), 0) AS n FROM library_copies WHERE accession_no LIKE 'NBU-%'", {}, t, ['n']);
  for (let index = 1; index <= count; index += 1) { const no = String(last.n + index).padStart(6, '0'); await insertRow('library_copies', { itemId, accessionNo: `NBU-${no}`, barcode: `NB${no}`, locationRoomId: roomId ?? null, shelf: shelf?.slice(0, 40) ?? null, status: 'available' }, t); }
}
export async function addCopies(itemId, input, actor) {
  await transaction(async (t) => { if (!await one('SELECT id FROM library_items WHERE id = :itemId FOR UPDATE', { itemId }, t)) throw notFound('Title'); await insertCopies(itemId, input, t); for (let index = 0; index < input.count; index += 1) await offerNext(itemId, null, t); });
  await log(actor, 'add_copies', 'library_item', itemId, input);
  return getItem(itemId);
}
export async function saveCopy(id, { status, roomId, shelf }, actor) {
  const itemId = await transaction(async (t) => {
    const copy = await one('SELECT * FROM library_copies WHERE id = :id FOR UPDATE', { id }, t);
    if (!copy) throw notFound('Copy');
    if (status !== copy.status && ['on_loan', 'reserved'].includes(copy.status)) throw fail(409, 'INVALID_STATE', copy.status === 'on_loan' ? 'This copy is on loan. Take it back at the desk first.' : 'This copy is kept for a reader. Cancel that reservation first.');
    if (status !== copy.status && ['on_loan', 'reserved'].includes(status)) throw fail(409, 'INVALID_STATE', 'Lend or reserve a copy at the desk.');
    if (roomId && !await one("SELECT r.id FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE r.id = :roomId AND b.building_type = 'library'", { roomId }, t)) throw invalid('roomId', 'Choose a room of the library.');
    await exec('UPDATE library_copies SET status = :status, location_room_id = :roomId, shelf = :shelf WHERE id = :id', { id, status, roomId: roomId ?? null, shelf: shelf ?? null }, t);
    if (status === 'available' && copy.status !== 'available') await offerNext(copy.itemId, id, t);
    return copy.itemId;
  });
  await log(actor, 'update', 'library_copy', id, { status, roomId, shelf });
  return getItem(itemId);
}

/* ── Readers ─────────────────────────────────────────────────────────────── */

/** LB2 — every active student and employee is a reader; there is no separate membership. */
export async function findReaders(q) {
  const params = { q, like: `%${q}%` };
  const [students, employees] = await Promise.all([
    rows("SELECT s.id, 'student' AS type, s.full_name AS name, s.registration_no AS no, p.code AS detail, s.status FROM students s JOIN programs p ON p.id = s.program_id WHERE s.registration_no LIKE :like OR s.full_name LIKE :like OR s.id = (SELECT student_id FROM id_cards WHERE card_no = :q LIMIT 1) ORDER BY s.registration_no = :q DESC, s.full_name LIMIT 6", params),
    rows("SELECT e.id, 'employee' AS type, e.full_name AS name, e.employee_no AS no, d.name AS detail, e.status FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.employee_no LIKE :like OR e.full_name LIKE :like ORDER BY e.employee_no = :q DESC, e.full_name LIMIT 6", params),
  ]);
  return [...students, ...employees];
}
const column = (type) => (type === 'student' ? 'student_id' : 'employee_id');
const owner = (type, id) => ({ studentId: type === 'student' ? id : null, employeeId: type === 'employee' ? id : null });
/** Library fines not yet paid: not billed, or billed on an invoice that still has a balance. */
const UNPAID = "f.fine_type = 'library' AND (f.status = 'pending' OR (f.status = 'invoiced' AND EXISTS (SELECT 1 FROM invoice_lines n JOIN invoices i ON i.id = n.invoice_id WHERE n.id = f.invoice_line_id AND i.status <> 'cancelled' AND i.balance > 0)))";

export async function reader(type, id, t) {
  const person = type === 'student'
    ? await one("SELECT s.id, s.full_name AS name, s.registration_no AS no, s.status, s.phone, p.name AS detail, s.photo_file_id AS photo_version FROM students s JOIN programs p ON p.id = s.program_id WHERE s.id = :id", { id }, t)
    : await one('SELECT e.id, e.full_name AS name, e.employee_no AS no, e.status, e.phone, d.name AS detail FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = :id', { id }, t);
  if (!person) throw notFound('Reader');
  const limits = await policies(t); const day = today();
  const [loans, reservations, fines] = await Promise.all([
    rows(`SELECT l.id, l.issued_on, l.due_on, l.renew_count, c.accession_no, c.barcode, i.id AS item_id, i.title, i.authors, (SELECT COUNT(*) FROM library_reservations v WHERE v.item_id = i.id AND v.status = 'waiting') AS waiting
      FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_items i ON i.id = c.item_id WHERE l.${column(type)} = :id AND l.returned_on IS NULL ORDER BY l.due_on, l.id`, { id }, t, ['renewCount', 'waiting']),
    rows(`SELECT v.id, v.status, v.ready_until, v.created_at, i.id AS item_id, i.title, i.authors, c.accession_no, (SELECT COUNT(*) FROM library_reservations w WHERE w.item_id = v.item_id AND w.status = 'waiting' AND w.id <= v.id) AS place
      FROM library_reservations v JOIN library_items i ON i.id = v.item_id LEFT JOIN library_copies c ON c.id = v.copy_id WHERE v.${column(type)} = :id AND v.status IN ('waiting', 'ready') ORDER BY v.id`, { id }, t, ['place']),
    type === 'student' ? rows(`SELECT f.id, f.amount, f.reason, f.status, f.created_at FROM fines f WHERE f.student_id = :id AND ${UNPAID} ORDER BY f.id`, { id }, t, ['amount']) : [],
  ]);
  const list = loans.map((loan) => { const late = Math.max(0, daysBetween(loan.dueOn, day)); return { ...loan, daysLate: late, fineSoFar: type === 'student' ? late * limits.finePerDay : 0, renewBlock: renewBlock(loan, limits, day) }; });
  const unpaid = fines.reduce((sum, fine) => sum + fine.amount, 0); const blocks = [];
  if (person.status !== 'active') blocks.push(`${type === 'student' ? 'The student' : 'The employee'} is not active.`);
  if (list.some((loan) => loan.daysLate)) blocks.push('A book is overdue. Take it back first.');
  if (unpaid > limits.blockFinesOver) blocks.push(`Library fines of PKR ${unpaid.toLocaleString('en-PK')} are not paid.`);
  if (list.length >= limits[type].loans) blocks.push(`The limit of ${limits[type].loans} books is reached.`);
  return { ...person, type, limit: limits[type], loans: list, reservations, fines, unpaid, blocks };
}
const daysBetween = (from, to) => Math.round((new Date(`${dateOnly(to)}T00:00:00Z`) - new Date(`${dateOnly(from)}T00:00:00Z`)) / 86_400_000);
/** LB4 — why a loan cannot be renewed, or null. */
function renewBlock(loan, limits, day) {
  if (dateOnly(loan.dueOn) < day) return 'Overdue: return it first';
  if (loan.renewCount >= limits.renewals) return `Renewed ${loan.renewCount} times already`;
  if (loan.waiting) return 'Another reader is waiting';
  return null;
}

/* ── Desk (A-802) ────────────────────────────────────────────────────────── */

const copyByCode = (code, t) => one('SELECT c.id, c.item_id, c.status, c.accession_no, i.title, i.price, i.item_type FROM library_copies c JOIN library_items i ON i.id = c.item_id WHERE c.barcode = :code OR c.accession_no = :code FOR UPDATE', { code: code.trim() }, t, ['price']);
/** LB1, LB2, LB3 — hand a copy to a reader. */
export async function issue({ readerType, readerId, code }, actor) {
  await releaseExpired();
  const result = await transaction(async (t) => {
    await one(`SELECT id FROM ${readerType === 'student' ? 'students' : 'employees'} WHERE id = :readerId FOR UPDATE`, { readerId }, t);
    const person = await reader(readerType, readerId, t);
    if (person.blocks.length) throw fail(409, 'READER_BLOCKED', person.blocks.join(' '));
    const copy = await copyByCode(code, t);
    if (!copy) throw invalid('code', 'No copy has this barcode.');
    if (copy.status === 'on_loan') throw fail(409, 'BOOK_ON_LOAN', 'This copy is already on loan.');
    const kept = await one(`SELECT id, copy_id, student_id, employee_id FROM library_reservations WHERE item_id = :itemId AND ${column(readerType)} = :readerId AND status IN ('waiting', 'ready') FOR UPDATE`, { itemId: copy.itemId, readerId }, t);
    if (copy.status === 'reserved' && Number(kept?.copyId) !== Number(copy.id)) throw fail(409, 'RESERVED', 'This copy is kept for another reader.');
    if (!['available', 'reserved'].includes(copy.status)) throw fail(409, 'INVALID_STATE', `This copy is marked as ${copy.status}.`);
    const limits = await policies(t); const day = today(); const dueOn = addDays(day, limits[readerType].days);
    const id = await insertRow('library_loans', { copyId: copy.id, ...owner(readerType, readerId), issuedOn: day, dueOn, issuedBy: actor.userId }, t).catch(flat);
    await exec("UPDATE library_copies SET status = 'on_loan' WHERE id = :id", { id: copy.id }, t);
    if (kept) {
      await exec("UPDATE library_reservations SET status = 'collected', closed_at = NOW(3) WHERE id = :id", { id: kept.id }, t);
      // Another copy was kept for them: it goes to the next reader.
      if (kept.copyId && Number(kept.copyId) !== Number(copy.id)) await freeCopy(copy.itemId, kept.copyId, t);
    }
    return { id, title: copy.title, accessionNo: copy.accessionNo, dueOn };
  });
  await log(actor, 'issue', 'library_loan', result.id, { readerType, readerId, ...result });
  return { ...result, reader: await reader(readerType, readerId) };
}

/** LB5 — take a copy back. `condition`: good, damaged or lost. Students pay for late days, and the price for a lost book. */
export async function takeBack({ code, condition = 'good', charge, note }, actor) {
  await releaseExpired();
  const result = await transaction(async (t) => {
    const copy = await copyByCode(code, t);
    if (!copy) throw invalid('code', 'No copy has this barcode.');
    const loan = await one('SELECT * FROM library_loans WHERE open_copy_id = :id FOR UPDATE', { id: copy.id }, t);
    if (!loan) throw fail(409, 'NOT_ON_LOAN', 'This copy is not on loan.');
    const limits = await policies(t); const day = today(); const late = Math.max(0, daysBetween(loan.dueOn, day));
    if (condition !== 'good' && loan.studentId && charge === undefined) throw invalid('charge', 'Enter what the student pays, or 0.');
    const lateFine = late * limits.finePerDay; const total = loan.studentId ? lateFine + (condition === 'good' ? 0 : charge) : 0;
    const parts = [late ? `${late} ${late === 1 ? 'day' : 'days'} late` : null, condition === 'good' ? null : `returned ${condition}`.replace('returned lost', 'lost')].filter(Boolean).join(', ');
    const fine = total > 0 ? await raiseStudentFine({ studentId: loan.studentId, type: 'library', amount: total, reason: `${copy.title} (${copy.accessionNo}): ${parts}`.slice(0, 1000), sourceType: 'library_loan', sourceId: loan.id }, actor, t) : null;
    await exec('UPDATE library_loans SET returned_on = :day, outcome = :outcome, note = :note, fine_id = :fineId, received_by = :userId WHERE id = :id', { day, outcome: condition === 'good' ? 'returned' : condition, note: note ?? null, fineId: fine?.id ?? null, userId: actor.userId, id: loan.id }, t);
    let next = null;
    if (condition === 'good') next = await freeCopy(copy.itemId, copy.id, t);
    else await exec('UPDATE library_copies SET status = :condition WHERE id = :id', { condition, id: copy.id }, t);
    return { id: loan.id, title: copy.title, accessionNo: copy.accessionNo, daysLate: late, fine: total, condition, keptFor: next, readerType: loan.studentId ? 'student' : 'employee', readerId: loan.studentId ?? loan.employeeId };
  });
  await log(actor, 'return', 'library_loan', result.id, result);
  return { ...result, reader: await reader(result.readerType, result.readerId) };
}

/** LB4. `own`: { type, id } when the reader renews in the portal. */
export async function renew(loanId, actor, own) {
  const dueOn = await transaction(async (t) => {
    const loan = await one("SELECT l.*, (SELECT COUNT(*) FROM library_reservations v JOIN library_copies c ON c.item_id = v.item_id WHERE c.id = l.copy_id AND v.status = 'waiting') AS waiting FROM library_loans l WHERE l.id = :loanId FOR UPDATE", { loanId }, t, ['renewCount', 'waiting']);
    if (!loan || loan.returnedOn || (own && Number(own.type === 'student' ? loan.studentId : loan.employeeId) !== Number(own.id))) throw notFound('Loan');
    const limits = await policies(t); const day = today(); const block = renewBlock(loan, limits, day);
    if (block) throw fail(409, 'CANNOT_RENEW', `${block}.`);
    const next = addDays(day, limits[loan.studentId ? 'student' : 'employee'].days);
    if (next <= dateOnly(loan.dueOn)) throw fail(409, 'CANNOT_RENEW', 'It was lent today, so the date would not change.');
    await exec('UPDATE library_loans SET due_on = :next, renew_count = renew_count + 1 WHERE id = :loanId', { next, loanId }, t);
    return next;
  });
  await log(actor, 'renew', 'library_loan', loanId, { dueOn });
  return { id: loanId, dueOn };
}

const LOANS = 'FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_items i ON i.id = c.item_id LEFT JOIN students s ON s.id = l.student_id LEFT JOIN employees e ON e.id = l.employee_id';
export async function listLoans({ q, state, page, pageSize }) {
  const day = today(); const search = q ? 'AND (i.title LIKE :like OR s.full_name LIKE :like OR e.full_name LIKE :like OR s.registration_no LIKE :like OR e.employee_no LIKE :like OR c.barcode = :q OR c.accession_no = :q)' : '';
  const states = { open: 'l.returned_on IS NULL', overdue: 'l.returned_on IS NULL AND l.due_on < :day', soon: 'l.returned_on IS NULL AND l.due_on BETWEEN :day AND :soon', returned: 'l.returned_on IS NOT NULL' };
  const params = { q, like: `%${q ?? ''}%`, day, soon: addDays(day, 3), limit: pageSize, offset: (page - 1) * pageSize };
  const [list, counts, limits] = await Promise.all([
    rows(`SELECT l.id, l.issued_on, l.due_on, l.returned_on, l.renew_count, l.outcome, c.accession_no, c.barcode, i.id AS item_id, i.title, COALESCE(s.phone, e.phone) AS phone, f.amount AS fine, ${WHO} ${LOANS} LEFT JOIN fines f ON f.id = l.fine_id
      WHERE ${states[state]} ${search} ORDER BY ${state === 'returned' ? 'l.returned_on DESC, l.id DESC' : 'l.due_on, l.id'} LIMIT :limit OFFSET :offset`, params, undefined, ['renewCount', 'fine']),
    one(`SELECT ${Object.entries(states).map(([key, sql]) => `COALESCE(SUM(${sql}), 0) AS ${key === 'open' ? 'open_loans' : key}`).join(', ')} ${LOANS} WHERE 1 = 1 ${search}`, params, undefined, ['openLoans', 'overdue', 'soon', 'returned']),
    policies(),
  ]);
  const { openLoans, ...rest } = counts; const summary = { open: openLoans, ...rest };
  return { rows: list.map((row) => { const daysLate = Math.max(0, daysBetween(row.dueOn, row.returnedOn ?? day)); return { ...row, daysLate, fine: row.returnedOn ? row.fine : row.borrowerType === 'student' ? daysLate * limits.finePerDay : null }; }), count: summary[state], summary };
}

/* ── Reservations ────────────────────────────────────────────────────────── */

/** LB6 — a copy that comes free is kept for the first reader waiting, for some days; otherwise it goes on the shelf. */
async function offerNext(itemId, copyId, t) {
  const first = await one("SELECT id FROM library_reservations WHERE item_id = :itemId AND status = 'waiting' ORDER BY id LIMIT 1 FOR UPDATE", { itemId }, t);
  const next = first && await one('SELECT v.id, v.student_id, i.title, COALESCE(s.full_name, e.full_name) AS name, COALESCE(s.user_id, e.user_id) AS user_id FROM library_reservations v JOIN library_items i ON i.id = v.item_id LEFT JOIN students s ON s.id = v.student_id LEFT JOIN employees e ON e.id = v.employee_id WHERE v.id = :id', { id: first.id }, t);
  if (!next) return null;
  const free = copyId ? { id: copyId } : await one("SELECT id FROM library_copies WHERE item_id = :itemId AND status = 'available' ORDER BY id LIMIT 1 FOR UPDATE", { itemId }, t);
  if (!free) return null;
  const readyUntil = addDays(today(), (await policies(t)).holdDays);
  await exec("UPDATE library_reservations SET status = 'ready', copy_id = :copyId, ready_until = :readyUntil WHERE id = :id", { copyId: free.id, readyUntil, id: next.id }, t);
  await exec("UPDATE library_copies SET status = 'reserved' WHERE id = :id", { id: free.id }, t);
  const portal = next.studentId ? 'student' : 'teacher';
  await notify(next.userId, { portal, category: 'library', title: 'Your reserved book is ready', body: `${next.title}, kept until ${readyUntil}`, link: `/${portal}/library` }, t);
  return { name: next.name, until: readyUntil };
}
async function freeCopy(itemId, copyId, t) {
  await exec("UPDATE library_copies SET status = 'available' WHERE id = :copyId", { copyId }, t);
  return offerNext(itemId, copyId, t);
}
/** Kept copies that nobody collected go to the next reader. Runs before the desk and lists read, so no timer is needed. */
export async function releaseExpired() {
  const late = await rows("SELECT id FROM library_reservations WHERE status = 'ready' AND ready_until < :day ORDER BY id", { day: today() });
  for (const { id } of late) await transaction(async (t) => { const row = await one("SELECT id, item_id, copy_id FROM library_reservations WHERE id = :id AND status = 'ready' FOR UPDATE", { id }, t); if (!row) return; await exec("UPDATE library_reservations SET status = 'expired', closed_at = NOW(3) WHERE id = :id", { id }, t); await freeCopy(row.itemId, row.copyId, t); });
}
export async function reserve({ readerType, readerId, itemId }, actor) {
  await releaseExpired();
  const id = await transaction(async (t) => {
    const item = await one("SELECT i.id, (SELECT COUNT(*) FROM library_copies c WHERE c.item_id = i.id AND c.status = 'available') AS available, (SELECT COUNT(*) FROM library_copies c WHERE c.item_id = i.id AND c.status IN ('on_loan', 'reserved')) AS out_copies FROM library_items i WHERE i.id = :itemId FOR UPDATE", { itemId }, t, ['available', 'outCopies']);
    if (!item) throw notFound('Title');
    if (item.available) throw fail(409, 'AVAILABLE', 'A copy is on the shelf. It can be borrowed now.');
    if (!item.outCopies) throw fail(409, 'INVALID_STATE', 'The library has no copy that will come back.');
    const person = await reader(readerType, readerId, t);
    if (person.status !== 'active') throw fail(409, 'READER_BLOCKED', person.blocks[0]);
    if (person.unpaid > (await policies(t)).blockFinesOver) throw fail(409, 'READER_BLOCKED', 'Library fines must be paid first.');
    if (person.loans.some((loan) => Number(loan.itemId) === Number(itemId))) throw fail(409, 'INVALID_STATE', 'The reader already has this book.');
    if (person.reservations.some((row) => Number(row.itemId) === Number(itemId))) throw fail(409, 'INVALID_STATE', 'It is already reserved for this reader.');
    if (person.reservations.length >= person.limit.loans) throw fail(409, 'LIMIT_REACHED', `At most ${person.limit.loans} reservations at a time.`);
    return insertRow('library_reservations', { itemId, ...owner(readerType, readerId) }, t);
  });
  await log(actor, 'reserve', 'library_reservation', id, { readerType, readerId, itemId });
  return { id };
}
export async function cancelReservation(id, actor, own) {
  await transaction(async (t) => {
    const row = await one('SELECT * FROM library_reservations WHERE id = :id FOR UPDATE', { id }, t);
    if (!row || (own && Number(own.type === 'student' ? row.studentId : row.employeeId) !== Number(own.id))) throw notFound('Reservation');
    if (!['waiting', 'ready'].includes(row.status)) throw fail(409, 'INVALID_STATE', 'This reservation is already closed.');
    await exec("UPDATE library_reservations SET status = 'cancelled', closed_at = NOW(3) WHERE id = :id", { id }, t);
    if (row.copyId) await freeCopy(row.itemId, row.copyId, t);
  });
  await log(actor, 'cancel', 'library_reservation', id, {});
  return { id };
}
export async function listReservations() {
  await releaseExpired();
  return rows(`SELECT l.id, l.status, l.ready_until, l.created_at, l.item_id, i.title, c.accession_no, r.name AS room_name, COALESCE(s.phone, e.phone) AS phone, ${WHO}, (SELECT MIN(x.due_on) FROM library_loans x JOIN library_copies k ON k.id = x.copy_id WHERE k.item_id = l.item_id AND x.returned_on IS NULL) AS next_due
    FROM library_reservations l JOIN library_items i ON i.id = l.item_id LEFT JOIN library_copies c ON c.id = l.copy_id LEFT JOIN rooms r ON r.id = c.location_room_id LEFT JOIN students s ON s.id = l.student_id LEFT JOIN employees e ON e.id = l.employee_id
    WHERE l.status IN ('waiting', 'ready') ORDER BY l.status = 'ready' DESC, l.item_id, l.id`);
}
export const libraryRooms = () => rows("SELECT r.id, r.code, r.name FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE b.building_type = 'library' AND r.deleted_at IS NULL ORDER BY r.code");

/* ── Portals and clearance ───────────────────────────────────────────────── */

export async function ownReader(userId, type) {
  const row = await one(type === 'student' ? 'SELECT id FROM students WHERE user_id = :userId' : 'SELECT id FROM employees WHERE user_id = :userId', { userId });
  if (!row) throw fail(403, 'PORTAL_FORBIDDEN', 'No record is linked to this account.');
  return { type, id: Number(row.id) };
}
export async function myLibrary(userId, type) {
  await releaseExpired();
  const own = await ownReader(userId, type); const { phone, photoVersion, blocks, ...person } = await reader(type, own.id); const { finePerDay, renewals, holdDays } = await policies();
  const history = await rows(`SELECT l.id, l.issued_on, l.returned_on, l.outcome, i.title, i.authors, f.amount AS fine FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_items i ON i.id = c.item_id LEFT JOIN fines f ON f.id = l.fine_id WHERE l.${column(type)} = :id AND l.returned_on IS NOT NULL ORDER BY l.returned_on DESC, l.id DESC LIMIT 30`, { id: own.id }, undefined, ['fine']);
  return { ...person, blocks: blocks.map((text) => text.replace('Take it back first', 'Return it first')), history, rules: { finePerDay, renewals, holdDays } };
}
/** Search in the portal: what can be borrowed now, and what this reader already has. */
export async function searchForReader(userId, type, { q, page, pageSize }) {
  const own = await ownReader(userId, type); const { rows: list, count } = await listItems({ q, page, pageSize });
  const person = await reader(type, own.id); const has = (part) => new Set(person[part].map((row) => Number(row.itemId))); const loans = has('loans'); const reserved = has('reservations');
  const shelves = list.length ? await rows("SELECT c.item_id, MIN(r.name) AS room_name FROM library_copies c JOIN rooms r ON r.id = c.location_room_id WHERE c.item_id IN (:ids) AND c.status = 'available' GROUP BY c.item_id", { ids: list.map((row) => row.id) }) : [];
  return { rows: list.filter((row) => row.isPublic).map((row) => ({ ...row, roomName: shelves.find((shelf) => Number(shelf.itemId) === Number(row.id))?.roomName ?? null, mine: loans.has(Number(row.id)) ? 'loan' : reserved.has(Number(row.id)) ? 'reserved' : null })), count };
}
/** LB8 — why the library cannot clear a student, or null. Used by Students (ST14). */
export async function clearanceBlock(studentId, t) {
  const open = await one('SELECT COUNT(*) AS n FROM library_loans WHERE student_id = :studentId AND returned_on IS NULL', { studentId }, t, ['n']);
  if (open.n) return `The student still has ${open.n} library ${open.n === 1 ? 'book' : 'books'}.`;
  const fines = await one(`SELECT COALESCE(SUM(f.amount), 0) AS amount FROM fines f WHERE f.student_id = :studentId AND ${UNPAID}`, { studentId }, t, ['amount']);
  return fines.amount > 0 ? `Library fines of PKR ${fines.amount.toLocaleString('en-PK')} are not paid.` : null;
}
