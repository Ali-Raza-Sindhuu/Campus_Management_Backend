import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { memoryImageUpload, sendPrivateFile } from '../../shared/files/storage.js';
import { auditContext, requirePermission as needs } from '../identity/index.js';
import * as campus from './admin.service.js';
import * as lists from './lists.service.js';

/** Campus & Facilities admin API — mounted under /api/v1/admin (docs/03, docs/13 §3.0). */
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');
const text = (max) => optional(z.string().trim().max(max));
const flag = z.preprocess((value) => value === true || value === 'true' || value === 1, z.boolean());
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(5).max(100).default(20), q: text(100) };
const version = z.number().int();

const building = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9]{2,10}$/, 'Use 2–10 letters or digits'), name: z.string().trim().min(3, 'Enter a name').max(150), buildingType: z.enum(campus.BUILDING_TYPES), totalFloors: z.coerce.number().int().min(1).max(50), basementFloors: z.coerce.number().int().min(0).max(5),
  genderRestriction: optional(z.enum(['male', 'female'])), managedByDepartmentId: optional(id), yearBuilt: optional(z.coerce.number().int().min(1850).max(2100)), coveredAreaSqft: optional(z.coerce.number().int().positive().max(10_000_000)),
  latitude: optional(z.coerce.number().min(-90).max(90)), longitude: optional(z.coerce.number().min(-180).max(180)), photoUrl: optional(z.string().trim().max(400).regex(/^(\/|https:\/\/)/, 'Use a link that starts with https:// or /')), description: text(4000), isPublic: flag, version: version.optional(),
});
const seats = { roomType: z.enum(campus.ROOM_TYPES), capacity: z.coerce.number().int().min(1, 'Enter the seats').max(20_000), examCapacity: optional(z.coerce.number().int().min(0).max(20_000)), ownerDepartmentId: optional(id), isBookable: flag };
const roomFields = { ...seats, name: text(120), areaSqft: optional(z.coerce.number().int().positive().max(1_000_000)), isAccessible: flag, notes: text(500), features: z.array(z.object({ featureId: id, quantity: optional(z.coerce.number().int().min(1).max(999)) })).max(30).default([]) };
const newRoom = z.object({ ...roomFields, buildingId: id, floorId: id, number: z.string().trim().regex(/^[A-Za-z0-9]{1,10}$/, 'Use letters or digits') });
const editRoom = z.object({ ...roomFields, version });
const bulk = z.object({ ...seats, floorId: id, from: z.coerce.number().int().min(1).max(999), to: z.coerce.number().int().min(1).max(999), featureIds: z.array(id).max(30).default([]), preview: flag });
const booking = z.object({ roomId: id, date: day, startTime: time, endTime: time, bookingType: z.enum(campus.BOOKING_TYPES), title: z.string().trim().min(3, 'Write what the room is for').max(160), repeatUntil: optional(day) });
const ticket = z.object({ buildingId: optional(id), roomId: optional(id), assetId: optional(id), category: z.enum(['electrical', 'plumbing', 'it', 'furniture', 'civil', 'hvac', 'cleaning', 'other']), priority: z.enum(['low', 'medium', 'high', 'urgent']), title: z.string().trim().min(3, 'Write the problem in a few words').max(160), description: text(2000), blocksRoom: flag, assignedEmployeeId: optional(id) });
const ticketChange = z.object({ status: optional(z.enum(['open', 'in_progress', 'on_hold', 'resolved'])), priority: optional(z.enum(['low', 'medium', 'high', 'urgent'])), assignedEmployeeId: z.union([id, z.null()]).optional(), resolution: text(1000), version });
const assetFields = { categoryId: id, name: z.string().trim().min(2, 'Enter a name').max(160), makeModel: text(160), serialNo: text(80), custodianEmployeeId: optional(id), purchaseDate: optional(day), purchaseCost: optional(z.coerce.number().min(0).max(1_000_000_000)), warrantyUntil: optional(day), notes: text(500) };

