import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { accessOf, auditContext, can, requirePermission, requirePortal } from '../identity/index.js';
import { requireSession } from '../identity/guards.js';
import { AppError } from '../../shared/errors/AppError.js';
import * as windows from './windows.service.js';
import * as enrollments from './enrollment.service.js';
import * as requests from './requests.service.js';
import * as attendance from './attendance.service.js';

/** Registration v3.3 — docs/13 §6.0 (RG1–RG17), docs/03. */

/** For Students (ST7, ST8, RG17) and Exams (RG4 re-check, RG14 eligibility). */
export const { closeTermEnrollments, recheckProvisional } = enrollments;
export const { examEligibility } = attendance;
export { regulations } from './shared.js';

const id = z.coerce.number().int().positive();
const ids = z.array(id).min(1).max(20);
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const reason = z.string().trim().min(3).max(500);
const override = z.object({ prerequisite: z.boolean().default(false), creditLoad: z.boolean().default(false), reason: z.string().trim().min(10, 'Give a reason of at least 10 characters').max(500) })
  .refine((value) => value.prerequisite || value.creditLoad, { message: 'Choose what the override waives', path: ['prerequisite'] });

export const adminRouter = Router();
const route = (method, path, permission, fn) => adminRouter[method](`/registration${path}`, requirePermission(permission), handle(fn));

/** RG16 — only holders of registration.enrollments.approve may send an override. */
async function assertOverride(request, value) {
  if (value && !can(await accessOf(request), 'registration.enrollments.approve')) throw new AppError(403, 'FORBIDDEN', 'Only the Registrar can override prerequisites or the credit limit.');
}

// Windows (RG1)
const windowBody = z.object({ termId: id, windowType: z.enum(['regular', 'add_drop', 'late']), opensAt: z.iso.datetime({ offset: true }), closesAt: z.iso.datetime({ offset: true }),
  appliesTo: z.object({ programIds: z.array(id).optional(), batchIds: z.array(id).optional() }).nullable().optional(), status: z.enum(['scheduled', 'open', 'closed']).default('scheduled') });
route('get', '/windows', 'registration.windows.view', async (request, response) => ok(response, await windows.listWindows(z.object({ termId: id.optional() }).parse(request.query))));
route('post', '/windows', 'registration.windows.create', async (request, response) => created(response, await windows.saveWindow(windowBody.parse(request.body), actor(request)), 'Registration window created'));
route('patch', '/windows/:id', 'registration.windows.update', async (request, response) => ok(response, await windows.saveWindow(windowBody.parse(request.body), actor(request), id.parse(request.params.id)), 'Registration window updated'));

// Enrolments (RG2–RG10, RG12, RG15, RG16)
route('get', '/summary', 'registration.enrollments.view', async (request, response) => ok(response, await enrollments.summary(z.object({ termId: id }).parse(request.query).termId)));
route('get', '/sections', 'registration.enrollments.view', async (request, response) => ok(response, await enrollments.termSections(z.object({ termId: id, batchSectionId: id.optional() }).parse(request.query))));
route('get', '/enrollments', 'registration.enrollments.view', async (request, response) => {
  const query = z.object({ termId: id.optional(), batchId: id.optional(), status: z.enum(['registered', 'dropped', 'withdrawn', 'completed']).optional(), type: z.enum(['regular', 'repeat', 'improvement', 'audit']).optional(),
    flag: z.enum(['override', 'provisional']).optional(), search: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) }).parse(request.query);
  paginated(response, await enrollments.listEnrollments(query), query);
});
const registerBody = z.object({ studentId: id, termId: id, sectionIds: ids, override: override.optional() });
route('post', '/check', 'registration.enrollments.create', async (request, response) => {
  const body = registerBody.parse(request.body);
  await assertOverride(request, body.override);
  ok(response, await enrollments.check(body));
});
route('post', '/enrollments', 'registration.enrollments.create', async (request, response) => {
  const body = registerBody.parse(request.body);
  await assertOverride(request, body.override);
  created(response, await enrollments.register({ ...body, actor: actor(request), channel: 'registrar' }), 'Student registered');
});
const bulkBody = z.object({ termId: id, batchSectionId: id, sectionIds: ids });
route('post', '/enrollments/bulk-preview', 'registration.enrollments.create', async (request, response) => ok(response, await enrollments.bulk({ ...bulkBody.parse(request.body), dryRun: true, actor: actor(request) })));
route('post', '/enrollments/bulk-register', 'registration.enrollments.create', async (request, response) => ok(response, await enrollments.bulk({ ...bulkBody.parse(request.body), dryRun: false, actor: actor(request) }), 'Batch registration processed'));
for (const action of ['drop', 'withdraw']) {
  route('post', `/enrollments/:id/${action}`, 'registration.enrollments.update', async (request, response) => {
    const body = z.object({ reason }).parse(request.body);
    ok(response, await enrollments.closeEnrollment(id.parse(request.params.id), action, body.reason, actor(request)), action === 'drop' ? 'Course dropped' : 'Course withdrawn (W)');
  });
}

// Change requests (RG11, RG12)
route('get', '/add-drop-requests', 'registration.add-drop.view', async (request, response) => ok(response, await requests.listRequests(z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), termId: id.optional() }).parse(request.query))));
for (const decision of ['approve', 'reject']) {
  route('post', `/add-drop-requests/:id/${decision}`, 'registration.add-drop.approve', async (request, response) => {
    const body = z.object({ note: z.string().trim().max(1000).optional() }).parse(request.body);
    ok(response, await requests.reviewRequest(id.parse(request.params.id), decision, body.note, actor(request)), decision === 'approve' ? 'Request approved' : 'Request rejected');
  });
}

