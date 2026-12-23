import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';

/** Campus rules CA1–CA10 (docs/13 §3.0) through the API, in a building of its own. Everything is removed afterwards. */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const w = { assets: [] };
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
const day = (offset) => new Date(Date.now() + 5 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
async function call(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}/admin/campus${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: w.cookie }, body: body ? JSON.stringify(body) : undefined });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, message: json.message };
}
const post = (path, body = {}) => call(path, { method: 'POST', body });
const put = (path, body) => call(path, { method: 'PUT', body });
const building = { code: `Z${suffix}`, name: 'Campus test block', buildingType: 'academic', totalFloors: 2, basementFloors: 1, isPublic: false };
const seats = { roomType: 'classroom', capacity: 40, examCapacity: 20, isBookable: true, isAccessible: true };

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const username = `t_campus_${suffix}`.toLowerCase(); const token = randomBytes(32).toString('base64url');
  w.user = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Campus Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` });
  await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = 'FACILITIES_MANAGER'", { id: w.user }, QueryTypes.INSERT);
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id: w.user, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  w.cookie = `cms_session=${token}`;
});
after(async () => {
  const remove = (sql, values) => query(sql, values, QueryTypes.DELETE);
  const b = w.building ?? 0;
  await remove('DELETE FROM maintenance_requests WHERE building_id = :b', { b });
  if (w.assets.length) await remove('DELETE FROM assets WHERE id IN (:ids)', { ids: w.assets });
  for (const table of ['room_bookings', 'room_features']) await remove(`DELETE x FROM ${table} x JOIN rooms r ON r.id = x.room_id WHERE r.building_id = :b`, { b });
  if (w.section) { await remove('DELETE FROM timetable_slots WHERE class_section_id = :id', { id: w.section }); await remove('DELETE FROM class_sections WHERE id = :id', { id: w.section }); await remove('DELETE FROM course_offerings WHERE id = :id', { id: w.offering }); await remove('DELETE FROM courses WHERE id = :id', { id: w.course }); await remove('DELETE FROM terms WHERE id = :id', { id: w.term }); }
  await remove('DELETE FROM rooms WHERE building_id = :b', { b }); await remove('DELETE FROM floors WHERE building_id = :b', { b }); await remove('DELETE FROM buildings WHERE id = :b', { b });
  await remove('DELETE FROM audit_logs WHERE actor_user_id = :u', { u: w.user }); await remove("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id = :u", { u: w.user }); await remove('DELETE FROM user_roles WHERE user_id = :u', { u: w.user }); await remove('DELETE FROM users WHERE id = :u', { u: w.user });
  server.close();
  await sequelize.close();
});

describe('Campus & facilities', { concurrency: false }, () => {
  test('CA1, CA2 floors follow the totals; a floor with rooms stays; the code locks once rooms exist', async () => {
    const made = await post('/buildings', building);
    assert.equal(made.status, 201);
    w.building = made.data.id; w.floors = made.data.floors;
    assert.deepEqual(w.floors.map((floor) => floor.name), ['Basement 1', 'Ground Floor', 'Floor 1']);
    assert.equal((await post('/buildings', building)).status, 422);
    const room = await post('/rooms', { ...seats, buildingId: w.building, floorId: w.floors[2].id, number: '101' });
    assert.equal(room.status, 201);
    assert.equal(room.data.code, `${building.code}-1-101`);
    w.room = room.data.id;
    assert.equal((await put(`/buildings/${w.building}`, { ...building, code: 'ZOTHER', version: made.data.version })).status, 422);
    assert.equal((await put(`/buildings/${w.building}`, { ...building, totalFloors: 1, version: made.data.version })).status, 422);
    assert.equal((await put(`/buildings/${w.building}`, { ...building, basementFloors: 0, version: made.data.version })).data.floors.length, 2);
    assert.equal((await call(`/buildings/${w.building}`, { method: 'DELETE' })).code, 'IN_USE');
  });

  test('A-104 bulk rooms preview first, then all or nothing', async () => {
    const body = { ...seats, floorId: w.floors[2].id, from: 100, to: 103 };
    const preview = await post(`/buildings/${w.building}/rooms`, { ...body, preview: true });
    assert.deepEqual(preview.data.list.map((row) => row.exists), [false, true, false, false]);
    assert.equal((await post(`/buildings/${w.building}/rooms`, body)).code, 'ALREADY_EXISTS');
    assert.equal((await post(`/buildings/${w.building}/rooms`, { ...body, from: 102 })).data.created, 2);
    w.other = (await call(`/rooms?buildingId=${w.building}&q=102`)).data.rows[0].id;
  });

  test('CA3, CA4 exam seats within capacity; capacity stays above a class that meets there', async () => {
    const detail = (await call(`/rooms/${w.room}`)).data;
    assert.equal((await put(`/rooms/${w.room}`, { ...seats, examCapacity: 41, version: detail.version })).status, 422);
    const [program] = await query("SELECT department_id FROM programs WHERE code = 'BSCS'"); const [year] = await query('SELECT id FROM academic_years LIMIT 1');
    w.term = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, classes_end_on, status) VALUES (:y, :code, 'Campus test', 'fall', :a, :b, :a, :b, 'in_progress')", { y: year.id, code: `ZT${suffix}`, a: day(-30), b: day(60) });
    w.course = await insert("INSERT INTO courses (code, title, department_id, credit_hours_theory, credit_hours_lab, course_type, status) VALUES (:code, 'Campus test', :d, 3, 0, 'core', 'active')", { code: `ZC${suffix}`, d: program.department_id });
    w.offering = await insert("INSERT INTO course_offerings (term_id, course_id, department_id, status) VALUES (:t, :c, :d, 'open')", { t: w.term, c: w.course, d: program.department_id });
    w.section = await insert("INSERT INTO class_sections (course_offering_id, code, max_seats, enrolled_count, grading_scheme_id, status) VALUES (:o, 'A', 40, 30, 1, 'active')", { o: w.offering });
    w.weekday = ((new Date(`${day(7)}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    await query("INSERT INTO timetable_slots (class_section_id, day_of_week, start_time, end_time, room_id, slot_type) VALUES (:s, :d, '10:00', '11:00', :r, 'lecture')", { s: w.section, d: w.weekday, r: w.room }, QueryTypes.INSERT);
    assert.equal((await put(`/rooms/${w.room}`, { ...seats, capacity: 29, version: detail.version })).status, 422);
    assert.equal((await put(`/rooms/${w.room}`, { ...seats, capacity: 45, version: detail.version })).status, 200);
  });

  test('CA6 a booking never overlaps a class or another booking; a weekly booking is all or nothing', async () => {
    const body = { roomId: w.room, date: day(7), startTime: '10:30', endTime: '11:30', bookingType: 'meeting', title: 'Test meeting' };
    assert.equal((await post('/room-bookings', body)).code, 'SCHEDULE_CONFLICT');
    assert.equal((await post('/room-bookings', { ...body, startTime: '11:00', endTime: '12:00' })).status, 201);
    assert.equal((await post('/room-bookings', { ...body, startTime: '11:30', endTime: '12:30', date: day(0 + 7) })).code, 'SCHEDULE_CONFLICT');
    assert.equal((await post('/room-bookings', { ...body, date: day(-1), startTime: '12:00', endTime: '13:00' })).status, 422);
    assert.equal((await post('/room-bookings', { ...body, startTime: '14:00', endTime: '15:00', repeatUntil: day(28) })).data.created, 4);
    assert.equal((await post('/room-bookings', { ...body, date: day(14), startTime: '11:00', endTime: '14:30', repeatUntil: day(35) })).code, 'SCHEDULE_CONFLICT');
    const two = await Promise.all([1, 2].map(() => post('/room-bookings', { ...body, startTime: '16:00', endTime: '17:00' })));
    assert.deepEqual(two.map((row) => row.status).sort(), [201, 409]);
    const free = (await call(`/rooms/free?date=${day(7)}&startTime=10:30&endTime=11:30`)).data.map((row) => Number(row.id));
    assert.ok(!free.includes(Number(w.room)) && free.includes(Number(w.other)));
  });

  test('CA7 manual bookings move and cancel; an exam booking does not', async () => {
    const list = (await call('/room-bookings?kind=manual&q=Test meeting')).data.rows.filter((row) => Number(row.roomId) === Number(w.room));
    assert.equal((await post(`/room-bookings/${list[0].id}/move`, { roomId: w.other })).status, 200);
    assert.equal((await post(`/room-bookings/${list[0].id}/cancel`, { note: 'Not needed' })).status, 200);
    assert.equal((await post(`/room-bookings/${list[0].id}/cancel`, { note: 'Again' })).code, 'INVALID_STATE');
    const exam = await insert("INSERT INTO room_bookings (room_id, starts_at, ends_at, booking_type, source_type, source_id, title, status) VALUES (:r, :a, :b, 'exam', 'exam_session', 1, 'Exam', 'confirmed')", { r: w.other, a: `${day(9)} 04:00:00`, b: `${day(9)} 07:00:00` });
    assert.equal((await post(`/room-bookings/${exam}/cancel`, { note: 'Try' })).code, 'OWNED_ELSEWHERE');
  });

  test('CA5 closing a room in use needs a confirmation and lists what must move', async () => {
    assert.equal((await post(`/rooms/${w.room}/status`, { status: 'closed' })).code, 'ROOM_IN_USE');
    const impact = (await call(`/rooms/${w.room}/impact`)).data;
    assert.equal(impact.classes.length, 1); assert.ok(impact.bookings.length >= 4);
    assert.equal((await post(`/rooms/${w.room}/status`, { status: 'closed', confirm: true })).status, 200);
    assert.ok((await call('/conflicts')).data.classes.some((row) => Number(row.roomId) === Number(w.room)));
    assert.equal((await post('/room-bookings', { roomId: w.room, date: day(8), startTime: '09:00', endTime: '10:00', bookingType: 'meeting', title: 'Closed room' })).status, 422);
    assert.equal((await post(`/rooms/${w.room}/status`, { status: 'active' })).status, 200);
    assert.equal((await post(`/buildings/${w.building}/status`, { status: 'closed' })).code, 'IN_USE');
  });

  test('CA9 a blocking request closes the room until it is resolved, with a person and a result', async () => {
    const made = await post('/maintenance', { roomId: w.other, category: 'civil', priority: 'high', title: 'Loose panel', blocksRoom: true });
    assert.equal(made.status, 201);
    assert.equal((await call(`/rooms/${w.other}`)).data.status, 'under_maintenance');
    assert.equal((await post(`/rooms/${w.other}/status`, { status: 'active' })).code, 'INVALID_STATE');
    assert.equal((await put(`/maintenance/${made.data.id}`, { status: 'in_progress', version: made.data.version })).status, 422);
    assert.equal((await put(`/maintenance/${made.data.id}`, { status: 'resolved', version: made.data.version })).status, 422);
    assert.equal((await put(`/maintenance/${made.data.id}`, { status: 'resolved', resolution: 'Fixed', version: made.data.version })).data.status, 'resolved');
    assert.equal((await call(`/rooms/${w.other}`)).data.status, 'active');
  });

  test('CA10 assets get running tags, keep their movements, and a disposed one is final', async () => {
    const { categories } = (await call('/lookups')).data;
    const categoryId = categories.find((row) => row.code === 'OTH').id;
    assert.equal((await post('/assets', { categoryId, name: 'Chair', quantity: 2, serialNo: 'S1', roomId: w.room })).status, 422);
    const made = await post('/assets', { categoryId, name: `Chair ${suffix}`, quantity: 2, roomId: w.room });
    assert.equal(made.data.created, 2);
    const list = (await call(`/assets?q=Chair ${suffix}`)).data.rows; w.assets = list.map((row) => row.id);
    assert.equal(Number(list[1].assetTag.slice(4)) - Number(list[0].assetTag.slice(4)), 1);
    assert.equal((await post(`/assets/${list[0].id}/move`, { roomId: w.other, status: 'in_use', reason: 'Needed there' })).data.movements.length, 2);
    assert.equal((await post(`/assets/${list[0].id}/move`, { roomId: w.other, status: 'in_use' })).status, 422);
    assert.equal((await post(`/assets/${list[0].id}/move`, { status: 'disposed' })).status, 422);
    assert.equal((await post(`/assets/${list[0].id}/move`, { status: 'disposed', reason: 'Broken' })).data.status, 'disposed');
    assert.equal((await post(`/assets/${list[0].id}/move`, { status: 'in_store' })).code, 'INVALID_STATE');
  });
});
