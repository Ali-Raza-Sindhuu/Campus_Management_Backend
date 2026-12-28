import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { assertInScope, covers, inScope } from '../identity/scope.js';
import { billedStudents, billService } from '../finance/index.js';
import { dateOnly, exec, fail, fromLocal, insertRow, invalid, notFound, one, rows, today, transaction } from '../teaching/shared.js';

/** Hostel (A-811, A-812) — docs/13 §12.2, rules HS1–HS9. Hostels are buildings of type hostel; their rooms are rooms.
 * HS9: `scope` is null, or the ids of the hostels a warden is given for. */
const log = (actor, action, entityType, entityId, after) => audit({ userId: actor.userId, action, entityType, entityId, after, context: actor.context });
const HOSTEL = "b.building_type = 'hostel' AND b.deleted_at IS NULL";
const once = (message) => (error) => { if (error?.original?.code === 'ER_DUP_ENTRY') throw fail(409, 'ALREADY_TAKEN', message); throw error; };
/** Terms that can be applied for and billed: not over yet. */
export const openTerms = (t) => rows('SELECT id, code, name, starts_on, ends_on FROM terms WHERE ends_on >= :day ORDER BY starts_on', { day: today() }, t);

/** Applications a warden sees: for the own hostel, or without a wish. */
const wishes = (scope) => (scope ? `(h.building_id IS NULL OR ${inScope(scope, 'h.building_id')})` : '1 = 1');

export async function hostels(scope = null) {
  const [list, terms] = await Promise.all([
    rows(`SELECT b.id, b.code, b.name, b.gender_restriction, b.photo_url, COUNT(DISTINCT r.id) AS rooms, COUNT(d.id) AS beds, COUNT(a.id) AS taken, COALESCE(SUM(a.id IS NULL AND d.id IS NOT NULL AND (d.status <> 'available' OR r.status <> 'active')), 0) AS closed,
        (SELECT COUNT(*) FROM hostel_incidents i WHERE i.building_id = b.id AND i.status = 'open') AS incidents, (SELECT COALESCE(SUM(x.capacity), 0) FROM rooms x WHERE x.building_id = b.id AND x.deleted_at IS NULL AND x.room_type = 'hostel_room') AS places
      FROM buildings b LEFT JOIN rooms r ON r.building_id = b.id AND r.deleted_at IS NULL AND r.room_type = 'hostel_room' LEFT JOIN hostel_beds d ON d.room_id = r.id LEFT JOIN hostel_allocations a ON a.open_bed_id = d.id
      WHERE ${HOSTEL} AND ${inScope(scope, 'b.id')} GROUP BY b.id ORDER BY b.name`, {}, undefined, ['rooms', 'beds', 'taken', 'closed', 'incidents', 'places']),
    openTerms(),
  ]);
  const waiting = await one(`SELECT COUNT(*) AS n FROM hostel_applications h WHERE h.status = 'submitted' AND ${wishes(scope)}`, {}, undefined, ['n']);
  return { hostels: list.map((row) => ({ ...row, free: row.beds - row.taken - row.closed })), terms, waiting: waiting.n };
}

/** For the website: the halls with their charges for a semester and the beds that are free now. No names. */
export async function publicHostels() {
  const [{ hostels: list }, charges] = await Promise.all([hostels(), rows('SELECT building_id, sharing, amount FROM hostel_charges ORDER BY sharing', {}, undefined, ['sharing', 'amount'])]);
  return list.map(({ id, code, name, genderRestriction, free }) => ({ code, name, gender: genderRestriction, free: Math.max(0, free), charges: charges.filter((row) => Number(row.buildingId) === Number(id)).map(({ sharing, amount }) => ({ sharing, amount })) }));
}

