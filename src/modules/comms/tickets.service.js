import { audit } from '../identity/index.js';
import { publicId } from '../identity/crypto.js';
import { removePrivateFile, storePrivateFile } from '../../shared/files/storage.js';
import { exec, fail, insertRow, notFound, one, rows, today, transaction } from '../teaching/shared.js';
import { notify } from './notifications.service.js';

/** Support tickets — docs/13 §13.2 TK1–TK6 (A-913), student page S-16. */

/** TK1 — each subject belongs to one office: the people who hold this permission. */
export const OFFICES = {
  fees: { label: 'Fees and payments', permission: 'finance.invoices.view' }, records: { label: 'Registration and records', permission: 'students.students.view' }, exams: { label: 'Exams and results', permission: 'exams.schedule.view' },
  library: { label: 'Library', permission: 'library.circulation.view' }, hostel: { label: 'Hostel', permission: 'hostel.applications.view' }, transport: { label: 'Transport', permission: 'transport.routes.view' }, it: { label: 'Portal and IT', permission: 'access.users.view' },
};
export const CATEGORIES = Object.keys(OFFICES);
const MAX_OPEN = 5;
/** The subjects one member of staff works on. */
export const officesOf = (can) => CATEGORIES.filter((key) => can(OFFICES[key].permission));

const TICKET = `SELECT t.id, t.public_id, t.ticket_no, t.requester_id, t.category, t.subject, t.status, t.assigned_to, t.last_message_at, t.created_at, t.closed_at, t.version, u.full_name AS requester_name, s.id AS student_id, s.registration_no, p.code AS program_code,
    a.full_name AS assigned_name, c.full_name AS closed_by_name
  FROM support_tickets t JOIN users u ON u.id = t.requester_id LEFT JOIN students s ON s.user_id = t.requester_id LEFT JOIN programs p ON p.id = s.program_id LEFT JOIN users a ON a.id = t.assigned_to LEFT JOIN users c ON c.id = t.closed_by`;
const messages = async (ticketId, internal, t) => (await rows(`SELECT m.id, m.kind, m.body, m.created_at, m.author_id, u.full_name AS author_name, m.file_id, f.original_name AS file_name, f.mime AS file_mime FROM support_ticket_messages m JOIN users u ON u.id = m.author_id LEFT JOIN files f ON f.id = m.file_id
  WHERE m.ticket_id = :ticketId${internal ? '' : " AND m.kind <> 'note'"} ORDER BY m.id`, { ticketId }, t)).map(({ fileId, fileName, fileMime, ...row }) => ({ ...row, file: fileId ? { name: fileName, isImage: String(fileMime).startsWith('image/') } : null }));
const log = (actor, action, id, after) => audit({ userId: actor.userId, action, entityType: 'support_ticket', entityId: id, after, context: actor.context });

/** The attachment is written before the transaction and taken away again when the message is not saved. */
async function withFile(file, work) {
  const fileId = file ? await storePrivateFile(file, { folder: 'support', ownerType: 'support_ticket' }) : null;
  try { return await work(fileId); } catch (error) { await removePrivateFile(fileId); throw error; }
}

// ── The student (S-16) ──────────────────────────────────────────────────────
const own = async (userId, id, t, lock = '') => { const row = await one(`SELECT * FROM support_tickets WHERE public_id = :id AND requester_id = :userId ${lock}`, { id, userId }, t); if (!row) throw notFound('Ticket'); return row; };
const publicTicket = ({ id: _id, requesterId: _requester, assignedTo: _to, studentId: _student, assignedName, closedByName: _closer, ...row }) => ({ ...row, answeredBy: assignedName });
export const myTickets = async (userId) => ({ categories: CATEGORIES.map((key) => ({ value: key, label: OFFICES[key].label })), tickets: (await rows(`${TICKET} WHERE t.requester_id = :userId ORDER BY t.last_message_at DESC LIMIT 100`, { userId })).map(publicTicket) });
export async function myTicket(userId, id) { const { id: ticketId } = await own(userId, id); return { ...publicTicket(await one(`${TICKET} WHERE t.id = :ticketId`, { ticketId })), messages: (await messages(ticketId, false)).map(({ authorId, ...row }) => ({ ...row, isMine: Number(authorId) === Number(userId) })) }; }

