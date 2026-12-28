import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { billedStudents, billService } from '../finance/index.js';
import { exec, fail, hhmm, insertRow, invalid, notFound, one, rows, today, transaction } from '../teaching/shared.js';

/** Transport (A-821) — docs/13 §12.3, rules TP1–TP8. */
const log = (actor, action, entityType, entityId, after) => audit({ userId: actor.userId, action, entityType, entityId, after, context: actor.context });
const once = (field, message) => (error) => { if (error?.original?.code === 'ER_DUP_ENTRY') throw invalid(field, message); throw error; };
export const openTerms = (t) => rows('SELECT id, code, name FROM terms WHERE ends_on >= :day ORDER BY starts_on', { day: today() }, t);
async function pickTerm(termId, t) { const terms = await openTerms(t); return { terms, term: terms.find((row) => Number(row.id) === Number(termId)) ?? terms[0] ?? null }; }
const SEATS = "(SELECT COALESCE(SUM(v.seats), 0) FROM route_vehicles x JOIN vehicles v ON v.id = x.vehicle_id AND v.status = 'active' WHERE x.route_id = r.id)";
const TAKEN = "(SELECT COUNT(*) FROM transport_subscriptions s WHERE s.route_id = r.id AND s.term_id = :termId AND s.status = 'active')";

export async function overview(termId) {
  const { term, terms } = await pickTerm(termId); const params = { termId: term?.id ?? 0 };
  const [routes, stops, vehicles] = await Promise.all([
    rows(`SELECT r.id, r.code, r.name, r.fare, r.status, r.version, ${SEATS} AS seats, ${TAKEN} AS taken, (SELECT COUNT(*) FROM transport_subscriptions s WHERE s.route_id = r.id AND s.term_id = :termId AND s.status = 'requested') AS waiting FROM transport_routes r ORDER BY r.status = 'active' DESC, r.code`, params, undefined, ['fare', 'version', 'seats', 'taken', 'waiting']),
    rows("SELECT p.id, p.route_id, p.name, p.pickup_time, p.latitude, p.longitude, (SELECT COUNT(*) FROM transport_subscriptions s WHERE s.stop_id = p.id AND s.term_id = :termId AND s.status = 'active') AS riders FROM transport_stops p ORDER BY p.route_id, p.sequence", params, undefined, ['riders', 'latitude', 'longitude']),
    rows('SELECT v.*, x.route_id, r.code AS route_code FROM vehicles v LEFT JOIN route_vehicles x ON x.vehicle_id = v.id LEFT JOIN transport_routes r ON r.id = x.route_id ORDER BY v.registration_no', {}, undefined, ['seats']),
  ]);
  return { term, terms, routes: routes.map((route) => ({ ...route, stops: stops.filter((stop) => Number(stop.routeId) === Number(route.id)).map((stop) => ({ ...stop, pickupTime: hhmm(stop.pickupTime) })), vehicles: vehicles.filter((vehicle) => Number(vehicle.routeId) === Number(route.id)).map(({ id, registrationNo, seats, driverName, status }) => ({ id, registrationNo, seats, driverName, status })) })), vehicles };
}

