import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdmissionApplication } from '../../../../models/index.js';
import { AdmissionCondition, AdmissionDuplicateFlag, AdmissionInquiry, AdmissionSeatAllocation, AdmissionWaitlistEntry, InternationalApplicantDetails } from '../../student-records/models/admissionManagement.js';
import { requireAdmissionAuth, requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { sequelize } from '../../../../db/connection.js';
import { evaluateApplicationGate } from '../services/gateService.js';
import { detectDuplicates } from '../services/duplicateService.js';
import { syncConditions } from '../services/conditionService.js';
import { seatAvailability } from '../services/seatService.js';
import { previewRefund, requestWithdrawal, RefundError } from '../../refunds/services/refundService.js';
import { audit } from '../../../../services/admission/auditLog.js';

const router = Router();
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
const publicInquiryLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many inquiry submissions. Please try again later.', errors: [] },
});
const id = z.string().regex(/^\d+$/).transform(Number).refine((value) => Number.isSafeInteger(value) && value > 0, 'Expected a positive integer id');
const reason = z.enum(['VOLUNTARY', 'FAILED_CONDITIONS', 'VISA_REFUSED', 'UNIVERSITY_ERROR', 'DISCIPLINARY', 'NON_PAYMENT', 'DEATH_OR_ILLNESS', 'DUPLICATE', 'OTHER']);
const inquiryStatus = z.enum(['NEW', 'CONTACTED', 'FOLLOW_UP', 'LOST']);
const publicInquirySchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(190),
  subject: z.string().trim().min(3).max(150),
  message: z.string().trim().min(10).max(2000),
}).strict();
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const adminError = (response: Response, error: unknown): void => {
  if (error instanceof RefundError) { response.status(error.status).json({ success: false, message: error.message, errors: [] }); return; }
  throw error;
};

router.post('/admission/inquiries', publicInquiryLimit, async (request, response) => {
  const parsed = publicInquirySchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid inquiry details', errors: parsed.error.issues });
    return;
  }
  const { name, email, subject, message } = parsed.data;
  const inquiry = await AdmissionInquiry.create({
    reference: `WEB-${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`,
    fullName: name,
    email,
    source: 'EMAIL',
    notes: `Subject: ${subject}\n\n${message}`,
    status: 'NEW',
  });
  response.status(201).json({
    success: true,
    message: 'Your inquiry has been received',
    data: { id: inquiry.get('id'), reference: inquiry.get('reference'), status: inquiry.get('status') },
  });
});

router.get('/admin/admissions/inquiries', ...admin, async (request, response) => {
  const status = z.enum(['NEW', 'CONTACTED', 'FOLLOW_UP', 'CONVERTED', 'LOST']).optional().safeParse(request.query.status);
  if (!status.success) {
    response.status(400).json({ success: false, message: 'Invalid inquiry status filter', errors: status.error.issues });
    return;
  }
  const inquiries = await AdmissionInquiry.findAll({
    where: status.data ? { status: status.data } : {},
    order: [['createdAt', 'DESC']],
    limit: 200,
  });
  response.json({ success: true, message: 'Admission inquiries retrieved', data: inquiries });
});

router.patch('/admin/admissions/inquiries/:id', ...admin, async (request, response) => {
  const parsedId = id.safeParse(request.params.id);
  const body = z.object({
    status: inquiryStatus,
    nextFollowUpAt: z.string().date().nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsedId.success || !body.success) {
    response.status(400).json({
      success: false,
      message: 'Invalid inquiry update',
      errors: [...(parsedId.success ? [] : parsedId.error.issues), ...(body.success ? [] : body.error.issues)],
    });
    return;
  }
  const inquiry = await AdmissionInquiry.findByPk(parsedId.data);
  if (!inquiry) {
    response.status(404).json({ success: false, message: 'Admission inquiry not found', errors: [] });
    return;
  }
  await inquiry.update({
    status: body.data.status,
    handledBy: actorId(request),
    ...(body.data.nextFollowUpAt !== undefined
      ? { nextFollowUpAt: body.data.nextFollowUpAt ? new Date(`${body.data.nextFollowUpAt}T12:00:00.000Z`) : null }
      : {}),
  });
  response.json({ success: true, message: 'Admission inquiry updated', data: inquiry });
});

router.get('/admin/admissions/applications/:id/gate', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id); const stage = z.enum(['OFFER', 'ENROLLMENT']).safeParse(request.query.stage);
  if (!parsed.success || !stage.success) { response.status(400).json({ success: false, message: 'Invalid application id or gate stage', errors: [] }); return; }
  const gate = await evaluateApplicationGate(parsed.data, stage.data);
  if (!gate) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  response.json({ success: true, message: 'Admission gate evaluated', data: { blockers: gate.blockers, payment: gate.payment, strict: gate.strict } });
});