const page = (response, { rows, count, summary }, { page: current, pageSize }) => response.status(200).json({ success: true, data: { rows, summary }, meta: { page: current, pageSize, total: count, totalPages: Math.max(1, Math.ceil(count / pageSize)) } });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);

export const facilitiesRouter = Router();
const r = facilitiesRouter;
const read = (path, code, work) => r.get(`/campus${path}`, needs(code), handle(async (request, response) => ok(response, await work(request))));
const write = (method, path, code, work, message) => r[method](`/campus${path}`, needs(code), handle(async (request, response) => (method === 'post' && message?.startsWith('+') ? created(response, await work(request), message.slice(1)) : ok(response, await work(request) ?? null, message))));

read('/lookups', 'campus.rooms.view', campus.lookups);
read('/buildings', 'campus.buildings.view', campus.listBuildings);
read('/buildings/:id', 'campus.buildings.view', (request) => campus.buildingDetail(param(request)));
write('post', '/buildings', 'campus.buildings.create', (request) => campus.saveBuilding(null, building.parse(request.body), actor(request)), '+Building added');
write('put', '/buildings/:id', 'campus.buildings.update', (request) => campus.saveBuilding(param(request), building.parse(request.body), actor(request)), 'Building saved');
write('post', '/buildings/:id/status', 'campus.buildings.update', (request) => campus.setBuildingStatus(param(request), z.enum(campus.BUILDING_STATUSES).parse(request.body.status), actor(request)), 'Status changed');
write('delete', '/buildings/:id', 'campus.buildings.delete', (request) => campus.deleteBuilding(param(request), actor(request)), 'Building deleted');
write('post', '/buildings/:id/rooms', 'campus.rooms.create', (request) => campus.bulkRooms(param(request), bulk.parse(request.body), actor(request)), 'Rooms checked');

const roomQuery = z.object({ ...paging, buildingId: optional(id), floorId: optional(id), type: optional(z.enum(['teaching', ...campus.ROOM_TYPES])), status: optional(z.enum(campus.ROOM_STATUSES)), minCapacity: optional(z.coerce.number().int().positive()), featureId: optional(id), use: optional(z.enum(['unused'])), sort: optional(z.string().regex(/^-?(code|capacity|use)$/)) });
r.get('/campus/rooms', needs('campus.rooms.view'), handle(async (request, response) => { const query = roomQuery.parse(request.query); page(response, await campus.listRooms(query), query); }));
read('/rooms/free', 'campus.room-bookings.view', (request) => campus.freeRoomsFor(z.object({ date: day, startTime: time, endTime: time, capacity: optional(z.coerce.number().int().positive()) }).parse(request.query)));
read('/rooms/:id', 'campus.rooms.view', (request) => campus.roomDetail(param(request), z.object({ termId: optional(id) }).parse(request.query)));
read('/rooms/:id/impact', 'campus.rooms.view', (request) => campus.roomImpact(param(request)));
write('post', '/rooms', 'campus.rooms.create', (request) => campus.createRoom(newRoom.parse(request.body), actor(request)), '+Room added');
write('put', '/rooms/:id', 'campus.rooms.update', (request) => campus.updateRoom(param(request), editRoom.parse(request.body), actor(request)), 'Room saved');
write('post', '/rooms/:id/status', 'campus.rooms.update', async (request) => { await campus.setRoomStatus(param(request), z.object({ status: z.enum(campus.ROOM_STATUSES), confirm: flag }).parse(request.body), actor(request)); return campus.roomDetail(param(request)); }, 'Room updated');

