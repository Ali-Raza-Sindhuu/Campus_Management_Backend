import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { accessOf, auditContext, can, recordInScope, requirePermission, requirePortal } from '../identity/index.js';
import { requireSession } from '../identity/guards.js';
import * as records from './records.service.js';
import * as lifecycle from './lifecycle.service.js';
import * as services from './services.service.js';
import * as importer from './import.service.js';
import * as photos from './photo.service.js';
import * as projects from './projects.service.js';
import * as letters from './letters.service.js';
import { honeypot, publicFormLimiter } from '../../shared/http/rateLimits.js';
import { memoryImageUpload } from '../../shared/files/storage.js';
import { HOLD_BLOCKS, HOLD_TYPES, STATUSES } from './shared.js';

/** Students module routes — docs/03 §Students, rules docs/13 §8.0 (ST1–ST18). */

/** For Admissions (enrolment) and Exams (standing after results). */
export { provisionEnrollment } from './records.service.js';
export { applyTermStanding } from './lifecycle.service.js';
export { photoFile } from './photo.service.js';

const id = z.coerce.number().int().positive();
const version = z.coerce.number().int().positive();
const text = (min, max) => z.string().trim().min(min).max(max);
const optional = (schema) => schema.optional().nullable().or(z.literal('').transform(() => null));
const cnic = z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use 12345-1234567-1');
const phone = z.string().trim().regex(/^(\+92|0)3\d{2}-?\d{7}$/, 'Use 03XX-XXXXXXX');
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const decision = z.enum(['approve', 'reject']);

const guardian = z.object({
  id: id.optional(), fullName: text(2, 150), relation: z.enum(['father', 'mother', 'guardian', 'spouse', 'sibling', 'other']),
  phone: optional(phone), email: optional(z.email()), occupation: optional(text(1, 120)), isPrimary: z.boolean().optional(), isEmergencyContact: z.boolean().optional(),
});
const personal = {
  fullName: text(2, 150), fatherName: text(2, 150), cnic: optional(cnic), dob: optional(z.iso.date()), gender: optional(z.enum(['male', 'female', 'other'])),
  nationality: optional(text(2, 60)), domicile: optional(text(2, 60)), phone: optional(phone), address: optional(text(3, 500)),
};

/** Anybody who holds a printed letter can check it (ST25). */
export const publicRouter = Router();
publicRouter.post('/letters/verify', publicFormLimiter, honeypot, handle(async (request, response) => ok(response, await letters.verifyLetter(z.object({ letterNo: text(5, 20), code: z.string().trim().length(8, 'The code has 8 signs') }).parse(request.body)))));

export const adminRouter = Router();
const route = (method, path, permission, controller) => adminRouter[method](path, requirePermission(permission), handle(controller));

// Records (ST1–ST3, ST16, ST17)
// Reading students is limited to the departments of a HOD or Dean (docs/13 RS5–RS7).
const scopedView = requirePermission('students.students.view', { scoped: true });
// Codes of programmes, batches and terms only: every page that filters by them may read the list.
adminRouter.get('/students/lookups', requirePermission(['students.students.view', 'students.status-requests.view', 'students.term-activation.view', 'registration.windows.view', 'registration.enrollments.view', 'registration.attendance.view'], { scoped: true }), handle(async (request, response) => ok(response, await records.lookups(request.scope))));
adminRouter.get('/students/summary', scopedView, handle(async (request, response) => ok(response, await records.studentKpis(request.scope))));
adminRouter.get('/students', scopedView, handle(async (request, response) => {
  const query = z.object({
    search: z.string().trim().max(100).optional(), status: z.enum(STATUSES).optional(), standing: z.enum(['good', 'probation', 'dismissal_recommended', 'deans_list']).optional(),
    programId: id.optional(), batchId: id.optional(), holds: z.enum(['1', 'true']).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25),
  }).parse(request.query);
  paginated(response, await records.listStudents(query, request.scope), query);
}));
route('post', '/students', 'students.students.create', async (request, response) => created(response, await records.createStudent(z.object({
  ...personal, email: z.email(), programId: id, batchId: id.optional(), batchSectionId: id.optional(), admissionTermId: id,
  registrationNo: z.string().trim().regex(/^NBU-[A-Z0-9]{2,6}-\d{6}$/, 'Use NBU-FA23-000123').optional(), guardianName: optional(text(2, 150)),
  guardianRelation: optional(z.enum(['father', 'mother', 'guardian', 'spouse', 'sibling', 'other'])), guardianPhone: optional(phone), reason: optional(text(3, 500)),
}).parse(request.body), actor(request)), 'Student added'));

