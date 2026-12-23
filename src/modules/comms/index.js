import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { auditContext, requirePermission as needs, requirePortal, requireSession } from '../identity/index.js';
import * as announcements from './announcements.service.js';

/** Announcements API — /api/v1/admin/comms/announcements, and the reader's feed in every portal (docs/03, docs/13 §13.1). */
const orNull = (schema) => z.preprocess((value) => (value === '' || value === undefined ? null : value), schema.nullable());
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const group = { audience: z.enum(['everyone', 'students', 'teachers', 'employees']), departmentId: orNull(id), programId: orNull(id), batchId: orNull(id) };
const moment = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, 'Choose a date and a time');
const words = z.object({ version: z.number().int().optional(), title: z.string().trim().min(4, 'Write the title').max(160), body: z.string().trim().min(5, 'Write the message').max(5000), important: z.boolean().default(false), ...group });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);

const feed = (router) => {
  router.get('/announcements', handle(async (request, response) => ok(response, await announcements.feed(request.auth.userId))));
  router.post('/announcements/read', handle(async (request, response) => ok(response, await announcements.markRead(request.auth.userId), 'All marked as read')));
  router.post('/announcements/:id/read', handle(async (request, response) => ok(response, await announcements.markRead(request.auth.userId, param(request)))));
  return router;
};
export const studentRouter = Router(); studentRouter.use(requireSession(), requirePortal('student')); feed(studentRouter);
export const teacherRouter = Router(); teacherRouter.use(requireSession(), requirePortal('teacher')); feed(teacherRouter);

export const adminRouter = Router();
feed(adminRouter); // `/admin/announcements`: what is for this person; no permission needed.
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
