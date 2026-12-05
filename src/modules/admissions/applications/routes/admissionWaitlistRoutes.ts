import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionLetter } from '../../student-records/models/admissionManagement.js';
import { AdmissionOffer } from '../models/admissionWorkflow.js';
import { AdmissionLetterError, issueLetter } from '../services/letterService.js';
import {
  AdmissionWaitlistError,
  generateRejectionLetters,
  listAdmissionWaitlist,
  listSeatLedger,
  promoteWaitlistEntry,
  reconcileSeatLedger,
  renderAdmissionLetterPdf,
  runWaitlistPromotion,
  skipWaitlistEntry,
} from '../services/admissionWaitlistService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionWaitlistError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof AdmissionLetterError) {
    response.status(error.status).json({ success: false, message: error.message, errors: [] });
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
  if (!parsed.success) throw new AdmissionWaitlistError(422, `Invalid ${key}.`, [{ field: key }]);
  return parsed.data;
}

const waitlistQuery = z.object({
  programOfferingId: id,
  quotaCode: z.string().trim().min(1).max(40).optional(),
  status: z.enum(['ACTIVE', 'PROMOTED', 'EXPIRED', 'REMOVED', 'SKIPPED']).optional(),
  page,
  pageSize,
}).strict();

router.get('/admin/admissions/applications/:applicationId/letters', requirePermission('admission.letter.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) {
    sendError(response, next, applicationId.error);
    return;
  }
  const rows = await AdmissionLetter.findAll({
    where: { applicationId: applicationId.data },
    order: [['issuedAt', 'DESC'], ['id', 'DESC']],
  });
  response.json({ success: true, message: 'Admission letters retrieved.', data: rows });
});

