import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionAppointmentBooking,
  AdmissionAppointmentSlot,
  AdmissionCommunicationRule,
  AdmissionCommunicationTemplate,
  AdmissionConsentRecord,
  AdmissionPrivacyRequest,
  AdmissionReferralPartner,
  AdmissionRetentionRule,
} from '../../student-records/models/admissionCommunications.js';
import { AdmissionCommunicationsError } from '../services/admissionCommunicationErrors.js';
import {
  applicantPrivacyExport,
  bookAdmissionAppointment,
  createAppointmentSlot,
  decideBulkCommunication,
  decidePrivacyRequest,
  listApplicantConsents,
  listApplicantPrivacyRequests,
  listCommunicationDeliveries,
  listPublicAppointmentSlots,
  previewBulkCommunication,
  previewRetentionRun,
  recordApplicantConsent,
  requestApplicantPrivacyAction,
  retryCommunicationDelivery,
  runRetention,
  saveCommunicationRule,
  saveCommunicationTemplate,
  saveRetentionRule,
  updateAppointmentBooking,
} from '../services/admissionCommunicationsService.js';
import { createReferralPartner, referralPartnerReport } from '../services/admissionReferralService.js';

const router = Router();
const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().positive().default(1);
const pageSize = z.coerce.number().int().min(1).max(200).default(50);
const channel = z.enum(['EMAIL', 'SMS', 'WHATSAPP']);
const eventType = z.enum([
  'APPLICATION_SUBMITTED', 'CORRECTION_REQUESTED', 'APPLICATION_VERIFIED', 'SLIP_PUBLISHED',
  'RESULTS_PUBLISHED', 'OFFER_ISSUED', 'OFFER_EXPIRING', 'PAYMENT_RECEIVED',
  'CONDITION_DUE', 'DEFERRAL_DECIDED', 'ENROLLED',
]);
const publicAppointmentBookingLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function applicantAccountId(request: Request): number | null {
  return request.admissionAccount?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionCommunicationsError) {
    response.status(error.status).json({ success: false, code: 'ADMISSION_COMMUNICATIONS_ERROR', message: error.message, errors: [] });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, code: 'VALIDATION_FAILED', message: 'Invalid request.', errors: error.issues });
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

async function mutate<T>(response: Response, next: NextFunction, work: (transaction: import('sequelize').Transaction) => Promise<T>, status = 200): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const data = await work(transaction);
    await transaction.commit();
    response.status(status).json({ success: true, message: 'Request completed.', data });
  } catch (error) {
    await transaction.rollback();
    sendError(response, next, error);
  }
}

router.use('/admin/admissions', requireAuth);

router.get('/admin/admissions/communications/templates', requirePermission('admission.communication.view'), async (_request, response, next) => {
  await respond(response, next, () => AdmissionCommunicationTemplate.findAll({ order: [['code', 'ASC'], ['channel', 'ASC'], ['version', 'DESC']] }));
});

