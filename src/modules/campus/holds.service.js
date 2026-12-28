import { exec, fail, insertRow, rows } from '../teaching/shared.js';
import { clashes, lockRoom } from './admin.service.js';

/**
 * CA6 for the other modules: an entry test, an interview or a convocation takes its room here, so the timetable, the bookings and
 * the closures are all checked in one place. The booking stays owned by that module (CA7).
 */
const local = (value) => new Date(new Date(value).getTime() + 5 * 3_600_000).toISOString();
const utc = (value) => new Date(value).toISOString().slice(0, 19).replace('T', ' ');

export async function holdRoom({ roomId, startsAt, endsAt, bookingType, sourceType, sourceId, title, userId, path = 'roomId' }, t) {
  const room = await lockRoom(roomId, t, path);
  const found = await clashes({ roomId, date: local(startsAt).slice(0, 10), startTime: local(startsAt).slice(11, 16), endTime: local(endsAt).slice(11, 16) }, t);
  if (found.length) { const message = `${room.code} is used by ${found[0]}.`; throw fail(409, 'SCHEDULE_CONFLICT', message, [{ path, message }]); }
  return insertRow('room_bookings', { roomId, startsAt: utc(startsAt), endsAt: utc(endsAt), bookingType, sourceType, sourceId, title: title.slice(0, 190), bookedBy: userId, status: 'confirmed' }, t);
}

export const releaseRooms = (sourceType, sourceId, t) => exec("UPDATE room_bookings SET status = 'cancelled' WHERE source_type = :sourceType AND source_id = :sourceId AND status = 'confirmed'", { sourceType, sourceId }, t);

/** The first room of a type that is free between two times, smallest first; null when all are taken. */
export async function freeRoom({ roomTypes, seats = 1, date, startTime, endTime }, t) {
  const list = await rows("SELECT id, code, name, exam_capacity FROM rooms WHERE room_type IN (:roomTypes) AND status = 'active' AND is_bookable = 1 AND deleted_at IS NULL AND GREATEST(capacity, exam_capacity) >= :seats ORDER BY capacity, code", { roomTypes, seats }, t, []);
  for (const room of list) if (!(await clashes({ roomId: room.id, date, startTime, endTime }, t)).length) return room;
  return null;
}
