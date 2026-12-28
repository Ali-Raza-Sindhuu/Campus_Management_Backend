import { audit } from '../identity/index.js';
import { holdRoom, releaseRooms } from '../campus/index.js';
import { exec, fail, fromLocal, insertRow, invalid, localDay, notFound, one, rows, today, transaction } from './shared.js';

/** Convocation and degrees — docs/13 §9.0 EX15 (A-507). */

export const listConvocations = () => rows(`SELECT c.id, c.title, c.held_on, c.venue_room_id, c.status, r.code AS room_code, r.name AS room_name, COUNT(d.student_id) AS conferral_count, c.held_on <= :today AS is_due
  FROM convocations c JOIN rooms r ON r.id = c.venue_room_id LEFT JOIN degree_conferrals d ON d.convocation_id = c.id GROUP BY c.id, r.code, r.name ORDER BY c.held_on DESC`, { today: today() });

const audited = (action, id, change, actor) => audit({ userId: actor.userId, action, entityType: 'convocation', entityId: id, ...change, context: actor.context });
/** The venue is taken for the whole day, through the same check as every booking (CA6). */
const bookVenue = (id, { title, heldOn, venueRoomId }, actor, t) => holdRoom({ roomId: venueRoomId, startsAt: `${fromLocal(heldOn, '08:00').replace(' ', 'T')}Z`, endsAt: `${fromLocal(heldOn, '18:00').replace(' ', 'T')}Z`,
  bookingType: 'event', sourceType: 'convocation', sourceId: id, title, userId: actor.userId, path: 'venueRoomId' }, t);
const lockPlanned = async (id, t) => {
  const row = await one('SELECT id, title, held_on, venue_room_id, status, (SELECT COUNT(*) FROM degree_conferrals d WHERE d.convocation_id = c.id) AS conferral_count FROM convocations c WHERE id = :id FOR UPDATE', { id }, t);
  if (!row) throw notFound('Convocation');
  if (!['planned', 'open'].includes(row.status)) throw fail(409, 'INVALID_STATE', `This convocation is ${row.status}.`);
  return { ...row, heldOn: String(row.heldOn instanceof Date ? localDay(row.heldOn) : row.heldOn).slice(0, 10), conferrals: Number(row.conferralCount) };
};
const published = (id) => one('SELECT id, title, held_on, venue_room_id, status FROM convocations WHERE id = :id', { id });

export async function createConvocation({ title, heldOn, venueRoomId }, actor) {
  const id = await transaction(async (t) => {
    const created = await insertRow('convocations', { title, heldOn, venueRoomId, status: 'planned' }, t);
    await bookVenue(created, { title, heldOn, venueRoomId }, actor, t);
    return created;
  });
  await audited('create', id, { after: { title, heldOn, venueRoomId } }, actor);
  return published(id);
}

export async function updateConvocation(id, { title, heldOn, venueRoomId }, actor) {
  const before = await transaction(async (t) => {
    const row = await lockPlanned(id, t);
    if (row.conferrals && heldOn !== row.heldOn) throw invalid('heldOn', 'Degrees are already conferred with this date, so it cannot change.');
    await releaseRooms('convocation', id, t);
    await bookVenue(id, { title, heldOn, venueRoomId }, actor, t);
    await exec('UPDATE convocations SET title = :title, held_on = :heldOn, venue_room_id = :venueRoomId WHERE id = :id', { id, title, heldOn, venueRoomId }, t);
    return row;
  });
  await audited('update', id, { before: { title: before.title, heldOn: before.heldOn, venueRoomId: before.venueRoomId }, after: { title, heldOn, venueRoomId } }, actor);
  return published(id);
}

/** Complete closes conferrals (from the day on); cancel frees the venue and is refused once a degree is conferred. */
export async function closeConvocation(id, action, actor) {
  const status = action === 'complete' ? 'completed' : 'cancelled';
  await transaction(async (t) => {
    const row = await lockPlanned(id, t);
    if (action === 'complete' && row.heldOn > today()) throw fail(409, 'INVALID_STATE', 'This convocation has not been held yet.');
    if (action === 'cancel' && row.conferrals) throw fail(409, 'INVALID_STATE', 'Degrees are already conferred at this convocation, so it cannot be cancelled.');
    if (action === 'cancel') await releaseRooms('convocation', id, t);
    await exec('UPDATE convocations SET status = :status WHERE id = :id', { id, status }, t);
  });
  await audited(action, id, { after: { status } }, actor);
  return published(id);
}

