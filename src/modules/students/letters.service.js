import { randomInt } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';
import { billStudent, cancelInvoice } from '../finance/index.js';
import { notifyStudent } from '../comms/index.js';
import { exec, fail, insertRow, json, mustStudent, notFound, one, publicId, resultsHeld, rows, studentForUser, today } from './shared.js';

/** Student letters and certificates — docs/13 §8.0 ST21–ST25 (A-410), student page S-10. */
const PAY_DAYS = 14;
const CODE_SIGNS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no letters that look like numbers
const verifyCode = () => Array.from({ length: 8 }, () => CODE_SIGNS[randomInt(CODE_SIGNS.length)]).join('');
const field = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const dateText = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const inWords = (value) => (value ? dateText.format(new Date(`${String(value instanceof Date ? value.toISOString() : value).slice(0, 10)}T00:00:00Z`)) : null);

/** ST21 — the words a letter text may contain; each one is filled from the student's record. */
export const PLACEHOLDERS = {
  name: 'Name', fatherName: 'Father’s name', registrationNo: 'Registration number', programme: 'Programme', batch: 'Batch', semester: 'Semester now', admitted: 'Term of admission', cgpa: 'CGPA',
  credits: 'Credits earned', degreeNo: 'Degree number', conferredOn: 'Date of the degree', purpose: 'Purpose',
};
const used = (body) => [...new Set([...body.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]))];

const typeRow = (row) => ({ ...row, statuses: json(row.statuses, []), cleanRecord: Boolean(row.cleanRecord), feeAmount: Number(row.feeAmount), ...(row.letters === undefined ? {} : { letters: Number(row.letters) }) });
export const listTypes = async () => (await rows(`SELECT t.id, t.code, t.name, t.body, t.fee_amount, t.statuses, t.hold_block, t.clean_record, t.status, t.version, (SELECT COUNT(*) FROM student_letters l WHERE l.letter_type_id = t.id) AS letters
  FROM letter_types t ORDER BY t.status, t.name`)).map(typeRow);

export async function saveType(id, input, actor) {
  const unknown = used(input.body).filter((name) => !PLACEHOLDERS[name]);
  if (unknown.length) throw field('body', `Unknown word: {{${unknown[0]}}}`);
  if (await one('SELECT id FROM letter_types WHERE (code = :code OR name = :name) AND id <> :id', { code: input.code, name: input.name, id: id ?? 0 })) throw field('name', 'This code or name is already used');
  const values = { code: input.code, name: input.name, body: input.body, feeAmount: input.feeAmount, statuses: JSON.stringify(input.statuses), holdBlock: input.holdBlock ?? null, cleanRecord: input.cleanRecord ? 1 : 0, status: input.status };
  let saved = id;
  if (!id) saved = await insertRow('letter_types', values);
  else if (!await exec(`UPDATE letter_types SET name = :name, body = :body, fee_amount = :feeAmount, statuses = :statuses, hold_block = :holdBlock, clean_record = :cleanRecord, status = :status, version = version + 1
    WHERE id = :id AND version = :version`, { ...values, id, version: input.version })) throw fail(409, 'VERSION_CONFLICT', 'This letter changed. Reload and try again.');
  await audit({ userId: actor.userId, action: id ? 'update' : 'create', entityType: 'letter_type', entityId: saved, after: { code: input.code, name: input.name, feeAmount: input.feeAmount }, context: actor.context });
  return (await listTypes()).find((row) => Number(row.id) === Number(saved));
}