/** TP1, TP2 — a route with its stops in order and its vehicles, saved together. */
export async function saveRoute(id, { version, stops, vehicleIds, ...input }, actor) {
  for (let index = 1; index < stops.length; index += 1) if (stops[index].pickupTime <= stops[index - 1].pickupTime) throw invalid(`stops.${index}.pickupTime`, 'Must be later than the stop before.');
  const routeId = await transaction(async (t) => {
    let current = id;
    if (id) {
      const route = await one('SELECT version FROM transport_routes WHERE id = :id FOR UPDATE', { id }, t, ['version']);
      if (!route) throw notFound('Route');
      if (route.version !== version) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this route. Reload and try again.');
      await exec('UPDATE transport_routes SET code = :code, name = :name, fare = :fare, status = :status, version = version + 1 WHERE id = :id', { ...input, id }, t).catch(once('code', 'Another route has this code.'));
    } else current = await insertRow('transport_routes', input, t).catch(once('code', 'Another route has this code.'));
    if (input.status !== 'active' && await one("SELECT id FROM transport_subscriptions WHERE route_id = :current AND status IN ('requested', 'active') AND term_id IN (SELECT id FROM terms WHERE ends_on >= :day) LIMIT 1", { current, day: today() }, t)) throw fail(409, 'IN_USE', 'Students ride this route. Move or end their seats first.');
    const known = await rows('SELECT id, name FROM transport_stops WHERE route_id = :current', { current }, t); const keep = new Set(stops.filter((stop) => stop.id).map((stop) => Number(stop.id)));
    for (const stop of known) if (!keep.has(Number(stop.id))) {
      if (await one('SELECT id FROM transport_subscriptions WHERE stop_id = :id LIMIT 1', { id: stop.id }, t)) throw fail(409, 'IN_USE', `Students are booked at ${stop.name}, so it cannot be removed.`);
      await exec('DELETE FROM transport_stops WHERE id = :id', { id: stop.id }, t);
    }
    for (const [index, stop] of stops.entries()) {
      const values = { name: stop.name, sequence: index + 1, pickupTime: stop.pickupTime, latitude: stop.latitude ?? null, longitude: stop.longitude ?? null };
      if (stop.id) { if (!known.some((row) => Number(row.id) === Number(stop.id))) throw invalid(`stops.${index}.name`, 'This stop belongs to another route.'); await exec('UPDATE transport_stops SET name = :name, sequence = :sequence, pickup_time = :pickupTime, latitude = :latitude, longitude = :longitude WHERE id = :id', { ...values, id: stop.id }, t); } else await insertRow('transport_stops', { routeId: current, ...values }, t);
    }
    await exec('DELETE FROM route_vehicles WHERE route_id = :current', { current }, t);
    for (const vehicleId of new Set(vehicleIds)) await insertRow('route_vehicles', { routeId: current, vehicleId }, t).catch(once('vehicleIds', 'A vehicle is already on another route.'));
    await fits(current, t);
    return current;
  });
  await log(actor, id ? 'update' : 'create', 'transport_route', routeId, { ...input, stops: stops.length, vehicleIds });
  return overview();
}
/** TP3 — a route never has more riders than seats, in any term that is not over. */
async function fits(routeId, t) {
  const over = await one(`SELECT t.name, COUNT(*) AS n, (SELECT COALESCE(SUM(v.seats), 0) FROM route_vehicles x JOIN vehicles v ON v.id = x.vehicle_id AND v.status = 'active' WHERE x.route_id = :routeId) AS seats FROM transport_subscriptions s JOIN terms t ON t.id = s.term_id WHERE s.route_id = :routeId AND s.status = 'active' AND t.ends_on >= :day GROUP BY t.id HAVING n > seats LIMIT 1`, { routeId, day: today() }, t, ['n', 'seats']);
  if (over) throw fail(409, 'ROUTE_FULL', `${over.n} students ride this route in ${over.name}, but it would have only ${over.seats} seats.`);
}
export async function saveVehicle(id, input, actor) {
  const vehicleId = await transaction(async (t) => {
    if (!id) return insertRow('vehicles', input, t).catch(once('registrationNo', 'This vehicle is already listed.'));
    const link = await one('SELECT route_id FROM route_vehicles WHERE vehicle_id = :id FOR UPDATE', { id }, t);
    if (!await one('SELECT id FROM vehicles WHERE id = :id FOR UPDATE', { id }, t)) throw notFound('Vehicle');
    await exec('UPDATE vehicles SET registration_no = :registrationNo, vehicle_type = :vehicleType, seats = :seats, driver_name = :driverName, driver_phone = :driverPhone, fitness_until = :fitnessUntil, status = :status WHERE id = :id', { ...input, id }, t).catch(once('registrationNo', 'This vehicle is already listed.'));
    if (link) await fits(link.routeId, t);
    return id;
  });
  await log(actor, id ? 'update' : 'create', 'vehicle', vehicleId, input);
  return overview();
}

/* ── Riders ──────────────────────────────────────────────────────────────── */