router.post('/admin/admissions/applications/:id/detect-duplicates', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id);
  const body = z.object({}).strict().safeParse(request.body ?? {});
  if (!parsed.success || !body.success) { response.status(400).json({ success: false, message: 'Invalid duplicate check request', errors: [...(parsed.success ? [] : parsed.error.issues), ...(body.success ? [] : body.error.issues)] }); return; }
  const transaction = await sequelize.transaction();
  try { const count = await detectDuplicates(parsed.data, transaction); await audit(actorId(request), 'ADMISSION_DUPLICATES_DETECTED', 'AdmissionApplication', parsed.data, { createdFlags: count }, transaction); await transaction.commit(); response.json({ success: true, message: 'Duplicate check completed', data: { createdFlags: count } }); }
  catch (error) { await transaction.rollback(); throw error; }
});

router.get('/admin/admissions/applications/:id/conditions', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id); if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid application id', errors: parsed.error.issues }); return; }
  const application = await AdmissionApplication.findByPk(parsed.data); if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  response.json({ success: true, message: 'Admission conditions retrieved', data: await AdmissionCondition.findAll({ where: { applicationId: parsed.data }, order: [['id', 'ASC']] }) });
});

router.post('/admin/admissions/applications/:id/conditions/sync', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id); const body = z.object({}).strict().safeParse(request.body ?? {}); if (!parsed.success || !body.success) { response.status(400).json({ success: false, message: 'Invalid condition sync request', errors: [...(parsed.success ? [] : parsed.error.issues), ...(body.success ? [] : body.error.issues)] }); return; }
  const transaction = await sequelize.transaction();
  try { const conditions = await syncConditions(parsed.data, actorId(request), transaction); await audit(actorId(request), 'ADMISSION_CONDITIONS_SYNCED', 'AdmissionApplication', parsed.data, { count: conditions.length }, transaction); await transaction.commit(); response.json({ success: true, message: 'Admission conditions synchronized', data: conditions }); }
  catch (error) { await transaction.rollback(); throw error; }
});

router.get('/admin/admissions/duplicate-flags', ...admin, async (request, response) => {
  const status = z.enum(['OPEN', 'CLEARED', 'CONFIRMED_DUPLICATE']).optional().safeParse(request.query.status);
  if (!status.success) { response.status(400).json({ success: false, message: 'Invalid duplicate flag status', errors: status.error.issues }); return; }
  response.json({ success: true, message: 'Duplicate flags retrieved', data: await AdmissionDuplicateFlag.findAll({ where: status.data ? { status: status.data } : {}, order: [['id', 'DESC']] }) });
});

router.get('/admin/admissions/offerings/:offeringId/seats', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.offeringId); if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid offering id', errors: parsed.error.issues }); return; }
  try { response.json({ success: true, message: 'Seat availability retrieved', data: await seatAvailability(parsed.data) }); }
  catch (error) { response.status(404).json({ success: false, message: error instanceof Error ? error.message : 'Offering not found', errors: [] }); }
});

router.get('/admin/admissions/applications/:id/seat', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id); if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid application id', errors: parsed.error.issues }); return; }
  const seat = await AdmissionSeatAllocation.findOne({ where: { applicationId: parsed.data } });
  const waitlist = await AdmissionWaitlistEntry.findOne({ where: { applicationId: parsed.data, status: 'ACTIVE' } });
  response.json({ success: true, message: 'Application seat information retrieved', data: { seat, waitlistPosition: waitlist?.rankPosition ?? null } });
});