// Holds (ST11)
route('get', '/students/holds', 'students.holds.view', async (request, response) => ok(response, await services.listHolds({ active: request.query.active === '1' })));
route('post', '/students/:id/holds', 'students.holds.create', async (request, response) => created(response, await services.placeHold(id.parse(request.params.id), z.object({
  holdType: z.enum(HOLD_TYPES), blocks: z.array(z.enum(HOLD_BLOCKS)).min(1), reason: text(3, 1000) }).parse(request.body), actor(request)), 'Hold placed'));
route('post', '/students/holds/:holdId/release', 'students.holds.update', async (request, response) => ok(response, await services.releaseHold(id.parse(request.params.holdId), z.object({ note: optional(text(1, 500)) }).parse(request.body ?? {}), actor(request)), 'Hold released'));

// Status requests and transfers (ST7–ST10)
route('get', '/students/status-requests', 'students.status-requests.view', async (request, response) => ok(response, await lifecycle.listStatusRequests({ status: request.query.status || undefined })));
route('post', '/students/status-requests/:id/review', 'students.status-requests.approve', async (request, response) => ok(response, await lifecycle.reviewStatusRequest(id.parse(request.params.id),
  z.object({ decision, note: optional(text(1, 1000)), version }).parse(request.body), actor(request)), 'Request reviewed'));
route('get', '/students/transfers', 'students.transfers.view', async (request, response) => ok(response, await lifecycle.listTransfers({ status: request.query.status || undefined })));
route('post', '/students/transfers/:id/review', 'students.transfers.approve', async (request, response) => {
  const body = z.object({ decision, toBatchId: id.optional(), creditsTransferred: z.coerce.number().int().min(0).max(200).optional(), note: optional(text(1, 1000)), version })
    .refine((value) => value.decision !== 'approve' || value.toBatchId, { path: ['toBatchId'], message: 'Choose the batch in the new programme' }).parse(request.body);
  ok(response, await lifecycle.reviewTransfer(id.parse(request.params.id), body, actor(request)), 'Transfer reviewed');
});

// Term activation (ST6)
const activationQuery = z.object({ termId: id, programId: id.optional(), batchId: id.optional() });
route('get', '/students/term-activation', 'students.term-activation.view', async (request, response) => ok(response, await lifecycle.previewActivation(activationQuery.parse(request.query))));
route('post', '/students/term-activation', 'students.term-activation.create', async (request, response) => ok(response, await lifecycle.activateTerm(activationQuery.extend({ studentIds: z.array(id).optional() }).parse(request.body), actor(request)), 'Students activated'));

// Discipline (ST12)
route('get', '/students/discipline-cases', 'students.discipline-cases.view', async (_request, response) => ok(response, await services.listDiscipline()));
route('post', '/students/discipline-cases', 'students.discipline-cases.create', async (request, response) => created(response, await services.openCase(z.object({
  studentId: id, incidentDate: z.iso.date(), description: text(10, 5000) }).parse(request.body), actor(request)), 'Case opened'));
