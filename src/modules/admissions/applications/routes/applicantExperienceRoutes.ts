import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireApplicantAuth } from '../../../../middlewares/auth.js';
import { AdmissionPaymentError } from '../services/admissionPaymentService.js';
import { AdmissionOfferError } from '../services/admissionOfferService.js';
import { AdmissionGrievanceError } from '../services/admissionGrievanceService.js';
import { EnrollmentFeeError } from '../services/admissionEnrollmentFeeService.js';
import {
  ApplicantExperienceError,
  applicantAcceptOffer,
  applicantConfirmSeatFee,
  applicantDeclineOffer,
  applicantEnrollmentStatus,
  applicantMeritPosition,
  applicantNotificationPreferences,
  applicantOfferLetter,
  applicantRollSlipPdf,
  applicantRollSlips,
  applicantTestResults,
  applicantTracking,
  createApplicantGrievance,
  createApplicantPayment,
  downloadApplicantChallan,
  downloadApplicantReceipt,
  getApplicantPayment,
  getApplicantGrievance,
  getApplicantOffer,
  listApplicantGrievances,
  listApplicantOffers,
  listApplicantPayments,
  publicPublishedResults,
  previewApplicantEnrollmentInvoice,
  submitPublicApplicantInquiry,
  updateApplicantNotificationPreferences,
} from '../services/applicantExperienceService.js';

const router = Router();
const id = z.coerce.number().int().positive();
const publicInquiryLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({
    success: false,
    code: 'RATE_LIMITED',
    message: 'Too many requests. Try again later.',
    errors: [],
  }),
});
const publicResultLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({
    success: false,
    code: 'RATE_LIMITED',
    message: 'Too many requests. Try again later.',
    errors: [],
  }),
});

function accountId(request: Request): number | null {
  return request.admissionAccount?.id ?? null;
}

function actorId(request: Request): number | null {
  return request.admissionAccount?.userId ?? null;
}

