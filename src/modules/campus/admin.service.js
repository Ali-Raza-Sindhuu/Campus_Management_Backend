import { plural } from '../../shared/lib/plural.js';
import { audit } from '../identity/index.js';
import { removePrivateFile, storePrivateImage } from '../../shared/files/storage.js';
import { addDays, exec, fail, fromLocal, hhmm, insertRow, invalid, notFound, one, rows, today, transaction, weekday } from '../teaching/shared.js';

/**
 * Campus & Facilities (A-101 … A-110) — docs/13 §3.0, rules CA1–CA10.
 * A room is used by three things: timetable classes (weekly, inside a term's teaching dates), bookings, and closures. `clashes` is the
 * one place that decides whether it is free; every booking goes through it while the room row is locked.
 */

export const BUILDING_TYPES = ['academic', 'administrative', 'library', 'hostel', 'sports', 'medical', 'cafeteria', 'mosque', 'auditorium', 'mixed', 'utility'];
export const BUILDING_STATUSES = ['planned', 'under_construction', 'active', 'under_renovation', 'closed'];
export const ROOM_TYPES = ['classroom', 'lecture_hall', 'lab', 'computer_lab', 'seminar_room', 'meeting_room', 'auditorium', 'exam_hall', 'admin_office', 'faculty_office', 'library_space', 'hostel_room', 'sports', 'cafeteria', 'prayer_room', 'store'];
export const ROOM_STATUSES = ['active', 'under_maintenance', 'closed'];
export const TEACHING = "('classroom','lecture_hall','lab','computer_lab','seminar_room')";
/** Share of use: weekly class hours against six days of eight hours. */
const WEEK_HOURS = 48;
const LIVE_TERM = "t.status NOT IN ('closed','archived','cancelled')";
const N = ['total', 'floors', 'rooms', 'seats', 'teachingSeats', 'teachingRooms', 'weeklyHours', 'openTickets', 'assets', 'capacity', 'examCapacity', 'areaSqft', 'coveredAreaSqft', 'latitude', 'longitude', 'quantity', 'n', 'purchaseCost', 'enrolled', 'ageDays', 'upcoming'];
const all = (sql, values = {}, t) => rows(sql, values, t, N);
const get = (sql, values = {}, t) => one(sql, values, t, N);
const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
const log = (actor, action, entityType, entityId, change) => audit({ userId: actor.userId, action, entityType, entityId, ...change, context: actor.context });

/** The term whose timetable describes "now": the one in its dates, else the latest that has a timetable. */
const timetableTerm = (termId) => get(`SELECT t.id, t.code, t.name FROM terms t WHERE ${termId ? 't.id = :termId' : 'EXISTS (SELECT 1 FROM course_offerings o JOIN class_sections cs ON cs.course_offering_id = o.id JOIN timetable_slots s ON s.class_section_id = cs.id WHERE o.term_id = t.id)'}
  ORDER BY CURDATE() BETWEEN t.starts_on AND t.ends_on DESC, t.starts_on DESC LIMIT 1`, { termId });
const HOURS = `SELECT s.room_id, SUM(TIME_TO_SEC(TIMEDIFF(s.end_time, s.start_time))) / 3600 AS weekly_hours FROM timetable_slots s JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :term GROUP BY s.room_id`;
const share = (hours, count = 1) => (count ? Math.round(((hours ?? 0) / (WEEK_HOURS * count)) * 100) : null);

/* ── Lookups ─────────────────────────────────────────────────────────────── */

export async function lookups() {
  const [buildings, floors, features, departments, employees, categories, terms] = await Promise.all([
    all('SELECT id, code, name, building_type, status FROM buildings WHERE deleted_at IS NULL ORDER BY name'),
    all('SELECT f.id, f.building_id, f.level, f.name FROM floors f JOIN buildings b ON b.id = f.building_id WHERE b.deleted_at IS NULL ORDER BY f.building_id, f.level'),
    all('SELECT id, code, name FROM features ORDER BY name'),
    all('SELECT id, code, name FROM departments WHERE deleted_at IS NULL ORDER BY name'),
    all("SELECT id, employee_no, full_name FROM employees WHERE status IN ('active','on_leave') ORDER BY full_name"),
    all('SELECT id, code, name FROM asset_categories ORDER BY name'),
    all('SELECT DISTINCT t.id, t.code, t.name, t.starts_on FROM terms t JOIN course_offerings o ON o.term_id = t.id JOIN class_sections cs ON cs.course_offering_id = o.id JOIN timetable_slots s ON s.class_section_id = cs.id ORDER BY t.starts_on DESC'),
  ]);
  return { buildings, floors, features, departments, employees, categories, terms, buildingTypes: BUILDING_TYPES, roomTypes: ROOM_TYPES };
}

/* ── A-101 … A-103 Buildings ─────────────────────────────────────────────── */

export async function listBuildings() {
  const term = await timetableTerm();
  const list = await all(`SELECT b.id, b.code, b.name, b.building_type, b.status, b.total_floors, b.basement_floors, b.gender_restriction, b.is_public, b.photo_url, d.name AS department_name, COUNT(r.id) AS rooms, COALESCE(SUM(r.capacity), 0) AS seats,
      COALESCE(SUM(r.room_type IN ${TEACHING}), 0) AS teaching_rooms, COALESCE(SUM(IF(r.room_type IN ${TEACHING}, r.capacity, 0)), 0) AS teaching_seats, COALESCE(SUM(r.status <> 'active'), 0) AS n, COALESCE(SUM(IF(r.room_type IN ${TEACHING}, h.weekly_hours, 0)), 0) AS weekly_hours,
      (SELECT COUNT(*) FROM maintenance_requests m WHERE m.building_id = b.id AND m.status <> 'resolved') AS open_tickets
    FROM buildings b LEFT JOIN rooms r ON r.building_id = b.id AND r.deleted_at IS NULL LEFT JOIN departments d ON d.id = b.managed_by_department_id LEFT JOIN (${HOURS}) h ON h.room_id = r.id
    WHERE b.deleted_at IS NULL GROUP BY b.id ORDER BY FIELD(b.building_type, 'academic', 'library', 'administrative') = 0, b.name`, { term: term?.id ?? 0 });
  return { term, weekHours: WEEK_HOURS, buildings: list.map(({ n, ...row }) => ({ ...row, closedRooms: n, use: share(row.weeklyHours, row.teachingRooms) })) };
}