route('post', '/students/discipline-cases/:id/decide', 'students.discipline-cases.approve', async (request, response) => {
  const body = z.object({
    committee: z.array(text(2, 150)).max(10).optional(), decision: text(5, 5000), penalty: text(3, 1000), penaltyType: z.enum(['warning', 'fine', 'suspension', 'expulsion']),
    fineAmount: z.coerce.number().positive().max(1_000_000).optional(), suspensionUntil: z.iso.date().optional(), version,
  }).refine((value) => value.penaltyType !== 'fine' || value.fineAmount, { path: ['fineAmount'], message: 'Enter the fine amount' })
    .refine((value) => value.penaltyType !== 'suspension' || value.suspensionUntil, { path: ['suspensionUntil'], message: 'Enter the last day of the suspension' }).parse(request.body);
  ok(response, await services.decideCase(id.parse(request.params.id), body, actor(request)), 'Decision recorded');
});
route('post', '/students/discipline-cases/:id/reinstate', 'students.discipline-cases.approve', async (request, response) => ok(response, await services.reinstate(id.parse(request.params.id), z.object({ note: optional(text(1, 500)) }).parse(request.body ?? {}), actor(request)), 'Student reinstated'));
route('post', '/students/discipline-cases/:id/close', 'students.discipline-cases.update', async (request, response) => ok(response, await services.closeCase(id.parse(request.params.id), actor(request)), 'Case closed'));

// ID cards (ST13)
route('get', '/students/id-cards', 'students.id-cards.view', async (_request, response) => ok(response, await services.listCards()));
route('post', '/students/:id/id-card', 'students.id-cards.create', async (request, response) => created(response, await services.issueCard(id.parse(request.params.id), z.object({ reason: z.enum(['lost', 'damaged']).optional() }).parse(request.body ?? {}), actor(request)), 'ID card issued'));
route('get', '/students/:id/id-card/print', 'students.id-cards.view', async (request, response) => ok(response, await services.cardPrintData(id.parse(request.params.id))));

// Clearance (ST14)
const marker = async (request) => { const access = await accessOf(request); return services.officeMarker((code) => can(access, code)); };
route('get', '/students/clearance', 'students.clearance.view', async (_request, response) => ok(response, await services.listClearance()));
route('get', '/students/clearance/:id', 'students.clearance.view', async (request, response) => ok(response, await services.getClearance(id.parse(request.params.id), await marker(request))));
route('post', '/students/:id/clearance', 'students.clearance.create', async (request, response) => created(response, { id: await services.startClearance(id.parse(request.params.id), z.object({ purpose: z.enum(['graduation', 'withdrawal']) }).parse(request.body).purpose, actor(request)) }, 'Clearance started'));
route('patch', '/students/clearance/items/:id', 'students.clearance.approve', async (request, response) => ok(response, await services.updateClearanceItem(id.parse(request.params.id),
  z.object({ status: z.enum(['pending', 'cleared', 'blocked', 'not_applicable']), remarks: optional(text(1, 1000)) }).parse(request.body), actor(request), await marker(request)), 'Clearance updated'));

// Import (ST15)
const importBody = z.object({ rows: z.array(z.record(z.string(), z.any())).min(1).max(1000) });
route('post', '/students/imports/validate', 'students.imports.create', async (request, response) => ok(response, await importer.validateImport(importBody.parse(request.body).rows)));
route('post', '/students/imports', 'students.imports.create', async (request, response) => created(response, await importer.runImport(importBody.parse(request.body).rows, actor(request)), 'Students imported'));