/** What the placeholders become for one student today. */
async function facts(student, transaction) {
  const row = await one(`SELECT p.name AS programme, b.code AS batch, t.name AS admitted, (SELECT MAX(st.semester_no) FROM student_terms st WHERE st.student_id = s.id AND st.status <> 'frozen') AS semester, d.degree_no, d.conferred_on
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN terms t ON t.id = s.admission_term_id LEFT JOIN degree_conferrals d ON d.student_id = s.id WHERE s.id = :id ORDER BY d.id DESC LIMIT 1`, { id: student.id }, transaction);
  return { name: student.fullName, fatherName: student.fatherName, registrationNo: student.registrationNo, programme: row.programme, batch: row.batch, admitted: row.admitted, semester: row.semester ? String(row.semester) : null,
    cgpa: Number(student.cgpa).toFixed(2), credits: String(Number(student.earnedCredits)), degreeNo: row.degreeNo, conferredOn: inWords(row.conferredOn) };
}
/** ST22 — why this student cannot have this letter now, or null. */
async function refusal(student, type, transaction) {
  if (!type.statuses.includes(student.status)) return `This letter is not for a student who is ${student.status.replace('_', ' ')}.`;
  const holds = await rows('SELECT hold_type, blocks, released_at FROM student_holds WHERE student_id = :id AND released_at IS NULL', { id: student.id }, transaction);
  if (type.holdBlock && holds.some((hold) => json(hold.blocks, []).includes(type.holdBlock))) return `An open hold stops this letter: ${holds.find((hold) => json(hold.blocks, []).includes(type.holdBlock)).holdType.toLowerCase()}.`;
  if (used(type.body).some((name) => ['cgpa', 'credits'].includes(name)) && resultsHeld(holds)) return 'The results are on hold, so a letter with the CGPA cannot be given.';
  if (type.cleanRecord && await one("SELECT id FROM disciplinary_cases WHERE student_id = :id AND status IN ('open', 'decided') LIMIT 1", { id: student.id }, transaction)) return 'A discipline case of this student is not closed.';
  return null;
}
function fill(type, values, purpose) {
  const known = { ...values, purpose };
  const missing = used(type.body).find((name) => !known[name]);
  if (missing) throw fail(409, 'RECORD_INCOMPLETE', `The student record has no ${PLACEHOLDERS[missing].toLowerCase()}. Complete it first.`);
  return type.body.replace(/\{\{(\w+)\}\}/g, (_match, name) => known[name]);
}

const LETTER = `SELECT l.id, l.public_id, l.letter_no, l.student_id, l.purpose, l.addressed_to, l.status, l.body, l.verify_code, l.note, l.version, l.created_at, l.decided_at, l.letter_type_id, t.code AS type_code, t.name AS type_name,
    s.full_name, s.registration_no, s.status AS student_status, p.name AS program_name, p.code AS program_code, u.full_name AS decided_by_name, i.id AS invoice_id, i.total AS fee_amount, i.status AS invoice_status, i.balance AS fee_balance,
    i.paid AS fee_paid, (SELECT v.challan_no FROM challans v WHERE v.invoice_id = i.id AND v.status <> 'void' ORDER BY v.sequence LIMIT 1) AS voucher_no
  FROM student_letters l JOIN letter_types t ON t.id = l.letter_type_id JOIN students s ON s.id = l.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN users u ON u.id = l.decided_by LEFT JOIN invoices i ON i.id = l.invoice_id`;
const shape = ({ feeAmount, feeBalance, feePaid, invoiceStatus, body, verifyCode: code, ...row }) => ({ ...row, fee: row.invoiceId ? { amount: Number(feeAmount), isPaid: invoiceStatus !== 'cancelled' && Number(feeBalance) <= 0, isCancelled: invoiceStatus === 'cancelled', paid: Number(feePaid) } : null });

export async function listLetters({ status, typeId, search } = {}) {
  const list = await rows(`${LETTER} WHERE (:status IS NULL OR l.status = :status) AND (:typeId IS NULL OR l.letter_type_id = :typeId) AND (:search IS NULL OR s.full_name LIKE :pattern OR s.registration_no LIKE :pattern OR l.letter_no LIKE :pattern)
    ORDER BY l.status = 'requested' DESC, COALESCE(l.decided_at, l.created_at) DESC, l.id DESC LIMIT 500`, { status: status ?? null, typeId: typeId ?? null, search: search || null, pattern: `%${search ?? ''}%` });
  return list.map(shape);
}

