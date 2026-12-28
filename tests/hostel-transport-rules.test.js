import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { addDays, today } from '../src/modules/teaching/shared.js';
import { clearanceBlock as hostelBlock } from '../src/modules/hostel/index.js';
import { clearanceBlock as transportBlock } from '../src/modules/transport/index.js';

/** Hostel rules HS1–HS8 and transport rules TP1–TP8 (docs/13 §12.2, §12.3). Own term, hostel, route and people; removed afterwards. */
const suffix = Date.now().toString(36).slice(-5).toUpperCase();
const w = { users: [], students: [], routes: [], vehicles: [] }; let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
async function call(path, { method = 'GET', body, as = 'admin' } = {}) {
  const response = await fetch(`${base}/${['admin', 'other', 'near', 'far', 'both'].includes(as) ? 'admin' : 'student'}${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: w[as] }, body: body && JSON.stringify(body) });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, message: json.message, paths: (json.errors ?? []).map((item) => [item.path].flat().join('.')) };
}
const post = (path, body = {}, as) => call(path, { method: 'POST', body, as });
async function login(key, portal, role) {
  const username = `t_ht_${key}_${suffix}`; const token = randomBytes(32).toString('base64url');
  const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Hostel Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` });
  w.users.push(id);
  if (role) await insert("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role });
  await insert("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, portal, hash: createHash('sha256').update(token).digest('hex') });
  w[key] = `cms_session=${token}`; return id;
}
async function student(key, gender) {
  const userId = await login(key, 'student'); const [like] = await query('SELECT program_id, admission_term_id FROM students ORDER BY id LIMIT 1');
  const no = `T-HT-${key}-${suffix}`;
  w[`${key}Id`] = await insert("INSERT INTO students (public_id, user_id, registration_no, program_id, admission_term_id, full_name, gender, status) VALUES (:p, :userId, :no, :program, :term, :name, :gender, 'active')", { p: publicId(), userId, no, program: like.program_id, term: like.admission_term_id, name: `Person ${key}`, gender });
  w[`${key}No`] = no; w.students.push(w[`${key}Id`]);
}
before(async () => {
  await connectDatabase(); server = app.listen(0); base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await login('admin', 'admin', 'SUPER_ADMIN'); await login('other', 'admin', 'CONTENT_EDITOR');
  for (const [key, gender] of [['a', 'male'], ['b', 'male'], ['c', 'female'], ['d', null]]) await student(key, gender);
  const [year] = await query('SELECT id FROM academic_years ORDER BY id DESC LIMIT 1');
  w.term = await insert("INSERT INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, status) VALUES (:year, :code, 'Hostel test term', 'fall', '2098-01-01', '2098-06-01', 'planned')", { year: year.id, code: `T${suffix}` });
  w.building = await insert("INSERT INTO buildings (code, name, building_type, total_floors, gender_restriction, status) VALUES (:code, 'Test Hall', 'hostel', 1, 'male', 'active')", { code: `T${suffix}` });
  w.floor = await insert("INSERT INTO floors (building_id, level, name) VALUES (:b, 0, 'Ground')", { b: w.building });
  w.room = await insert("INSERT INTO rooms (code, building_id, floor_id, number, room_type, capacity, status) VALUES (:code, :b, :f, '001', 'hostel_room', 2, 'active')", { code: `T${suffix}-1`, b: w.building, f: w.floor });
});
after(async () => {
  const run = (sql, extra = {}) => query(sql, { ids: w.students, users: w.users, b: w.building, term: w.term, routes: w.routes.length ? w.routes : [0], vehicles: w.vehicles.length ? w.vehicles : [0], ...extra }, QueryTypes.RAW);
  const invoices = (await query('SELECT invoice_id FROM service_bills WHERE student_id IN (:ids)', { ids: w.students })).map((row) => row.invoice_id);
  await run('DELETE FROM service_bills WHERE student_id IN (:ids)');
  if (invoices.length) {
    const entries = (await query("SELECT id FROM journal_entries WHERE source_type = 'invoice' AND source_id IN (:invoices)", { invoices })).map((row) => row.id);
    if (entries.length) { await run('DELETE FROM journal_lines WHERE journal_entry_id IN (:entries)', { entries }); await run('DELETE FROM journal_entries WHERE id IN (:entries)', { entries }); }
    for (const table of ['challans', 'invoice_lines']) await run(`DELETE FROM ${table} WHERE invoice_id IN (:invoices)`, { invoices });
    await run('DELETE FROM invoices WHERE id IN (:invoices)', { invoices });
  }
  for (const sql of ['DELETE FROM transport_subscriptions WHERE student_id IN (:ids)', 'DELETE FROM route_vehicles WHERE route_id IN (:routes)', 'DELETE FROM transport_stops WHERE route_id IN (:routes)', 'DELETE FROM transport_routes WHERE id IN (:routes)', 'DELETE FROM vehicles WHERE id IN (:vehicles)',
    'DELETE FROM hostel_incidents WHERE building_id = :b', 'DELETE FROM hostel_allocations WHERE student_id IN (:ids)', 'DELETE FROM hostel_applications WHERE student_id IN (:ids)', 'DELETE FROM hostel_charges WHERE building_id = :b', 'DELETE d FROM hostel_beds d JOIN rooms r ON r.id = d.room_id WHERE r.building_id = :b',
    'DELETE FROM rooms WHERE building_id = :b', 'DELETE FROM floors WHERE building_id = :b', 'DELETE FROM buildings WHERE id = :b', 'DELETE FROM students WHERE id IN (:ids)', 'DELETE FROM terms WHERE id = :term', 'DELETE FROM audit_logs WHERE actor_user_id IN (:users)',
    "DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:users)", 'DELETE FROM user_roles WHERE user_id IN (:users)', 'DELETE FROM users WHERE id IN (:users)']) await run(sql);
  server.close(); await sequelize.close();
});
const beds = async () => (await call(`/hostel/hostels/${w.building}`)).data.floors[0].rooms[0].beds;

describe('Hostel rules', () => {
  test('HS3 beds follow the places of the room and are added once', async () => {
    assert.equal((await call(`/hostel/hostels/${w.building}`)).data.missingBeds, 2);
    await post(`/hostel/hostels/${w.building}/beds`); await post(`/hostel/hostels/${w.building}/beds`);
    assert.deepEqual((await beds()).map((bed) => bed.bedNo), ['A', 'B']);
    assert.equal((await call(`/hostel/hostels/${w.building}/charges`, { method: 'PUT', body: { charges: [{ sharing: 2, amount: 70000 }] } })).status, 200);
  });
  test('HS5 one open application, only for a hostel the student may live in', async () => {
    assert.equal((await post('/hostel/applications', { termId: w.term, buildingId: w.building, sharing: 2 }, 'a')).status, 201);
    assert.equal((await post('/hostel/applications', { termId: w.term }, 'a')).status, 409);
    assert.ok(!(await call('/hostel', { as: 'c' })).data.places.some((place) => Number(place.id) === w.building));
    assert.deepEqual((await post('/hostel/applications', { termId: w.term, buildingId: w.building }, 'c')).paths, ['buildingId']);
  });
  test('HS1, HS2 the right hostel, one bed for one student, also at the same moment', async () => {
    const [first, second] = await beds();
    assert.equal((await post('/hostel/allocations', { studentId: w.cId, bedId: first.id })).code, 'WRONG_HOSTEL');
    assert.equal((await call(`/hostel/free-beds?studentId=${w.dId}`)).code, 'GENDER_MISSING');
    const both = await Promise.all([post('/hostel/allocations', { studentId: w.aId, bedId: first.id }), post('/hostel/allocations', { studentId: w.bId, bedId: first.id })]);
    assert.deepEqual(both.map((row) => row.status).sort(), [201, 409]);
    const missing = both[0].status === 201 ? w.bId : w.aId; const housed = missing === w.aId ? w.bId : w.aId;
    assert.equal((await post('/hostel/allocations', { studentId: housed, bedId: second.id })).code, 'ALREADY_TAKEN');
    assert.equal((await post('/hostel/allocations', { studentId: missing, bedId: second.id })).status, 201);
    const mine = (await call('/hostel', { as: 'a' })).data;
    assert.equal(mine.applications[0].status, 'accepted'); assert.equal(mine.stay.mates.length, 1); assert.equal(mine.canApply, false);
    assert.equal((await call(`/hostel/beds/${second.id}`, { method: 'PATCH', body: { status: 'out_of_service' } })).status, 409);
  });
  test('HS6 a term is billed once for each resident', async () => {
    const list = (await call(`/hostel/residents?termId=${w.term}&buildingId=${w.building}`)).data.rows;
    assert.equal(list.length, 2);
    // Bill only the test hostel: other demo residents stay as they are.
    const { billService } = await import('../src/modules/finance/index.js'); const people = list.map((row) => ({ studentId: row.studentId, amount: row.amount, sourceId: row.id, description: 'Hostel test' })); const actor = { userId: w.users[0], context: {} };
    const runs = await Promise.allSettled([billService({ service: 'hostel', termId: w.term, dueDate: addDays(today(), 10), people }, actor), billService({ service: 'hostel', termId: w.term, dueDate: addDays(today(), 10), people }, actor)]);
    assert.deepEqual(runs.map((run) => run.status).sort(), ['fulfilled', 'rejected']); assert.equal(runs.find((run) => run.status === 'rejected').reason.code, 'NOTHING_TO_BILL');
    const [sum] = await query('SELECT COUNT(*) AS n, SUM(i.total) AS total FROM service_bills b JOIN invoices i ON i.id = b.invoice_id WHERE b.term_id = :term', { term: w.term });
    assert.equal(Number(sum.n), 2); assert.equal(Number(sum.total), 140000);
    assert.equal((await call('/hostel', { as: 'a' })).data.bills[0].total, 70000);
  });
  test('HS4, HS8 a move keeps the history; clearance waits until the student has left', async () => {
    const [stay] = await query('SELECT id FROM hostel_allocations WHERE open_student_id = :id', { id: w.aId });
    assert.equal((await post(`/hostel/allocations/${stay.id}/move`, { bedId: (await beds()).find((bed) => Number(bed.studentId) === w.bId).id, reason: 'Test move' })).status, 409);
    assert.match(await hostelBlock(w.aId), /still lives/);
    assert.equal((await post(`/hostel/allocations/${stay.id}/leave`, { reason: 'Test' })).status, 200);
    assert.equal((await post(`/hostel/allocations/${stay.id}/leave`, { reason: 'Test' })).status, 409);
    assert.equal(await hostelBlock(w.aId), null);
  });
  test('HS7 incidents name a real student and close with what was done', async () => {
    const body = { buildingId: w.building, category: 'damage', date: today(), time: '00:00', description: 'Broken window in the corridor' };
    assert.deepEqual((await post('/hostel/incidents', { ...body, registrationNo: 'NO-ONE' })).paths, ['registrationNo']);
    const { data } = await post('/hostel/incidents', { ...body, registrationNo: w.bNo }); assert.equal(data.incidents[0].status, 'open');
    assert.equal((await post(`/hostel/incidents/${data.incidents[0].id}/close`, { actionTaken: 'Glass replaced' })).status, 200);
    assert.equal((await call('/hostel/hostels', { as: 'other' })).status, 403);
  });
  test('HS9, RS11 a warden of one hostel works only there', async () => {
    const warden = (id, scopeType, scopeId) => query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, :scopeType, :scopeId FROM roles WHERE code = 'HOSTEL_WARDEN'", { id, scopeType, scopeId }, QueryTypes.INSERT);
    const [elsewhere] = await query("SELECT b.id FROM buildings b JOIN rooms r ON r.building_id = b.id JOIN hostel_beds d ON d.room_id = r.id WHERE b.building_type = 'hostel' AND b.id <> :id LIMIT 1", { id: w.building });
    await warden(await login('near', 'admin'), 'building', w.building); await warden(await login('far', 'admin'), 'building', elsewhere?.id ?? 999999); await warden(await login('both', 'admin'), 'global', 0);
    const near = { as: 'near' }; const far = { as: 'far' };
    assert.deepEqual((await call('/hostel/hostels', near)).data.hostels.map((row) => Number(row.id)), [w.building]);
    assert.ok((await call('/hostel/hostels', { as: 'both' })).data.hostels.length >= 1);
    const own = (await call(`/hostel/hostels/${w.building}`, near)).data; const bed = own.floors[0].rooms[0].beds.find((item) => !item.studentId); const taken = own.floors[0].rooms[0].beds.find((item) => item.studentId);
    assert.equal((await call(`/hostel/hostels/${w.building}`, far)).status, 404);
    assert.ok(!(await call(`/hostel/residents?termId=${w.term}`, far)).data.rows.some((row) => Number(row.buildingId) === w.building));
    assert.deepEqual([...new Set((await call(`/hostel/residents?termId=${w.term}`, near)).data.rows.map((row) => Number(row.buildingId)))], [w.building]);
    assert.ok(!(await call(`/hostel/free-beds?studentId=${w.aId}`, far)).data.some((row) => Number(row.buildingId) === w.building));
    // Every change of another hostel is refused.
    assert.equal((await post('/hostel/allocations', { studentId: w.aId, bedId: bed.id }, 'far')).status, 422);
    assert.equal((await post(`/hostel/allocations/${taken.allocationId}/leave`, { reason: 'Test' }, 'far')).status, 404);
    assert.equal((await post(`/hostel/allocations/${taken.allocationId}/move`, { bedId: bed.id, reason: 'Test move' }, 'far')).status, 404);
    assert.equal((await call(`/hostel/beds/${bed.id}`, { method: 'PATCH', body: { status: 'out_of_service' }, ...far })).status, 404);
    assert.equal((await post(`/hostel/hostels/${w.building}/beds`, {}, 'far')).status, 404);
    assert.equal((await post('/hostel/incidents', { buildingId: w.building, category: 'other', date: today(), time: '00:00', description: 'Not my hostel, not my book' }, 'far')).status, 404);
    assert.equal((await post(`/hostel/incidents/${own.incidents[0].id}/close`, { actionTaken: 'Nothing' }, 'far')).status, 404);
    // Applications: the own hostel or no wish.
    const request = (await post('/hostel/applications', { termId: w.term, buildingId: w.building }, 'a')).data.id; const shows = async (as) => (await call('/hostel/applications?status=submitted&pageSize=100', { as })).data.rows.some((row) => Number(row.id) === Number(request));
    assert.deepEqual([await shows('near'), await shows('far'), await shows('both')], [true, false, true]);
    assert.equal((await post(`/hostel/applications/${request}/refuse`, { reason: 'Not mine' }, 'far')).status, 404);
    assert.equal((await post('/hostel/allocations', { studentId: w.aId, bedId: bed.id }, 'near')).status, 201);
    // Money, clearance and the other modules stay closed.
    assert.equal((await call(`/hostel/hostels/${w.building}/charges`, { method: 'PUT', body: { charges: [{ sharing: 2, amount: 1 }] }, ...near })).status, 403);
    assert.equal((await post('/hostel/bills', { termId: w.term, dueDate: today() }, 'near')).status, 403);
    assert.equal((await call('/students', near)).status, 403);
  });
});

describe('Transport rules', () => {
  const stops = (names) => names.map((name, index) => ({ name, pickupTime: `07:${String(index * 10).padStart(2, '0')}` }));
  const find = async (code) => (await call(`/transport/overview?termId=${w.term}`)).data.routes.find((route) => route.code === code);
  test('TP1, TP2 stops go forward in time and a vehicle serves one route', async () => {
    const plate = `T-${suffix}`; await post('/transport/vehicles', { registrationNo: plate, vehicleType: 'van', seats: 1 });
    [{ id: w.vehicle }] = await query('SELECT id FROM vehicles WHERE registration_no = :plate', { plate }); w.vehicles.push(w.vehicle);
    assert.deepEqual((await post('/transport/vehicles', { registrationNo: plate, vehicleType: 'van', seats: 1 })).paths, ['registrationNo']);
    const one = { code: `A${suffix}`, name: 'Test route A', fare: 28000, stops: stops(['First', 'Second']), vehicleIds: [w.vehicle] };
    assert.deepEqual((await post('/transport/routes', { ...one, stops: [{ name: 'Later', pickupTime: '08:00' }, { name: 'Sooner', pickupTime: '07:00' }] })).paths, ['stops.1.pickupTime']);
    assert.equal((await post('/transport/routes', one)).status, 201); w.one = await find(one.code); w.routes.push(w.one.id);
    assert.deepEqual((await post('/transport/routes', { ...one, code: `B${suffix}` })).paths, ['vehicleIds']);
    assert.equal((await post('/transport/routes', { ...one, code: `B${suffix}`, vehicleIds: [] })).status, 201); w.two = await find(`B${suffix}`); w.routes.push(w.two.id);
  });
  test('TP3, TP4 the last seat goes to one student, and a route cannot lose seats in use', async () => {
    const ask = (key) => post('/transport', { termId: w.term, routeId: w.one.id, stopId: w.one.stops[0].id }, key);
    assert.equal((await ask('a')).status, 201); assert.equal((await ask('b')).status, 201); assert.deepEqual((await ask('a')).paths, ['termId']);
    const list = (await call(`/transport/riders?termId=${w.term}`)).data.rows;
    const both = await Promise.all(list.map((row) => post(`/transport/riders/${row.id}/decide`, { action: 'accept' })));
    assert.deepEqual(both.map((row) => row.status).sort(), [200, 409]);
    const { stops: kept, ...route } = await find(w.one.code);
    const save = { version: route.version, code: route.code, name: route.name, fare: 28000, stops: kept, vehicleIds: [] };
    assert.equal((await call(`/transport/routes/${w.one.id}`, { method: 'PUT', body: save })).code, 'ROUTE_FULL');
    assert.equal((await call(`/transport/routes/${w.one.id}`, { method: 'PUT', body: { ...save, vehicleIds: [w.vehicle], stops: [kept[1]] } })).code, 'IN_USE');
    assert.equal((await call(`/transport/routes/${w.one.id}`, { method: 'PUT', body: { ...save, vehicleIds: [w.vehicle], status: 'stopped' } })).code, 'IN_USE');
  });
  test('TP5, TP8 one change of route in a term; the stop may change; clearance waits for the seat', async () => {
    const riding = (await call(`/transport/riders?termId=${w.term}&status=active`)).data.rows[0]; const key = Number(riding.studentId) === w.aId ? 'a' : 'b';
    assert.equal((await post(`/transport/${riding.id}/change`, { routeId: w.two.id, stopId: w.two.stops[0].id }, key)).code, 'ROUTE_FULL');
    assert.equal((await post(`/transport/${riding.id}/change`, { routeId: w.one.id, stopId: w.one.stops[1].id }, key)).status, 200);
    assert.equal((await post(`/transport/${riding.id}/change`, { routeId: w.one.id, stopId: w.two.stops[0].id }, key)).status, 422);
    await post('/transport/vehicles', { registrationNo: `U-${suffix}`, vehicleType: 'bus', seats: 10 }); const [bus] = await query('SELECT id FROM vehicles WHERE registration_no = :plate', { plate: `U-${suffix}` }); w.vehicles.push(bus.id);
    const two = await find(w.two.code); await call(`/transport/routes/${two.id}`, { method: 'PUT', body: { version: two.version, code: two.code, name: two.name, fare: 28000, stops: two.stops, vehicleIds: [bus.id] } });
    assert.equal((await post(`/transport/${riding.id}/change`, { routeId: two.id, stopId: two.stops[0].id }, key)).status, 200);
    assert.equal((await post(`/transport/${riding.id}/change`, { routeId: w.one.id, stopId: w.one.stops[0].id }, key)).code, 'LIMIT_REACHED');
    assert.equal((await post(`/transport/${riding.id}/cancel`, {}, key)).status, 409);
    assert.match(await transportBlock(riding.studentId), /still has a seat/);
    assert.deepEqual((await post(`/transport/riders/${riding.id}/decide`, { action: 'end' })).paths, ['reason']);
    assert.equal((await post(`/transport/riders/${riding.id}/decide`, { action: 'end', reason: 'Test end' })).status, 200);
    assert.equal(await transportBlock(riding.studentId), null);
    assert.equal((await call('/transport/overview', { as: 'other' })).status, 403);
  });
});
