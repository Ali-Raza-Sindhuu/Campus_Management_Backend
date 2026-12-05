import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { decideAndApplyRefund } from '../../../finance/ledger/services/adjustmentService.js';
import {
  AdmissionPaymentError,
  cancelAdmissionChallan,
  generateAdmissionChallan,
  getAdmissionPayment,
  handleAdmissionGatewayWebhook,
  listAdmissionPayments,
  markAdmissionChallanPaid,
  reconcileAdmissionBankRows,
  renderAdmissionChallanPdf,
  requestAdmissionRefund,
  verifyAdmissionGatewayWebhook,
} from '../services/admissionPaymentService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const purpose = z.enum(['APPLICATION_FEE', 'SEAT_CONFIRMATION', 'ENROLLMENT_FEE']);

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionPaymentError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({
      success: false,
      message: 'Invalid request.',
      errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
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

router.get('/admin/admissions/payments', requirePermission('admission.payment.view'), async (request, response, next) => {
  const parsed = z.object({
    applicationId: id.optional(),
    purpose: purpose.optional(),
    status: z.string().trim().min(1).max(40).optional(),
    method: z.string().trim().min(1).max(40).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => listAdmissionPayments(parsed.data));
});

router.get('/admin/admissions/payments/:paymentId', requirePermission('admission.payment.view'), async (request, response, next) => {
  const paymentId = id.safeParse(request.params.paymentId);
  if (!paymentId.success) { sendError(response, next, paymentId.error); return; }
  await respond(response, next, () => getAdmissionPayment(paymentId.data));
});

router.post('/admin/admissions/applications/:applicationId/challans', requirePermission('admission.challan.generate'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    purpose,
    dueDate: z.string().date().optional(),
    forceNew: z.boolean().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => generateAdmissionChallan({
    applicationId: applicationId.data,
    purpose: body.data.purpose,
    actorId: actorId(request),
    dueDate: body.data.dueDate,
    forceNew: body.data.forceNew,
  }), 201);
});

router.post('/admin/admissions/challans/:challanId/cancel', requirePermission('admission.challan.cancel'), async (request, response, next) => {
  const challanId = id.safeParse(request.params.challanId);
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!challanId.success || !body.success) { sendError(response, next, !challanId.success ? challanId.error : body.error); return; }
  await respond(response, next, () => cancelAdmissionChallan({ challanId: challanId.data, reason: body.data.reason, actorId: actorId(request) }));
});

router.get('/admin/admissions/challans/:challanId/pdf', requirePermission('admission.challan.download'), async (request, response, next) => {
  const challanId = id.safeParse(request.params.challanId);
  if (!challanId.success) { sendError(response, next, challanId.error); return; }
  try {
    const pdf = await renderAdmissionChallanPdf(challanId.data);
    response.status(200).type('application/pdf').attachment(`challan-${challanId.data}.pdf`).send(pdf);
  } catch (error) {
    sendError(response, next, error);
  }
});

router.post('/admin/admissions/challans/:challanId/mark-paid', requirePermission('admission.payment.mark_paid'), async (request, response, next) => {
  const challanId = id.safeParse(request.params.challanId);
  const body = z.object({
    amount: z.number().positive(),
    method: z.enum(['CASH_COUNTER', 'BANK_DEPOSIT', 'BANK_TRANSFER']),
    reference: z.string().trim().min(1).max(150).optional(),
    gatewayTransactionId: z.string().trim().min(1).max(150).optional(),
    note: z.string().trim().min(1).max(2000),
  }).strict().safeParse(request.body ?? {});
  if (!challanId.success || !body.success) { sendError(response, next, !challanId.success ? challanId.error : body.error); return; }
  await respond(response, next, () => markAdmissionChallanPaid({ challanId: challanId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/payments/reconcile', requirePermission('admission.payment.reconcile'), async (request, response, next) => {
  const body = z.object({
    rows: z.array(z.object({
      challanNumber: z.string().trim().min(1).max(50),
      amount: z.number().positive(),
      date: z.string().date(),
      bankReference: z.string().trim().min(1).max(150),
    })).min(1).max(5000),
    confirm: z.boolean().default(false),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => reconcileAdmissionBankRows({ ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/refunds', requirePermission('admission.refund.request'), async (request, response, next) => {
  const body = z.object({
    applicationId: id,
    reason: z.enum(['VOLUNTARY', 'FAILED_CONDITIONS', 'VISA_REFUSED', 'UNIVERSITY_ERROR', 'DISCIPLINARY', 'NON_PAYMENT', 'DEATH_OR_ILLNESS', 'DUPLICATE', 'OTHER']),
    effectiveDate: z.string().date().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => requestAdmissionRefund({ ...body.data, actorId: actorId(request) }), 201);
});

router.post('/admin/admissions/refunds/:refundId/decision', requirePermission('admission.refund.approve'), async (request, response, next) => {
  const refundId = id.safeParse(request.params.refundId);
  const body = z.object({
    decision: z.enum(['APPROVE', 'REJECT']),
    payoutReference: z.string().trim().max(150).optional(),
    rejectionReason: z.string().trim().max(2000).optional(),
  }).strict().safeParse(request.body ?? {});
  if (!refundId.success || !body.success) { sendError(response, next, !refundId.success ? refundId.error : body.error); return; }
  await respond(response, next, () => decideAndApplyRefund({
    refundId: refundId.data,
    decision: body.data.decision,
    approverId: actorId(request) ?? 0,
    payoutReference: body.data.payoutReference,
    rejectionReason: body.data.rejectionReason,
  }));
});

router.post('/admin/admissions/refunds/:refundId/process', requirePermission('admission.refund.process'), async (request, response, next) => {
  const refundId = id.safeParse(request.params.refundId);
  if (!refundId.success) { sendError(response, next, refundId.error); return; }
  await respond(response, next, () => decideAndApplyRefund({
    refundId: refundId.data,
    decision: 'APPROVE',
    approverId: actorId(request) ?? 0,
  }));
});

router.post('/payments/admissions/webhook', async (request, response, next) => {
  try {
    const secret = process.env.ADMISSION_PAYMENT_WEBHOOK_SECRET ?? '';
    if (!secret) throw new AdmissionPaymentError(503, 'Admission payment webhook secret is not configured.');
    const raw = JSON.stringify(request.body ?? {});
    const signature = String(request.headers['x-admission-signature'] ?? '');
    const body = z.object({
      gatewayTransactionId: z.string().trim().min(1).max(150),
      gatewayReference: z.string().trim().min(1).max(150).optional(),
      challanNumber: z.string().trim().min(1).max(50).optional(),
      applicationId: z.number().int().positive().optional(),
      amount: z.number().positive(),
      currency: z.string().length(3).optional(),
      status: z.enum(['SUCCEEDED', 'FAILED']),
    }).strict().parse(request.body ?? {});
    const result = await handleAdmissionGatewayWebhook({
      ...body,
      signatureValid: verifyAdmissionGatewayWebhook(raw, signature, secret),
      payload: request.body as Record<string, unknown>,
    });
    response.json({ success: true, message: 'Admission gateway webhook processed.', data: result });
  } catch (error) {
    sendError(response, next, error);
  }
});

export default router;