const mustHostel = async (id, t, scope = null) => { assertInScope(scope, id, 'Hostel'); const row = await one(`SELECT b.id, b.code, b.name, b.gender_restriction FROM buildings b WHERE b.id = :id AND ${HOSTEL}`, { id }, t); if (!row) throw notFound('Hostel'); return row; };
export async function hostel(id, scope = null) {
  const building = await mustHostel(id, undefined, scope);
  const [floors, rooms, beds, charges, incidents] = await Promise.all([
    rows('SELECT id, level, name FROM floors WHERE building_id = :id ORDER BY level', { id }),
    rows("SELECT id, floor_id, code, number, capacity, status FROM rooms WHERE building_id = :id AND deleted_at IS NULL AND room_type = 'hostel_room' ORDER BY code", { id }, undefined, ['capacity']),
    rows(`SELECT d.id, d.room_id, d.bed_no, d.status, a.id AS allocation_id, a.from_date, s.id AS student_id, s.full_name, s.registration_no, p.code AS program_code FROM hostel_beds d JOIN rooms r ON r.id = d.room_id
      LEFT JOIN hostel_allocations a ON a.open_bed_id = d.id LEFT JOIN students s ON s.id = a.student_id LEFT JOIN programs p ON p.id = s.program_id WHERE r.building_id = :id ORDER BY d.room_id, d.bed_no`, { id }),
    rows('SELECT sharing, amount FROM hostel_charges WHERE building_id = :id ORDER BY sharing', { id }, undefined, ['sharing', 'amount']),
    rows('SELECT i.id, i.category, i.happened_at, i.description, i.action_taken, i.status, s.full_name, s.registration_no, u.full_name AS recorded_by_name FROM hostel_incidents i LEFT JOIN students s ON s.id = i.student_id LEFT JOIN users u ON u.id = i.recorded_by WHERE i.building_id = :id ORDER BY i.status = \'open\' DESC, i.happened_at DESC LIMIT 30', { id }),
  ]);
  return { ...building, floors: floors.map((floor) => ({ ...floor, rooms: rooms.filter((room) => Number(room.floorId) === Number(floor.id)).map((room) => ({ ...room, beds: beds.filter((bed) => Number(bed.roomId) === Number(room.id)) })) })).filter((floor) => floor.rooms.length), missingBeds: rooms.reduce((sum, room) => sum + Math.max(0, room.capacity - beds.filter((bed) => Number(bed.roomId) === Number(room.id)).length), 0), charges, incidents };
}
/** HS3 — beds follow the places of the room (Campus): A, B, C … Beds are added, never removed here. */
export async function addBeds(id, actor) {
  const added = await transaction(async (t) => {
    await mustHostel(id, t, actor.scope); await one('SELECT id FROM buildings WHERE id = :id FOR UPDATE', { id }, t); let n = 0;
    for (const room of await rows("SELECT r.id, r.capacity, (SELECT COUNT(*) FROM hostel_beds d WHERE d.room_id = r.id) AS beds FROM rooms r WHERE r.building_id = :id AND r.deleted_at IS NULL AND r.room_type = 'hostel_room'", { id }, t, ['capacity', 'beds'])) for (let index = room.beds; index < Math.min(room.capacity, 26); index += 1) { await insertRow('hostel_beds', { roomId: room.id, bedNo: String.fromCharCode(65 + index) }, t); n += 1; }
    return n;
  });
  await log(actor, 'add_beds', 'hostel', id, { added });
  return hostel(id);
}
export async function setBed(id, status, actor) {
  const buildingId = await transaction(async (t) => {
    const bed = await one('SELECT d.id, r.building_id FROM hostel_beds d JOIN rooms r ON r.id = d.room_id WHERE d.id = :id FOR UPDATE', { id }, t);
    if (!bed) throw notFound('Bed');
    assertInScope(actor.scope, bed.buildingId, 'Bed');
    if (await one('SELECT id FROM hostel_allocations WHERE open_bed_id = :id', { id }, t)) throw fail(409, 'INVALID_STATE', 'Someone lives here. Move them first.');
    await exec('UPDATE hostel_beds SET status = :status WHERE id = :id', { id, status }, t);
    return bed.buildingId;
  });
  await log(actor, 'update', 'hostel_bed', id, { status });
  return hostel(buildingId);
}
export async function saveCharges(id, list, actor) {
  await transaction(async (t) => { await mustHostel(id, t); for (const { sharing, amount } of list) await exec('INSERT INTO hostel_charges (building_id, sharing, amount) VALUES (:id, :sharing, :amount) ON DUPLICATE KEY UPDATE amount = :amount', { id, sharing, amount }, t); });
  await log(actor, 'update', 'hostel_charges', id, { list });
  return hostel(id);
}

/* ── Living here ─────────────────────────────────────────────────────────── */