export async function riders({ q, routeId, status, termId }) {
  const { term, terms } = await pickTerm(termId); const bills = term ? await billedStudents('transport', term.id) : new Map();
  const list = await rows(`SELECT x.id, x.status, x.decision_note, x.created_at, r.id AS route_id, r.code AS route_code, r.name AS route_name, r.fare, p.id AS stop_id, p.name AS stop_name, p.pickup_time, s.id AS student_id, s.full_name, s.registration_no, s.phone, g.code AS program_code
    FROM transport_subscriptions x JOIN transport_routes r ON r.id = x.route_id JOIN transport_stops p ON p.id = x.stop_id JOIN students s ON s.id = x.student_id JOIN programs g ON g.id = s.program_id
    WHERE x.term_id = :termId ${status ? 'AND x.status = :status' : "AND x.status IN ('requested', 'active')"} ${routeId ? 'AND r.id = :routeId' : ''} ${q ? 'AND (s.full_name LIKE :like OR s.registration_no LIKE :like)' : ''} ORDER BY x.status = 'requested' DESC, r.code, p.sequence, s.full_name`, { termId: term?.id ?? 0, status, routeId, like: `%${q ?? ''}%` }, undefined, ['fare']);
  return { term, terms, rows: list.map((row) => { const bill = bills.get(Number(row.studentId)); return { ...row, pickupTime: hhmm(row.pickupTime), bill: bill ? { id: bill.id, invoiceNo: bill.invoiceNo, balance: Number(bill.balance) } : null }; }) };
}
async function seat(routeId, termId, t) {
  const route = await one('SELECT id, name, status FROM transport_routes WHERE id = :routeId FOR UPDATE', { routeId }, t);
  if (!route || route.status !== 'active') throw invalid('routeId', 'This route does not run now.');
  const count = await one(`SELECT ${SEATS} AS seats, ${TAKEN} AS taken FROM transport_routes r WHERE r.id = :routeId`, { routeId, termId }, t, ['seats', 'taken']);
  if (count.taken >= count.seats) throw fail(409, 'ROUTE_FULL', `All ${count.seats} seats on ${route.name} are taken.`);
}
const stopOf = async (routeId, stopId, t) => { if (!await one('SELECT id FROM transport_stops WHERE id = :stopId AND route_id = :routeId', { stopId, routeId }, t)) throw invalid('stopId', 'Choose a stop of this route.'); };

/** TP4 — accept while a seat is free, or refuse with a reason; an accepted seat can be ended. */
export async function decide(id, { action, reason }, actor) {
  await transaction(async (t) => {
    const row = await one('SELECT * FROM transport_subscriptions WHERE id = :id FOR UPDATE', { id }, t);
    if (!row) throw notFound('Request');
    if (row.status !== (action === 'end' ? 'active' : 'requested')) throw fail(409, 'INVALID_STATE', 'This request is already answered.');
    if (action === 'accept') await seat(row.routeId, row.termId, t);
    await exec('UPDATE transport_subscriptions SET status = :status, decision_note = :reason, decided_by = :userId WHERE id = :id', { id, status: { accept: 'active', refuse: 'refused', end: 'ended' }[action], reason: reason ?? null, userId: actor.userId }, t);
    await notifyStudent(row.studentId, { category: 'transport', title: { accept: 'Your bus seat is confirmed', refuse: 'Bus seat not given', end: 'Your bus seat has ended' }[action], body: reason, link: '/student/transport' }, t);
  });
  await log(actor, action, 'transport_subscription', id, { reason });
  return { id };
}
export async function addRider({ registrationNo, routeId, stopId, termId }, actor) {
  const id = await transaction(async (t) => {
    const student = await one("SELECT id FROM students WHERE registration_no = :registrationNo AND status = 'active'", { registrationNo }, t);
    if (!student) throw invalid('registrationNo', 'No active student has this number.');
    if (!(await openTerms(t)).some((row) => Number(row.id) === Number(termId))) throw invalid('termId', 'Choose a term that is not over.');
    await seat(routeId, termId, t); await stopOf(routeId, stopId, t);
    return insertRow('transport_subscriptions', { studentId: student.id, termId, routeId, stopId, status: 'active', decidedBy: actor.userId }, t).catch(once('registrationNo', 'This student already has a seat or a request for this term.'));
  });
  await log(actor, 'create', 'transport_subscription', id, { registrationNo, routeId, stopId, termId });
  return { id };
}
/** TP6 — bill every rider of a term. */
export async function billTerm({ termId, dueDate }, actor) {
  const { term, rows: list } = await riders({ termId, status: 'active' });
  if (!term || Number(term.id) !== Number(termId)) throw invalid('termId', 'Choose a term that is not over.');
  return billService({ service: 'transport', termId, dueDate, people: list.map((row) => ({ studentId: row.studentId, amount: row.fare, sourceId: row.id, description: `Transport ${term.name}: ${row.routeCode} ${row.routeName}` })) }, actor);
}

/* ── Student portal, website and clearance ───────────────────────────────── */

