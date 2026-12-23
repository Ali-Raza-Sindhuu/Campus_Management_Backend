import { QueryTypes } from 'sequelize';

/** Demo beds, charges, residents, applications, routes, vehicles and riders (docs/13 §12.2, §12.3). Skipped when beds exist. */
export const productionSafe = false;

/** [code, name, stops [name, pickup]] — the same routes as the Transport page of the website. */
const ROUTES = [
  ['R-01', 'DHA and Walton', [['DHA Phase 5', '06:45'], ['Cavalry Ground', '07:05'], ['Walton Road', '07:20']]], ['R-04', 'Model Town', [['Model Town Link Road', '06:50'], ['Faisal Town', '07:05'], ['Barkat Market', '07:15']]],
  ['R-07', 'Johar Town', [['Johar Town G Block', '07:00'], ['Wapda Town', '07:15'], ['Thokar Niaz Baig', '07:30']]], ['R-12', 'Shahdara', [['Shahdara', '06:30'], ['Ravi Road', '06:50'], ['Data Darbar', '07:05'], ['Mall Road', '07:20']]],
];
const VEHICLES = [['LEA-1201', 'bus', 52, 'Muhammad Aslam'], ['LEA-1202', 'bus', 52, 'Ghulam Rasool'], ['LEB-2210', 'coaster', 29, 'Tariq Mehmood'], ['LEB-2211', 'coaster', 29, 'Nadeem Akhtar'], ['LEC-3305', 'van', 14, null]];

export async function run(sequelize) {
  const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  const add = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements, type: QueryTypes.INSERT }))[0];
  if ((await rows('SELECT id FROM hostel_beds LIMIT 1')).length) return;
  const [user] = await rows('SELECT id FROM users ORDER BY id LIMIT 1');
  const [term] = await rows('SELECT id FROM terms WHERE ends_on >= CURDATE() ORDER BY starts_on LIMIT 1'); const [next] = await rows('SELECT id FROM terms WHERE ends_on >= CURDATE() ORDER BY starts_on DESC LIMIT 1');
  const hostels = await rows("SELECT id, gender_restriction FROM buildings WHERE building_type = 'hostel' AND deleted_at IS NULL ORDER BY id");
  if (!user || !term || !hostels.length) return;
  const students = await rows("SELECT id, gender FROM students WHERE status = 'active' AND gender IN ('male', 'female') ORDER BY id");
  for (const hostel of hostels) {
    for (const [sharing, amount] of [[1, 95000], [2, 70000], [3, 55000]]) await add('INSERT INTO hostel_charges (building_id, sharing, amount) VALUES (:id, :sharing, :amount)', { id: hostel.id, sharing, amount });
    const rooms = await rows("SELECT id, capacity FROM rooms WHERE building_id = :id AND room_type = 'hostel_room' AND deleted_at IS NULL ORDER BY code", { id: hostel.id }); const beds = [];
    for (const room of rooms) for (let bed = 0; bed < room.capacity; bed += 1) beds.push(await add('INSERT INTO hostel_beds (room_id, bed_no) VALUES (:room, :no)', { room: room.id, no: String.fromCharCode(65 + bed) }));
    const people = students.filter((student) => hostel.gender_restriction === 'none' || student.gender === hostel.gender_restriction);
    // Most residents share a room; the last two still wait for an answer.
    for (const [index, student] of people.slice(0, -4).entries()) if (beds[index + (index > 2 ? 3 : 0)]) await add('INSERT INTO hostel_allocations (student_id, bed_id, from_date, created_by) VALUES (:student, :bed, DATE_SUB(CURDATE(), INTERVAL 90 DAY), :user)', { student: student.id, bed: beds[index + (index > 2 ? 3 : 0)], user: user.id });
    for (const [index, student] of people.slice(-2).entries()) await add("INSERT INTO hostel_applications (student_id, term_id, building_id, sharing, note) VALUES (:student, :term, :building, 2, :note)", { student: student.id, term: next.id, building: hostel.id, note: index ? null : 'My home is in another city.' });
  }
  const vehicles = []; for (const [no, type, seats, driver] of VEHICLES) vehicles.push(await add('INSERT INTO vehicles (registration_no, vehicle_type, seats, driver_name, fitness_until) VALUES (:no, :type, :seats, :driver, DATE_ADD(CURDATE(), INTERVAL :days DAY))', { no, type, seats, driver, days: 20 + vehicles.length * 90 }));
  for (const [index, [code, name, stops]] of ROUTES.entries()) {
    const route = await add('INSERT INTO transport_routes (code, name, fare) VALUES (:code, :name, 28000)', { code, name }); const ids = [];
    for (const [order, [stop, time]] of stops.entries()) ids.push(await add('INSERT INTO transport_stops (route_id, name, sequence, pickup_time) VALUES (:route, :stop, :order, :time)', { route, stop, order: order + 1, time }));
    await add('INSERT INTO route_vehicles (route_id, vehicle_id) VALUES (:route, :vehicle)', { route, vehicle: vehicles[index] });
    for (const [at, student] of students.filter((_, position) => position % 5 === index).slice(0, 3).entries()) await add('INSERT INTO transport_subscriptions (student_id, term_id, route_id, stop_id, status) VALUES (:student, :term, :route, :stop, :status)', { student: student.id, term: term.id, route, stop: ids[at % ids.length], status: at === 2 ? 'requested' : 'active' });
  }
}