read('/day', 'campus.room-bookings.view', (request) => campus.dayPlan(z.object({ date: day, buildingId: optional(id), type: optional(z.enum(['teaching', ...campus.ROOM_TYPES])), busyOnly: flag }).parse(request.query)));
read('/conflicts', 'campus.room-bookings.view', campus.conflicts);
const bookingQuery = z.object({ ...paging, when: optional(z.enum(['upcoming', 'past', 'cancelled'])), kind: optional(z.enum(['manual', 'exam'])) });
r.get('/campus/room-bookings', needs('campus.room-bookings.view'), handle(async (request, response) => { const query = bookingQuery.parse(request.query); page(response, await campus.listBookings(query), query); }));
write('post', '/room-bookings', 'campus.room-bookings.create', (request) => campus.createBooking(booking.parse(request.body), actor(request)), '+Room booked');
write('post', '/room-bookings/:id/cancel', 'campus.room-bookings.update', (request) => campus.cancelBooking(param(request), z.object({ note: z.string().trim().min(3, 'Give a reason').max(300) }).parse(request.body).note, actor(request)), 'Booking cancelled');
write('post', '/room-bookings/:id/move', 'campus.room-bookings.update', (request) => campus.moveBooking(param(request), id.parse(request.body.roomId), actor(request)), 'Booking moved');

read('/maintenance', 'campus.maintenance.view', (request) => campus.listTickets(z.object({ buildingId: optional(id), category: text(20), assignedId: optional(id) }).parse(request.query)));
write('post', '/maintenance', 'campus.maintenance.create', (request) => campus.createTicket(ticket.parse(request.body), actor(request)), '+Request added');
write('put', '/maintenance/:id', 'campus.maintenance.update', (request) => campus.updateTicket(param(request), ticketChange.parse(request.body), actor(request)), 'Request updated');
const addPhoto = (path, kind, code) => r.post(`/campus/maintenance/:id/${path}`, needs(code), memoryImageUpload.single('photo'), handle(async (request, response) => created(response, await campus.addTicketPhoto(param(request), kind, request.file, actor(request)), 'Photo added')));
addPhoto('photos', 'problem', 'campus.maintenance.create');
addPhoto('done-photos', 'done', 'campus.maintenance.update');
r.get('/campus/maintenance/:id/photos/:photoId/file', needs('campus.maintenance.view'), handle(async (request, response) => sendPrivateFile(response, await campus.ticketPhoto(param(request), id.parse(request.params.photoId)))));

const assetQuery = z.object({ ...paging, categoryId: optional(id), buildingId: optional(id), roomId: optional(id), status: optional(z.enum(['in_use', 'in_store', 'under_repair', 'disposed'])), warranty: optional(z.enum(['ending'])) });
r.get('/campus/assets', needs('campus.assets.view'), handle(async (request, response) => { const query = assetQuery.parse(request.query); page(response, await campus.listAssets(query), query); }));
read('/assets/:id', 'campus.assets.view', (request) => campus.assetDetail(param(request)));
write('post', '/assets', 'campus.assets.create', (request) => campus.createAssets(z.object({ ...assetFields, roomId: optional(id), quantity: z.coerce.number().int().min(1).max(100).default(1) }).parse(request.body), actor(request)), '+Added to the register');
write('put', '/assets/:id', 'campus.assets.update', (request) => campus.updateAsset(param(request), z.object({ ...assetFields, version }).parse(request.body), actor(request)), 'Asset saved');
write('post', '/assets/:id/move', 'campus.assets.update', (request) => campus.moveAsset(param(request), z.object({ roomId: optional(id), status: z.enum(['in_use', 'in_store', 'under_repair', 'disposed']), reason: text(300) }).parse(request.body), actor(request)), 'Asset moved');

/** CA11 — asset categories and room features; the right is the one of the page they serve. */
for (const [kind, area] of [['asset-categories', 'assets'], ['features', 'rooms']]) {
  const entry = z.object({ code: text(30), name: z.string().trim().min(2, 'Enter a name').max(80) });
  read(`/${kind}`, `campus.${area}.view`, () => lists.listEntries(kind));
  write('post', `/${kind}`, `campus.${area}.create`, (request) => lists.saveEntry(kind, null, entry.parse(request.body), actor(request)), '+Added to the list');
  write('put', `/${kind}/:id`, `campus.${area}.update`, (request) => lists.saveEntry(kind, param(request), entry.parse(request.body), actor(request)), 'Name saved');
  write('delete', `/${kind}/:id`, `campus.${area}.delete`, (request) => lists.deleteEntry(kind, param(request), actor(request)), 'Removed from the list');
}