export async function mine(userId) {
  const student = await one('SELECT id, status FROM students WHERE user_id = :userId', { userId });
  if (!student) throw fail(403, 'PORTAL_FORBIDDEN', 'No student record is linked to this account.');
  const { terms, term } = await pickTerm();
  const [seats, bills, view] = await Promise.all([
    rows("SELECT x.id, x.status, x.change_count, x.decision_note, x.term_id, t.name AS term_name, x.route_id, r.code AS route_code, r.name AS route_name, r.fare, x.stop_id, p.name AS stop_name, p.pickup_time FROM transport_subscriptions x JOIN terms t ON t.id = x.term_id JOIN transport_routes r ON r.id = x.route_id JOIN transport_stops p ON p.id = x.stop_id WHERE x.student_id = :id ORDER BY x.id DESC LIMIT 10", { id: student.id }, undefined, ['fare', 'changeCount']),
    rows("SELECT i.id, i.invoice_no, i.total, i.balance, i.due_date, t.name AS term_name FROM service_bills x JOIN invoices i ON i.id = x.invoice_id JOIN terms t ON t.id = x.term_id WHERE x.service = 'transport' AND x.student_id = :id AND i.status <> 'cancelled' ORDER BY i.id DESC", { id: student.id }, undefined, ['total', 'balance']),
    overview(term?.id),
  ]);
  const buses = seats[0]?.status === 'active' ? await rows("SELECT v.registration_no, v.driver_name, v.driver_phone FROM route_vehicles x JOIN vehicles v ON v.id = x.vehicle_id WHERE x.route_id = :routeId AND v.status = 'active' ORDER BY v.registration_no", { routeId: seats[0].routeId }) : [];
  return { canRide: student.status === 'active', terms, seats: seats.map((row) => ({ ...row, pickupTime: hhmm(row.pickupTime) })), buses, bills, routes: view.routes.filter((route) => route.status === 'active' && route.stops.length).map(({ id, code, name, fare, stops, seats: all, taken }) => ({ id, code, name, fare, free: Math.max(0, all - taken), stops: stops.map(({ id: stopId, name: stopName, pickupTime, latitude, longitude }) => ({ id: stopId, name: stopName, pickupTime, latitude, longitude })) })) };
}
export async function request(userId, { termId, routeId, stopId }, actor) {
  const id = await transaction(async (t) => {
    const student = await one("SELECT id FROM students WHERE user_id = :userId AND status = 'active'", { userId }, t);
    if (!student) throw fail(409, 'INVALID_STATE', 'Only an active student can ask for a seat.');
    if (!(await openTerms(t)).some((row) => Number(row.id) === Number(termId))) throw invalid('termId', 'Choose a term that is not over.');
    await seat(routeId, termId, t); await stopOf(routeId, stopId, t);
    return insertRow('transport_subscriptions', { studentId: student.id, termId, routeId, stopId }, t).catch(once('termId', 'You already have a seat or a request for this term.'));
  });
  await log(actor, 'request', 'transport_subscription', id, { termId, routeId, stopId });
  return { id };
}
/** TP5 — a rider may change the route once a term; another stop of the same route is always possible. */
export async function change(userId, id, { routeId, stopId }, actor) {
  await transaction(async (t) => {
    const row = await one('SELECT x.* FROM transport_subscriptions x JOIN students s ON s.id = x.student_id WHERE x.id = :id AND s.user_id = :userId FOR UPDATE', { id, userId }, t, ['changeCount']);
    if (!row || !['requested', 'active'].includes(row.status)) throw notFound('Seat');
    const other = Number(row.routeId) !== Number(routeId);
    if (other && row.status === 'active' && row.changeCount >= 1) throw fail(409, 'LIMIT_REACHED', 'The route can be changed once in a term. Ask the transport office.');
    if (other) await seat(routeId, row.termId, t);
    await stopOf(routeId, stopId, t);
    await exec('UPDATE transport_subscriptions SET route_id = :routeId, stop_id = :stopId, change_count = change_count + :more WHERE id = :id', { id, routeId, stopId, more: other && row.status === 'active' ? 1 : 0 }, t);
  });
  await log(actor, 'change', 'transport_subscription', id, { routeId, stopId });
  return { id };
}
export async function cancel(userId, id, actor) {
  if (!await exec("UPDATE transport_subscriptions SET status = 'cancelled' WHERE id = :id AND status = 'requested' AND student_id = (SELECT id FROM students WHERE user_id = :userId)", { id, userId })) throw fail(409, 'INVALID_STATE', 'Only a request that is not answered can be cancelled. Ask the transport office to end a seat.');
  await log(actor, 'cancel', 'transport_subscription', id, {});
  return { id };
}
export async function publicRoutes() {
  const { routes } = await overview();
  return routes.filter((route) => route.status === 'active' && route.stops.length).map(({ code, name, fare, stops }) => ({ code, name, fare, stops: stops.map((stop) => ({ name: stop.name, pickupTime: stop.pickupTime, latitude: stop.latitude, longitude: stop.longitude })) }));
}
export async function clearanceBlock(studentId, t) {
  const row = await one("SELECT r.code FROM transport_subscriptions x JOIN transport_routes r ON r.id = x.route_id JOIN terms t ON t.id = x.term_id WHERE x.student_id = :studentId AND x.status = 'active' AND t.ends_on >= :day LIMIT 1", { studentId, day: today() }, t);
  return row ? `The student still has a seat on route ${row.code}.` : null;
}