const STUDENT = 's.id AS student_id, s.full_name, s.registration_no, s.gender, s.phone, p.code AS program_code';
/** Beds a student can have: right hostel, bed and room in use, nobody in it. */
export async function freeBeds({ studentId, buildingId }, scope = null) {
  const student = await one('SELECT id, gender FROM students WHERE id = :studentId', { studentId });
  if (!student) throw notFound('Student');
  if (!['male', 'female'].includes(student.gender)) throw fail(409, 'GENDER_MISSING', 'The gender is not in the student record. Add it there first.');
  return rows(`SELECT d.id, d.bed_no, r.code AS room_code, r.capacity AS sharing, b.id AS building_id, b.name AS building_name, h.amount FROM hostel_beds d JOIN rooms r ON r.id = d.room_id JOIN buildings b ON b.id = r.building_id
    LEFT JOIN hostel_charges h ON h.building_id = b.id AND h.sharing = r.capacity LEFT JOIN hostel_allocations a ON a.open_bed_id = d.id
    WHERE ${HOSTEL} AND ${inScope(scope, 'b.id')} AND b.gender_restriction IN ('none', :gender) AND d.status = 'available' AND r.status = 'active' AND r.deleted_at IS NULL AND a.id IS NULL ${buildingId ? 'AND b.id = :buildingId' : ''} ORDER BY b.name, r.code, d.bed_no`, { gender: student.gender, buildingId }, undefined, ['sharing', 'amount']);
}
async function lockBed(bedId, gender, t, scope) {
  const bed = await one('SELECT d.id, d.bed_no, d.status, r.status AS room_status, r.code AS room_code, b.id AS building_id, b.gender_restriction, b.name AS building_name FROM hostel_beds d JOIN rooms r ON r.id = d.room_id JOIN buildings b ON b.id = r.building_id WHERE d.id = :bedId FOR UPDATE', { bedId }, t);
  if (!bed || !covers(scope, bed.buildingId)) throw invalid('bedId', 'Choose a bed.');
  if (bed.genderRestriction !== 'none' && bed.genderRestriction !== gender) throw fail(409, 'WRONG_HOSTEL', `${bed.buildingName} is not for this student.`);
  if (bed.status !== 'available' || bed.roomStatus !== 'active') throw fail(409, 'BED_CLOSED', 'This bed is not in use now.');
  return bed;
}
/** HS1, HS2 — give a bed. An open application of the student is answered with it. */
export async function allocate({ studentId, bedId, fromDate }, actor) {
  const id = await transaction(async (t) => {
    const student = await one('SELECT id, gender, status FROM students WHERE id = :studentId FOR UPDATE', { studentId }, t);
    if (!student) throw notFound('Student');
    if (student.status !== 'active') throw fail(409, 'INVALID_STATE', 'Only an active student can live in the hostel.');
    const bed = await lockBed(bedId, student.gender, t, actor.scope);
    if (await one('SELECT id FROM hostel_allocations WHERE open_student_id = :studentId', { studentId }, t)) throw fail(409, 'ALREADY_TAKEN', 'This student already has a bed.');
    const allocationId = await insertRow('hostel_allocations', { studentId, bedId, fromDate: fromDate ?? today(), createdBy: actor.userId }, t).catch(once('Someone was just given this bed.'));
    await exec("UPDATE hostel_applications SET status = 'accepted', decision_note = :note, decided_by = :userId, decided_at = NOW(3) WHERE student_id = :studentId AND status = 'submitted'", { studentId, userId: actor.userId, note: `${bed.buildingName}, room ${bed.roomCode}, bed ${bed.bedNo}` }, t);
    await notifyStudent(studentId, { category: 'hostel', title: 'You have a hostel bed', body: `${bed.buildingName}, room ${bed.roomCode}, bed ${bed.bedNo}`, link: '/student/hostel' }, t);
    return allocationId;
  });
  await log(actor, 'allocate', 'hostel_allocation', id, { studentId, bedId });
  return { id };
}
const lockStay = async (id, t, scope) => { const stay = await one('SELECT a.*, s.gender, r.building_id FROM hostel_allocations a JOIN students s ON s.id = a.student_id JOIN hostel_beds d ON d.id = a.bed_id JOIN rooms r ON r.id = d.room_id WHERE a.id = :id FOR UPDATE', { id }, t); if (!stay) throw notFound('Allocation'); assertInScope(scope, stay.buildingId, 'Allocation'); if (stay.toDate) throw fail(409, 'INVALID_STATE', 'This stay has already ended.'); return stay; };
/** HS4 — move: the old stay ends and a new one starts the same day, so the history stays true. */
export async function move(id, { bedId, reason }, actor) {
  const next = await transaction(async (t) => {
    const stay = await lockStay(id, t, actor.scope);
    if (Number(stay.bedId) === Number(bedId)) throw invalid('bedId', 'The student is already in this bed.');
    await lockBed(bedId, stay.gender, t, actor.scope); const day = today() < dateOnly(stay.fromDate) ? dateOnly(stay.fromDate) : today();
    await exec('UPDATE hostel_allocations SET to_date = :day, end_reason = :reason, ended_by = :userId WHERE id = :id', { id, day, reason: `Moved: ${reason}`, userId: actor.userId }, t);
    return insertRow('hostel_allocations', { studentId: stay.studentId, bedId, fromDate: day, createdBy: actor.userId }, t).catch(once('Someone was just given this bed.'));
  });
  await log(actor, 'move', 'hostel_allocation', next, { from: id, bedId, reason });
  return { id: next };
}
export async function leave(id, { reason, toDate }, actor) {
  await transaction(async (t) => { const stay = await lockStay(id, t, actor.scope); const day = toDate ?? today(); if (day < dateOnly(stay.fromDate) || day > today()) throw invalid('toDate', 'Choose a day of the stay, not later than today.'); await exec('UPDATE hostel_allocations SET to_date = :day, end_reason = :reason, ended_by = :userId WHERE id = :id', { id, day, reason, userId: actor.userId }, t); });
  await log(actor, 'leave', 'hostel_allocation', id, { reason, toDate });
  return { id };
}

