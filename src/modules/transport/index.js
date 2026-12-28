import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { auditContext, requirePermission as needs, requirePortal, requireSession } from '../identity/index.js';
import * as transport from './transport.service.js';

/** Transport API — /api/v1/admin/transport/*, /student/transport, /public/transport (docs/03, docs/13 §12.3). */
export { clearanceBlock } from './transport.service.js';
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const orNull = (schema) => z.preprocess((value) => (value === '' || value === undefined ? null : value), schema.nullable());
const id = z.coerce.number().int().positive();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');
const degree = (limit) => orNull(z.coerce.number().min(-limit).max(limit)).default(null);
const route = z.object({
  version: z.number().int().optional(), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'Use 2 to 12 letters or digits'), name: z.string().trim().min(3, 'Write the name').max(150), fare: z.coerce.number('Enter the fare').min(0).max(1_000_000), status: z.enum(['active', 'stopped']).default('active'),
  stops: z.array(z.object({ id: optional(id), name: z.string().trim().min(2, 'Write the stop').max(150), pickupTime: time, latitude: degree(90), longitude: degree(180) }).refine((stop) => (stop.latitude === null) === (stop.longitude === null), { path: ['latitude'], message: 'Give both numbers of the place' })).min(1, 'Add at least one stop').max(40), vehicleIds: z.array(id).max(30).default([]),
});
const vehicle = z.object({ registrationNo: z.string().trim().toUpperCase().min(3, 'Write the number plate').max(20), vehicleType: z.enum(['bus', 'coaster', 'van']), seats: z.coerce.number('Enter the seats').int().min(1, 'Enter the seats').max(120), driverName: orNull(z.string().trim().max(120)), driverPhone: orNull(z.string().trim().max(40)), fitnessUntil: orNull(day), status: z.enum(['active', 'in_repair', 'retired']).default('active') });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);

export const adminRouter = Router();
const add = (method, path, permission, work, message) => adminRouter[method](`/transport${path}`, needs(`transport.${permission}`), handle(async (request, response) => (message?.startsWith('+') ? created(response, await work(request), message.slice(1)) : ok(response, await work(request), message))));
add('get', '/overview', 'routes.view', (request) => transport.overview(z.object({ termId: optional(id) }).parse(request.query).termId));
add('post', '/routes', 'routes.create', (request) => transport.saveRoute(null, route.parse(request.body), actor(request)), '+Route added');
add('put', '/routes/:id', 'routes.update', (request) => transport.saveRoute(param(request), route.parse(request.body), actor(request)), 'Route saved');
add('post', '/vehicles', 'vehicles.create', (request) => transport.saveVehicle(null, vehicle.parse(request.body), actor(request)), '+Vehicle added');
add('put', '/vehicles/:id', 'vehicles.update', (request) => transport.saveVehicle(param(request), vehicle.parse(request.body), actor(request)), 'Vehicle saved');
add('get', '/riders', 'subscriptions.view', (request) => transport.riders(z.object({ q: optional(z.string().trim().max(100)), routeId: optional(id), termId: optional(id), status: optional(z.enum(['requested', 'active', 'refused', 'ended', 'cancelled'])) }).parse(request.query)));
add('post', '/riders', 'subscriptions.create', (request) => transport.addRider(z.object({ registrationNo: z.string().trim().min(3, 'Write the registration number').max(30), routeId: id, stopId: id, termId: id }).parse(request.body), actor(request)), '+Seat given');
add('post', '/riders/:id/decide', 'subscriptions.update', (request) => transport.decide(param(request), z.object({ action: z.enum(['accept', 'refuse', 'end']), reason: optional(z.string().trim().max(300)) }).refine((value) => value.action === 'accept' || value.reason?.length >= 3, { path: ['reason'], message: 'Write the reason' }).parse(request.body), actor(request)), 'Saved');
add('post', '/bills', 'subscriptions.create', (request) => transport.billTerm(z.object({ termId: id, dueDate: day }).parse(request.body), actor(request)), '+Bills issued');

export const publicRouter = Router();
publicRouter.get('/transport/routes', handle(async (_request, response) => ok(response, await transport.publicRoutes())));

export const studentRouter = Router();
const place = { routeId: id, stopId: id };
studentRouter.use(requireSession(), requirePortal('student'));
studentRouter.get('/transport', handle(async (request, response) => ok(response, await transport.mine(request.auth.userId))));
studentRouter.post('/transport', handle(async (request, response) => created(response, await transport.request(request.auth.userId, z.object({ ...place, termId: id }).parse(request.body), actor(request)), 'Request sent')));
studentRouter.post('/transport/:id/change', handle(async (request, response) => ok(response, await transport.change(request.auth.userId, param(request), z.object(place).parse(request.body), actor(request)), 'Saved')));
studentRouter.post('/transport/:id/cancel', handle(async (request, response) => ok(response, await transport.cancel(request.auth.userId, param(request), actor(request)), 'Request cancelled')));