const LATEST_ELIGIBLE = `a.id = (SELECT latest.id FROM degree_audits latest WHERE latest.student_id = s.id ORDER BY latest.run_at DESC, latest.id DESC LIMIT 1) AND a.eligible = 1`;

/** Students with a current eligible audit; `cleared` says whether the graduation clearance is complete. */
export const eligibleGraduates = () => rows(`SELECT s.id, s.registration_no, s.full_name, s.cgpa, p.code AS program_code, b.code AS batch_code, a.run_at AS audited_at,
    EXISTS (SELECT 1 FROM clearance_requests q WHERE q.student_id = s.id AND q.purpose = 'graduation' AND q.status = 'completed') AS is_cleared
  FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id JOIN degree_audits a ON a.student_id = s.id AND ${LATEST_ELIGIBLE}
  WHERE s.status = 'active' AND NOT EXISTS (SELECT 1 FROM degree_conferrals d WHERE d.student_id = s.id) ORDER BY s.registration_no`);

export const listConferrals = (convocationId) => rows(`SELECT d.id, d.degree_no, d.conferred_on, s.registration_no, s.full_name, s.cgpa, p.name AS program_name
  FROM degree_conferrals d JOIN students s ON s.id = d.student_id JOIN programs p ON p.id = s.program_id WHERE (:convocationId IS NULL OR d.convocation_id = :convocationId) ORDER BY d.degree_no`, { convocationId: convocationId ?? null });

/** EX15 — current eligible audit + completed graduation clearance; degree number generated. */
export async function conferDegree(convocationId, studentId, degreeNo, actor) {
  const convocation = await one("SELECT id, status, held_on FROM convocations WHERE id = :id AND status IN ('planned', 'open')", { id: convocationId });
  if (!convocation) throw notFound('Open convocation');
  const student = await one(`SELECT s.id, s.status, p.code AS program_code FROM students s JOIN programs p ON p.id = s.program_id JOIN degree_audits a ON a.student_id = s.id AND ${LATEST_ELIGIBLE} WHERE s.id = :studentId`, { studentId });
  if (!student) throw fail(409, 'INVALID_STATE', 'The student has no current eligible degree audit (EX14). Run the audit first.');
  const cleared = await one("SELECT id FROM clearance_requests WHERE student_id = :studentId AND purpose = 'graduation' AND status = 'completed'", { studentId });
  if (!cleared) throw fail(409, 'INVALID_STATE', 'The graduation clearance is not complete (Students → Clearance).');
  if (await one('SELECT id FROM degree_conferrals WHERE student_id = :studentId', { studentId })) throw fail(409, 'INVALID_STATE', 'This degree is already conferred.');
  const year = String(convocation.heldOn instanceof Date ? convocation.heldOn.toISOString() : convocation.heldOn).slice(0, 4);
  const result = await transaction(async (t) => {
    let number = degreeNo;
    if (!number) {
      const prefix = `NBU-${student.programCode}-${year}-`;
      const last = await one('SELECT degree_no FROM degree_conferrals WHERE degree_no LIKE :pattern ORDER BY degree_no DESC LIMIT 1 FOR UPDATE', { pattern: `${prefix}%` }, t, []);
      number = `${prefix}${String(Number(last?.degreeNo?.slice(prefix.length) ?? 0) + 1).padStart(4, '0')}`;
    }
    const id = await insertRow('degree_conferrals', { studentId, convocationId, degreeNo: number, conferredOn: convocation.heldOn }, t);
    await exec("UPDATE students SET status = 'graduated', version = version + 1 WHERE id = :studentId", { studentId }, t);
    return { id, degreeNo: number };
  });
  await audit({ userId: actor.userId, action: 'confer', entityType: 'degree_conferral', entityId: result.id, after: { studentId, convocationId, degreeNo: result.degreeNo }, context: actor.context });
  return result;
}
