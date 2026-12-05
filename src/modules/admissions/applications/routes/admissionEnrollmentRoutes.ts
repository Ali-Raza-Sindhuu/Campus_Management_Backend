import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { Op } from 'sequelize';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { AdmissionApplication } from '../../../../models/index.js';
import { AdmissionEnrollment } from '../models/admissionWorkflow.js';
import {
  enrollmentBlockers,
  enrollApplicant,
  previewEnrollmentAllocation,
  undoEnrollment,
  AdmissionEnrollmentError,
} from '../services/admissionEnrollmentService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionEnrollmentError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.blockers });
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

router.get('/admin/admissions/enrollment/list', requirePermission('admission.enrollment.view'), async (request, response, next) => {
  const parsed = z.object({ page, pageSize, state: z.enum(['READY', 'BLOCKED', 'ENROLLED']).optional() }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  const offset = (parsed.data.page - 1) * parsed.data.pageSize;
  const applications = await AdmissionApplication.findAndCountAll({
    where: parsed.data.state === 'ENROLLED'
      ? { applicationStatus: 'ENROLLED' }
      : parsed.data.state === 'BLOCKED'
        ? { applicationStatus: { [Op.ne]: 'ENROLLED' } }
        : { applicationStatus: { [Op.in]: ['ACCEPTED', 'VERIFIED', 'OFFERED', 'ENROLLED'] } },
    order: [['id', 'DESC']],
    limit: parsed.data.pageSize,
    offset,
  });
  if (parsed.data.state !== 'ENROLLED') {
    const items: Array<{ applicationId: number; blockers: string[]; enrollment: unknown }> = [];
    for (const application of applications.rows) {
      const blockers = await enrollmentBlockers(application.id);
      const ready = blockers.length === 0;
      if ((parsed.data.state === 'READY' && !ready) || (parsed.data.state === 'BLOCKED' && ready)) continue;
      items.push({
        applicationId: application.id,
        blockers: blockers.map((blocker) => blocker.code),
        enrollment: await AdmissionEnrollment.findOne({ where: { applicationId: application.id } }),
      });
    }
    response.json({ success: true, message: 'Enrollment list retrieved.', data: items, total: applications.count, page: parsed.data.page, pageSize: parsed.data.pageSize });
    return;
  }
  response.json({ success: true, message: 'Enrollment list retrieved.', data: applications.rows, total: applications.count, page: parsed.data.page, pageSize: parsed.data.pageSize });
});

router.get('/admin/admissions/applications/:applicationId/enrollment-blockers', requirePermission('admission.enrollment.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => enrollmentBlockers(applicationId.data));
});

router.post('/admin/admissions/applications/:applicationId/enrollment/preview', requirePermission('admission.enrollment.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => previewEnrollmentAllocation(applicationId.data));
});

router.post('/admin/admissions/applications/:applicationId/enroll', requirePermission('admission.enrollment.enroll'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => enrollApplicant(applicationId.data, actorId(request)), 201);
});

router.post('/admin/admissions/enrollments/bulk', requirePermission('admission.enrollment.enroll'), async (request, response, next) => {
  const body = z.object({ applicationIds: z.array(id).min(1).max(500) }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  const items: Array<{ applicationId: number; status: 'enrolled' | 'failed'; data?: unknown; error?: string }> = [];
  for (const applicationId of [...new Set(body.data.applicationIds)]) {
    try {
      const data = await enrollApplicant(applicationId, actorId(request));
      items.push({ applicationId, status: 'enrolled', data });
    } catch (error) {
      items.push({ applicationId, status: 'failed', error: error instanceof Error ? error.message : 'Enrollment failed.' });
    }
  }
  response.json({ success: true, message: 'Bulk enrollment processed.', data: items });
});

router.post('/admin/admissions/applications/:applicationId/enrollment/undo', requirePermission('admission.enrollment.undo'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => undoEnrollment(applicationId.data, body.data.reason, actorId(request)));
});

export default router;