// Attendance and eligibility (RG13, RG14)
route('get', '/attendance', 'registration.attendance.view', async (request, response) => ok(response, await attendance.bySection(z.object({ termId: id }).parse(request.query).termId)));
route('get', '/attendance/sections/:id', 'registration.attendance.view', async (request, response) => ok(response, await attendance.sectionRoster(id.parse(request.params.id))));
route('get', '/eligibility', 'registration.attendance.view', async (request, response) => ok(response, await attendance.examEligibility(z.object({ termId: id, eligibility: z.enum(['eligible', 'condonable', 'short', 'condoned']).optional() }).parse(request.query))));
route('post', '/eligibility/:id/condone', 'registration.attendance.approve', async (request, response) => {
  const body = z.object({ note: z.string().trim().min(10, 'Give a reason of at least 10 characters').max(500) }).parse(request.body);
  ok(response, await attendance.condone(id.parse(request.params.id), body.note, actor(request)), 'Attendance condoned');
});
const time = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullable().optional();
route('get', '/attendance-sessions', 'registration.attendance.view', async (request, response) => ok(response, await attendance.listSessions(z.object({ sectionId: id }).parse(request.query).sectionId)));
route('post', '/attendance-sessions', 'registration.attendance.create', async (request, response) => {
  const body = z.object({ classSectionId: id, sessionDate: z.iso.date(), startTime: time, endTime: time, roomId: id.nullable().optional(), topic: z.string().trim().max(255).nullable().optional() }).parse(request.body);
  created(response, await attendance.createSession(body.classSectionId, body, actor(request)), 'Attendance session created');
});
route('get', '/attendance-sessions/:id/marks', 'registration.attendance.view', async (request, response) => ok(response, await attendance.sessionRoster(id.parse(request.params.id))));
route('put', '/attendance-sessions/:id/marks', 'registration.attendance.update', async (request, response) => {
  const body = z.object({ marks: z.array(z.object({ studentEnrollmentId: id, status: z.enum(['present', 'absent', 'late', 'leave']), remarks: z.string().trim().max(500).nullable().optional() })).min(1).max(500) }).parse(request.body);
  ok(response, await attendance.saveMarks(id.parse(request.params.id), body.marks), 'Attendance saved');
});
for (const status of ['submitted', 'locked']) {
  route('post', `/attendance-sessions/:id/${status}`, 'registration.attendance.approve', async (request, response) => ok(response, await attendance.setSessionStatus(id.parse(request.params.id), status, actor(request)), `Attendance ${status}`));
}

// Student portal (S-03, S-04, S-05)
export const studentRouter = Router();
studentRouter.use(requireSession(), requirePortal('student'));
const own = (method, path, fn) => studentRouter[method](path, handle(fn));
const termQuery = (request) => z.object({ termId: id }).parse(request.query).termId;
own('get', '/registration/terms', async (request, response) => ok(response, await enrollments.myTerms(request.auth.userId)));
own('get', '/registration/offerings', async (request, response) => ok(response, await enrollments.myOffer(request.auth.userId, termQuery(request))));
own('post', '/registration/check', async (request, response) => { const body = z.object({ termId: id, sectionIds: ids }).parse(request.body); ok(response, await enrollments.myCheck(request.auth.userId, body.termId, body.sectionIds)); });
own('get', '/registration/enrollments', async (request, response) => ok(response, await enrollments.myEnrollments(request.auth.userId, z.object({ termId: id.optional() }).parse(request.query).termId)));
own('post', '/registration/enrollments', async (request, response) => {
  const body = z.object({ termId: id, sectionIds: ids }).parse(request.body);
  created(response, await enrollments.registerOwn(request.auth.userId, body.termId, body.sectionIds, actor(request)), 'Courses registered');
});
own('delete', '/registration/enrollments/:id', async (request, response) => ok(response, await enrollments.dropOwn(request.auth.userId, id.parse(request.params.id), actor(request)), 'Course removed'));
own('get', '/timetable', async (request, response) => ok(response, await attendance.myTimetable(request.auth.userId, termQuery(request))));
own('post', '/add-drop-requests', async (request, response) => {
  const body = z.object({ termId: id, action: z.enum(['add', 'drop', 'swap', 'withdraw']), classSectionId: id, toClassSectionId: id.optional(), reason: z.string().trim().min(5).max(1000) })
    .refine((value) => value.action !== 'swap' || Boolean(value.toClassSectionId), { path: ['toClassSectionId'], message: 'Choose the new section.' }).parse(request.body);
  created(response, await requests.createRequest(request.auth.userId, body), 'Request submitted');
});
own('get', '/add-drop-requests', async (request, response) => ok(response, await requests.myRequests(request.auth.userId)));
own('get', '/attendance', async (request, response) => ok(response, await attendance.myAttendance(request.auth.userId, termQuery(request))));
own('get', '/attendance/:sectionId', async (request, response) => ok(response, await attendance.myAttendanceDetail(request.auth.userId, id.parse(request.params.sectionId))));
own('post', '/attendance/leave-requests', async (request, response) => {
  const body = z.object({ classSectionId: id, fromDate: z.iso.date(), toDate: z.iso.date(), reason: z.string().trim().min(5).max(1000), fileId: id.nullable().optional() }).parse(request.body);
  created(response, await attendance.requestLeave(request.auth.userId, body), 'Leave request submitted');
});