export async function openTicket({ category, subject, body }, file, actor) {
  const ticket = await withFile(file, (fileId) => transaction(async (t) => {
    await one('SELECT id FROM users WHERE id = :id FOR UPDATE', { id: actor.userId }, t);
    const { n } = await one("SELECT COUNT(*) AS n FROM support_tickets WHERE requester_id = :id AND status <> 'closed'", { id: actor.userId }, t);
    if (Number(n) >= MAX_OPEN) throw fail(409, 'TOO_MANY_OPEN', `You have ${MAX_OPEN} open tickets. Close one before you write a new one.`);
    const prefix = `TKT-${today().slice(2, 4)}-`; const last = await one('SELECT ticket_no FROM support_tickets WHERE ticket_no LIKE :like ORDER BY ticket_no DESC LIMIT 1 FOR UPDATE', { like: `${prefix}%` }, t);
    const row = { publicId: publicId(), ticketNo: `${prefix}${String(Number(last?.ticketNo.slice(prefix.length) ?? 0) + 1).padStart(5, '0')}`, requesterId: actor.userId, category, subject, status: 'open', lastMessageAt: new Date() };
    const id = await insertRow('support_tickets', row, t);
    await insertRow('support_ticket_messages', { ticketId: id, authorId: actor.userId, kind: 'question', body, fileId }, t);
    return { id, ...row };
  }));
  await log(actor, 'open', ticket.id, { ticketNo: ticket.ticketNo, category });
  return myTicket(actor.userId, ticket.publicId);
}
/** TK3 — an answer of the student opens the ticket again, also a closed one. */
export async function replyOwn(id, { body }, file, actor) {
  const ticket = await withFile(file, (fileId) => transaction(async (t) => {
    const row = await own(actor.userId, id, t, 'FOR UPDATE');
    await insertRow('support_ticket_messages', { ticketId: row.id, authorId: actor.userId, kind: 'question', body, fileId }, t);
    await exec("UPDATE support_tickets SET status = 'open', closed_by = NULL, closed_at = NULL, last_message_at = NOW(3), version = version + 1 WHERE id = :id", { id: row.id }, t);
    if (row.assignedTo) await notify(row.assignedTo, { portal: 'admin', category: 'ticket', title: `New answer: ${row.subject}`, body, link: `/admin/comms/tickets?open=${row.id}` }, t);
    return row;
  }));
  await log(actor, 'reply', ticket.id);
  return myTicket(actor.userId, id);
}
export async function closeOwn(id, actor) {
  const row = await own(actor.userId, id); if (row.status === 'closed') return myTicket(actor.userId, id);
  await exec("UPDATE support_tickets SET status = 'closed', closed_by = :userId, closed_at = NOW(3), version = version + 1 WHERE id = :id", { id: row.id, userId: actor.userId });
  await log(actor, 'close', row.id); return myTicket(actor.userId, id);
}