/* ── Applications ────────────────────────────────────────────────────────── */

export async function listApplications({ status, q, page, pageSize }, scope = null) {
  const where = `${wishes(scope)} ${status ? 'AND h.status = :status' : ''} ${q ? 'AND (s.full_name LIKE :like OR s.registration_no LIKE :like)' : ''}`; const params = { status, like: `%${q ?? ''}%`, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, total, summary] = await Promise.all([
    rows(`SELECT h.id, h.status, h.sharing, h.note, h.decision_note, h.created_at, h.building_id, b.name AS building_name, t.name AS term_name, ${STUDENT} FROM hostel_applications h JOIN students s ON s.id = h.student_id JOIN programs p ON p.id = s.program_id JOIN terms t ON t.id = h.term_id LEFT JOIN buildings b ON b.id = h.building_id
      WHERE ${where} ORDER BY h.status = 'submitted' DESC, IF(h.status = 'submitted', h.id, -h.id) LIMIT :limit OFFSET :offset`, params, undefined, ['sharing']),
    one(`SELECT COUNT(*) AS n FROM hostel_applications h JOIN students s ON s.id = h.student_id WHERE ${where}`, params, undefined, ['n']),
    rows(`SELECT h.status, COUNT(*) AS n FROM hostel_applications h WHERE ${wishes(scope)} GROUP BY h.status`, {}, undefined, ['n']),
  ]);
  return { rows: list, count: total.n, summary: Object.fromEntries(summary.map((row) => [row.status, row.n])) };
}
export async function refuse(id, reason, actor) {
  if (actor.scope && !await one(`SELECT h.id FROM hostel_applications h WHERE h.id = :id AND ${wishes(actor.scope)}`, { id })) throw notFound('Application');
  if (!await exec("UPDATE hostel_applications SET status = 'refused', decision_note = :reason, decided_by = :userId, decided_at = NOW(3) WHERE id = :id AND status = 'submitted'", { id, reason, userId: actor.userId })) throw fail(409, 'INVALID_STATE', 'This application is already answered.');
  await notifyStudent((await one('SELECT student_id FROM hostel_applications WHERE id = :id', { id })).studentId, { category: 'hostel', title: 'Hostel application not accepted', body: reason, link: '/student/hostel' });
  await log(actor, 'refuse', 'hostel_application', id, { reason });
  return { id };
}

/* ── Residents and bills ─────────────────────────────────────────────────── */