// Photo (ST19) — private; streamed with no-store caching so a replaced photo never lingers
const sendPhoto = (response, file) => response.set({ 'Cache-Control': 'private, no-store', 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff' }).sendFile(file.absolute);
adminRouter.post('/students/:id/photo', requirePermission('students.students.update'), memoryImageUpload.single('photo'), handle(async (request, response) => ok(response, await photos.savePhoto(id.parse(request.params.id), request.file, actor(request)), 'Photo saved')));
route('delete', '/students/:id/photo', 'students.students.update', async (request, response) => ok(response, await photos.deletePhoto(id.parse(request.params.id), actor(request)), 'Photo removed'));
adminRouter.get('/students/:id/photo', scopedView, recordInScope('Student'), handle(async (request, response) => sendPhoto(response, await photos.photoFile(id.parse(request.params.id)))));

// Single student — keep after the fixed paths above
// Final projects (ST20)
const project = z.object({ title: text(5, 240), supervisorId: id, coSupervisorId: optional(id) });
route('get', '/students/projects', 'students.projects.view', async (request, response) => ok(response, await projects.listProjects(z.object({ status: z.enum(['proposed', 'active', 'completed', 'cancelled']).optional(), search: z.string().trim().max(100).optional() }).parse(request.query))));
route('get', '/students/projects/supervisors', 'students.projects.view', async (_request, response) => ok(response, await projects.supervisors()));
route('post', '/students/projects', 'students.projects.create', async (request, response) => created(response, await projects.createProject(project.extend({ studentId: id }).parse(request.body), actor(request)), 'Project saved'));
route('put', '/students/projects/:id', 'students.projects.update', async (request, response) => ok(response, await projects.updateProject(id.parse(request.params.id), project.parse(request.body), actor(request)), 'Project saved'));
route('post', '/students/projects/:id/:action', 'students.projects.update', async (request, response) => ok(response, await projects.moveProject(id.parse(request.params.id), z.enum(['approve', 'complete', 'cancel']).parse(request.params.action), actor(request))));

// Letters and certificates (ST21–ST25)
const letterRequest = { typeId: id, purpose: text(3, 240), addressedTo: optional(text(3, 160)) };
const letterType = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,20}$/, 'Use letters, numbers and _'), name: text(3, 120), body: text(40, 4000), feeAmount: z.coerce.number().min(0).max(100_000), statuses: z.array(z.enum(STATUSES)).min(1, 'Choose at least one'),
  holdBlock: optional(z.enum(HOLD_BLOCKS)), cleanRecord: z.boolean().default(false), status: z.enum(['active', 'inactive']), version: version.optional() });
route('get', '/students/letter-types', 'students.letters.view', async (_request, response) => ok(response, { types: await letters.listTypes(), words: letters.PLACEHOLDERS }));
route('post', '/students/letter-types', 'students.letters.update', async (request, response) => created(response, await letters.saveType(null, letterType.parse(request.body), actor(request)), 'Letter added'));
route('put', '/students/letter-types/:id', 'students.letters.update', async (request, response) => ok(response, await letters.saveType(id.parse(request.params.id), letterType.extend({ version }).parse(request.body), actor(request)), 'Letter saved'));
route('get', '/students/letters', 'students.letters.view', async (request, response) => ok(response, await letters.listLetters(z.object({ status: z.enum(['requested', 'issued', 'rejected', 'cancelled']).optional(), typeId: id.optional(), search: z.string().trim().max(100).optional() }).parse(request.query))));
route('post', '/students/letters', 'students.letters.create', async (request, response) => created(response, await letters.createLetter(z.object({ studentId: id, ...letterRequest }).parse(request.body), actor(request)), 'Letter requested'));
route('get', '/students/letters/:id', 'students.letters.view', async (request, response) => ok(response, await letters.getLetter(id.parse(request.params.id))));
route('get', '/students/letters/:id/print', 'students.letters.view', async (request, response) => ok(response, await letters.letterPrint(id.parse(request.params.id))));
route('post', '/students/letters/:id/issue', 'students.letters.approve', async (request, response) => ok(response, await letters.issueLetter(id.parse(request.params.id), z.object({ version }).parse(request.body), actor(request)), 'Letter issued'));
route('post', '/students/letters/:id/reject', 'students.letters.approve', async (request, response) => ok(response, await letters.rejectLetter(id.parse(request.params.id), z.object({ note: text(5, 500), version }).parse(request.body), actor(request)), 'Request rejected'));

