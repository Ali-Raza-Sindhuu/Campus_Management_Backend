import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { auditContext, requirePermission as needs, requirePortal, requireSession } from '../identity/index.js';
import * as library from './circulation.service.js';
import { lookupIsbn } from './isbn.js';

/** Library API — /api/v1/admin/library/*, /student/library/*, /teacher/library/* (docs/03, docs/13 §12.1). */
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = z.coerce.number().int().positive();
const text = (max) => optional(z.string().trim().max(max));
const paging = { q: text(100), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(5).max(100).default(20) };
const type = z.enum(['student', 'employee']);
const code = z.string().trim().min(1, 'Scan or type a barcode').max(40);
const place = { roomId: optional(id), shelf: text(40) };
const item = {
  itemType: z.enum(library.ITEM_TYPES), isbn: optional(z.string().trim().transform((value) => value.replace(/[\s-]/g, '')).pipe(z.string().regex(/^(\d{9}[\dXx]|\d{13})$/, 'An ISBN has 10 or 13 digits'))), title: z.string().trim().min(1, 'Write the title').max(300), authors: z.string().trim().min(1, 'Write the authors').max(300),
  publisher: text(190), edition: text(40), year: optional(z.coerce.number().int().min(1000).max(2100)), subjects: text(300), callNumber: text(60), language: z.string().trim().min(1).max(40).default('English'), price: optional(z.coerce.number().min(0).max(1_000_000)), isPublic: z.boolean().default(true),
};
const count = (min) => z.coerce.number().int().min(min).max(100, 'At most 100 at a time');
const limit = z.object({ loans: z.coerce.number().int().min(1).max(50), days: z.coerce.number().int().min(1).max(365) });
const policies = z.object({ version: z.number().int(), student: limit, employee: limit, renewals: z.coerce.number().int().min(0).max(20), finePerDay: z.coerce.number().int().min(0).max(10_000), blockFinesOver: z.coerce.number().int().min(0).max(1_000_000), holdDays: z.coerce.number().int().min(1).max(30) });
const desk = z.object({ readerType: type, readerId: id });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request) => id.parse(request.params.id);
const page = (response, { rows, count: total, summary }, query) => response.status(200).json({ success: true, data: { rows, summary }, meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } });

export const libraryRouter = Router();
const route = (method, path, permission, work, message) => libraryRouter[method](`/library${path}`, needs(`library.${permission}`), handle(async (request, response) => (message?.startsWith('+') ? created(response, await work(request), message.slice(1)) : ok(response, await work(request), message))));
const list = (path, permission, schema, work) => libraryRouter.get(`/library${path}`, needs(`library.${permission}`), handle(async (request, response) => { const query = schema.parse(request.query); page(response, await work(query), query); }));

list('/items', 'catalogue.view', z.object({ ...paging, type: optional(z.enum(library.ITEM_TYPES)), state: optional(z.enum(['available', 'none', 'waiting'])) }), library.listItems);
route('get', '/rooms', 'catalogue.view', library.libraryRooms);
route('post', '/items', 'catalogue.create', (request) => library.createItem(z.object({ ...item, copies: count(0).default(0), ...place }).parse(request.body), actor(request)), '+Title added');
route('get', '/isbn/:isbn', 'catalogue.create', (request) => lookupIsbn(z.string().max(30).parse(request.params.isbn).replace(/[\s-]/g, '').toUpperCase()));
route('get', '/items/:id', 'catalogue.view', (request) => library.getItem(param(request)));
route('put', '/items/:id', 'catalogue.update', (request) => library.saveItem(param(request), z.object({ ...item, version: z.number().int() }).parse(request.body), actor(request)), 'Saved');
route('delete', '/items/:id', 'catalogue.delete', (request) => library.deleteItem(param(request), actor(request)), 'Title deleted');
route('post', '/items/:id/copies', 'catalogue.update', (request) => library.addCopies(param(request), z.object({ count: count(1), ...place }).parse(request.body), actor(request)), '+Copies added');
route('patch', '/copies/:id', 'catalogue.update', (request) => library.saveCopy(param(request), z.object({ status: z.enum(['available', 'damaged', 'lost', 'withdrawn', 'on_loan', 'reserved']), ...place }).parse(request.body), actor(request)), 'Saved');
route('get', '/readers', 'circulation.view', (request) => library.findReaders(z.string().trim().min(2, 'Type at least two letters').max(60).parse(request.query.q)));
route('get', '/readers/:type/:id', 'circulation.view', (request) => library.reader(type.parse(request.params.type), param(request)));
list('/loans', 'circulation.view', z.object({ ...paging, state: z.enum(['open', 'overdue', 'soon', 'returned']).default('open') }), library.listLoans);
route('post', '/issue', 'circulation.create', (request) => library.issue(desk.extend({ code }).parse(request.body), actor(request)), '+Book issued');
route('post', '/return', 'circulation.update', (request) => library.takeBack(z.object({ code, condition: z.enum(['good', 'damaged', 'lost']).default('good'), charge: optional(z.coerce.number().min(0).max(1_000_000)), note: text(300) }).parse(request.body), actor(request)), 'Book returned');
route('post', '/loans/:id/renew', 'circulation.update', (request) => library.renew(param(request), actor(request)), 'Loan renewed');
route('get', '/reservations', 'reservations.view', library.listReservations);
route('post', '/reservations', 'reservations.create', (request) => library.reserve(desk.extend({ itemId: id }).parse(request.body), actor(request)), '+Reserved');
route('post', '/reservations/:id/cancel', 'reservations.update', (request) => library.cancelReservation(param(request), actor(request)), 'Reservation cancelled');
route('get', '/policies', 'circulation.view', () => library.policies());
route('put', '/policies', 'fines.update', (request) => library.savePolicies(policies.parse(request.body), actor(request)), 'Limits saved');

/** The same five actions for a student and a teacher; the reader always comes from the session. */
function portal(kind) {
  const router = Router(); router.use(requireSession(), requirePortal(kind === 'student' ? 'student' : 'teacher')); const own = (request) => library.ownReader(request.auth.userId, kind);
  router.get('/library', handle(async (request, response) => ok(response, await library.myLibrary(request.auth.userId, kind))));
  router.get('/library/search', handle(async (request, response) => { const query = z.object(paging).parse(request.query); page(response, await library.searchForReader(request.auth.userId, kind, query), query); }));
  router.post('/library/loans/:id/renew', handle(async (request, response) => ok(response, await library.renew(param(request), actor(request), await own(request)), 'Renewed')));
  router.post('/library/reservations', handle(async (request, response) => { const reader = await own(request); created(response, await library.reserve({ readerType: reader.type, readerId: reader.id, itemId: z.object({ itemId: id }).parse(request.body).itemId }, actor(request)), 'Reserved'); }));
  router.post('/library/reservations/:id/cancel', handle(async (request, response) => ok(response, await library.cancelReservation(param(request), actor(request), await own(request)), 'Reservation cancelled')));
  return router;
}
export const studentRouter = portal('student');
export const teacherRouter = portal('employee');
