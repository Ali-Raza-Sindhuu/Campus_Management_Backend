import { select } from '../../shared/db/query.js';

/** Public buildings with room summaries — docs/01 §5. */
export async function listPublicBuildings({ type } = {}) {
  const buildings = await select(`SELECT b.id, b.code, b.name, b.building_type, b.status, b.total_floors, b.basement_floors, b.gender_restriction,
      b.year_built, b.covered_area_sqft, b.latitude, b.longitude, b.photo_url, b.description,
      (SELECT COUNT(*) FROM rooms r WHERE r.building_id = b.id AND r.status = 'active' AND r.deleted_at IS NULL) AS room_count,
      (SELECT COALESCE(SUM(r.capacity), 0) FROM rooms r WHERE r.building_id = b.id AND r.status = 'active' AND r.deleted_at IS NULL
         AND r.room_type IN ('classroom', 'lecture_hall', 'lab', 'computer_lab', 'seminar_room')) AS teaching_seats
    FROM buildings b
    WHERE b.is_public = 1 AND b.deleted_at IS NULL AND b.status <> 'closed' ${type ? 'AND b.building_type = :type' : ''}
    ORDER BY FIELD(b.status, 'active', 'under_renovation', 'under_construction', 'planned'), b.name`, { type }, ['latitude', 'longitude', 'roomCount', 'teachingSeats']);
  if (buildings.length === 0) return [];

  const ids = buildings.map((building) => building.id);
  const roomTypes = await select(`SELECT building_id, room_type, COUNT(*) AS total FROM rooms
    WHERE building_id IN (:ids) AND status = 'active' AND deleted_at IS NULL GROUP BY building_id, room_type ORDER BY total DESC`, { ids }, ['total']);
  const features = await select(`SELECT DISTINCT r.building_id, f.code, f.name FROM room_features rf
    JOIN rooms r ON r.id = rf.room_id JOIN features f ON f.id = rf.feature_id
    WHERE r.building_id IN (:ids) AND r.status = 'active'`, { ids });

  return buildings.map(({ id, ...building }) => ({
    ...building,
    roomTypes: roomTypes.filter((row) => row.buildingId === id).map(({ roomType, total }) => ({ roomType, total })),
    features: features.filter((row) => row.buildingId === id).map(({ code, name }) => ({ code, name })),
  }));
}

export async function getCampusStats() {
  const [row] = await select(`SELECT
    (SELECT COUNT(*) FROM buildings WHERE status = 'active' AND deleted_at IS NULL) AS buildings,
    (SELECT COUNT(*) FROM rooms WHERE status = 'active' AND deleted_at IS NULL) AS rooms,
    (SELECT COUNT(*) FROM rooms WHERE status = 'active' AND room_type IN ('lab', 'computer_lab') AND deleted_at IS NULL) AS labs`, {}, ['buildings', 'rooms', 'labs']);
  return row;
}

/** Small room list for dropdowns (GET /admin/lookups/rooms?search=) — docs/03 §2 Lookup. */
export async function roomLookup({ search, limit = 20 }) {
  return select(`SELECT r.id, r.code, CONCAT(r.code, COALESCE(CONCAT(' · ', r.name), ''), ' · ', b.name) AS label, r.room_type, r.capacity
    FROM rooms r JOIN buildings b ON b.id = r.building_id
    WHERE r.deleted_at IS NULL AND r.status = 'active' ${search ? 'AND (r.code LIKE :search OR r.name LIKE :search OR b.name LIKE :search)' : ''}
    ORDER BY r.code LIMIT :limit`, { search: `%${search}%`, limit });
}
