import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { auditContext, requirePermission as needs, requirePortal, requireSession } from '../identity/index.js';
import { BUILDING_CODES } from '../identity/permissions.catalog.js';
import * as hostel from './hostel.service.js';

/** Hostel API — /api/v1/admin/hostel/* and /student/hostel (docs/03, docs/13 §12.2). */
export { clearanceBlock } from './hostel.service.js';
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const words = (min, max, message) => z.string().trim().min(min, message).max(max);
const sharing = z.coerce.number().int().min(1).max(10);
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request), scope: request.scope ?? null });
const param = (request) => id.parse(request.params.id);

export const adminRouter = Router();
const route = (method, path, permission, work, message) => adminRouter[method](`/hostel${path}`, needs(`hostel.${permission}`, { scoped: BUILDING_CODES.has(`hostel.${permission}`) }), handle(async (request, response) => (message?.startsWith('+') ? created(response, await work(request), message.slice(1)) : ok(response, await work(request), message))));
route('get', '/hostels', 'hostels.view', (request) => hostel.hostels(request.scope));
route('get', '/hostels/:id', 'hostels.view', (request) => hostel.hostel(param(request), request.scope));
route('post', '/hostels/:id/beds', 'hostels.create', (request) => hostel.addBeds(param(request), actor(request)), '+Beds added');
route('patch', '/beds/:id', 'hostels.update', (request) => hostel.setBed(param(request), z.object({ status: z.enum(['available', 'out_of_service']) }).parse(request.body).status, actor(request)), 'Saved');
route('put', '/hostels/:id/charges', 'fee-plans.update', (request) => hostel.saveCharges(param(request), z.object({ charges: z.array(z.object({ sharing, amount: z.coerce.number('Enter the amount').min(0).max(1_000_000) })).min(1).max(10) }).parse(request.body).charges, actor(request)), 'Charges saved');
route('get', '/free-beds', 'allocations.view', (request) => hostel.freeBeds(z.object({ studentId: id, buildingId: optional(id) }).parse(request.query), request.scope));
route('get', '/residents', 'allocations.view', (request) => hostel.residents(z.object({ q: optional(z.string().trim().max(100)), buildingId: optional(id), termId: optional(id) }).parse(request.query), request.scope));
route('post', '/allocations', 'allocations.create', (request) => hostel.allocate(z.object({ studentId: id, bedId: id, fromDate: optional(day) }).parse(request.body), actor(request)), '+Bed given');
route('post', '/allocations/:id/move', 'allocations.update', (request) => hostel.move(param(request), z.object({ bedId: id, reason: words(3, 250, 'Write the reason') }).parse(request.body), actor(request)), 'Student moved');
route('post', '/allocations/:id/leave', 'allocations.update', (request) => hostel.leave(param(request), z.object({ reason: words(3, 250, 'Write the reason'), toDate: optional(day) }).parse(request.body), actor(request)), 'Stay ended');
route('post', '/bills', 'fee-plans.create', (request) => hostel.billTerm(z.object({ termId: id, dueDate: day }).parse(request.body), actor(request)), '+Bills issued');
adminRouter.get('/hostel/applications', needs('hostel.applications.view', { scoped: true }), handle(async (request, response) => {
  const query = z.object({ status: optional(z.enum(['submitted', 'accepted', 'refused', 'withdrawn'])), q: optional(z.string().trim().max(100)), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(5).max(100).default(20) }).parse(request.query);
  const { rows, count, summary } = await hostel.listApplications(query, request.scope);
  response.json({ success: true, data: { rows, summary }, meta: { page: query.page, pageSize: query.pageSize, total: count, totalPages: Math.max(1, Math.ceil(count / query.pageSize)) } });
}));
route('post', '/applications/:id/refuse', 'applications.approve', (request) => hostel.refuse(param(request), z.object({ reason: words(3, 500, 'Write the reason') }).parse(request.body).reason, actor(request)), 'Application refused');
route('post', '/incidents', 'incidents.create', (request) => hostel.addIncident(z.object({ buildingId: id, registrationNo: optional(z.string().trim().max(30)), category: z.enum(['discipline', 'health', 'damage', 'theft', 'safety', 'other']), date: day, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time'), description: words(5, 2000, 'Write what happened') }).parse(request.body), actor(request)), '+Incident recorded');
route('post', '/incidents/:id/close', 'incidents.update', (request) => hostel.closeIncident(param(request), z.object({ actionTaken: words(3, 2000, 'Write what was done') }).parse(request.body).actionTaken, actor(request)), 'Incident closed');

export const studentRouter = Router();
studentRouter.use(requireSession(), requirePortal('student'));
studentRouter.get('/hostel', handle(async (request, response) => ok(response, await hostel.mine(request.auth.userId))));
studentRouter.post('/hostel/applications', handle(async (request, response) => created(response, await hostel.apply(request.auth.userId, z.object({ termId: id, buildingId: optional(id), sharing: optional(sharing), note: optional(z.string().trim().max(500)) }).parse(request.body), actor(request)), 'Application sent')));
studentRouter.post('/hostel/applications/:id/withdraw', handle(async (request, response) => ok(response, await hostel.withdraw(request.auth.userId, param(request), actor(request)), 'Application withdrawn')));

export const publicRouter = Router();
publicRouter.get('/hostels', handle(async (_request, response) => ok(response, await hostel.publicHostels())));