export async function buildingDetail(id) {
  const building = await get('SELECT b.*, d.name AS department_name FROM buildings b LEFT JOIN departments d ON d.id = b.managed_by_department_id WHERE b.id = :id AND b.deleted_at IS NULL', { id });
  if (!building) throw notFound('Building');
  const term = await timetableTerm();
  const [floors, rooms, slots, tickets, totals] = await Promise.all([
    all('SELECT id, level, name FROM floors WHERE building_id = :id ORDER BY level', { id }),
    all(`SELECT r.id, r.code, r.number, r.name, r.floor_id, r.room_type, r.capacity, r.exam_capacity, r.status, r.is_bookable, r.is_accessible, COALESCE(h.weekly_hours, 0) AS weekly_hours FROM rooms r LEFT JOIN (${HOURS}) h ON h.room_id = r.id WHERE r.building_id = :id AND r.deleted_at IS NULL ORDER BY r.code`, { id, term: term?.id ?? 0 }),
    all('SELECT s.room_id, s.day_of_week, s.start_time, s.end_time FROM timetable_slots s JOIN rooms r ON r.id = s.room_id JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id WHERE r.building_id = :id AND o.term_id = :term', { id, term: term?.id ?? 0 }),
    all("SELECT m.id, m.ticket_no, m.title, m.priority, m.status, r.code AS room_code FROM maintenance_requests m LEFT JOIN rooms r ON r.id = m.room_id WHERE m.building_id = :id AND m.status <> 'resolved' ORDER BY FIELD(m.priority, 'urgent', 'high', 'medium', 'low'), m.id", { id }),
    get("SELECT COUNT(*) AS assets FROM assets a JOIN rooms r ON r.id = a.room_id WHERE r.building_id = :id AND a.status <> 'disposed'", { id }),
  ]);
  // Rooms in use for each day and hour: the busiest and the empty times of the building.
  const heat = {};
  for (const slot of slots) for (let hour = Number(slot.startTime.slice(0, 2)); hour < Number(slot.endTime.slice(0, 2)) + (slot.endTime.slice(3, 5) > '00' ? 1 : 0); hour += 1) (heat[`${slot.dayOfWeek}-${hour}`] ??= new Set()).add(Number(slot.roomId));
  const teaching = rooms.filter((room) => TEACHING.includes(`'${room.roomType}'`));
  return { ...building, term, weekHours: WEEK_HOURS, floors, tickets, assets: totals.assets, rooms: rooms.map((room) => ({ ...room, use: TEACHING.includes(`'${room.roomType}'`) ? share(room.weeklyHours) : null })),
    teachingRooms: teaching.length, use: share(teaching.reduce((sum, room) => sum + room.weeklyHours, 0), teaching.length), heat: Object.fromEntries(Object.entries(heat).map(([key, set]) => [key, set.size])) };
}

const floorName = (level) => (level < 0 ? `Basement ${-level}` : level === 0 ? 'Ground Floor' : `Floor ${level}`);
/** CA2 — floors follow the two totals; a floor that has rooms cannot be taken away. */
async function syncFloors(id, { totalFloors, basementFloors }, t) {
  const wanted = Array.from({ length: totalFloors + basementFloors }, (_, index) => index - basementFloors);
  const existing = await all('SELECT f.id, f.level, (SELECT COUNT(*) FROM rooms r WHERE r.floor_id = f.id) AS n FROM floors f WHERE f.building_id = :id', { id }, t);
  const extra = existing.filter((floor) => !wanted.includes(floor.level));
  const used = extra.find((floor) => floor.n);
  if (used) throw invalid(used.level < 0 ? 'basementFloors' : 'totalFloors', `${floorName(used.level)} has rooms, so it cannot be removed.`);
  if (extra.length) await exec('DELETE FROM floors WHERE id IN (:ids)', { ids: extra.map((floor) => floor.id) }, t);
  for (const level of wanted.filter((item) => !existing.some((floor) => floor.level === item))) await insertRow('floors', { buildingId: id, level, name: floorName(level) }, t);
}
const buildingRow = (input) => ({ name: input.name, buildingType: input.buildingType, totalFloors: input.totalFloors, basementFloors: input.basementFloors, genderRestriction: input.buildingType === 'hostel' ? input.genderRestriction ?? 'none' : 'none', managedByDepartmentId: input.managedByDepartmentId ?? null,
  yearBuilt: input.yearBuilt ?? null, coveredAreaSqft: input.coveredAreaSqft ?? null, latitude: input.latitude ?? null, longitude: input.longitude ?? null, photoUrl: input.photoUrl || null, description: input.description || null, isPublic: input.isPublic ? 1 : 0 });