// ── The office (A-913) ──────────────────────────────────────────────────────
/** TK2 — a member of staff sees and answers only the subjects of the offices they work for. */
const mine = async (id, offices, t, lock = '') => { const row = await one(`SELECT * FROM support_tickets WHERE id = :id ${lock}`, { id }, t); if (!row || !offices.includes(row.category)) throw notFound('Ticket'); return row; };
export async function listTickets({ status, category, search, own: onlyOwn }, offices, userId) {
  if (!offices.length) return { offices: [], counts: {}, tickets: [] };
  const values = { offices, status: status ?? null, category: category ?? null, userId, search: search || null, pattern: `%${search ?? ''}%` };
  const [tickets, counts] = await Promise.all([
    rows(`${TICKET} WHERE t.category IN (:offices) AND (:category IS NULL OR t.category = :category) AND (:status IS NULL OR t.status = :status)${onlyOwn ? ' AND t.assigned_to = :userId' : ''}
      AND (:search IS NULL OR t.subject LIKE :pattern OR t.ticket_no LIKE :pattern OR u.full_name LIKE :pattern OR s.registration_no LIKE :pattern) ORDER BY ${status === 'open' ? 't.last_message_at' : 't.last_message_at DESC'} LIMIT 200`, values),
    rows('SELECT status, COUNT(*) AS n FROM support_tickets WHERE category IN (:offices) GROUP BY status', { offices }),
  ]);
  return { offices: offices.map((key) => ({ value: key, label: OFFICES[key].label })), counts: Object.fromEntries(counts.map((row) => [row.status, Number(row.n)])), tickets };
}
export async function getTicket(id, offices) {
  await mine(id, offices); const ticket = await one(`${TICKET} WHERE t.id = :id`, { id });
  return { ...ticket, messages: await messages(id, true), categories: CATEGORIES.map((key) => ({ value: key, label: OFFICES[key].label })) };
}
/** TK4 — `internal` is a note for colleagues; the student never receives it. The first answer takes the ticket. */
export async function reply(id, { body, internal, close }, file, offices, actor) {
  await withFile(file, (fileId) => transaction(async (t) => {
    const row = await mine(id, offices, t, 'FOR UPDATE');
    if (Number(row.requesterId) === Number(actor.userId)) throw fail(403, 'SOD_VIOLATION', 'You cannot answer your own ticket.');
    await insertRow('support_ticket_messages', { ticketId: id, authorId: actor.userId, kind: internal ? 'note' : 'answer', body, fileId }, t);
    if (internal) { await exec('UPDATE support_tickets SET version = version + 1 WHERE id = :id', { id }, t); return; }
    await exec(`UPDATE support_tickets SET status = :status, assigned_to = COALESCE(assigned_to, :userId), last_message_at = NOW(3), closed_by = ${close ? ':userId' : 'NULL'}, closed_at = ${close ? 'NOW(3)' : 'NULL'}, version = version + 1 WHERE id = :id`, { id, status: close ? 'closed' : 'answered', userId: actor.userId }, t);
    await notify(row.requesterId, { category: 'ticket', title: `Answer: ${row.subject}`, body, link: `/student/support/${row.publicId}` }, t);
  }));
  await log(actor, internal ? 'note' : close ? 'answer_and_close' : 'answer', id);
  return getTicket(id, offices);
}
/** TK5 — take it, give it to another office, close it, open it again. A ticket that moves is nobody's until someone there takes it. */
export async function change(id, { action, category }, offices, actor) {
  await transaction(async (t) => {
    const row = await mine(id, offices, t, 'FOR UPDATE'); const set = (sql, values = {}) => exec(`UPDATE support_tickets SET ${sql}, version = version + 1 WHERE id = :id`, { id, userId: actor.userId, ...values }, t);
    if (action === 'take') return set('assigned_to = :userId');
    if (action === 'move') { if (category === row.category) throw fail(422, 'VALIDATION_FAILED', 'Choose another office', [{ path: 'category', message: 'Choose another office' }]); await insertRow('support_ticket_messages', { ticketId: id, authorId: actor.userId, kind: 'note', body: `Moved from ${OFFICES[row.category].label} to ${OFFICES[category].label}.` }, t); return set('category = :category, assigned_to = NULL', { category }); }
    if (action === 'close') { if (row.status === 'closed') throw fail(409, 'INVALID_STATE', 'This ticket is already closed.'); await notify(row.requesterId, { category: 'ticket', title: `Closed: ${row.subject}`, body: 'Write again in the ticket if you still need help.', link: `/student/support/${row.publicId}` }, t); return set("status = 'closed', closed_by = :userId, closed_at = NOW(3)"); }
    if (row.status !== 'closed') throw fail(409, 'INVALID_STATE', 'This ticket is already open.');
    return set("status = 'open', closed_by = NULL, closed_at = NULL");
  });
  await log(actor, action, id, category ? { category } : undefined);
  return offices.includes(category ?? '') || action !== 'move' ? getTicket(id, offices) : { id, moved: true };
}

/** TK6 — the attachment of one message, only for the two sides of the ticket; a file of a note only for the office. */
const fileOf = async (ticketId, messageId, internal) => { const file = await one(`SELECT f.path, f.mime FROM support_ticket_messages m JOIN files f ON f.id = m.file_id WHERE m.id = :messageId AND m.ticket_id = :ticketId${internal ? '' : " AND m.kind <> 'note'"}`, { ticketId, messageId }); if (!file) throw notFound('File'); return file; };
export const ownFile = async (userId, id, messageId) => fileOf((await own(userId, id)).id, messageId, false);
export const officeFile = async (id, messageId, offices) => { await mine(id, offices); return fileOf(id, messageId, true); };