router.get('/admin/admissions/applications/:id/refund-preview', ...admin, async (request, response) => {
  const parsed = id.safeParse(request.params.id); const query = z.object({ reason, effectiveDate: z.string().date().optional() }).strict().safeParse(request.query);
  if (!parsed.success || !query.success) { response.status(400).json({ success: false, message: 'Invalid refund preview request', errors: [...(parsed.success ? [] : parsed.error.issues), ...(query.success ? [] : query.error.issues)] }); return; }
  try { const data = await previewRefund({ applicationId: parsed.data, ...query.data }); response.json({ success: true, message: 'Refund preview calculated; no records were written', data }); }
  catch (error) { adminError(response, error); }
});

router.get('/student/applications/:id/conditions', requireAdmissionAuth, async (request, response) => {
  const parsed = id.safeParse(request.params.id); if (!parsed.success || !request.admissionAccount) { response.status(parsed.success ? 401 : 400).json({ success: false, message: 'Invalid request', errors: [] }); return; }
  const application = await AdmissionApplication.findOne({ where: { id: parsed.data, admissionAccountId: request.admissionAccount.id } });
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  const conditions = await AdmissionCondition.findAll({ where: { applicationId: parsed.data }, attributes: ['id', 'conditionType', 'title', 'description', 'requiredBefore', 'deadline', 'status'], order: [['id', 'ASC']] });
  response.json({ success: true, message: 'Admission conditions retrieved', data: conditions });
});

router.get('/student/applications/:id/refunds', requireAdmissionAuth, async (request, response) => {
  const parsed = id.safeParse(request.params.id); if (!parsed.success || !request.admissionAccount) { response.status(parsed.success ? 401 : 400).json({ success: false, message: 'Invalid request', errors: [] }); return; }
  const application = await AdmissionApplication.findOne({ where: { id: parsed.data, admissionAccountId: request.admissionAccount.id } });
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  const { RefundRequest } = await import('../../student-records/models/admissionManagement.js');
  const rows = await RefundRequest.findAll({ where: { applicationId: parsed.data }, attributes: { exclude: ['payoutAccountNumber', 'calculation'] }, order: [['id', 'DESC']] });
  response.json({ success: true, message: 'Refund requests retrieved', data: rows });
});

router.post('/student/applications/:id/withdrawal-request', requireAdmissionAuth, async (request, response) => {
  const parsedId = id.safeParse(request.params.id); const body = z.object({ reasonType: reason, reason: z.string().trim().min(1).max(4000), effectiveDate: z.string().date().optional() }).strict().safeParse(request.body);
  if (!parsedId.success || !body.success || !request.admissionAccount) { response.status(!request.admissionAccount ? 401 : 400).json({ success: false, message: 'Invalid withdrawal request', errors: body.success ? [] : body.error.issues }); return; }
  const application = await AdmissionApplication.findOne({ where: { id: parsedId.data, admissionAccountId: request.admissionAccount.id } });
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  const transaction = await sequelize.transaction();
  try { const withdrawal = await requestWithdrawal({ applicationId: parsedId.data, ...body.data, actorId: request.admissionAccount.userId, transaction }); await audit(request.admissionAccount.userId, 'ADMISSION_WITHDRAWAL_REQUESTED', 'AdmissionWithdrawal', withdrawal.id, {}, transaction); await transaction.commit(); response.status(201).json({ success: true, message: 'Withdrawal request submitted for review', data: withdrawal }); }
  catch (error) { await transaction.rollback(); if (error instanceof RefundError) { response.status(error.status).json({ success: false, message: error.message, errors: [] }); return; } throw error; }
});

router.get('/student/applications/:id/international', requireAdmissionAuth, async (request, response) => {
  const parsed = id.safeParse(request.params.id); if (!parsed.success || !request.admissionAccount) { response.status(parsed.success ? 401 : 400).json({ success: false, message: 'Invalid request', errors: [] }); return; }
  const application = await AdmissionApplication.findOne({ where: { id: parsed.data, admissionAccountId: request.admissionAccount.id, applicantType: 'INTERNATIONAL' } });
  if (!application) { response.status(404).json({ success: false, message: 'International application not found', errors: [] }); return; }
  response.json({ success: true, message: 'International applicant details retrieved', data: await InternationalApplicantDetails.findOne({ where: { applicationId: parsed.data }, attributes: { exclude: ['notes'] } }) });
});

export default router;
