import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionGrievanceError,
  assignGrievance,
  changeGrievanceStatus,
  commentGrievance,
  createGrievance,
  getGrievance,
  grievanceSummary,
  listGrievances,
  triggerGrievanceFollowup,
} from '../services/admissionGrievanceService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const grievanceType = z.enum(['MERIT_CALCULATION', 'DOCUMENT_REJECTION', 'TEST_MARKS_RECHECK', 'INTERVIEW', 'FEE_OR_REFUND', 'OTHER']);

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionGrievanceError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues });
    return;
  }
  next(error);
}

async function respond<T>(response: Response, next: NextFunction, work: () => Promise<T>, status = 200): Promise<void> {
  try {
    response.status(status).json({ success: true, message: 'Request completed.', data: await work() });
  } catch (error) {
    sendError(response, next, error);
  }
}

router.get('/admin/admissions/grievances/summary', requirePermission('admission.grievance.view'), async (_request, response, next) => {
  await respond(response, next, grievanceSummary);
});

router.get('/admin/admissions/grievances', requirePermission('admission.grievance.view'), async (request, response, next) => {
  const query = z.object({
    status: z.enum(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED', 'ESCALATED']).optional(),
    type: grievanceType.optional(),
    assignedTo: id.optional(),
    overdue: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
    applicationId: id.optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listGrievances(query.data));
});

router.post('/admin/admissions/grievances', requirePermission('admission.grievance.create'), async (request, response, next) => {
  const body = z.object({
    applicationId: id,
    type: grievanceType,
    description: z.string().trim().min(1).max(5000),
    attachments: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
    assignedTo: id.nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => createGrievance({ ...body.data, assignedTo: body.data.assignedTo ?? null, actorId: actorId(request) }), 201);
});

router.get('/admin/admissions/grievances/:grievanceId', requirePermission('admission.grievance.view'), async (request, response, next) => {
  const grievanceId = id.safeParse(request.params.grievanceId);
  if (!grievanceId.success) { sendError(response, next, grievanceId.error); return; }
  await respond(response, next, () => getGrievance(grievanceId.data, true));
});

router.post('/admin/admissions/grievances/:grievanceId/assign', requirePermission('admission.grievance.assign'), async (request, response, next) => {
  const grievanceId = id.safeParse(request.params.grievanceId);
  const body = z.object({ assignedTo: id }).strict().safeParse(request.body ?? {});
  if (!grievanceId.success || !body.success) { sendError(response, next, !grievanceId.success ? grievanceId.error : body.error); return; }
  await respond(response, next, () => assignGrievance(grievanceId.data, body.data.assignedTo, actorId(request)));
});

router.post('/admin/admissions/grievances/:grievanceId/comments', requirePermission('admission.grievance.update'), async (request, response, next) => {
  const grievanceId = id.safeParse(request.params.grievanceId);
  const body = z.object({ comment: z.string().trim().min(1).max(5000), isInternal: z.boolean().default(false) }).strict().safeParse(request.body ?? {});
  if (!grievanceId.success || !body.success) { sendError(response, next, !grievanceId.success ? grievanceId.error : body.error); return; }
  await respond(response, next, () => commentGrievance({ grievanceId: grievanceId.data, ...body.data, actorId: actorId(request) }), 201);
});

router.post('/admin/admissions/grievances/:grievanceId/status', requirePermission('admission.grievance.decide'), async (request, response, next) => {
  const grievanceId = id.safeParse(request.params.grievanceId);
  const body = z.object({
    status: z.enum(['UNDER_REVIEW', 'RESOLVED', 'REJECTED', 'ESCALATED']),
    decisionNote: z.string().trim().max(5000).optional(),
  }).strict().safeParse(request.body ?? {});
  if (!grievanceId.success || !body.success) { sendError(response, next, !grievanceId.success ? grievanceId.error : body.error); return; }
  await respond(response, next, () => changeGrievanceStatus({ grievanceId: grievanceId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/grievances/:grievanceId/follow-up', requirePermission('admission.grievance.update'), async (request, response, next) => {
  const grievanceId = id.safeParse(request.params.grievanceId);
  const body = z.object({}).passthrough().safeParse(request.body ?? {});
  if (!grievanceId.success || !body.success) { sendError(response, next, !grievanceId.success ? grievanceId.error : body.error); return; }
  await respond(response, next, () => triggerGrievanceFollowup({ grievanceId: grievanceId.data, payload: body.data, actorId: actorId(request) }));
});

export default router;
