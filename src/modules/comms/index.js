import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { accessOf, auditContext, can as holds, requirePermission as needs, requirePortal, requireSession } from '../identity/index.js';
import { memoryUpload, sendPrivateFile } from '../../shared/files/storage.js';
import * as announcements from './announcements.service.js';
import * as notifications from './notifications.service.js';
import * as tickets from './tickets.service.js';

/** For every module that has news for one person (docs/13 §13.3). */
export { notify, notifyStudent } from './notifications.service.js';

/** Announcements API — /api/v1/admin/comms/announcements, and the reader's feed in every portal (docs/03, docs/13 §13.1). */
const orNull = (schema) => z.preprocess((value) => (value === '' || value === undefined ? null : value), schema.nullable());
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const group = { audience: z.enum(['everyone', 'students', 'teachers', 'employees']), departmentId: orNull(id), programId: orNull(id), batchId: orNull(id) };
const moment = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, 'Choose a date and a time');
const words = z.object({ version: z.number().int().optional(), title: z.string().trim().min(4, 'Write the title').max(160), body: z.string().trim().min(5, 'Write the message').max(5000), important: z.boolean().default(false), ...group });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);

const feed = (router, portal) => {
  router.get('/notifications', handle(async (request, response) => ok(response, await notifications.listNotifications(request.auth.userId, portal))));
  router.post('/notifications/read', handle(async (request, response) => ok(response, await notifications.readNotifications(request.auth.userId, portal))));
  router.post('/notifications/:id/read', handle(async (request, response) => ok(response, await notifications.readNotifications(request.auth.userId, portal, param(request)))));
  router.get('/announcements', handle(async (request, response) => ok(response, await announcements.feed(request.auth.userId))));
  router.post('/announcements/read', handle(async (request, response) => ok(response, await announcements.markRead(request.auth.userId), 'All marked as read')));
  router.post('/announcements/:id/read', handle(async (request, response) => ok(response, await announcements.markRead(request.auth.userId, param(request)))));
  return router;
};
export const studentRouter = Router(); studentRouter.use(requireSession(), requirePortal('student')); feed(studentRouter, 'student');
export const teacherRouter = Router(); teacherRouter.use(requireSession(), requirePortal('teacher')); feed(teacherRouter, 'teacher');

export const adminRouter = Router();
feed(adminRouter, 'admin'); // `/admin/announcements` and `/admin/notifications`: what is for this person; no permission needed.
const base = '/comms/announcements'; const can = (action) => needs(`comms.announcements.${action}`);
adminRouter.get('/comms/audience', can('view'), handle(async (_request, response) => ok(response, await announcements.options())));
adminRouter.get('/comms/audience/count', can('view'), handle(async (request, response) => ok(response, await announcements.countAudience(z.object(group).parse(request.query)))));
adminRouter.get(base, can('view'), handle(async (request, response) => { const query = z.object({ q: optional(z.string().trim().max(100)), state: optional(z.enum(['draft', 'scheduled', 'live', 'ended', 'withdrawn'])), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) }).parse(request.query); paginated(response, await announcements.list(query), query); }));
adminRouter.get(`${base}/:id`, can('view'), handle(async (request, response) => ok(response, await announcements.detail(param(request)))));
adminRouter.post(base, can('create'), handle(async (request, response) => created(response, await announcements.save(null, words.parse(request.body), actor(request)), 'Draft saved')));
adminRouter.put(`${base}/:id`, can('update'), handle(async (request, response) => ok(response, await announcements.save(param(request), words.parse(request.body), actor(request)), 'Saved')));
adminRouter.post(`${base}/:id/publish`, can('publish'), handle(async (request, response) => ok(response, await announcements.publish(param(request), z.object({ publishAt: orNull(moment), expiresAt: orNull(moment) }).parse(request.body), actor(request)), 'Published')));
adminRouter.post(`${base}/:id/withdraw`, can('publish'), handle(async (request, response) => ok(response, await announcements.withdraw(param(request), z.object({ reason: z.string().trim().min(3, 'Write the reason').max(300) }).parse(request.body).reason, actor(request)), 'Withdrawn')));
adminRouter.delete(`${base}/:id`, can('delete'), handle(async (request, response) => ok(response, await announcements.remove(param(request), actor(request)), 'Draft deleted')));

// ── Support tickets (TK1–TK6) ───────────────────────────────────────────────
const message = z.string().trim().min(2, 'Write a message').max(4000);
const ownTicket = (request) => String(request.params.id).slice(0, 26);
const flag = z.preprocess((value) => value === true || value === 'true' || value === '1', z.boolean());
studentRouter.get('/tickets', handle(async (request, response) => ok(response, await tickets.myTickets(request.auth.userId))));
studentRouter.post('/tickets', memoryUpload.single('file'), handle(async (request, response) => created(response, await tickets.openTicket(z.object({ category: z.enum(tickets.CATEGORIES), subject: z.string().trim().min(4, 'Write the subject').max(160), body: z.string().trim().min(10, 'Write a few words more').max(4000) }).parse(request.body), request.file, actor(request)), 'Ticket sent')));
studentRouter.get('/tickets/:id', handle(async (request, response) => ok(response, await tickets.myTicket(request.auth.userId, ownTicket(request)))));
studentRouter.post('/tickets/:id/messages', memoryUpload.single('file'), handle(async (request, response) => created(response, await tickets.replyOwn(ownTicket(request), z.object({ body: message }).parse(request.body), request.file, actor(request)))));
studentRouter.post('/tickets/:id/close', handle(async (request, response) => ok(response, await tickets.closeOwn(ownTicket(request), actor(request)), 'Ticket closed')));
studentRouter.get('/tickets/:id/messages/:messageId/file', handle(async (request, response) => sendPrivateFile(response, await tickets.ownFile(request.auth.userId, ownTicket(request), id.parse(request.params.messageId)))));

const offices = async (request) => { const access = await accessOf(request); return tickets.officesOf((code) => holds(access, code)); };
const inbox = needs('comms.tickets.view'); const answer = needs('comms.tickets.update');
adminRouter.get('/comms/tickets', inbox, handle(async (request, response) => ok(response, await tickets.listTickets(z.object({ status: optional(z.enum(['open', 'answered', 'closed'])), category: optional(z.enum(tickets.CATEGORIES)), search: optional(z.string().trim().max(100)), own: flag }).parse(request.query), await offices(request), request.auth.userId))));
adminRouter.get('/comms/tickets/:id', inbox, handle(async (request, response) => ok(response, await tickets.getTicket(param(request), await offices(request)))));
adminRouter.post('/comms/tickets/:id/messages', answer, memoryUpload.single('file'), handle(async (request, response) => created(response, await tickets.reply(param(request), z.object({ body: message, internal: flag, close: flag }).parse(request.body), request.file, await offices(request), actor(request)))));
adminRouter.post('/comms/tickets/:id/change', answer, handle(async (request, response) => ok(response, await tickets.change(param(request), z.object({ action: z.enum(['take', 'move', 'close', 'reopen']), category: optional(z.enum(tickets.CATEGORIES)) })
  .refine((value) => value.action !== 'move' || value.category, { path: ['category'], message: 'Choose the office' }).parse(request.body), await offices(request), actor(request)))));
adminRouter.get('/comms/tickets/:id/messages/:messageId/file', inbox, handle(async (request, response) => sendPrivateFile(response, await tickets.officeFile(param(request), id.parse(request.params.messageId), await offices(request)))));