export async function residents({ q, buildingId, termId }, scope = null) {
  const terms = await openTerms(); const term = terms.find((row) => Number(row.id) === Number(termId)) ?? terms[0] ?? null; const bills = term ? await billedStudents('hostel', term.id) : new Map();
  const list = await rows(`SELECT a.id, a.from_date, d.bed_no, r.code AS room_code, r.capacity AS sharing, b.id AS building_id, b.name AS building_name, c.amount, ${STUDENT} FROM hostel_allocations a JOIN students s ON s.id = a.student_id JOIN programs p ON p.id = s.program_id JOIN hostel_beds d ON d.id = a.bed_id JOIN rooms r ON r.id = d.room_id JOIN buildings b ON b.id = r.building_id
    LEFT JOIN hostel_charges c ON c.building_id = b.id AND c.sharing = r.capacity WHERE a.to_date IS NULL AND ${inScope(scope, 'b.id')} ${buildingId ? 'AND b.id = :buildingId' : ''} ${q ? 'AND (s.full_name LIKE :like OR s.registration_no LIKE :like OR r.code LIKE :like)' : ''} ORDER BY b.name, r.code, d.bed_no`, { buildingId, like: `%${q ?? ''}%` }, undefined, ['sharing', 'amount']);
  return { term, terms, rows: list.map((row) => { const bill = bills.get(Number(row.studentId)); return { ...row, bill: bill ? { id: bill.id, invoiceNo: bill.invoiceNo, total: Number(bill.total), balance: Number(bill.balance) } : null }; }) };
}
/** HS6 — bill everyone living in a hostel for a term. */
export async function billTerm({ termId, dueDate }, actor) {
  const { term, rows: list } = await residents({ termId });
  if (!term || Number(term.id) !== Number(termId)) throw invalid('termId', 'Choose a term that is not over.');
  const unpriced = list.filter((row) => !row.bill && row.amount === null);
  if (unpriced.length) throw fail(409, 'NO_CHARGE', `No charge is set for ${[...new Set(unpriced.map((row) => `${row.sharing}-bed rooms in ${row.buildingName}`))].join(', ')}.`);
  return billService({ service: 'hostel', termId, dueDate, people: list.map((row) => ({ studentId: row.studentId, amount: row.amount, sourceId: row.id, description: `Hostel ${term.name}: ${row.buildingName}, room ${row.roomCode}` })) }, actor);
}

/* ── Incidents ───────────────────────────────────────────────────────────── */

export async function addIncident({ registrationNo, date, time, ...input }, actor) {
  const student = registrationNo ? await one('SELECT id FROM students WHERE registration_no = :registrationNo', { registrationNo }) : null;
  if (registrationNo && !student) throw invalid('registrationNo', 'No student has this number.');
  if (date > today()) throw invalid('date', 'It cannot be in the future.');
  await mustHostel(input.buildingId, undefined, actor.scope);
  const id = await insertRow('hostel_incidents', { ...input, studentId: student?.id ?? null, happenedAt: fromLocal(date, time), recordedBy: actor.userId });
  await log(actor, 'create', 'hostel_incident', id, input);
  return hostel(input.buildingId);
}
export async function closeIncident(id, actionTaken, actor) {
  if (actor.scope) assertInScope(actor.scope, (await one('SELECT building_id FROM hostel_incidents WHERE id = :id', { id }))?.buildingId, 'Incident');
  if (!await exec("UPDATE hostel_incidents SET status = 'closed', action_taken = :actionTaken WHERE id = :id AND status = 'open'", { id, actionTaken })) throw fail(409, 'INVALID_STATE', 'This incident is already closed.');
  await log(actor, 'close', 'hostel_incident', id, { actionTaken });
  return { id };
}

/* ── Student portal and clearance ────────────────────────────────────────── */

