import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  decideEnrollmentDeferment,
  EnrollmentFeeError,
  getAdmissionFeeStatus,
  previewEnrollmentInvoice,
  createEnrollmentInvoice,
  requestEnrollmentDeferment,
  syncAdmissionScholarshipEntitlements,
} from '../services/admissionEnrollmentFeeService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const id = z.coerce.number().int().positive();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof EnrollmentFeeError) {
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

router.post('/admin/admissions/applications/:applicationId/enrollment-fee/preview', requirePermission('admission.enrollment_fee.preview'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    selectedOptionalHeadIds: z.array(id).optional(),
    installmentPlanId: id.nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => previewEnrollmentInvoice({ applicationId: applicationId.data, ...body.data }));
});

router.post('/admin/admissions/applications/:applicationId/enrollment-fee', requirePermission('admission.enrollment_fee.create'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    selectedOptionalHeadIds: z.array(id).optional(),
    installmentPlanId: id.nullable().optional(),
    enrollmentDueDate: z.string().date().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => createEnrollmentInvoice({
    applicationId: applicationId.data,
    ...body.data,
    actorId: actorId(request),
  }), 201);
});

router.get('/admin/admissions/applications/:applicationId/enrollment-fee/status', requirePermission('admission.enrollment_fee.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => getAdmissionFeeStatus(applicationId.data));
});

router.post('/admin/admissions/applications/:applicationId/deferments', requirePermission('admission.deferment.request'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    toSessionId: id,
    reason: z.string().trim().min(1).max(4000),
    expiresAt: z.string().datetime(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => requestEnrollmentDeferment({
    applicationId: applicationId.data,
    ...body.data,
    actorId: actorId(request),
  }), 201);
});

router.post('/admin/admissions/deferments/:deferralId/decision', requirePermission('admission.deferment.approve'), async (request, response, next) => {
  const deferralId = id.safeParse(request.params.deferralId);
  const body = z.object({
    decision: z.enum(['APPROVE', 'REJECT']),
    note: z.string().trim().max(2000).optional(),
  }).strict().safeParse(request.body ?? {});
  if (!deferralId.success || !body.success) {
    sendError(response, next, !deferralId.success ? deferralId.error : body.error);
    return;
  }
  await respond(response, next, () => decideEnrollmentDeferment({
    deferralId: deferralId.data,
    ...body.data,
    actorId: actorId(request),
  }));
});

router.get('/admin/admissions/applications/:applicationId/scholarship-entitlements', requirePermission('admission.enrollment_fee.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => syncAdmissionScholarshipEntitlements(applicationId.data, actorId(request)));
});

export default router;
