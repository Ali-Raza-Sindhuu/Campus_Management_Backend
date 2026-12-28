import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { raiseStudentFine, studentFinanceAccount } from '../finance/index.js';
import { clearanceBlock as libraryBlock } from '../library/index.js';
import { clearanceBlock as hostelBlock } from '../hostel/index.js';
import { clearanceBlock as transportBlock } from '../transport/index.js';
import { CLEARANCE_OFFICES, assertSod, exec, fail, insertRow, json, mustStudent, notFound, one, publicId, regulations, rows, setStatus, studentForUser, today } from './shared.js';

/** Holds, discipline, ID cards and clearance — docs/13 ST11–ST14. */

async function inTransaction(work) {
  const transaction = await sequelize.transaction();
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

// ── Holds (ST11) ────────────────────────────────────────────────────────────

export async function listHolds({ active } = {}) {
  const list = await rows(`SELECT h.id, h.student_id, h.hold_type, h.blocks, h.reason, h.placed_at, h.released_at, s.registration_no, s.full_name, p.code AS program_code,
    pu.full_name AS placed_by_name, ru.full_name AS released_by_name FROM student_holds h JOIN students s ON s.id = h.student_id JOIN programs p ON p.id = s.program_id
    LEFT JOIN users pu ON pu.id = h.placed_by LEFT JOIN users ru ON ru.id = h.released_by ${active ? 'WHERE h.released_at IS NULL' : ''}
    ORDER BY h.released_at IS NULL DESC, h.placed_at DESC LIMIT 1000`);
  return list.map((row) => ({ ...row, blocks: json(row.blocks, []) }));
}

export async function placeHold(studentId, { holdType, blocks, reason }, actor, transaction) {
  await mustStudent(studentId, transaction);
  if (await one('SELECT id FROM student_holds WHERE student_id = :studentId AND hold_type = :holdType AND released_at IS NULL', { studentId, holdType }, transaction)) {
    throw fail(409, 'DUPLICATE', `This student already has an active ${holdType.toLowerCase()} hold.`);
  }
  const id = await insertRow('student_holds', { studentId, holdType, blocks, reason, placedBy: actor.userId }, transaction);
  await notifyStudent(studentId, { category: 'record', title: `Hold on your record: ${holdType.toLowerCase()}`, body: reason, link: '/student/requests' }, transaction);
  await audit({ userId: actor.userId, action: 'place_hold', entityType: 'student_hold', entityId: id, after: { studentId, holdType, blocks, reason }, context: actor.context });
  return { id };
}

export async function releaseHold(id, { note } = {}, actor) {
  const hold = await one('SELECT id, hold_type, student_id FROM student_holds WHERE id = :id AND released_at IS NULL', { id });
  if (!hold) throw notFound('Active hold');
  if (hold.holdType === 'FINANCE') {
    const account = await studentFinanceAccount(hold.studentId).catch(() => null);
    if (account && Number(account.overdue) > 0) throw fail(409, 'BALANCE_DUE', `This finance hold stays until the overdue balance of PKR ${Number(account.overdue).toLocaleString('en-PK')} is paid.`);
  }
  await exec('UPDATE student_holds SET released_by = :userId, released_at = NOW(3) WHERE id = :id', { id, userId: actor.userId });
  await audit({ userId: actor.userId, action: 'release_hold', entityType: 'student_hold', entityId: id, before: { holdType: hold.holdType }, after: { note }, context: actor.context });
  return { id, released: true };
}

// ── Discipline (ST12) ───────────────────────────────────────────────────────

export async function listDiscipline() {
  return rows(`SELECT d.id, d.case_no, d.student_id, d.incident_date, d.description, d.committee, d.decision, d.penalty, d.penalty_type, d.fine_amount, d.suspension_until,
    d.status, d.decided_on, d.version, d.created_at, s.registration_no, s.full_name, s.status AS student_status, p.code AS program_code,
    ou.full_name AS opened_by_name, ou.username AS opened_by_username, du.full_name AS decided_by_name, d.opened_by
    FROM disciplinary_cases d JOIN students s ON s.id = d.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN users ou ON ou.id = d.opened_by LEFT JOIN users du ON du.id = d.decided_by
    ORDER BY d.status = 'closed', d.incident_date DESC`, {}, undefined, ['fineAmount']).then((list) => list.map((row) => ({ ...row, committee: json(row.committee, []) })));
}

export async function openCase({ studentId, incidentDate, description }, actor) {
  await mustStudent(studentId);
  const year = String(incidentDate).slice(0, 4);
  const id = await inTransaction(async (transaction) => {
    const last = await one('SELECT COUNT(*) AS n FROM disciplinary_cases WHERE case_no LIKE :like', { like: `DC-${year}-%` }, transaction, ['n']);
    return insertRow('disciplinary_cases', { caseNo: `DC-${year}-${String(Number(last.n) + 1).padStart(4, '0')}`, studentId, incidentDate, description, status: 'open', openedBy: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'open', entityType: 'disciplinary_case', entityId: id, after: { studentId, incidentDate }, context: actor.context });
  return { id };
}

/** Decide a case; the penalty's effects run in the same transaction. */
export async function decideCase(id, input, actor) {
  const result = await inTransaction(async (transaction) => {
    const dcase = await one('SELECT * FROM disciplinary_cases WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!dcase) throw notFound('Discipline case');
    if (Number(dcase.version) !== Number(input.version)) throw fail(409, 'VERSION_CONFLICT', 'This case changed. Reload and try again.');
    if (dcase.status !== 'open') throw fail(409, 'INVALID_STATE', 'Only an open case can be decided.');
    assertSod(dcase.openedBy, actor, 'You opened this case, so another member of the committee must record the decision.');
    const student = await mustStudent(dcase.studentId, transaction, true);
    const effects = {};
    if (input.penaltyType === 'fine') {
      const fine = await raiseStudentFine({ studentId: student.id, type: 'discipline', amount: input.fineAmount, reason: `Discipline case ${dcase.caseNo}: ${input.penalty}`.slice(0, 1000), sourceType: 'disciplinary_case', sourceId: id }, actor, transaction);
      effects.fineId = fine.id;
    }
    if (input.penaltyType === 'suspension') {
      await setStatus(student, 'suspended', { reason: `Suspended until ${input.suspensionUntil} — case ${dcase.caseNo}`, actor }, transaction);
      effects.holdId = (await placeHold(student.id, { holdType: 'DISCIPLINE', blocks: ['registration'], reason: `Suspended until ${input.suspensionUntil} (case ${dcase.caseNo})` }, actor, transaction)).id;
    }
    if (input.penaltyType === 'expulsion') {
      await setStatus(student, 'dismissed', { reason: `Expelled — case ${dcase.caseNo}`, actor }, transaction);
    }
    await exec(`UPDATE disciplinary_cases SET committee = :committee, decision = :decision, penalty = :penalty, penalty_type = :penaltyType, fine_amount = :fineAmount,
      suspension_until = :suspensionUntil, fine_id = :fineId, hold_id = :holdId, decided_by = :userId, decided_on = :today, status = 'decided', version = version + 1 WHERE id = :id`, {
      committee: JSON.stringify(input.committee ?? []), decision: input.decision, penalty: input.penalty, penaltyType: input.penaltyType, fineAmount: input.penaltyType === 'fine' ? input.fineAmount : null,
      suspensionUntil: input.penaltyType === 'suspension' ? input.suspensionUntil : null, fineId: effects.fineId ?? null, holdId: effects.holdId ?? null, userId: actor.userId, today: today(), id,
    }, transaction);
    return effects;
  });
  await audit({ userId: actor.userId, action: 'decide', entityType: 'disciplinary_case', entityId: id, after: { penaltyType: input.penaltyType, ...result }, context: actor.context });
  return { id, status: 'decided', ...result };
}

/** End a suspension early or on its date: status back to active and the discipline hold released. */
export async function reinstate(id, { note }, actor) {
  await inTransaction(async (transaction) => {
    const dcase = await one('SELECT * FROM disciplinary_cases WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!dcase) throw notFound('Discipline case');
    if (dcase.status !== 'decided' || dcase.penaltyType !== 'suspension') throw fail(409, 'INVALID_STATE', 'Only a decided suspension can be ended.');
    const student = await mustStudent(dcase.studentId, transaction, true);
    if (student.status === 'suspended') await setStatus(student, 'active', { reason: `Suspension ended — case ${dcase.caseNo}. ${note ?? ''}`.trim(), actor }, transaction);
    if (dcase.holdId) await exec('UPDATE student_holds SET released_by = :userId, released_at = NOW(3) WHERE id = :holdId AND released_at IS NULL', { holdId: dcase.holdId, userId: actor.userId }, transaction);
    await exec("UPDATE disciplinary_cases SET status = 'closed', version = version + 1 WHERE id = :id", { id }, transaction);
  });
  await audit({ userId: actor.userId, action: 'reinstate', entityType: 'disciplinary_case', entityId: id, after: { note }, context: actor.context });
  return { id, status: 'closed' };
}

export async function closeCase(id, actor) {
  const dcase = await one('SELECT status, penalty_type, student_id FROM disciplinary_cases WHERE id = :id', { id });
  if (!dcase) throw notFound('Discipline case');
  if (dcase.status !== 'decided') throw fail(409, 'INVALID_STATE', 'Only a decided case can be closed.');
  if (dcase.penaltyType === 'suspension') throw fail(409, 'INVALID_STATE', 'End the suspension with Reinstate; that also closes the case.');
  await exec("UPDATE disciplinary_cases SET status = 'closed', version = version + 1 WHERE id = :id", { id });
  await audit({ userId: actor.userId, action: 'close', entityType: 'disciplinary_case', entityId: id, context: actor.context });
  return { id, status: 'closed' };
}

// ── ID cards (ST13) ─────────────────────────────────────────────────────────

export async function listCards() {
  return rows(`SELECT c.id, c.card_no, c.student_id, c.issued_on, c.expires_on, c.status, c.reprint_reason, s.registration_no, s.full_name, s.status AS student_status,
    p.code AS program_code, b.code AS batch_code, u.full_name AS issued_by_name FROM id_cards c JOIN students s ON s.id = c.student_id JOIN programs p ON p.id = s.program_id
    LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN users u ON u.id = c.issued_by ORDER BY c.status = 'issued' DESC, c.issued_on DESC`);
}

/** Issue a first card, or reissue (reason `lost` / `damaged`) — the old card is marked and a reissue fine raised. */
export async function issueCard(studentId, { reason } = {}, actor) {
  const result = await inTransaction(async (transaction) => {
    const student = await mustStudent(studentId, transaction, true);
    if (student.status !== 'active') throw fail(409, 'INVALID_STATE', 'ID cards are issued only to active students.');
    const live = await one("SELECT id, card_no FROM id_cards WHERE student_id = :studentId AND status = 'issued'", { studentId }, transaction);
    if (live && !reason) throw fail(409, 'DUPLICATE', `Card ${live.cardNo} is still valid. Choose Reissue with a reason.`);
    let fineId = null;
    if (live) {
      await exec('UPDATE id_cards SET status = :status, reprint_reason = :reason WHERE id = :id', { status: reason, reason: `Reported ${reason}`, id: live.id }, transaction);
      const rules = await regulations(transaction);
      if (Number(rules.idCardReissueFee) > 0) fineId = (await raiseStudentFine({ studentId, type: 'other', amount: Number(rules.idCardReissueFee), reason: `Duplicate ID card (${reason})`, sourceType: 'id_card', sourceId: live.id }, actor, transaction)).id;
    }
    const count = await one('SELECT COUNT(*) AS n FROM id_cards WHERE student_id = :studentId', { studentId }, transaction, ['n']);
    const expires = await one(`SELECT COALESCE(t.ends_on, DATE_ADD(CURRENT_DATE, INTERVAL p.duration_years YEAR)) AS ends_on FROM students s JOIN programs p ON p.id = s.program_id
      LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN terms t ON t.id = b.expected_graduation_term_id WHERE s.id = :studentId`, { studentId }, transaction);
    const cardNo = `${student.registrationNo}-${Number(count.n) + 1}`;
    const id = await insertRow('id_cards', { cardNo, studentId, issuedOn: today(), expiresOn: expires?.endsOn ?? null, status: 'issued', reprintReason: live ? `Reissue — ${reason}` : null, issuedBy: actor.userId, fineId }, transaction);
    return { id, cardNo, fineId };
  });
  await audit({ userId: actor.userId, action: reason ? 'reissue' : 'issue', entityType: 'id_card', entityId: result.id, after: { studentId, ...result, reason }, context: actor.context });
  return result;
}

export async function cardPrintData(studentId) {
  const card = await one(`SELECT c.card_no, c.issued_on, c.expires_on, s.id AS student_id, s.photo_file_id IS NOT NULL AS has_photo, s.photo_file_id AS photo_version, s.registration_no, s.full_name, s.father_name, s.blood_group, s.phone, p.name AS program_name, p.code AS program_code,
    b.code AS batch_code FROM id_cards c JOIN students s ON s.id = c.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id
    WHERE c.student_id = :studentId AND c.status = 'issued'`, { studentId });
  if (!card) throw notFound('Valid ID card');
  const profile = await one('SELECT name, short_name, address, city, phone, email, website FROM institution_profile LIMIT 1', {}).catch(() => null);
  const emergency = await one('SELECT g.full_name, g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = :studentId ORDER BY sg.is_emergency_contact DESC, sg.is_primary DESC LIMIT 1', { studentId });
  return { card, institution: profile, emergency };
}

// ── Clearance (ST14) ────────────────────────────────────────────────────────

export async function listClearance() {
  return rows(`SELECT r.id, r.student_id, r.purpose, r.status, r.created_at, r.completed_at, s.registration_no, s.full_name, p.code AS program_code,
    COUNT(i.id) AS total_items, SUM(i.status IN ('cleared', 'not_applicable')) AS cleared_items
    FROM clearance_requests r JOIN students s ON s.id = r.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN clearance_items i ON i.request_id = r.id
    GROUP BY r.id ORDER BY r.status = 'completed', r.created_at DESC`);
}

/** ST14 — an office marks only its own item; `students.clearance.update` (Registrar) marks any. Departments have no office role, so the Registrar marks theirs. */
const OFFICE_CODE = { library: 'library.circulation.update', finance: 'finance.invoices.update', hostel: 'hostel.allocations.update', transport: 'transport.subscriptions.update', examinations: 'exams.transcripts.create' };
export const officeMarker = (can) => (office) => can('students.clearance.update') || Boolean(OFFICE_CODE[office] && can(OFFICE_CODE[office]));

export async function getClearance(id, mayMark = () => true) {
  const request = await one(`SELECT r.id, r.student_id, r.purpose, r.status, r.created_at, r.completed_at, s.registration_no, s.full_name, p.code AS program_code
    FROM clearance_requests r JOIN students s ON s.id = r.student_id JOIN programs p ON p.id = s.program_id WHERE r.id = :id`, { id });
  if (!request) throw notFound('Clearance request');
  request.items = await rows(`SELECT i.id, i.office, i.status, i.remarks, i.updated_at, u.full_name AS cleared_by_name FROM clearance_items i
    LEFT JOIN users u ON u.id = i.cleared_by WHERE i.request_id = :id ORDER BY FIELD(i.office, ${CLEARANCE_OFFICES.map((office) => `'${office}'`).join(', ')})`, { id });
  request.items = request.items.map((item) => ({ ...item, canMark: mayMark(item.office) }));
  const account = await studentFinanceAccount(request.studentId).catch(() => null);
  request.financeOutstanding = account ? Number(account.outstanding) : null;
  return request;
}

export async function startClearance(studentId, purpose, actor, transaction) {
  const prior = await one("SELECT id FROM clearance_requests WHERE student_id = :studentId AND purpose = :purpose AND status <> 'completed'", { studentId, purpose }, transaction);
  if (prior) return prior.id;
  const id = await insertRow('clearance_requests', { publicId: publicId(), studentId, purpose, status: 'in_progress' }, transaction);
  for (const office of CLEARANCE_OFFICES) await insertRow('clearance_items', { requestId: id, office, status: 'pending' }, transaction);
  if (actor) await audit({ userId: actor.userId, action: 'start_clearance', entityType: 'clearance_request', entityId: id, after: { studentId, purpose }, context: actor.context ?? {} });
  return id;
}

export async function requestOwnClearance(userId) {
  const student = await studentForUser(userId);
  if (!['active', 'withdrawn'].includes(student.status)) throw fail(409, 'INVALID_STATE', 'Clearance can be started by an active or withdrawn student.');
  return { id: await startClearance(student.id, student.status === 'withdrawn' ? 'withdrawal' : 'graduation', { userId, context: {} }) };
}

export async function myClearance(userId) {
  const student = await studentForUser(userId);
  const latest = await one('SELECT id FROM clearance_requests WHERE student_id = :id ORDER BY id DESC LIMIT 1', { id: student.id });
  return latest ? getClearance(latest.id) : null;
}

export async function updateClearanceItem(id, { status, remarks }, actor, mayMark = () => true) {
  const outcome = await inTransaction(async (transaction) => {
    const item = await one('SELECT i.*, r.student_id, r.status AS request_status FROM clearance_items i JOIN clearance_requests r ON r.id = i.request_id WHERE i.id = :id FOR UPDATE', { id }, transaction);
    if (!item) throw notFound('Clearance item');
    if (!mayMark(item.office)) throw fail(403, 'FORBIDDEN', `Only the ${item.office} office or the Registrar can mark this item.`);
    if (item.requestStatus === 'completed') throw fail(409, 'INVALID_STATE', 'This clearance is already complete.');
    if (item.office === 'finance' && status === 'cleared') {
      const account = await studentFinanceAccount(item.studentId).catch(() => null);
      if (account && Number(account.outstanding) > 0) throw fail(409, 'BALANCE_DUE', `Finance cannot clear this student while PKR ${Number(account.outstanding).toLocaleString('en-PK')} is outstanding.`);
    }
    const blockOf = { library: libraryBlock, hostel: hostelBlock, transport: transportBlock }[item.office];
    const block = blockOf && status === 'cleared' ? await blockOf(item.studentId, transaction) : null;
    if (block) throw fail(409, 'OFFICE_DUE', `${block} The ${item.office} office cannot clear this student yet.`);
    await exec('UPDATE clearance_items SET status = :status, remarks = :remarks, cleared_by = :userId WHERE id = :id', { status, remarks: remarks ?? null, userId: actor.userId, id }, transaction);
    const open = await one("SELECT COUNT(*) AS n FROM clearance_items WHERE request_id = :requestId AND status NOT IN ('cleared', 'not_applicable')", { requestId: item.requestId }, transaction, ['n']);
    const completed = Number(open.n) === 0;
    if (completed) await exec("UPDATE clearance_requests SET status = 'completed', completed_at = NOW(3), version = version + 1 WHERE id = :requestId", { requestId: item.requestId }, transaction);
    if (completed) await notifyStudent(item.studentId, { category: 'record', title: 'Your clearance is complete', body: 'Every office has cleared you.', link: '/student/requests' }, transaction);
    return { requestId: item.requestId, office: item.office, completed };
  });
  await audit({ userId: actor.userId, action: 'clearance_item', entityType: 'clearance_item', entityId: id, after: { status, remarks, ...outcome }, context: actor.context });
  return getClearance(outcome.requestId, mayMark);
}