/** ST23 — a request: a fee makes a voucher at once. `actor.office` = made at the counter for the student. */
async function create(student, { typeId, purpose, addressedTo }, actor) {
  const created = await sequelize.transaction(async (transaction) => {
    await mustStudent(student.id, transaction, true); // one request at a time for one student
    const row = await one("SELECT * FROM letter_types WHERE id = :typeId AND status = 'active'", { typeId }, transaction);
    if (!row) throw field('typeId', 'Choose a letter');
    const type = typeRow(row);
    const why = await refusal(student, type, transaction);
    if (why) throw fail(409, 'LETTER_REFUSED', why);
    if (await one("SELECT id FROM student_letters WHERE student_id = :id AND letter_type_id = :typeId AND status = 'requested' LIMIT 1", { id: student.id, typeId }, transaction)) throw fail(409, 'DUPLICATE', `A request for this letter is already open.`);
    fill(type, await facts(student, transaction), purpose);
    const prefix = `LTR-${today().slice(2, 4)}-`;
    const last = await one('SELECT letter_no FROM student_letters WHERE letter_no LIKE :like ORDER BY letter_no DESC LIMIT 1 FOR UPDATE', { like: `${prefix}%` }, transaction);
    const letterNo = `${prefix}${String(Number(last?.letterNo.slice(prefix.length) ?? 0) + 1).padStart(5, '0')}`;
    const id = await insertRow('student_letters', { publicId: publicId(), letterNo, studentId: student.id, letterTypeId: type.id, purpose, addressedTo: addressedTo ?? null, status: 'requested', verifyCode: verifyCode(), createdBy: actor.userId }, transaction);
    if (type.feeAmount > 0) {
      const due = new Date(Date.parse(today()) + PAY_DAYS * 86_400_000).toISOString().slice(0, 10);
      const invoice = await billStudent({ studentId: student.id, head: 'LETTER', description: `${type.name} ${letterNo}`, amount: type.feeAmount, sourceType: 'student_letter', sourceId: id, dueDate: due }, actor, transaction);
      await exec('UPDATE student_letters SET invoice_id = :invoiceId WHERE id = :id', { invoiceId: invoice.id, id }, transaction);
    }
    return { id, letterNo };
  });
  await audit({ userId: actor.userId, action: 'request', entityType: 'student_letter', entityId: created.id, after: { ...created, typeId, purpose }, context: actor.context });
  return shape(await one(`${LETTER} WHERE l.id = :id`, { id: created.id }));
}
export const createLetter = async ({ studentId, ...input }, actor) => create(await mustStudent(studentId), input, actor);