const snake = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const update = (table, id, row, t) => exec(`UPDATE ${table} SET ${Object.keys(row).map((key) => `${snake(key)} = :${key}`).join(', ')}, version = version + 1 WHERE id = :id`, { ...row, id }, t);
function assertVersion(row, version) { if (row.version !== version) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload and try again.'); }

/** CA1 — the code is part of every room code, so it never changes after rooms exist. */
export async function saveBuilding(id, input, actor) {
  const code = input.code.toUpperCase();
  const saved = await transaction(async (t) => {
    if (await get('SELECT id FROM buildings WHERE code = :code AND id <> :id', { code, id: id ?? 0 }, t)) throw invalid('code', 'This code is already used.');
    if (!id) {
      const newId = await insertRow('buildings', { code, status: 'planned', ...buildingRow(input) }, t);
      await syncFloors(newId, input, t);
      return newId;
    }
    const before = await get('SELECT id, code, version FROM buildings WHERE id = :id AND deleted_at IS NULL FOR UPDATE', { id }, t);
    if (!before) throw notFound('Building');
    assertVersion(before, input.version);
    if (before.code !== code && await get('SELECT id FROM rooms WHERE building_id = :id LIMIT 1', { id }, t)) throw invalid('code', 'The code is used in the room codes and cannot be changed.');
    await update('buildings', id, { code, ...buildingRow(input) }, t);
    await syncFloors(id, input, t);
    return id;
  });
  await log(actor, id ? 'update' : 'create', 'building', saved, { after: { code, name: input.name, buildingType: input.buildingType } });
  return buildingDetail(saved);
}

export async function setBuildingStatus(id, status, actor) {
  const building = await get('SELECT id, status FROM buildings WHERE id = :id AND deleted_at IS NULL', { id });
  if (!building) throw notFound('Building');
  if (status !== 'active') {
    const { upcoming } = await get(`SELECT (SELECT COUNT(*) FROM room_bookings k JOIN rooms r ON r.id = k.room_id WHERE r.building_id = :id AND k.status = 'confirmed' AND k.ends_at > UTC_TIMESTAMP())
      + (SELECT COUNT(DISTINCT s.class_section_id) FROM timetable_slots s JOIN rooms r ON r.id = s.room_id JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms t ON t.id = o.term_id WHERE r.building_id = :id AND ${LIVE_TERM} AND COALESCE(t.classes_end_on, t.ends_on) >= CURDATE()) AS upcoming`, { id });
    if (upcoming) throw fail(409, 'IN_USE', `${plural(upcoming, 'class', 'classes')} and bookings still use rooms of this building. Move them first.`);
  }
  await exec('UPDATE buildings SET status = :status, version = version + 1 WHERE id = :id', { status, id });
  await log(actor, 'status_change', 'building', id, { before: { status: building.status }, after: { status } });
  return buildingDetail(id);
}
export async function deleteBuilding(id, actor) {
  const building = await get('SELECT id, code, name FROM buildings WHERE id = :id AND deleted_at IS NULL', { id });
  if (!building) throw notFound('Building');
  if (await get('SELECT id FROM rooms WHERE building_id = :id AND deleted_at IS NULL LIMIT 1', { id })) throw fail(409, 'IN_USE', 'This building has rooms. Close it instead of deleting it.');
  await exec('UPDATE buildings SET deleted_at = UTC_TIMESTAMP(3) WHERE id = :id', { id });
  await log(actor, 'delete', 'building', id, { before: building });
}

/* ── A-104 … A-107 Rooms ─────────────────────────────────────────────────── */

const ROOM_FROM = 'FROM rooms r JOIN buildings b ON b.id = r.building_id JOIN floors f ON f.id = r.floor_id LEFT JOIN departments d ON d.id = r.owner_department_id';
export async function listRooms({ q, buildingId, floorId, type, status, minCapacity, featureId, use, sort = 'code', page, pageSize }) {
  const term = await timetableTerm();
  const where = ['r.deleted_at IS NULL'];
  if (q) where.push('(r.code LIKE :q OR r.name LIKE :q)');
  if (buildingId) where.push('r.building_id = :buildingId');
  if (floorId) where.push('r.floor_id = :floorId');
  if (type) where.push(type === 'teaching' ? `r.room_type IN ${TEACHING}` : 'r.room_type = :type');
  if (status) where.push('r.status = :status');
  if (minCapacity) where.push('r.capacity >= :minCapacity');
  if (featureId) where.push('EXISTS (SELECT 1 FROM room_features rf WHERE rf.room_id = r.id AND rf.feature_id = :featureId)');
  if (use === 'unused') where.push(`h.weekly_hours IS NULL AND r.room_type IN ${TEACHING}`);
  const values = { q: q ? like(q) : null, buildingId, floorId, type, status, minCapacity, featureId, term: term?.id ?? 0, limit: pageSize, offset: (page - 1) * pageSize };
  const order = { code: 'r.code', capacity: 'r.capacity', use: 'COALESCE(h.weekly_hours, 0)' }[sort.replace(/^-/, '')];
  const from = `${ROOM_FROM} LEFT JOIN (${HOURS}) h ON h.room_id = r.id WHERE ${where.join(' AND ')}`;
  const [list, { n }, counts] = await Promise.all([
    all(`SELECT r.id, r.code, r.name, r.number, r.room_type, r.capacity, r.exam_capacity, r.status, r.is_bookable, r.is_accessible, b.id AS building_id, b.name AS building_name, f.name AS floor_name, d.code AS department_code, COALESCE(h.weekly_hours, 0) AS weekly_hours,
      (SELECT GROUP_CONCAT(ft.name ORDER BY ft.name SEPARATOR ', ') FROM room_features rf JOIN features ft ON ft.id = rf.feature_id WHERE rf.room_id = r.id) AS features ${from} ORDER BY ${order} ${sort.startsWith('-') ? 'DESC' : 'ASC'}, r.code LIMIT :limit OFFSET :offset`, values),
    get(`SELECT COUNT(*) AS n ${from}`, values),
    get(`SELECT COUNT(*) AS total, SUM(room_type IN ${TEACHING}) AS teaching_rooms, SUM(status <> 'active') AS n, SUM(IF(room_type IN ${TEACHING}, capacity, 0)) AS teaching_seats FROM rooms WHERE deleted_at IS NULL`),
  ]);
  return { rows: list.map((row) => ({ ...row, use: TEACHING.includes(`'${row.roomType}'`) ? share(row.weeklyHours) : null })), count: n, summary: { ...counts, closed: counts.n, term } };
}

const SLOTS = `SELECT s.id, s.day_of_week, s.start_time, s.end_time, s.slot_type, cs.id AS section_id, cs.code AS section_code, cs.enrolled_count AS enrolled, c.code AS course_code, c.title AS course_title, e.full_name AS instructor_name, r.id AS room_id, r.code AS room_code, r.status AS room_status, t.code AS term_code
  FROM timetable_slots s JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id JOIN rooms r ON r.id = s.room_id LEFT JOIN employees e ON e.id = cs.instructor_employee_id`;
const BOOKINGS = `SELECT k.id, k.room_id, k.starts_at, k.ends_at, k.booking_type, k.source_type, k.source_id, k.title, k.status, r.code AS room_code, r.name AS room_name, r.status AS room_status, b.name AS building_name, u.full_name AS booked_by_name FROM room_bookings k JOIN rooms r ON r.id = k.room_id JOIN buildings b ON b.id = r.building_id LEFT JOIN users u ON u.id = k.booked_by`;
const times = (row) => ({ ...row, startTime: hhmm(row.startTime), endTime: hhmm(row.endTime) });

export async function roomDetail(id, { termId } = {}) {
  const room = await get(`SELECT r.*, b.name AS building_name, b.code AS building_code, f.name AS floor_name, f.level, d.name AS department_name ${ROOM_FROM} WHERE r.id = :id AND r.deleted_at IS NULL`, { id });
  if (!room) throw notFound('Room');
  const term = await timetableTerm(termId);
  const [features, slots, bookings, assets, tickets, offices] = await Promise.all([
    all('SELECT f.id, f.name, rf.quantity FROM room_features rf JOIN features f ON f.id = rf.feature_id WHERE rf.room_id = :id ORDER BY f.name', { id }),
    all(`${SLOTS} WHERE s.room_id = :id AND o.term_id = :term ORDER BY s.day_of_week, s.start_time`, { id, term: term?.id ?? 0 }),
    all(`${BOOKINGS} WHERE k.room_id = :id AND k.status = 'confirmed' AND k.ends_at > UTC_TIMESTAMP() ORDER BY k.starts_at LIMIT 50`, { id }),
    all("SELECT a.id, a.asset_tag, a.name, a.status, c.name AS category_name FROM assets a JOIN asset_categories c ON c.id = a.category_id WHERE a.room_id = :id AND a.status <> 'disposed' ORDER BY a.asset_tag", { id }),
    all("SELECT id, ticket_no, title, priority, status, blocks_room, created_at, resolved_at FROM maintenance_requests WHERE room_id = :id ORDER BY status = 'resolved', id DESC LIMIT 20", { id }),
    all('SELECT full_name, employee_no FROM employees WHERE office_room_id = :id AND status IN (\'active\',\'on_leave\') ORDER BY full_name', { id }),
  ]);
  const hours = slots.reduce((sum, slot) => sum + (Number(slot.endTime.slice(0, 2)) * 60 + Number(slot.endTime.slice(3, 5)) - Number(slot.startTime.slice(0, 2)) * 60 - Number(slot.startTime.slice(3, 5))) / 60, 0);
  return { ...room, term, features, slots: slots.map(times), bookings, assets, tickets, offices, weeklyHours: Math.round(hours * 10) / 10, use: TEACHING.includes(`'${room.roomType}'`) ? share(hours) : null };
}

const roomCode = (building, level, number) => `${building.code}-${level < 0 ? `B${-level}` : level}-${number}`;
async function mustFloor(buildingId, floorId, t) {
  const floor = await get('SELECT f.id, f.level, b.code FROM floors f JOIN buildings b ON b.id = f.building_id WHERE f.id = :floorId AND f.building_id = :buildingId AND b.deleted_at IS NULL', { floorId, buildingId }, t);
  if (!floor) throw invalid('floorId', 'Choose a floor of this building.');
  return floor;
}
const setFeatures = async (roomId, features, t) => {
  await exec('DELETE FROM room_features WHERE room_id = :roomId', { roomId }, t);
  for (const { featureId, quantity } of features ?? []) await exec('INSERT INTO room_features (room_id, feature_id, quantity) SELECT :roomId, id, :quantity FROM features WHERE id = :featureId', { roomId, featureId, quantity: quantity ?? 1 }, t);
};
const roomRow = (input) => ({ name: input.name || null, roomType: input.roomType, capacity: input.capacity, examCapacity: input.examCapacity ?? 0, areaSqft: input.areaSqft ?? null, ownerDepartmentId: input.ownerDepartmentId ?? null, isBookable: input.isBookable ? 1 : 0, isAccessible: input.isAccessible ? 1 : 0, notes: input.notes || null });
/** CA4 — seats for an exam are at most the seats of the room. */
const checkSeats = (input) => { if ((input.examCapacity ?? 0) > input.capacity) throw invalid('examCapacity', 'Exam seats cannot be more than the capacity.'); };

export async function createRoom(input, actor) {
  checkSeats(input);
  const id = await transaction(async (t) => {
    const floor = await mustFloor(input.buildingId, input.floorId, t);
    const code = roomCode(floor, floor.level, input.number);
    if (await get('SELECT id FROM rooms WHERE code = :code', { code }, t)) throw invalid('number', `${code} already exists.`);
    const roomId = await insertRow('rooms', { code, buildingId: input.buildingId, floorId: input.floorId, number: input.number, status: 'active', ...roomRow(input) }, t);
    await setFeatures(roomId, input.features, t);
    return roomId;
  });
  await log(actor, 'create', 'room', id, { after: { number: input.number, roomType: input.roomType, capacity: input.capacity } });
  return roomDetail(id);
}

/** CA3, CA4 — the code is printed on doors and slips, so building, floor and number stay; capacity never drops under a class that meets there. */
export async function updateRoom(id, input, actor) {
  checkSeats(input);
  const before = await transaction(async (t) => {
    const room = await get('SELECT id, code, capacity, exam_capacity, room_type, version FROM rooms WHERE id = :id AND deleted_at IS NULL FOR UPDATE', { id }, t);
    if (!room) throw notFound('Room');
    assertVersion(room, input.version);
    const largest = await get(`SELECT cs.enrolled_count AS enrolled, c.code AS course_code FROM timetable_slots s JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id WHERE s.room_id = :id AND ${LIVE_TERM} ORDER BY cs.enrolled_count DESC LIMIT 1`, { id }, t);
    if (largest && input.capacity < largest.enrolled) throw invalid('capacity', `${largest.courseCode} meets here with ${largest.enrolled} students.`);
    await update('rooms', id, roomRow(input), t);
    await setFeatures(id, input.features, t);
    return room;
  });
  await log(actor, 'update', 'room', id, { before: { capacity: before.capacity, examCapacity: before.examCapacity, roomType: before.roomType }, after: { capacity: input.capacity, examCapacity: input.examCapacity ?? 0, roomType: input.roomType } });
  return roomDetail(id);
}

/** A-104 — a run of numbers on one floor. `preview` returns the codes without saving; existing ones are marked and block the save. */
export async function bulkRooms(buildingId, input, actor) {
  checkSeats(input);
  if (input.to < input.from) throw invalid('to', 'The last number must be after the first.');
  if (input.to - input.from >= 60) throw invalid('to', 'Add at most 60 rooms at a time.');
  const result = await transaction(async (t) => {
    const floor = await mustFloor(buildingId, input.floorId, t);
    const numbers = Array.from({ length: input.to - input.from + 1 }, (_, index) => String(input.from + index).padStart(3, '0'));
    const codes = numbers.map((number) => ({ number, code: roomCode(floor, floor.level, number) }));
    const taken = new Set((await all('SELECT code FROM rooms WHERE code IN (:codes)', { codes: codes.map((row) => row.code) }, t)).map((row) => row.code));
    const list = codes.map((row) => ({ ...row, exists: taken.has(row.code) }));
    if (input.preview) return { list, created: 0 };
    if (taken.size) throw fail(409, 'ALREADY_EXISTS', `${taken.size} of these rooms already exist, for example ${[...taken][0]}.`);
    for (const row of codes) await setFeatures(await insertRow('rooms', { code: row.code, buildingId, floorId: input.floorId, number: row.number, status: 'active', ...roomRow({ ...input, isBookable: input.isBookable, isAccessible: floor.level === 0 }) }, t), (input.featureIds ?? []).map((featureId) => ({ featureId })), t);
    return { list, created: codes.length };
  });
  if (result.created) await log(actor, 'create', 'building_rooms', buildingId, { after: { first: result.list[0].code, last: result.list.at(-1).code, count: result.created } });
  return result;
}

/** CA5 — what stops working when the room is not available. */
export async function roomImpact(id) {
  const [classes, bookings] = await Promise.all([
    all(`${SLOTS} WHERE s.room_id = :id AND ${LIVE_TERM} AND COALESCE(t.classes_end_on, t.ends_on) >= CURDATE() ORDER BY s.day_of_week, s.start_time`, { id }),
    all(`${BOOKINGS} WHERE k.room_id = :id AND k.status = 'confirmed' AND k.ends_at > UTC_TIMESTAMP() ORDER BY k.starts_at`, { id }),
  ]);
  return { classes: classes.map(times), bookings };
}
export async function setRoomStatus(id, { status, confirm }, actor, t) {
  const room = await get('SELECT id, code, status FROM rooms WHERE id = :id AND deleted_at IS NULL FOR UPDATE', { id }, t);
  if (!room) throw notFound('Room');
  if (room.status === status) return null;
  if (status === 'active' && await get("SELECT id FROM maintenance_requests WHERE room_id = :id AND blocks_room = 1 AND status <> 'resolved' LIMIT 1", { id }, t)) throw fail(409, 'INVALID_STATE', 'A maintenance request keeps this room closed. Resolve it first.');
  if (status !== 'active' && !confirm) {
    const { classes, bookings } = await roomImpact(id);
    if (classes.length || bookings.length) throw fail(409, 'ROOM_IN_USE', `${plural(classes.length, 'weekly class', 'weekly classes')} and ${plural(bookings.length, 'booking')} use this room.`);
  }
  await exec('UPDATE rooms SET status = :status, version = version + 1 WHERE id = :id', { status, id }, t);
  await log(actor, 'status_change', 'room', id, { before: { status: room.status }, after: { status } });
  return room;
}

/* ── A-108 Bookings ──────────────────────────────────────────────────────── */

export const BOOKING_TYPES = ['meeting', 'seminar', 'event', 'makeup', 'study', 'other'];
const MANUAL = ['employee', 'office'];

/** CA6 — everything that already uses the room between two times of one day. The caller locks the room row. */
export async function clashes({ roomId, date, startTime, endTime, exceptId = 0 }, t) {
  const [bookings, classes] = [
    await all("SELECT title, starts_at, ends_at FROM room_bookings WHERE room_id = :roomId AND status = 'confirmed' AND id <> :exceptId AND starts_at < :endsAt AND ends_at > :startsAt", { roomId, exceptId, startsAt: fromLocal(date, startTime), endsAt: fromLocal(date, endTime) }, t),
    await all(`SELECT c.code, cs.code AS section_code, s.start_time, s.end_time FROM timetable_slots s JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id
      WHERE s.room_id = :roomId AND s.day_of_week = :day AND s.start_time < :endTime AND s.end_time > :startTime AND :date BETWEEN COALESCE(t.classes_start_on, t.starts_on) AND COALESCE(t.classes_end_on, t.ends_on)`, { roomId, day: weekday(date), date, startTime, endTime }, t),
  ];
  return [...bookings.map((row) => row.title), ...classes.map((row) => `${row.code} section ${row.sectionCode}, ${hhmm(row.startTime)} to ${hhmm(row.endTime)}`)];
}
export async function lockRoom(id, t, path = 'roomId') {
  const room = await get('SELECT id, code, status, is_bookable, capacity FROM rooms WHERE id = :id AND deleted_at IS NULL FOR UPDATE', { id }, t);
  if (!room) throw invalid(path, 'Choose a room.');
  if (room.status !== 'active') throw invalid(path, `${room.code} is closed.`);
  if (!room.isBookable) throw invalid(path, `${room.code} cannot be booked.`);
  return room;
}
export async function createBooking(input, actor) {
  const { roomId, date, startTime, endTime, repeatUntil } = input;
  if (endTime <= startTime) throw invalid('endTime', 'End time must be after the start time.');
  if (new Date(`${date}T${startTime}:00+05:00`) < new Date()) throw invalid('date', 'Choose a time in the future.');
  if (repeatUntil && (repeatUntil < date || repeatUntil > addDays(date, 26 * 7))) throw invalid('repeatUntil', 'Repeat for at most 26 weeks after the first day.');
  const dates = []; for (let day = date; day <= (repeatUntil ?? date); day = addDays(day, 7)) dates.push(day);
  const result = await transaction(async (t) => {
    const room = await lockRoom(roomId, t);
    const taken = [];
    for (const day of dates) { const found = await clashes({ roomId, date: day, startTime, endTime }, t); if (found.length) taken.push(`${day}: ${found[0]}`); }
    if (taken.length) throw fail(409, 'SCHEDULE_CONFLICT', `${room.code} is not free on ${taken.slice(0, 3).join('; ')}${taken.length > 3 ? ` and ${taken.length - 3} more` : ''}.`);
    const ids = [];
    for (const day of dates) ids.push(await insertRow('room_bookings', { roomId, startsAt: fromLocal(day, startTime), endsAt: fromLocal(day, endTime), bookingType: input.bookingType, sourceType: 'office', sourceId: actor.userId, title: input.title, bookedBy: actor.userId, status: 'confirmed' }, t));
    return { ids, roomCode: room.code };
  });
  await log(actor, 'create', 'room_booking', result.ids[0], { after: { room: result.roomCode, title: input.title, date, startTime, endTime, ...(dates.length > 1 ? { weeks: dates.length } : {}) } });
  return { created: result.ids.length };
}
const mustManual = async (id, t) => {
  const booking = await get('SELECT id, room_id, starts_at, ends_at, source_type, status, title FROM room_bookings WHERE id = :id FOR UPDATE', { id }, t);
  if (!booking) throw notFound('Booking');
  if (booking.status !== 'confirmed' || new Date(booking.endsAt) < new Date()) throw fail(409, 'INVALID_STATE', 'Only an upcoming booking can be changed.');
  return booking;
};
/** CA7 — an exam or a test keeps its rooms in its own module; cancelling here would leave it without one. */
export async function cancelBooking(id, note, actor) {
  const booking = await transaction(async (t) => {
    const found = await mustManual(id, t);
    if (!MANUAL.includes(found.sourceType)) throw fail(409, 'OWNED_ELSEWHERE', 'This booking belongs to an exam or test. Change it there.');
    await exec("UPDATE room_bookings SET status = 'cancelled' WHERE id = :id", { id }, t);
    return found;
  });
  await log(actor, 'cancel', 'room_booking', id, { before: { title: booking.title }, after: { note } });
}
export async function moveBooking(id, roomId, actor) {
  const change = await transaction(async (t) => {
    const booking = await mustManual(id, t);
    if (!MANUAL.includes(booking.sourceType)) throw fail(409, 'OWNED_ELSEWHERE', 'This booking belongs to an exam or test. Change it there.');
    const room = await lockRoom(roomId, t);
    const local = (value) => new Date(new Date(value).getTime() + 5 * 3_600_000).toISOString();
    const found = await clashes({ roomId, date: local(booking.startsAt).slice(0, 10), startTime: local(booking.startsAt).slice(11, 16), endTime: local(booking.endsAt).slice(11, 16), exceptId: id }, t);
    if (found.length) throw fail(409, 'SCHEDULE_CONFLICT', `${room.code} is used by ${found[0]}.`);
    await exec('UPDATE room_bookings SET room_id = :roomId WHERE id = :id', { roomId, id }, t);
    return { before: { roomId: booking.roomId }, after: { roomId } };
  });
  await log(actor, 'update', 'room_booking', id, change);
}

/** One day as a timeline: rooms down, hours across. */
export async function dayPlan({ date, buildingId, type, busyOnly }) {
  const roomList = await all(`SELECT r.id, r.code, r.name, r.room_type, r.capacity, r.status, r.is_bookable, b.name AS building_name FROM rooms r JOIN buildings b ON b.id = r.building_id
    WHERE r.deleted_at IS NULL AND r.is_bookable = 1 ${buildingId ? 'AND r.building_id = :buildingId' : ''} ${type ? (type === 'teaching' ? `AND r.room_type IN ${TEACHING}` : 'AND r.room_type = :type') : ''} ORDER BY b.name, r.code`, { buildingId, type });
  if (!roomList.length) return { date, rooms: [] };
  const ids = roomList.map((room) => room.id);
  const [classes, bookings] = await Promise.all([
    all(`${SLOTS} WHERE s.room_id IN (:ids) AND s.day_of_week = :day AND :date BETWEEN COALESCE(t.classes_start_on, t.starts_on) AND COALESCE(t.classes_end_on, t.ends_on)`, { ids, day: weekday(date), date }),
    all(`${BOOKINGS} WHERE k.room_id IN (:ids) AND k.status = 'confirmed' AND k.starts_at < :to AND k.ends_at > :from`, { ids, from: fromLocal(date, '00:00'), to: fromLocal(addDays(date, 1), '00:00') }),
  ]);
  const local = (value) => new Date(new Date(value).getTime() + 5 * 3_600_000).toISOString().slice(11, 16);
  const events = [
    ...classes.map((row) => ({ kind: 'class', id: `c${row.id}`, roomId: row.roomId, startTime: hhmm(row.startTime), endTime: hhmm(row.endTime), title: row.courseCode, detail: `${row.courseTitle}, section ${row.sectionCode}${row.instructorName ? `, ${row.instructorName}` : ''}`, sectionId: row.sectionId })),
    ...bookings.map((row) => ({ kind: MANUAL.includes(row.sourceType) ? 'booking' : 'exam', id: `b${row.id}`, bookingId: row.id, roomId: row.roomId, startTime: local(row.startsAt), endTime: local(row.endsAt), title: row.title, detail: row.bookedByName ? `Booked by ${row.bookedByName}` : '' })),
  ];
  const result = roomList.map((room) => ({ ...room, events: events.filter((event) => Number(event.roomId) === Number(room.id)).sort((a, b) => a.startTime.localeCompare(b.startTime)) }));
  return { date, rooms: busyOnly ? result.filter((room) => room.events.length) : result };
}
export async function listBookings({ when = 'upcoming', kind, q, page, pageSize }) {
  const where = [when === 'upcoming' ? "k.status = 'confirmed' AND k.ends_at > UTC_TIMESTAMP()" : when === 'cancelled' ? "k.status = 'cancelled'" : "k.status = 'confirmed' AND k.ends_at <= UTC_TIMESTAMP()"];
  if (kind) where.push(kind === 'manual' ? 'k.source_type IN (:manual)' : 'k.source_type NOT IN (:manual)');
  if (q) where.push('(k.title LIKE :q OR r.code LIKE :q OR u.full_name LIKE :q)');
  const values = { manual: MANUAL, q: q ? like(q) : null, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, { n }] = await Promise.all([
    all(`${BOOKINGS} WHERE ${where.join(' AND ')} ORDER BY k.starts_at ${when === 'upcoming' ? 'ASC' : 'DESC'}, k.id LIMIT :limit OFFSET :offset`, values),
    get(`SELECT COUNT(*) AS n FROM room_bookings k JOIN rooms r ON r.id = k.room_id LEFT JOIN users u ON u.id = k.booked_by WHERE ${where.join(' AND ')}`, values),
  ]);
  return { rows: list.map((row) => ({ ...row, isManual: MANUAL.includes(row.sourceType) })), count: n };
}
/** Classes and bookings left in a room that is closed: each needs another room. */
export async function conflicts() {
  const [classes, bookings] = await Promise.all([
    all(`${SLOTS} WHERE r.status <> 'active' AND ${LIVE_TERM} AND COALESCE(t.classes_end_on, t.ends_on) >= CURDATE() ORDER BY r.code, s.day_of_week`),
    all(`${BOOKINGS} WHERE r.status <> 'active' AND k.status = 'confirmed' AND k.ends_at > UTC_TIMESTAMP() ORDER BY k.starts_at`),
  ]);
  return { classes: classes.map(times), bookings: bookings.map((row) => ({ ...row, isManual: MANUAL.includes(row.sourceType) })) };
}
export async function freeRoomsFor({ date, startTime, endTime, capacity }) {
  return all(`SELECT r.id, r.code, r.name, r.capacity, r.room_type, b.name AS building_name FROM rooms r JOIN buildings b ON b.id = r.building_id WHERE r.deleted_at IS NULL AND r.status = 'active' AND r.is_bookable = 1 AND r.capacity >= :capacity
      AND NOT EXISTS (SELECT 1 FROM room_bookings k WHERE k.room_id = r.id AND k.status = 'confirmed' AND k.starts_at < :endsAt AND k.ends_at > :startsAt)
      AND NOT EXISTS (SELECT 1 FROM timetable_slots s JOIN class_sections cs ON cs.id = s.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms t ON t.id = o.term_id WHERE s.room_id = r.id AND s.day_of_week = :day AND s.start_time < :endTime AND s.end_time > :startTime AND :date BETWEEN COALESCE(t.classes_start_on, t.starts_on) AND COALESCE(t.classes_end_on, t.ends_on))
    ORDER BY r.capacity, r.code LIMIT 100`, { capacity: capacity ?? 1, startsAt: fromLocal(date, startTime), endsAt: fromLocal(date, endTime), day: weekday(date), startTime, endTime, date });
}

/* ── A-109 Maintenance ───────────────────────────────────────────────────── */

const TICKETS = `SELECT m.id, m.ticket_no, m.title, m.description, m.category, m.priority, m.status, m.blocks_room, m.resolution, m.created_at, m.resolved_at, m.version, m.building_id, m.room_id, m.asset_id, m.assigned_employee_id, b.name AS building_name, r.code AS room_code, a.asset_tag, a.name AS asset_name, e.full_name AS assigned_name, u.full_name AS reported_by_name,
  TIMESTAMPDIFF(DAY, m.created_at, COALESCE(m.resolved_at, UTC_TIMESTAMP())) AS age_days FROM maintenance_requests m JOIN buildings b ON b.id = m.building_id LEFT JOIN rooms r ON r.id = m.room_id LEFT JOIN assets a ON a.id = m.asset_id LEFT JOIN employees e ON e.id = m.assigned_employee_id JOIN users u ON u.id = m.reported_by`;
async function withPhotos(list) {
  if (!list.length) return list;
  const photos = await all('SELECT id, request_id, kind FROM maintenance_photos WHERE request_id IN (:ids) ORDER BY id', { ids: list.map((row) => row.id) });
  return list.map((row) => ({ ...row, photos: photos.filter((photo) => Number(photo.requestId) === Number(row.id)).map(({ id, kind }) => ({ id, kind })) }));
}
/** Every open request, and those resolved in the last 30 days. */
export const listTickets = async ({ buildingId, category, assignedId }) => withPhotos(await all(`${TICKETS} WHERE (m.status <> 'resolved' OR m.resolved_at > UTC_TIMESTAMP() - INTERVAL 30 DAY) ${buildingId ? 'AND m.building_id = :buildingId' : ''} ${category ? 'AND m.category = :category' : ''} ${assignedId ? 'AND m.assigned_employee_id = :assignedId' : ''}
  ORDER BY FIELD(m.priority, 'urgent', 'high', 'medium', 'low'), m.created_at LIMIT 400`, { buildingId, category, assignedId }));
const ticket = async (id) => { const row = await get(`${TICKETS} WHERE m.id = :id`, { id }); if (!row) throw notFound('Request'); return (await withPhotos([row]))[0]; };

async function resolvePlace(input, t) {
  let { roomId = null, buildingId = null } = input;
  if (input.assetId) { const asset = await get('SELECT id, room_id, status FROM assets WHERE id = :id', { id: input.assetId }, t); if (!asset || asset.status === 'disposed') throw invalid('assetId', 'Choose an asset that is in use.'); roomId ??= asset.roomId; }
  if (roomId) { const room = await get('SELECT building_id FROM rooms WHERE id = :roomId AND deleted_at IS NULL', { roomId }, t); if (!room) throw invalid('roomId', 'Choose a room.'); buildingId = room.buildingId; }
  if (!buildingId || !await get('SELECT id FROM buildings WHERE id = :buildingId AND deleted_at IS NULL', { buildingId }, t)) throw invalid('buildingId', 'Choose a building or a room.');
  return { roomId, buildingId };
}
/** CA9 — a request that closes the room does so at once, and opens it again when the last such request is resolved. */
export async function createTicket(input, actor) {
  const id = await transaction(async (t) => {
    const place = await resolvePlace(input, t);
    if (input.blocksRoom && !place.roomId) throw invalid('roomId', 'Choose the room to close.');
    const { n } = await get('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM maintenance_requests FOR UPDATE', {}, t);
    const ticketId = await insertRow('maintenance_requests', { ticketNo: `MR-${today().slice(2, 4)}-${String(n).padStart(4, '0')}`, ...place, assetId: input.assetId ?? null, category: input.category, priority: input.priority, title: input.title, description: input.description || null, blocksRoom: input.blocksRoom ? 1 : 0, assignedEmployeeId: input.assignedEmployeeId ?? null, reportedBy: actor.userId, status: 'open' }, t);
    if (input.blocksRoom) await setRoomStatus(place.roomId, { status: 'under_maintenance', confirm: true }, actor, t);
    if (input.assetId) await exec("UPDATE assets SET status = 'under_repair', version = version + 1 WHERE id = :id AND status = 'in_use'", { id: input.assetId }, t);
    return ticketId;
  });
  await log(actor, 'create', 'maintenance_request', id, { after: { title: input.title, priority: input.priority, category: input.category } });
  return ticket(id);
}
const NEXT = { open: ['in_progress', 'on_hold', 'resolved'], in_progress: ['open', 'on_hold', 'resolved'], on_hold: ['open', 'in_progress', 'resolved'], resolved: ['open'] };
export async function updateTicket(id, input, actor) {
  const change = await transaction(async (t) => {
    const before = await get('SELECT id, status, priority, room_id, asset_id, blocks_room, assigned_employee_id, version FROM maintenance_requests WHERE id = :id FOR UPDATE', { id }, t);
    if (!before) throw notFound('Request');
    assertVersion(before, input.version);
    const status = input.status ?? before.status;
    if (status !== before.status && !NEXT[before.status].includes(status)) throw fail(409, 'INVALID_STATE', 'This step is not possible.');
    if (status === 'resolved' && status !== before.status && !input.resolution) throw invalid('resolution', 'Write what was done.');
    const assigned = input.assignedEmployeeId === undefined ? before.assignedEmployeeId : input.assignedEmployeeId;
    if (status === 'in_progress' && !assigned) throw invalid('assignedEmployeeId', 'Choose who works on it.');
    await exec(`UPDATE maintenance_requests SET status = :status, priority = :priority, assigned_employee_id = :assigned, version = version + 1 ${status !== before.status ? ', resolution = :resolution, resolved_at = IF(:status = \'resolved\', UTC_TIMESTAMP(3), NULL)' : ''} WHERE id = :id`, { status, priority: input.priority ?? before.priority, assigned: assigned ?? null, resolution: status === 'resolved' ? input.resolution : null, id }, t);
    if (status === 'resolved' && status !== before.status) {
      if (before.blocksRoom && before.roomId && !await get("SELECT id FROM maintenance_requests WHERE room_id = :roomId AND blocks_room = 1 AND status <> 'resolved' LIMIT 1", { roomId: before.roomId }, t)) await exec("UPDATE rooms SET status = 'active', version = version + 1 WHERE id = :id AND status = 'under_maintenance'", { id: before.roomId }, t);
      if (before.assetId) await exec("UPDATE assets SET status = 'in_use', version = version + 1 WHERE id = :id AND status = 'under_repair'", { id: before.assetId }, t);
    }
    if (before.status === 'resolved' && status === 'open' && before.blocksRoom && before.roomId) await exec("UPDATE rooms SET status = 'under_maintenance', version = version + 1 WHERE id = :id AND status = 'active'", { id: before.roomId }, t);
    return { before: { status: before.status, priority: before.priority }, after: { status, priority: input.priority ?? before.priority, ...(input.resolution ? { resolution: input.resolution } : {}) } };
  });
  await log(actor, 'update', 'maintenance_request', id, change);
  return ticket(id);
}

const PHOTO_LIMIT = 4;
/** CA12 — photos of the problem or of the finished work. */
export async function addTicketPhoto(id, kind, file, actor) {
  const room = async (t) => {
    if (!await get('SELECT id FROM maintenance_requests WHERE id = :id FOR UPDATE', { id }, t)) throw notFound('Request');
    const { n } = await get('SELECT COUNT(*) AS n FROM maintenance_photos WHERE request_id = :id AND kind = :kind', { id, kind }, t);
    if (Number(n) >= PHOTO_LIMIT) throw invalid('photo', `A request holds up to ${PHOTO_LIMIT} of these photos.`);
  };
  await transaction(room);
  const fileId = await storePrivateImage(file, { folder: 'maintenance', ownerType: 'maintenance_photo' });
  try {
    await transaction(async (t) => { await room(t); await insertRow('maintenance_photos', { requestId: id, kind, fileId, createdBy: actor.userId }, t); });
  } catch (error) { await removePrivateFile(fileId); throw error; }
  await log(actor, 'photo', 'maintenance_request', id, { after: { kind } });
  return ticket(id);
}
export async function ticketPhoto(id, photoId) {
  const file = await get('SELECT f.path, f.mime FROM maintenance_photos p JOIN files f ON f.id = p.file_id WHERE p.id = :photoId AND p.request_id = :id', { id, photoId });
  if (!file) throw notFound('Photo');
  return file;
}

/* ── A-110 Assets ────────────────────────────────────────────────────────── */

const ASSETS = `FROM assets a JOIN asset_categories c ON c.id = a.category_id LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN buildings b ON b.id = r.building_id LEFT JOIN employees e ON e.id = a.custodian_employee_id`;
export async function listAssets({ q, categoryId, buildingId, roomId, status, warranty, page, pageSize }) {
  const where = [status ? 'a.status = :status' : "a.status <> 'disposed'"];
  if (q) where.push('(a.asset_tag LIKE :q OR a.name LIKE :q OR a.serial_no LIKE :q OR a.make_model LIKE :q)');
  if (categoryId) where.push('a.category_id = :categoryId');
  if (buildingId) where.push('r.building_id = :buildingId');
  if (roomId) where.push('a.room_id = :roomId');
  if (warranty === 'ending') where.push('a.warranty_until BETWEEN CURDATE() AND CURDATE() + INTERVAL 60 DAY');
  const values = { q: q ? like(q) : null, categoryId, buildingId, roomId, status, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, { n }, summary] = await Promise.all([
    all(`SELECT a.id, a.asset_tag, a.name, a.make_model, a.status, a.purchase_cost, a.warranty_until, c.name AS category_name, r.id AS room_id, r.code AS room_code, b.name AS building_name, e.full_name AS custodian_name ${ASSETS} WHERE ${where.join(' AND ')} ORDER BY a.asset_tag LIMIT :limit OFFSET :offset`, values),
    get(`SELECT COUNT(*) AS n ${ASSETS} WHERE ${where.join(' AND ')}`, values),
    get("SELECT SUM(status <> 'disposed') AS total, SUM(IF(status <> 'disposed', purchase_cost, 0)) AS purchase_cost, SUM(status = 'under_repair') AS n, SUM(status <> 'disposed' AND warranty_until BETWEEN CURDATE() AND CURDATE() + INTERVAL 60 DAY) AS upcoming FROM assets"),
  ]);
  return { rows: list, count: n, summary: { total: summary.total ?? 0, value: summary.purchaseCost ?? 0, underRepair: summary.n ?? 0, warrantyEnding: summary.upcoming ?? 0 } };
}
export async function assetDetail(id) {
  const asset = await get(`SELECT a.*, c.name AS category_name, r.code AS room_code, b.name AS building_name, e.full_name AS custodian_name ${ASSETS} WHERE a.id = :id`, { id });
  if (!asset) throw notFound('Asset');
  const [movements, tickets] = await Promise.all([
    all('SELECT m.id, m.moved_at, m.reason, m.status_after, f.code AS from_code, t.code AS to_code, u.full_name AS moved_by_name FROM asset_movements m LEFT JOIN rooms f ON f.id = m.from_room_id LEFT JOIN rooms t ON t.id = m.to_room_id JOIN users u ON u.id = m.moved_by WHERE m.asset_id = :id ORDER BY m.id DESC', { id }),
    all('SELECT id, ticket_no, title, status, created_at FROM maintenance_requests WHERE asset_id = :id ORDER BY id DESC', { id }),
  ]);
  return { ...asset, movements, tickets };
}
const assetRow = (input) => ({ categoryId: input.categoryId, name: input.name, makeModel: input.makeModel || null, serialNo: input.serialNo || null, custodianEmployeeId: input.custodianEmployeeId ?? null, purchaseDate: input.purchaseDate ?? null, purchaseCost: input.purchaseCost ?? null, warrantyUntil: input.warrantyUntil ?? null, notes: input.notes || null });
/** CA10 — tags are given by the system (`FRN-0001`), one per item, and never reused. */
export async function createAssets(input, actor) {
  const ids = await transaction(async (t) => {
    const category = await get('SELECT id, code FROM asset_categories WHERE id = :id FOR UPDATE', { id: input.categoryId }, t);
    if (!category) throw invalid('categoryId', 'Choose a category.');
    if (input.roomId && !await get('SELECT id FROM rooms WHERE id = :id AND deleted_at IS NULL', { id: input.roomId }, t)) throw invalid('roomId', 'Choose a room.');
    if (input.quantity > 1 && input.serialNo) throw invalid('serialNo', 'Add items with a serial number one at a time.');
    const { n } = await get("SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(asset_tag, '-', -1) AS UNSIGNED)), 0) AS n FROM assets WHERE asset_tag LIKE :prefix", { prefix: `${category.code}-%` }, t);
    const list = [];
    for (let index = 1; index <= input.quantity; index += 1) {
      const id = await insertRow('assets', { assetTag: `${category.code}-${String(n + index).padStart(4, '0')}`, ...assetRow(input), roomId: input.roomId ?? null, status: input.roomId ? 'in_use' : 'in_store' }, t);
      await insertRow('asset_movements', { assetId: id, toRoomId: input.roomId ?? null, statusAfter: input.roomId ? 'in_use' : 'in_store', reason: 'Added to the register', movedBy: actor.userId }, t);
      list.push(id);
    }
    return list;
  });
  await log(actor, 'create', 'asset', ids[0], { after: { name: input.name, quantity: ids.length } });
  return { created: ids.length, id: ids[0] };
}
export async function updateAsset(id, input, actor) {
  await transaction(async (t) => {
    const asset = await get('SELECT id, status, version, category_id FROM assets WHERE id = :id FOR UPDATE', { id }, t);
    if (!asset) throw notFound('Asset');
    assertVersion(asset, input.version);
    if (asset.status === 'disposed') throw fail(409, 'INVALID_STATE', 'A disposed asset cannot be changed.');
    await update('assets', id, { ...assetRow(input), categoryId: asset.categoryId }, t);
  });
  await log(actor, 'update', 'asset', id, { after: { name: input.name } });
  return assetDetail(id);
}
export async function moveAsset(id, { roomId, status, reason }, actor) {
  const change = await transaction(async (t) => {
    const asset = await get('SELECT id, room_id, status FROM assets WHERE id = :id FOR UPDATE', { id }, t);
    if (!asset) throw notFound('Asset');
    if (asset.status === 'disposed') throw fail(409, 'INVALID_STATE', 'A disposed asset cannot be moved.');
    if (status === 'disposed' && !reason) throw invalid('reason', 'Write why it is disposed.');
    const to = status === 'disposed' || status === 'in_store' ? null : roomId ?? null;
    if (status === 'in_use' && !to) throw invalid('roomId', 'Choose a room.');
    if (to && !await get('SELECT id FROM rooms WHERE id = :to AND deleted_at IS NULL', { to }, t)) throw invalid('roomId', 'Choose a room.');
    if (Number(asset.roomId) === Number(to) && asset.status === status) throw invalid('roomId', 'It is already there.');
    await exec('UPDATE assets SET room_id = :to, status = :status, version = version + 1 WHERE id = :id', { to, status, id }, t);
    await insertRow('asset_movements', { assetId: id, fromRoomId: asset.roomId, toRoomId: to, statusAfter: status, reason: reason || null, movedBy: actor.userId }, t);
    return { before: { roomId: asset.roomId, status: asset.status }, after: { roomId: to, status, ...(reason ? { reason } : {}) } };
  });
  await log(actor, 'update', 'asset', id, change);
  return assetDetail(id);
}