router.post('/admin/admissions/communications/templates', requirePermission('admission.communication.manage'), async (request, response, next) => {
  const parsed = z.object({
    code: z.string().trim().min(2).max(80),
    channel,
    language: z.string().trim().min(2).max(12).default('en'),
    subject: z.string().trim().max(180).nullable().optional(),
    body: z.string().trim().min(1).max(10000),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => saveCommunicationTemplate({ ...parsed.data, actorId: actorId(request)! }), 201);
});

router.get('/admin/admissions/communications/triggers', requirePermission('admission.communication.view'), async (request, response, next) => {
  const query = z.object({ cycleId: id.optional(), eventType: eventType.optional(), channel: channel.optional(), active: z.enum(['true', 'false']).optional() }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => AdmissionCommunicationRule.findAll({
    where: {
      ...(query.data.cycleId ? { cycleId: query.data.cycleId } : {}),
      ...(query.data.eventType ? { eventType: query.data.eventType } : {}),
      ...(query.data.channel ? { channel: query.data.channel } : {}),
      ...(query.data.active ? { isActive: query.data.active === 'true' } : {}),
    },
    order: [['eventType', 'ASC'], ['channel', 'ASC'], ['id', 'ASC']],
  }));
});

router.post('/admin/admissions/communications/triggers', requirePermission('admission.communication.manage'), async (request, response, next) => {
  const parsed = z.object({
    cycleId: id.nullable().optional(),
    eventType,
    channel,
    templateId: id,
    delayMinutes: z.number().int().min(0).max(43200).default(0),
    essential: z.boolean().default(false),
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    timeZone: z.string().trim().min(1).max(80).default('UTC'),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => saveCommunicationRule({
    ...parsed.data,
    cycleId: parsed.data.cycleId ?? null,
    quietHoursStart: parsed.data.quietHoursStart ?? null,
    quietHoursEnd: parsed.data.quietHoursEnd ?? null,
    actorId: actorId(request)!,
  }), 201);
});

router.patch('/admin/admissions/communications/triggers/:id', requirePermission('admission.communication.manage'), async (request, response, next) => {
  const ruleId = id.safeParse(request.params.id);
  const parsed = z.object({
    cycleId: id.nullable().optional(),
    eventType: eventType.optional(),
    channel: channel.optional(),
    templateId: id.optional(),
    delayMinutes: z.number().int().min(0).max(43200).optional(),
    essential: z.boolean().optional(),
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    timeZone: z.string().trim().min(1).max(80).optional(),
    isActive: z.boolean().optional(),
  }).strict().safeParse(request.body);
  if (!ruleId.success || !parsed.success) { sendError(response, next, !ruleId.success ? ruleId.error : parsed.error); return; }
  await respond(response, next, async () => {
    const old = await AdmissionCommunicationRule.findByPk(ruleId.data);
    if (!old) throw new AdmissionCommunicationsError(404, 'Communication trigger not found.');
    return saveCommunicationRule({
      id: old.id,
      cycleId: parsed.data.cycleId === undefined ? old.cycleId : parsed.data.cycleId,
      eventType: parsed.data.eventType ?? old.eventType,
      channel: parsed.data.channel ?? old.channel,
      templateId: parsed.data.templateId ?? old.templateId,
      delayMinutes: parsed.data.delayMinutes ?? old.delayMinutes,
      essential: parsed.data.essential ?? old.essential,
      quietHoursStart: parsed.data.quietHoursStart === undefined ? old.quietHoursStart : parsed.data.quietHoursStart,
      quietHoursEnd: parsed.data.quietHoursEnd === undefined ? old.quietHoursEnd : parsed.data.quietHoursEnd,
      timeZone: parsed.data.timeZone ?? old.timeZone,
      actorId: actorId(request)!,
    }).then(async (saved) => {
      if (parsed.data.isActive !== undefined) await saved.update({ isActive: parsed.data.isActive, updatedBy: actorId(request) });
      return saved;
    });
  });
});

router.get('/admin/admissions/communications/deliveries', requirePermission('admission.communication.view'), async (request, response, next) => {
  const query = z.object({ page, pageSize, status: z.enum(['SCHEDULED', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED']).optional(), cycleId: id.optional(), channel: channel.optional() }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listCommunicationDeliveries(query.data));
});

router.post('/admin/admissions/communications/deliveries/:id/retry', requirePermission('admission.communication.manage'), async (request, response, next) => {
  const deliveryId = id.safeParse(request.params.id);
  if (!deliveryId.success) { sendError(response, next, deliveryId.error); return; }
  await mutate(response, next, (transaction) => retryCommunicationDelivery(deliveryId.data, actorId(request)!, transaction));
});

router.post('/admin/admissions/communications/bulk/preview', requirePermission('admission.communication.manage'), async (request, response, next) => {
  const parsed = z.object({
    cycleId: id.nullable().optional(),
    templateId: id,
    applicationStatuses: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
    programOfferingIds: z.array(id).max(100).default([]),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => previewBulkCommunication({ ...parsed.data, cycleId: parsed.data.cycleId ?? null, requestedBy: actorId(request)! }), 201);
});

router.post('/admin/admissions/communications/bulk/:id/decision', requirePermission('admission.communication.bulk_approve'), async (request, response, next) => {
  const bulkId = id.safeParse(request.params.id);
  const parsed = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body);
  if (!bulkId.success || !parsed.success) { sendError(response, next, !bulkId.success ? bulkId.error : parsed.error); return; }
  await mutate(response, next, (transaction) => decideBulkCommunication({ id: bulkId.data, ...parsed.data, actorId: actorId(request)!, transaction }));
});

router.get('/admin/admissions/partners', requirePermission('admission.partner.view'), async (_request, response, next) => {
  await respond(response, next, () => AdmissionReferralPartner.findAll({ order: [['name', 'ASC'], ['id', 'ASC']] }));
});

router.post('/admin/admissions/partners', requirePermission('admission.partner.manage'), async (request, response, next) => {
  const parsed = z.object({
    code: z.string().trim().min(2).max(40),
    name: z.string().trim().min(2).max(180),
    type: z.enum(['SCHOOL', 'AGENT', 'CAMPAIGN', 'ALUMNI', 'OTHER']),
    contactEmail: z.string().email().max(190).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => createReferralPartner({ ...parsed.data, actorId: actorId(request)! }), 201);
});

router.patch('/admin/admissions/partners/:id', requirePermission('admission.partner.manage'), async (request, response, next) => {
  const partnerId = id.safeParse(request.params.id);
  const parsed = z.object({ name: z.string().trim().min(2).max(180).optional(), contactEmail: z.string().email().max(190).nullable().optional(), isActive: z.boolean().optional() }).strict().safeParse(request.body);
  if (!partnerId.success || !parsed.success) { sendError(response, next, !partnerId.success ? partnerId.error : parsed.error); return; }
  await respond(response, next, async () => {
    const partner = await AdmissionReferralPartner.findByPk(partnerId.data);
    if (!partner) throw new AdmissionCommunicationsError(404, 'Referral partner not found.');
    await partner.update({ ...parsed.data, updatedBy: actorId(request) });
    return partner;
  });
});

router.get('/admin/admissions/partners/report', requirePermission('admission.partner.view'), async (request, response, next) => {
  const parsed = z.object({ partnerId: id.optional(), cycleId: id.optional() }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => referralPartnerReport(parsed.data));
});

router.post('/admin/admissions/appointment-slots', requirePermission('admission.appointment.manage'), async (request, response, next) => {
  const parsed = z.object({
    cycleId: id.nullable().optional(),
    counselorEmployeeId: id,
    appointmentType: z.enum(['COUNSELING', 'CAMPUS_VISIT']),
    startsAt: z.string().datetime().transform((value) => new Date(value)),
    endsAt: z.string().datetime().transform((value) => new Date(value)),
    capacity: z.number().int().min(1).max(200),
    location: z.string().trim().max(180).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => createAppointmentSlot({ ...parsed.data, cycleId: parsed.data.cycleId ?? null, actorId: actorId(request)! }), 201);
});

router.patch('/admin/admissions/appointment-slots/:id', requirePermission('admission.appointment.manage'), async (request, response, next) => {
  const slotId = id.safeParse(request.params.id);
  const parsed = z.object({ status: z.enum(['OPEN', 'CLOSED']) }).strict().safeParse(request.body);
  if (!slotId.success || !parsed.success) { sendError(response, next, !slotId.success ? slotId.error : parsed.error); return; }
  await respond(response, next, async () => {
    const slot = await AdmissionAppointmentSlot.findByPk(slotId.data);
    if (!slot) throw new AdmissionCommunicationsError(404, 'Appointment slot not found.');
    if (parsed.data.status === 'CLOSED' && await AdmissionAppointmentBooking.count({ where: { slotId: slot.id, status: 'BOOKED' } })) {
      throw new AdmissionCommunicationsError(409, 'Cancel or complete existing bookings before closing this slot.');
    }
    await slot.update({ status: parsed.data.status, updatedBy: actorId(request) });
    return slot;
  });
});

router.get('/admin/admissions/appointment-bookings', requirePermission('admission.appointment.view'), async (request, response, next) => {
  const parsed = z.object({ slotId: id.optional(), status: z.enum(['BOOKED', 'CANCELLED', 'ATTENDED', 'NO_SHOW']).optional(), page, pageSize }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, async () => {
    const result = await AdmissionAppointmentBooking.findAndCountAll({
      where: { ...(parsed.data.slotId ? { slotId: parsed.data.slotId } : {}), ...(parsed.data.status ? { status: parsed.data.status } : {}) },
      order: [['createdAt', 'DESC']], limit: parsed.data.pageSize, offset: (parsed.data.page - 1) * parsed.data.pageSize,
    });
    return { data: result.rows, meta: { total: result.count, page: parsed.data.page, pageSize: parsed.data.pageSize } };
  });
});

router.patch('/admin/admissions/appointment-bookings/:id', requirePermission('admission.appointment.manage'), async (request, response, next) => {
  const bookingId = id.safeParse(request.params.id);
  const parsed = z.object({
    status: z.enum(['CANCELLED', 'ATTENDED', 'NO_SHOW']).optional(),
    outcome: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (!bookingId.success || !parsed.success) { sendError(response, next, !bookingId.success ? bookingId.error : parsed.error); return; }
  await mutate(response, next, (transaction) => updateAppointmentBooking({ id: bookingId.data, ...parsed.data, actorId: actorId(request)!, transaction }));
});

router.get('/admin/admissions/consents', requirePermission('admission.privacy.view'), async (request, response, next) => {
  const parsed = z.object({ accountId: id.optional(), applicationId: id.optional(), purpose: z.string().trim().max(80).optional() }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => AdmissionConsentRecord.findAll({
    where: {
      ...(parsed.data.accountId ? { admissionAccountId: parsed.data.accountId } : {}),
      ...(parsed.data.applicationId ? { applicationId: parsed.data.applicationId } : {}),
      ...(parsed.data.purpose ? { purpose: parsed.data.purpose } : {}),
    },
    attributes: ['id', 'admissionAccountId', 'applicationId', 'leadId', 'purpose', 'textVersion', 'consented', 'channel', 'capturedAt'],
    order: [['capturedAt', 'DESC']],
    limit: 500,
  }));
});

router.get('/admin/admissions/retention-rules', requirePermission('admission.retention.manage'), async (_request, response, next) => {
  await respond(response, next, () => AdmissionRetentionRule.findAll({ order: [['applicantStatus', 'ASC']] }));
});

router.put('/admin/admissions/retention-rules', requirePermission('admission.retention.manage'), async (request, response, next) => {
  const parsed = z.object({ status: z.enum(['REJECTED', 'WITHDRAWN']), retentionDays: z.number().int().min(1).max(36500), isActive: z.boolean().default(true) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => saveRetentionRule({ ...parsed.data, actorId: actorId(request)! }));
});

router.post('/admin/admissions/retention/dry-run', requirePermission('admission.retention.manage'), async (_request, response, next) => {
  await respond(response, next, () => previewRetentionRun());
});

router.post('/admin/admissions/retention/run', requirePermission('admission.retention.manage'), async (request, response, next) => {
  await respond(response, next, () => runRetention(new Date(), actorId(request)!));
});

router.get('/admin/admissions/privacy-requests', requirePermission('admission.privacy.view'), async (request, response, next) => {
  const parsed = z.object({ page, pageSize, status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'COMPLETED']).optional() }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, async () => {
    const result = await AdmissionPrivacyRequest.findAndCountAll({
      where: parsed.data.status ? { status: parsed.data.status } : {},
      order: [['requestedAt', 'ASC']], limit: parsed.data.pageSize, offset: (parsed.data.page - 1) * parsed.data.pageSize,
      attributes: ['id', 'admissionAccountId', 'requestType', 'status', 'requestedAt', 'decidedBy', 'decidedAt', 'decisionNote', 'completedAt'],
    });
    return { data: result.rows, meta: { total: result.count, page: parsed.data.page, pageSize: parsed.data.pageSize } };
  });
});

router.post('/admin/admissions/privacy-requests/:id/decision', requirePermission('admission.privacy.manage'), async (request, response, next) => {
  const requestId = id.safeParse(request.params.id);
  const parsed = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body);
  if (!requestId.success || !parsed.success) { sendError(response, next, !requestId.success ? requestId.error : parsed.error); return; }
  await mutate(response, next, (transaction) => decidePrivacyRequest({ id: requestId.data, ...parsed.data, actorId: actorId(request)!, transaction }));
});

router.get('/admissions/public/appointment-slots', async (request, response, next) => {
  const parsed = z.object({
    cycleId: id.optional(),
    appointmentType: z.enum(['COUNSELING', 'CAMPUS_VISIT']).optional(),
    from: z.string().datetime().transform((value) => new Date(value)).optional(),
    to: z.string().datetime().transform((value) => new Date(value)).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => listPublicAppointmentSlots(parsed.data));
});

router.post('/admissions/public/appointments', publicAppointmentBookingLimit, async (request, response, next) => {
  const parsed = z.object({
    slotId: id,
    name: z.string().trim().min(2).max(180),
    email: z.string().trim().email().max(190),
    phone: z.string().trim().min(5).max(40).nullable().optional(),
    cycleId: id.nullable().optional(),
    referralCode: z.string().trim().max(40).nullable().optional(),
    consent: z.literal(true),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => bookAdmissionAppointment({
    slotId: parsed.data.slotId,
    guest: { name: parsed.data.name, email: parsed.data.email, phone: parsed.data.phone, cycleId: parsed.data.cycleId ?? null, referralCode: parsed.data.referralCode, consent: true },
  }), 201);
});

router.post('/applicant/appointments', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  const parsed = z.object({ slotId: id, applicationId: id.nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => bookAdmissionAppointment({
    slotId: parsed.data.slotId,
    admissionAccountId: accountId,
    applicationId: parsed.data.applicationId ?? null,
  }), 201);
});

router.get('/applicant/appointments', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  await respond(response, next, () => AdmissionAppointmentBooking.findAll({
    where: { admissionAccountId: accountId },
    order: [['createdAt', 'DESC']],
    attributes: ['id', 'slotId', 'applicationId', 'status', 'outcome', 'createdAt'],
  }));
});

router.post('/applicant/appointments/:id/cancel', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  const bookingId = id.safeParse(request.params.id);
  const userId = request.admissionAccount?.userId;
  if (accountId == null || userId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  if (!bookingId.success) { sendError(response, next, bookingId.error); return; }
  await mutate(response, next, async (transaction) => {
    const booking = await AdmissionAppointmentBooking.findOne({
      where: { id: bookingId.data, admissionAccountId: accountId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!booking) throw new AdmissionCommunicationsError(404, 'Appointment booking not found.');
    return updateAppointmentBooking({
      id: booking.id,
      status: 'CANCELLED',
      actorId: userId,
      transaction,
    });
  });
});

router.get('/applicant/consents', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  await respond(response, next, () => listApplicantConsents(accountId));
});

router.post('/applicant/consents', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  const parsed = z.object({
    applicationId: id.nullable().optional(),
    purpose: z.enum(['MARKETING_COMMUNICATIONS']),
    textVersion: z.string().trim().min(1).max(40),
    consented: z.boolean(),
    channel: z.enum(['EMAIL', 'SMS', 'WHATSAPP', 'IN_APP']),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => recordApplicantConsent({ accountId, ...parsed.data }), 201);
});

router.get('/applicant/privacy-requests', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  await respond(response, next, () => listApplicantPrivacyRequests(accountId));
});

router.post('/applicant/privacy-requests', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  const parsed = z.object({ requestType: z.enum(['EXPORT', 'DELETE']) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await respond(response, next, () => requestApplicantPrivacyAction(accountId, parsed.data.requestType), 201);
});

router.get('/applicant/privacy-requests/:id/export', requireApplicantAuth, async (request, response, next) => {
  const accountId = applicantAccountId(request);
  const requestId = id.safeParse(request.params.id);
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.' }); return; }
  if (!requestId.success) { sendError(response, next, requestId.error); return; }
  await respond(response, next, () => applicantPrivacyExport(requestId.data, accountId));
});

export default router;
