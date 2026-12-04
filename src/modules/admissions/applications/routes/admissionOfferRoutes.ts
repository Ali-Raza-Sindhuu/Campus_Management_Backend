import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionOfferError,
  extendAdmissionOffer,
  generateOffersFromMeritRun,
  getAdmissionOffer,
  listAdmissionOffers,
  listExpiringOffers,
  offerSummary,
  previewOfferGeneration,
  renderAdmissionOfferLetterPdf,
  resendAdmissionOfferLetter,
  sweepExpiredOffers,
  withdrawAdmissionOffer,
} from '../services/admissionOfferService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);
const listSchema = z.object({
  cycleId: id.optional(),
  programOfferingId: id.optional(),
  status: z.enum(['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN']).optional(),
  quotaCode: z.string().trim().min(1).max(40).optional(),
  search: z.string().trim().max(120).optional(),
  page,
  pageSize,
}).strict();
const generationSchema = z.object({
  runId: id,
  page,
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionOfferError) {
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

async function respond<T>(
  response: Response,
  next: NextFunction,
  work: () => Promise<T>,
  status = 200,
): Promise<void> {
  try {
    response.status(status).json({ success: true, message: 'Request completed.', data: await work() });
  } catch (error) {
    sendError(response, next, error);
  }
}

function parseId(request: Request, key: string): number {
  const parsed = id.safeParse(request.params[key]);
  if (!parsed.success) throw new AdmissionOfferError(422, `Invalid ${key}.`, [{ field: key }]);
  return parsed.data;
}

router.get('/admin/admissions/offers', requirePermission('admission.offer.view'), async (request, response, next) => {
  try {
    const query = listSchema.safeParse(request.query);
    if (!query.success) throw query.error;
    response.json({ success: true, message: 'Admission offers retrieved.', ...await listAdmissionOffers(query.data) });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/offers/summary', requirePermission('admission.offer.view'), async (_request, response, next) => {
  await respond(response, next, offerSummary);
});

router.get('/admin/admissions/offers/expiring-soon', requirePermission('admission.offer.view'), async (request, response, next) => {
  const days = z.coerce.number().int().min(1).max(90).default(7).safeParse(request.query.days);
  if (!days.success) {
    sendError(response, next, days.error);
    return;
  }
  await respond(response, next, () => listExpiringOffers(days.data));
});

router.post('/admin/admissions/offers/preview', requirePermission('admission.offer.generate'), async (request, response, next) => {
  const body = generationSchema.safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => previewOfferGeneration(body.data.runId, body.data.page, body.data.pageSize));
});

router.post('/admin/admissions/offers/generate', requirePermission('admission.offer.generate'), async (request, response, next) => {
  const body = generationSchema.safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => generateOffersFromMeritRun({
    ...body.data,
    actorId: actorId(request),
  }), 200);
});

router.post('/admin/admissions/offers/expire', requirePermission('admission.offer.generate'), async (_request, response, next) => {
  await respond(response, next, () => sweepExpiredOffers());
});

router.get('/admin/admissions/offers/:offerId/letter', requirePermission('admission.offer.view'), async (request, response, next) => {
  try {
    const offerId = parseId(request, 'offerId');
    const version = request.query.version == null ? undefined : id.parse(request.query.version);
    const pdf = await renderAdmissionOfferLetterPdf(offerId, version);
    response.status(200).type('application/pdf').attachment(`offer-${offerId}${version ? `-v${version}` : ''}.pdf`).send(pdf);
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/offers/:offerId', requirePermission('admission.offer.view'), async (request, response, next) => {
  await respond(response, next, () => getAdmissionOffer(parseId(request, 'offerId')));
});

router.post('/admin/admissions/offers/:offerId/extend', requirePermission('admission.offer.extend'), async (request, response, next) => {
  const body = z.object({
    validUntil: z.string().datetime().transform((value) => new Date(value)),
    reason: z.string().trim().min(1).max(2000),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => extendAdmissionOffer({
    offerId: parseId(request, 'offerId'),
    ...body.data,
    actorId: actorId(request),
  }));
});

router.post('/admin/admissions/offers/:offerId/withdraw', requirePermission('admission.offer.withdraw'), async (request, response, next) => {
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => withdrawAdmissionOffer({
    offerId: parseId(request, 'offerId'),
    reason: body.data.reason,
    actorId: actorId(request),
  }));
});

router.post('/admin/admissions/offers/:offerId/resend', requirePermission('admission.offer.generate'), async (request, response, next) => {
  await respond(response, next, () => resendAdmissionOfferLetter(parseId(request, 'offerId'), actorId(request)));
});

export default router;