const openLetter = async (id, version, transaction) => {
  const letter = await one('SELECT * FROM student_letters WHERE id = :id FOR UPDATE', { id }, transaction);
  if (!letter) throw notFound('Letter');
  if (letter.status !== 'requested') throw fail(409, 'INVALID_STATE', `This letter is already ${letter.status}.`);
  if (version !== undefined && Number(letter.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This request changed. Reload and try again.');
  return letter;
};

/** What the office sees before it decides: the finished text, or the reason why it cannot be given. */
export async function getLetter(id) {
  const letter = await one(`${LETTER} WHERE l.id = :id`, { id });
  if (!letter) throw notFound('Letter');
  const row = shape(letter);
  if (letter.status !== 'requested') return { ...row, text: letter.body, refusal: null, ...(letter.status === 'issued' ? { verifyCode: letter.verifyCode } : {}) };
  const type = typeRow(await one('SELECT * FROM letter_types WHERE id = :id', { id: letter.letterTypeId })); const student = await mustStudent(letter.studentId);
  let text = null; let why = await refusal(student, type);
  try { text = fill(type, await facts(student), letter.purpose); } catch (error) { why ??= error.message; }
  if (!why && row.fee && !row.fee.isPaid) why = `The fee of PKR ${row.fee.amount.toLocaleString('en-PK')} is not paid yet.`;
  return { ...row, text, refusal: why };
}

/** ST24 — the text is frozen in the letter, so a later change of the record or of the wording never changes it. */
export async function issueLetter(id, { version }, actor) {
  await sequelize.transaction(async (transaction) => {
    const letter = await openLetter(id, version, transaction);
    const type = typeRow(await one('SELECT * FROM letter_types WHERE id = :id', { id: letter.letterTypeId }, transaction)); const student = await mustStudent(letter.studentId, transaction);
    const why = await refusal(student, type, transaction);
    if (why) throw fail(409, 'LETTER_REFUSED', why);
    if (letter.invoiceId && Number((await one('SELECT balance FROM invoices WHERE id = :id', { id: letter.invoiceId }, transaction)).balance) > 0) throw fail(409, 'FEE_UNPAID', 'The fee of this letter is not paid yet.');
    const body = fill(type, await facts(student, transaction), letter.purpose);
    await exec("UPDATE student_letters SET status = 'issued', body = :body, decided_by = :userId, decided_at = NOW(3), version = version + 1 WHERE id = :id", { id, body, userId: actor.userId }, transaction);
    await notifyStudent(student.id, { category: 'letter', title: `${type.name} is ready`, body: `Letter ${letter.letterNo} can be printed.`, link: '/student/letters' }, transaction);
  });
  await audit({ userId: actor.userId, action: 'issue', entityType: 'student_letter', entityId: id, context: actor.context });
  return getLetter(id);
}

/** Rejected by the office or taken back by the student. An unpaid voucher is cancelled; a paid one must be settled first. */
async function close(letter, status, note, actor) {
  if (letter.invoiceId) {
    const invoice = await one('SELECT id, paid, status, version FROM invoices WHERE id = :id', { id: letter.invoiceId });
    if (invoice.status !== 'cancelled') {
      if (Number(invoice.paid) > 0) throw fail(409, 'FEE_PAID', 'The fee is already paid, so the letter must be issued. Finance can refund the fee.');
      await cancelInvoice(invoice.id, { version: Number(invoice.version), reason: `Letter ${letter.letterNo} ${status}` }, actor);
    }
  }
  const type = await one('SELECT name FROM letter_types WHERE id = :id', { id: letter.letterTypeId });
  await sequelize.transaction(async (transaction) => {
    await openLetter(letter.id, undefined, transaction);
    await exec('UPDATE student_letters SET status = :status, note = :note, decided_by = :userId, decided_at = NOW(3), version = version + 1 WHERE id = :id', { id: letter.id, status, note: note ?? null, userId: actor.userId }, transaction);
    if (status === 'rejected') await notifyStudent(letter.studentId, { category: 'letter', title: `${type.name} was not given`, body: note, link: '/student/letters' }, transaction);
  });
  await audit({ userId: actor.userId, action: status === 'rejected' ? 'reject' : 'cancel', entityType: 'student_letter', entityId: letter.id, after: { note }, context: actor.context });
}
export async function rejectLetter(id, { note, version }, actor) {
  const letter = await sequelize.transaction((transaction) => openLetter(id, version, transaction));
  await close(letter, 'rejected', note, actor);
  return getLetter(id);
}

/** ST25 — the printed sheet carries the number and the check code. */
const printable = async (where, values) => {
  const letter = await one(`${LETTER} WHERE ${where}`, values);
  if (!letter) throw notFound('Letter');
  if (letter.status !== 'issued') throw fail(409, 'INVALID_STATE', 'Only an issued letter can be printed.');
  return { letterNo: letter.letterNo, verifyCode: letter.verifyCode, typeName: letter.typeName, addressedTo: letter.addressedTo, text: letter.body, issuedAt: letter.decidedAt, issuedBy: letter.decidedByName, registrationNo: letter.registrationNo };
};
export const letterPrint = (id) => printable('l.id = :id', { id });

export async function myLetters(userId) {
  const student = await studentForUser(userId);
  const types = (await listTypes()).filter((type) => type.status === 'active' && type.statuses.includes(student.status));
  const list = await Promise.all(types.map(async ({ id, code, name, feeAmount, holdBlock, cleanRecord, body, statuses }) => ({ id, code, name, feeAmount, refusal: await refusal(student, { body, holdBlock, cleanRecord, statuses }) })));
  return { types: list, letters: (await rows(`${LETTER} WHERE l.student_id = :id ORDER BY l.id DESC`, { id: student.id })).map(shape) };
}
export const requestLetter = async (input, actor) => { await create(await studentForUser(actor.userId), input, actor); return myLetters(actor.userId); };
export async function cancelLetter(id, actor) {
  const student = await studentForUser(actor.userId);
  const letter = await one("SELECT * FROM student_letters WHERE public_id = :id AND student_id = :studentId", { id, studentId: student.id });
  if (!letter) throw notFound('Letter');
  if (letter.status !== 'requested') throw fail(409, 'INVALID_STATE', `This letter is already ${letter.status}.`);
  await close(letter, 'cancelled', null, actor);
  return myLetters(actor.userId);
}
export async function ownLetterPrint(id, userId) { const student = await studentForUser(userId); return printable('l.public_id = :id AND l.student_id = :studentId', { id, studentId: student.id }); }

/** ST25 — anybody who holds the paper can check it: number and code together, never a list. */
export async function verifyLetter({ letterNo, code }) {
  const letter = await one(`${LETTER} WHERE l.letter_no = :letterNo AND l.verify_code = :code AND l.status = 'issued'`, { letterNo: letterNo.toUpperCase(), code: code.toUpperCase() });
  if (!letter) throw fail(404, 'NOT_FOUND', 'No letter with this number and code was issued by the university.');
  return { letterNo: letter.letterNo, typeName: letter.typeName, fullName: letter.fullName, registrationNo: letter.registrationNo, programName: letter.programName, issuedAt: letter.decidedAt, text: letter.body };
}
