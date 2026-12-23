import { QueryTypes } from 'sequelize';

/** Demo asset register and maintenance requests (docs/13 §3.0 CA9, CA10). Skipped when assets exist. */
export const productionSafe = false;

/** [category, name, model, room types, count, cost] */
const KIT = [
  ['ITE', 'Desktop computer', 'Dell OptiPlex 7010', ['computer_lab'], 6, 145000], ['AVE', 'Ceiling projector', 'Epson EB-X49', ['classroom', 'lecture_hall', 'seminar_room'], 1, 168000], ['ELE', 'Air conditioner, 2 ton', 'Gree GS-24', ['classroom', 'lecture_hall', 'computer_lab'], 1, 215000],
  ['FRN', 'Teacher desk', null, ['classroom', 'lecture_hall'], 1, 22000], ['LAB', 'Digital oscilloscope', 'Rigol DS1054Z', ['lab'], 2, 119000], ['AVE', 'Sound system', 'Yamaha StagePas 400', ['auditorium', 'exam_hall'], 1, 320000],
];
/** [room type, category, priority, title, description, status, blocks, days ago, resolution] */
const TICKETS = [
  ['classroom', 'electrical', 'high', 'Two tube lights are out', 'The back row is dark after 4 PM.', 'open', 0, 2, null], ['computer_lab', 'it', 'urgent', 'No network on row C', 'Twelve computers have no internet since the morning.', 'in_progress', 0, 1, null],
  ['lab', 'plumbing', 'medium', 'Sink tap leaks', null, 'open', 0, 6, null], ['classroom', 'hvac', 'medium', 'Air conditioner does not cool', 'Gas refill was done last year.', 'on_hold', 0, 11, null],
  ['lecture_hall', 'furniture', 'low', 'Broken armrests in row 4', 'Five seats.', 'open', 0, 15, null], ['meeting_room', 'civil', 'high', 'Ceiling panel is loose', 'Keep people out until it is fixed.', 'in_progress', 1, 3, null],
  ['classroom', 'cleaning', 'low', 'Whiteboard has permanent marker', null, 'resolved', 0, 9, 'Cleaned with solvent.'], ['hostel_room', 'electrical', 'medium', 'Fan regulator does not work', null, 'resolved', 0, 14, 'Regulator replaced.'],
];

export async function run(sequelize) {
  const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  const exec = (sql, replacements = {}, type = QueryTypes.INSERT) => sequelize.query(sql, { replacements, type });
  if ((await rows('SELECT id FROM assets LIMIT 1')).length) return;
  const [admin] = await rows('SELECT id FROM users ORDER BY id LIMIT 1');
  const rooms = await rows("SELECT id, code, building_id, room_type FROM rooms WHERE deleted_at IS NULL AND status = 'active' ORDER BY code");
  const staff = await rows("SELECT id FROM employees WHERE status = 'active' AND is_faculty = 0 ORDER BY id LIMIT 4");
  if (!admin || !rooms.length) return;
  const categories = Object.fromEntries((await rows('SELECT id, code FROM asset_categories')).map((row) => [row.code, row.id]));
  const next = {};
  for (const [category, name, model, types, count, cost] of KIT) {
    for (const [index, room] of rooms.filter((row) => types.includes(row.room_type)).slice(0, 10).entries()) {
      for (let item = 0; item < count; item += 1) {
        next[category] = (next[category] ?? 0) + 1;
        // Purchase dates spread over three years; one in eight warranties ends within two months.
        const months = 6 + ((index * 5 + item) % 30);
        const [id] = await exec(`INSERT INTO assets (asset_tag, category_id, name, make_model, room_id, purchase_date, purchase_cost, warranty_until, status) VALUES (:tag, :category, :name, :model, :room, CURDATE() - INTERVAL :months MONTH, :cost, ${(index + item) % 8 === 3 ? 'CURDATE() + INTERVAL 40 DAY' : 'CURDATE() - INTERVAL :months MONTH + INTERVAL 2 YEAR'}, 'in_use')`,
          { tag: `${category}-${String(next[category]).padStart(4, '0')}`, category: categories[category], name, model, room: room.id, months, cost });
        await exec("INSERT INTO asset_movements (asset_id, to_room_id, status_after, reason, moved_by) VALUES (:id, :room, 'in_use', 'Added to the register', :user)", { id, room: room.id, user: admin.id });
      }
    }
  }
  const [{ year }] = await rows("SELECT DATE_FORMAT(CURDATE(), '%y') AS year");
  for (const [index, [type, category, priority, title, description, status, blocks, days, resolution]] of TICKETS.entries()) {
    const list = rooms.filter((row) => row.room_type === type); const room = list[(index * 3) % list.length];
    await exec(`INSERT INTO maintenance_requests (ticket_no, building_id, room_id, category, priority, title, description, status, blocks_room, assigned_employee_id, resolution, reported_by, created_at, resolved_at)
      VALUES (:no, :building, :room, :category, :priority, :title, :description, :status, :blocks, :staff, :resolution, :user, UTC_TIMESTAMP() - INTERVAL :days DAY, ${status === 'resolved' ? 'UTC_TIMESTAMP() - INTERVAL 1 DAY' : 'NULL'})`,
    { no: `MR-${year}-${String(index + 1).padStart(4, '0')}`, building: room.building_id, room: room.id, category, priority, title, description, status, blocks, staff: status === 'open' ? null : staff[index % staff.length]?.id ?? null, resolution, user: admin.id, days });
    if (blocks) await exec("UPDATE rooms SET status = 'under_maintenance' WHERE id = :id", { id: room.id }, QueryTypes.UPDATE);
  }
}