function requireAccount(request: Request, response: Response): number | null {
  const account = accountId(request);
  if (account == null) {
    response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Applicant authentication is required.', errors: [] });
    return null;
  }
  return account;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof z.ZodError) {
    response.status(422).json({
      success: false,
      code: 'VALIDATION_FAILED',
      message: 'Invalid request.',
      errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
    return;
  }
  if (error instanceof ApplicantExperienceError) {
    response.status(error.status).json({ success: false, code: error.code, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof AdmissionPaymentError || error instanceof AdmissionOfferError || error instanceof AdmissionGrievanceError || error instanceof EnrollmentFeeError) {
    response.status(error.status).json({ success: false, code: 'APPLICANT_REQUEST_FAILED', message: error.message, errors: error.errors ?? [] });
    return;
  }
  next(error);
}

function parseId(value: unknown): number {
  return id.parse(value);
}

router.post('/applicant/inquiries', publicInquiryLimit, async (request, response, next) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(180),
    email: z.string().trim().email().max(190),
    phone: z.string().trim().min(5).max(30).nullable().optional(),
    programInterestId: z.number().int().positive().nullable().optional(),
    cycleId: z.number().int().positive().nullable().optional(),
    message: z.string().trim().max(5000).nullable().optional(),
    consent: z.literal(true),
    referralCode: z.string().trim().max(40).nullable().optional(),
    website: z.string().max(200).optional(),
    utmSource: z.string().max(200).nullable().optional(),
    utmMedium: z.string().max(200).nullable().optional(),
    utmCampaign: z.string().max(200).nullable().optional(),
    utmTerm: z.string().max(200).nullable().optional(),
    utmContent: z.string().max(200).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  if (schema.data.website?.trim()) {
    response.status(202).json({ success: true, message: 'Inquiry received.', data: { received: true } });
    return;
  }
  try {
    const { website: _website, ...input } = schema.data;
    void _website;
    const result = await submitPublicApplicantInquiry({ ...input, source: 'WEBSITE', actorId: null });
    response.status(202).json({ success: true, message: 'Inquiry received.', data: result });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/public/results', publicResultLimit, async (request, response, next) => {
  const schema = z.object({
    applicationNumber: z.string().trim().min(1).max(80),
    dateOfBirth: z.string().date(),
  }).strict().safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    const data = await publicPublishedResults(schema.data.applicationNumber, schema.data.dateOfBirth);
    response.json({ success: true, message: 'Published results retrieved.', data });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/payments', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Application payments retrieved.', data: await listApplicantPayments(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/payments', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const schema = z.object({
    purpose: z.enum(['APPLICATION_FEE', 'SEAT_CONFIRMATION', 'ENROLLMENT_FEE']),
    selectedOptionalHeadIds: z.array(z.number().int().positive()).max(50).optional(),
    installmentPlanId: z.number().int().positive().nullable().optional(),
  }).strict().safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    const data = await createApplicantPayment(
      parseId(request.params.applicationId),
      account,
      schema.data.purpose,
      actorId(request),
      {
        selectedOptionalHeadIds: schema.data.selectedOptionalHeadIds,
        installmentPlanId: schema.data.installmentPlanId,
      },
    );
    response.status(201).json({ success: true, message: 'Payment challan created or retrieved.', data });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/enrollment-invoice/preview', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const schema = z.object({
    selectedOptionalHeadIds: z.array(z.number().int().positive()).max(50).optional(),
    installmentPlanId: z.number().int().positive().nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    const data = await previewApplicantEnrollmentInvoice(parseId(request.params.applicationId), account, schema.data);
    response.json({ success: true, message: 'Enrollment invoice preview generated.', data });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/payments/:paymentId', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Payment status retrieved.', data: await getApplicantPayment(parseId(request.params.paymentId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/challans/:challanId/pdf', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    const pdf = await downloadApplicantChallan(parseId(request.params.challanId), account);
    response.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="admission-challan.pdf"').send(pdf);
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/payments/:paymentId/receipt.pdf', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    const pdf = await downloadApplicantReceipt(parseId(request.params.paymentId), account);
    response.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="admission-receipt.pdf"').send(pdf);
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/tracking', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Application tracking retrieved.', data: await applicantTracking(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/roll-slips', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Published roll slips retrieved.', data: await applicantRollSlips(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/roll-slips/:candidateId.pdf', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    const pdf = await applicantRollSlipPdf(
      parseId(request.params.applicationId),
      parseId(request.params.candidateId),
      account,
    );
    response.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="entry-test-roll-slip.pdf"').send(pdf);
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/results', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Published test results retrieved.', data: await applicantTestResults(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/merit', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Published merit position retrieved.', data: await applicantMeritPosition(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/offers', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Applicant offers retrieved.', data: await listApplicantOffers(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/offers/:offerId', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Applicant offer retrieved.', data: await getApplicantOffer(parseId(request.params.offerId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/offers/:offerId/letter.pdf', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    const pdf = await applicantOfferLetter(parseId(request.params.offerId), account);
    response.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="admission-offer-letter.pdf"').send(pdf);
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/offers/:offerId/accept', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    await applicantAcceptOffer(parseId(request.params.offerId), account, actorId(request));
    response.json({ success: true, message: 'Offer accepted. Complete the seat confirmation fee to confirm your seat.', data: await getApplicantOffer(parseId(request.params.offerId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/offers/:offerId/confirm-seat-fee', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    await applicantConfirmSeatFee(parseId(request.params.offerId), account, actorId(request));
    response.json({ success: true, message: 'Seat confirmation recorded.', data: await getApplicantOffer(parseId(request.params.offerId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/offers/:offerId/decline', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const schema = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    await applicantDeclineOffer(parseId(request.params.offerId), account, actorId(request), schema.data.reason);
    response.json({ success: true, message: 'Offer declined.', data: await getApplicantOffer(parseId(request.params.offerId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/enrollment', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Enrollment requirements retrieved.', data: await applicantEnrollmentStatus(parseId(request.params.applicationId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId/grievances', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const page = z.coerce.number().int().positive().default(1).safeParse(request.query.page);
  const pageSize = z.coerce.number().int().min(1).max(50).default(20).safeParse(request.query.pageSize);
  if (!page.success || !pageSize.success) { sendError(response, next, !page.success ? page.error : pageSize.error); return; }
  try {
    response.json({
      success: true,
      message: 'Applicant grievances retrieved.',
      data: await listApplicantGrievances(parseId(request.params.applicationId), account, page.data, pageSize.data),
    });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/grievances', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const schema = z.object({
    type: z.enum(['MERIT_CALCULATION', 'DOCUMENT_REJECTION', 'TEST_MARKS_RECHECK', 'INTERVIEW', 'FEE_OR_REFUND', 'OTHER']),
    description: z.string().trim().min(1).max(5000),
    documentIds: z.array(z.number().int().positive()).max(20).default([]),
  }).strict().safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    const data = await createApplicantGrievance({
      applicationId: parseId(request.params.applicationId),
      accountId: account,
      actorId: actorId(request),
      ...schema.data,
    });
    response.status(201).json({ success: true, message: 'Grievance submitted.', data });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/grievances/:grievanceId', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Applicant grievance retrieved.', data: await getApplicantGrievance(parseId(request.params.grievanceId), account) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/notification-preferences', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Notification preferences retrieved.', data: await applicantNotificationPreferences(account) });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/applicant/notification-preferences', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  const schema = z.object({
    emailEnabled: z.boolean().optional(),
    inAppEnabled: z.boolean().optional(),
    smsEnabled: z.boolean().optional(),
    whatsappEnabled: z.boolean().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, 'At least one preference is required.').safeParse(request.body);
  if (!schema.success) { sendError(response, next, schema.error); return; }
  try {
    response.json({ success: true, message: 'Notification preferences updated.', data: await updateApplicantNotificationPreferences(account, schema.data) });
  } catch (error) { sendError(response, next, error); }
});

export default router;