adminRouter.get('/students/:id', scopedView, recordInScope('Student'), handle(async (request, response) => ok(response, await records.getStudent(id.parse(request.params.id)))));
route('patch', '/students/:id', 'students.students.update', async (request, response) => ok(response, await records.updateStudent(id.parse(request.params.id), z.object({
  ...Object.fromEntries(Object.entries(personal).map(([key, schema]) => [key, schema.optional()])), personalEmail: optional(z.email()), bloodGroup: optional(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
  religion: optional(text(2, 60)), batchSectionId: optional(id), guardians: z.array(guardian).max(5).optional(), version,
}).parse(request.body), actor(request)), 'Student updated'));
route('post', '/students/:id/status', 'students.students.update', async (request, response) => ok(response, await lifecycle.changeStatus(id.parse(request.params.id), z.object({
  toStatus: z.enum(['active', 'on_leave', 'suspended', 'withdrawn', 'dismissed']), reason: text(5, 1000), effectiveOn: z.iso.date().optional() }).parse(request.body), actor(request)), 'Status changed'));
route('post', '/students/:id/standing', 'students.standing.update', async (request, response) => ok(response, await lifecycle.overrideStanding(id.parse(request.params.id), z.object({
  standing: z.enum(['good', 'probation']), note: text(10, 1000) }).parse(request.body), actor(request)), 'Standing updated'));

// Student portal (ST18)
export const studentRouter = Router();
studentRouter.use(requireSession(), requirePortal('student'));
const own = (method, path, controller) => studentRouter[method](path, handle(controller));
own('get', '/project', async (request, response) => ok(response, await projects.ownProject(request.auth.userId)));
own('get', '/dashboard', async (request, response) => ok(response, await records.portalDashboard(request.auth.userId)));
own('get', '/photo', async (request, response) => sendPhoto(response, await photos.ownPhotoFile(request.auth.userId)));
own('get', '/profile', async (request, response) => ok(response, await records.portalProfile(request.auth.userId)));
own('patch', '/profile/contact', async (request, response) => ok(response, await records.updateOwnContact(request.auth.userId, z.object({
  phone, personalEmail: z.email(), address: text(3, 500), emergencyContact: z.object({ fullName: text(2, 150), relation: z.enum(['father', 'mother', 'guardian', 'spouse', 'sibling', 'other']), phone }).optional(),
}).parse(request.body)), 'Contact details saved'));
own('get', '/requests', async (request, response) => ok(response, await lifecycle.myRequests(request.auth.userId)));
own('post', '/status-requests', async (request, response) => created(response, await lifecycle.createStatusRequest(request.auth.userId, z.object({
  requestType: z.enum(['freeze_semester', 'withdraw', 'readmit']), termId: id.optional(), reason: text(10, 2000) }).parse(request.body)), 'Request submitted'));
own('post', '/transfers', async (request, response) => created(response, await lifecycle.requestTransfer(request.auth.userId, z.object({ toProgramId: id, reason: text(10, 2000) }).parse(request.body)), 'Transfer request submitted'));
own('get', '/letters', async (request, response) => ok(response, await letters.myLetters(request.auth.userId)));
own('post', '/letters', async (request, response) => created(response, await letters.requestLetter(z.object(letterRequest).parse(request.body), actor(request)), 'Request sent'));
own('post', '/letters/:id/cancel', async (request, response) => ok(response, await letters.cancelLetter(String(request.params.id).slice(0, 26), actor(request)), 'Request cancelled'));
own('get', '/letters/:id/print', async (request, response) => ok(response, await letters.ownLetterPrint(String(request.params.id).slice(0, 26), request.auth.userId)));
own('get', '/clearance', async (request, response) => ok(response, await services.myClearance(request.auth.userId)));
own('post', '/clearance', async (request, response) => created(response, await services.requestOwnClearance(request.auth.userId), 'Clearance started'));