router.post('/admin/admissions/applications/:applicationId/letters', requirePermission('admission.letter.generate'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    type: z.enum(['OFFER', 'CONDITIONAL_OFFER', 'ADMISSION_CONFIRMATION', 'VISA_SUPPORT', 'SCHOLARSHIP_AWARD', 'FEE_ASSESSMENT', 'WAITLIST', 'REJECTION', 'WITHDRAWAL_ACKNOWLEDGEMENT', 'OFFER_CANCELLATION']),
    extra: z.record(z.string(), z.unknown()).optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  const transaction = await sequelize.transaction();
  try {
    const letter = await issueLetter({
      applicationId: applicationId.data,
      type: body.data.type,
      extra: body.data.extra,
      actorId: actorId(request),
      transaction,
    });
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Admission letter issued.', data: letter });
  } catch (error) {
    await transaction.rollback();
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/waitlist', requirePermission('admission.waitlist.view'), async (request, response, next) => {
  const query = waitlistQuery.safeParse(request.query);
  if (!query.success) {
    sendError(response, next, query.error);
    return;
  }
  await respond(response, next, () => listAdmissionWaitlist({
    offeringId: query.data.programOfferingId,
    quotaCode: query.data.quotaCode,
    status: query.data.status,
    page: query.data.page,
    pageSize: query.data.pageSize,
  }));
});

router.get('/admin/admissions/offerings/:offeringId/waitlist', requirePermission('admission.waitlist.view'), async (request, response, next) => {
  const offeringId = id.safeParse(request.params.offeringId);
  const query = z.object({ quotaCode: z.string().trim().min(1).max(40).optional(), page, pageSize }).strict().safeParse(request.query);
  if (!offeringId.success || !query.success) {
    sendError(response, next, !offeringId.success ? offeringId.error : query.error);
    return;
  }
  try {
    const result = await listAdmissionWaitlist({
      offeringId: offeringId.data,
      quotaCode: query.data.quotaCode,
      page: query.data.page,
      pageSize: query.data.pageSize,
    });
    response.json({ success: true, message: 'Waitlist retrieved.', data: result.items });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.post('/admin/admissions/waitlist/:entryId/promote', requirePermission('admission.waitlist.promote'), async (request, response, next) => {
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  const transaction = await sequelize.transaction();
  try {
    const result = await promoteWaitlistEntry({
      entryId: parseId(request, 'entryId'),
      actorId: actorId(request),
      reason: body.data.reason,
      transaction,
    });
    const offer = await AdmissionOffer.findByPk(result.offerId, { transaction });
    if (!offer) throw new AdmissionWaitlistError(500, 'Promotion completed without a persisted offer.');
    await transaction.commit();
    response.json({ success: true, message: 'Waitlisted applicant promoted.', data: offer, promotion: result });
  } catch (error) {
    await transaction.rollback();
    sendError(response, next, error);
  }
});

router.post('/admin/admissions/waitlist/:entryId/skip', requirePermission('admission.waitlist.skip'), async (request, response, next) => {
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => skipWaitlistEntry({
    entryId: parseId(request, 'entryId'),
    actorId: actorId(request),
    reason: body.data.reason,
  }));
});

router.post('/admin/admissions/waitlist/promotion-run', requirePermission('admission.waitlist.promote'), async (request, response, next) => {
  const body = z.object({
    programOfferingId: id,
    quotaCode: z.string().trim().min(1).max(40).optional(),
    dryRun: z.boolean().default(false),
    meritRound: z.coerce.number().int().positive().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => runWaitlistPromotion({
    offeringId: body.data.programOfferingId,
    quotaCode: body.data.quotaCode,
    actorId: actorId(request),
    dryRun: body.data.dryRun,
    meritRound: body.data.meritRound,
  }));
});

router.get('/admin/admissions/seat-ledger/reconcile', requirePermission('admission.seat_ledger.view'), async (request, response, next) => {
  const offeringId = request.query.programOfferingId == null ? undefined : id.safeParse(request.query.programOfferingId);
  if (offeringId && !offeringId.success) {
    sendError(response, next, offeringId.error);
    return;
  }
  await respond(response, next, () => reconcileSeatLedger(offeringId?.data));
});

router.get('/admin/admissions/seat-ledger', requirePermission('admission.seat_ledger.view'), async (request, response, next) => {
  const query = z.object({
    programOfferingId: id.optional(),
    quotaCode: z.string().trim().min(1).max(40).optional(),
    eventType: z.enum(['OFFERED', 'CONFIRMED', 'RELEASED', 'PROMOTED', 'CONVERTED_TO_OPEN_MERIT', 'DEFERRED_OUT', 'DEFERRED_IN']).optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) {
    sendError(response, next, query.error);
    return;
  }
  await respond(response, next, () => listSeatLedger({
    offeringId: query.data.programOfferingId,
    quotaCode: query.data.quotaCode,
    eventType: query.data.eventType,
    page: query.data.page,
    pageSize: query.data.pageSize,
  }));
});

router.get('/admin/admissions/letters', requirePermission('admission.letter.view'), async (request, response, next) => {
  const query = z.object({
    applicationId: id.optional(),
    offerId: id.optional(),
    meritListEntryId: id.optional(),
    type: z.enum(['OFFER', 'CONDITIONAL_OFFER', 'ADMISSION_CONFIRMATION', 'VISA_SUPPORT', 'SCHOLARSHIP_AWARD', 'FEE_ASSESSMENT', 'WAITLIST', 'REJECTION', 'WITHDRAWAL_ACKNOWLEDGEMENT', 'OFFER_CANCELLATION']).optional(),
    status: z.enum(['ISSUED', 'REVOKED']).optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) {
    sendError(response, next, query.error);
    return;
  }
  const where: Record<string, unknown> = {};
  if (query.data.applicationId) where.applicationId = query.data.applicationId;
  if (query.data.offerId) where.offerId = query.data.offerId;
  if (query.data.meritListEntryId) where.meritListEntryId = query.data.meritListEntryId;
  if (query.data.type) where.letterType = query.data.type;
  if (query.data.status) where.status = query.data.status;
  const { count, rows } = await AdmissionLetter.findAndCountAll({
    where,
    order: [['issuedAt', 'DESC'], ['id', 'DESC']],
    limit: query.data.pageSize,
    offset: (query.data.page - 1) * query.data.pageSize,
  });
  response.json({ success: true, message: 'Admission letters retrieved.', data: { items: rows, total: count, page: query.data.page, pageSize: query.data.pageSize } });
});

router.post('/admin/admissions/letters/rejections/generate', requirePermission('admission.letter.generate'), async (request, response, next) => {
  const body = z.object({
    runId: id,
    programOfferingId: id.optional(),
    page,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  await respond(response, next, () => generateRejectionLetters({
    runId: body.data.runId,
    offeringId: body.data.programOfferingId,
    page: body.data.page,
    pageSize: body.data.pageSize,
    actorId: actorId(request),
  }));
});

router.get('/admin/admissions/letters/:letterId/pdf', requirePermission('admission.letter.download'), async (request, response, next) => {
  try {
    const letterId = parseId(request, 'letterId');
    const pdf = await renderAdmissionLetterPdf(letterId);
    response.status(200).type('application/pdf').attachment(`admission-letter-${letterId}.pdf`).send(pdf);
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/letters/:letterId', requirePermission('admission.letter.view'), async (request, response, next) => {
  try {
    const letterId = parseId(request, 'letterId');
    const letter = await AdmissionLetter.findByPk(letterId);
    if (!letter) throw new AdmissionLetterError(404, 'Admission letter not found.');
    response.json({ success: true, message: 'Admission letter retrieved.', data: letter });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.post('/admin/admissions/letters/:letterId/revoke', requirePermission('admission.letter.revoke'), async (request, response, next) => {
  const body = z.object({ reason: z.string().trim().min(1).max(1000) }).strict().safeParse(request.body ?? {});
  if (!body.success) {
    sendError(response, next, body.error);
    return;
  }
  const transaction = await sequelize.transaction();
  try {
    const letter = await AdmissionLetter.findByPk(parseId(request, 'letterId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!letter) throw new AdmissionLetterError(404, 'Admission letter not found.');
    if (letter.status !== 'ISSUED') throw new AdmissionWaitlistError(409, 'Admission letter is already revoked.');
    await letter.update({ status: 'REVOKED' }, { transaction });
    await audit(actorId(request), 'ADMISSION_LETTER_REVOKED', 'AdmissionLetter', letter.id, { reason: body.data.reason }, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Admission letter revoked.', data: letter });
  } catch (error) {
    await transaction.rollback();
    sendError(response, next, error);
  }
});

export default router;