export async function mine(userId) {
  const student = await one('SELECT id, gender, status FROM students WHERE user_id = :userId', { userId });
  if (!student) throw fail(403, 'PORTAL_FORBIDDEN', 'No student record is linked to this account.');
  const params = { id: student.id, gender: student.gender };
  const [stay, mates, applications, places, terms, bills] = await Promise.all([
    one('SELECT a.id, a.from_date, d.bed_no, r.id AS room_id, r.code AS room_code, r.capacity AS sharing, b.name AS building_name, b.photo_url FROM hostel_allocations a JOIN hostel_beds d ON d.id = a.bed_id JOIN rooms r ON r.id = d.room_id JOIN buildings b ON b.id = r.building_id WHERE a.open_student_id = :id', params, undefined, ['sharing']),
    rows('SELECT s.full_name, p.code AS program_code, d.bed_no FROM hostel_allocations m JOIN hostel_beds x ON x.id = m.bed_id JOIN hostel_beds d ON d.room_id = x.room_id JOIN hostel_allocations a ON a.open_bed_id = d.id JOIN students s ON s.id = a.student_id JOIN programs p ON p.id = s.program_id WHERE m.open_student_id = :id AND s.id <> :id ORDER BY d.bed_no', params),
    rows('SELECT h.id, h.status, h.sharing, h.note, h.decision_note, h.created_at, t.name AS term_name, b.name AS building_name FROM hostel_applications h JOIN terms t ON t.id = h.term_id LEFT JOIN buildings b ON b.id = h.building_id WHERE h.student_id = :id ORDER BY h.id DESC LIMIT 10', params, undefined, ['sharing']),
    rows(`SELECT b.id, b.name, b.photo_url, c.sharing, c.amount, (SELECT COUNT(*) FROM hostel_beds d JOIN rooms r ON r.id = d.room_id LEFT JOIN hostel_allocations a ON a.open_bed_id = d.id WHERE r.building_id = b.id AND r.capacity = c.sharing AND r.status = 'active' AND r.deleted_at IS NULL AND d.status = 'available' AND a.id IS NULL) AS free
      FROM buildings b JOIN hostel_charges c ON c.building_id = b.id WHERE ${HOSTEL} AND b.gender_restriction IN ('none', :gender) ORDER BY b.name, c.sharing`, params, undefined, ['sharing', 'amount', 'free']),
    openTerms(),
    rows("SELECT i.id, i.invoice_no, i.total, i.balance, i.due_date, t.name AS term_name FROM service_bills x JOIN invoices i ON i.id = x.invoice_id JOIN terms t ON t.id = x.term_id WHERE x.service = 'hostel' AND x.student_id = :id AND i.status <> 'cancelled' ORDER BY i.id DESC", params, undefined, ['total', 'balance']),
  ]);
  return { canApply: student.status === 'active' && !stay && !applications.some((row) => row.status === 'submitted') && places.length > 0, stay: stay && { ...stay, mates }, applications, places, terms, bills };
}
/** HS5 — one open application at a time, only while the student has no bed. */
export async function apply(userId, input, actor) {
  const data = await mine(userId); const { id } = await one('SELECT id FROM students WHERE user_id = :userId', { userId });
  if (data.stay) throw fail(409, 'INVALID_STATE', 'You already have a bed. Ask the warden if you want to move.');
  if (!data.places.length) throw fail(409, 'INVALID_STATE', 'No hostel is open to you now. Ask the warden.');
  if (!data.canApply) throw fail(409, 'ALREADY_APPLIED', 'Your application is still open.');
  if (!data.terms.some((term) => Number(term.id) === Number(input.termId))) throw invalid('termId', 'Choose a term that is not over.');
  if (input.buildingId && !data.places.some((place) => Number(place.id) === Number(input.buildingId))) throw invalid('buildingId', 'Choose one of the listed hostels.');
  const applicationId = await insertRow('hostel_applications', { studentId: id, termId: input.termId, buildingId: input.buildingId ?? null, sharing: input.sharing ?? null, note: input.note ?? null }).catch(once('Your application is still open.'));
  await log(actor, 'apply', 'hostel_application', applicationId, input);
  return { id: applicationId };
}
export async function withdraw(userId, id, actor) {
  if (!await exec("UPDATE hostel_applications SET status = 'withdrawn' WHERE id = :id AND status = 'submitted' AND student_id = (SELECT id FROM students WHERE user_id = :userId)", { id, userId })) throw notFound('Open application');
  await log(actor, 'withdraw', 'hostel_application', id, {});
  return { id };
}
export async function clearanceBlock(studentId, t) {
  const stay = await one('SELECT r.code FROM hostel_allocations a JOIN hostel_beds d ON d.id = a.bed_id JOIN rooms r ON r.id = d.room_id WHERE a.open_student_id = :studentId', { studentId }, t);
  return stay ? `The student still lives in room ${stay.code}.` : null;
}
