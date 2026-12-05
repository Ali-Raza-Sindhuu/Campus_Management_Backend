import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionApplicationError,
  applicationTimeline,
  bulkTransition,
  duplicateCandidates,
  exportApplications,
  getApplicant,
  getApplicationDetail,
  listApplicants,
  listApplications,
  mergeApplicants,
  replacePreferences,
  transitionApplication,
  updateApplicant,
  updateApplicationAdmin,
  maskApplicant,
} from '../services/admissionApplicationService.js';
import { ApplicantApplicationError, createCorrectionRequest, applicantApplicationErrorResponse } from '../services/applicantApplicationService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const idSchema = z.coerce.number().int().positive();
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(200).optional(),
  cycleId: idSchema.optional(),
  programId: idSchema.optional(),
  status: z.string().trim().max(40).optional(),
  stage: z.string().trim().max(40).optional(),
  quota: z.string().trim().max(40).optional(),
  source: z.enum(['ONLINE', 'MANUAL']).optional(),
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
}).strict();
const applicantUpdateSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  email: z.string().email().max(190).optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  nationalIdNumber: z.string().trim().min(1).max(30).optional(),
  dateOfBirth: z.string().date().nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  nationality: z.string().trim().max(80).nullable().optional(),
  address: z.string().trim().max(5000).nullable().optional(),
  guardianName: z.string().trim().max(150).nullable().optional(),
  guardianPhone: z.string().trim().max(30).nullable().optional(),
  guardianDetails: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const applicationEditSchema = z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const preferencesSchema = z.object({ programPreferences: z.array(idSchema).min(1).max(20) }).strict();
const transitionSchema = z.object({
  reasonCode: z.string().trim().max(80).optional(),
  note: z.string().trim().max(4000).optional(),
  allowedFields: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  checklistItemIds: z.array(idSchema).max(50).optional(),
  deadlineAt: z.string().datetime().optional(),
}).strict();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionApplicationError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) });
    return;
  }
  const applicantError = applicantApplicationErrorResponse(error);
  if (applicantError) {
    response.status(applicantError.status).json({ success: false, code: applicantError.code, message: applicantError.message, errors: applicantError.errors });
    return;
  }
  next(error);
}

function parseId(request: Request, response: Response): number | null {
  const parsed = idSchema.safeParse(request.params.id);
  if (!parsed.success) {
    response.status(422).json({ success: false, message: 'Invalid id.', errors: [{ field: 'id', message: 'A positive integer is required.' }] });
    return null;
  }
  return parsed.data;
}

async function mutate(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>, status = 200): Promise<void> {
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

router.get('/admin/admissions/applicants', requirePermission('admission.applicant.view'), async (request, response, next) => {
  try {
    const query = listSchema.pick({ page: true, pageSize: true, search: true }).parse(request.query);
    const result = await listApplicants(query);
    response.json({ success: true, message: 'Applicants retrieved.', data: result.data.map((row) => maskApplicant(row, false)), meta: result.meta });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/applicants/:id', requirePermission('admission.applicant.view'), async (request, response, next) => {
  try {
    const id = parseId(request, response);
    if (id == null) return;
    const data = await getApplicant(id);
    response.json({ success: true, message: 'Applicant retrieved.', data: { ...data, applicant: maskApplicant(data.applicant, false) } });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/applicants/:id/sensitive', requirePermission('admission.applicant.view_sensitive'), async (request, response, next) => {
  try {
    const id = parseId(request, response);
    if (id == null) return;
    const data = await getApplicant(id);
    await mutate(response, next, async (transaction) => {
      const { audit } = await import('../../../../services/admission/auditLog.js');
      await audit(actorId(request), 'ADMISSION_APPLICANT_SENSITIVE_VIEW', 'AdmissionApplicant', id, {}, transaction);
      return { ...data, applicant: maskApplicant(data.applicant, true) };
    });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/admin/admissions/applicants/:id', requirePermission('admission.applicant.update'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = applicantUpdateSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => updateApplicant(id, parsed.data, actorId(request), transaction));
});

router.get('/admin/admissions/applicants/:id/duplicate-candidates', requirePermission('admission.applicant.view'), async (request, response, next) => {
  try {
    const id = parseId(request, response);
    if (id == null) return;
    response.json({ success: true, message: 'Duplicate candidates retrieved.', data: await duplicateCandidates(id) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/applicants/:id/merge', requirePermission('admission.applicant.update'), async (request, response, next) => {
  const keptId = parseId(request, response);
  if (keptId == null) return;
  const parsed = z.object({ mergedApplicantId: idSchema, note: z.string().trim().max(4000).nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => mergeApplicants(keptId, parsed.data.mergedApplicantId, parsed.data.note ?? null, actorId(request), transaction));
});

router.get('/admin/admissions/applications', requirePermission('admission.application.view'), async (request, response, next) => {
  try {
    const query = listSchema.parse(request.query);
    const result = await listApplications(query);
    response.json({ success: true, message: 'Applications retrieved.', data: result.data, meta: result.meta });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/applications/export', requirePermission('admission.application.export'), async (request, response, next) => {
  try {
    const query = listSchema.parse(request.query);
    const hasSensitive = false;
    const csv = await exportApplications(query, hasSensitive, 5000);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="admission-applications.csv"');
    response.send(csv);
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/applications/:id', requirePermission('admission.application.view'), async (request, response, next) => {
  try {
    const id = parseId(request, response);
    if (id == null) return;
    response.json({ success: true, message: 'Application retrieved.', data: await getApplicationDetail(id) });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/admin/admissions/applications/:id', requirePermission('admission.application.update'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = applicationEditSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => updateApplicationAdmin(id, parsed.data, actorId(request), transaction));
});

router.put('/admin/admissions/applications/:id/preferences', requirePermission('admission.application.update'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = preferencesSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => replacePreferences(id, parsed.data.programPreferences, actorId(request), transaction));
});

router.get('/admin/admissions/applications/:id/timeline', requirePermission('admission.application.view'), async (request, response, next) => {
  try {
    const id = parseId(request, response);
    if (id == null) return;
    response.json({ success: true, message: 'Application timeline retrieved.', data: await applicationTimeline(id) });
  } catch (error) { sendError(response, next, error); }
});

const transitionRoute = (action: 'SUBMIT' | 'UNDER_SCRUTINY' | 'CORRECTION_REQUIRED' | 'RESUBMITTED' | 'VERIFIED' | 'REJECTED' | 'WITHDRAWN' | 'REOPEN', permission: string) => {
  router.post(`/admin/admissions/applications/:id/${action === 'UNDER_SCRUTINY' ? 'under-scrutiny' : action === 'CORRECTION_REQUIRED' ? 'correction-required' : action === 'RESUBMITTED' ? 'resubmit' : action.toLowerCase()}`, requirePermission(permission), async (request, response, next) => {
    const id = parseId(request, response);
    if (id == null) return;
    const parsed = transitionSchema.safeParse(request.body ?? {});
    if (!parsed.success) { sendError(response, next, parsed.error); return; }
    await mutate(response, next, async (transaction) => {
      const transitioned = await transitionApplication({ id, target: action, reasonCode: parsed.data.reasonCode, note: parsed.data.note, actorId: actorId(request), transaction });
      if (action !== 'CORRECTION_REQUIRED') return transitioned;
      if (!parsed.data.deadlineAt || (!parsed.data.allowedFields?.length && !parsed.data.checklistItemIds?.length)) {
        throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'A correction scope and deadline are required.', [
          { field: 'allowedFields', message: 'Specify at least one editable field or document.' },
          { field: 'deadlineAt', message: 'Specify the correction deadline.' },
        ]);
      }
      return createCorrectionRequest({
        applicationId: id,
        actorId: actorId(request),
        reason: parsed.data.note ?? parsed.data.reasonCode ?? 'Correction requested.',
        allowedFields: parsed.data.allowedFields ?? [],
        checklistItemIds: parsed.data.checklistItemIds ?? [],
        deadlineAt: new Date(parsed.data.deadlineAt),
      }, transaction);
    });
  });
};

transitionRoute('SUBMIT', 'admission.application.submit');
transitionRoute('UNDER_SCRUTINY', 'admission.application.review');
transitionRoute('CORRECTION_REQUIRED', 'admission.application.review');
transitionRoute('RESUBMITTED', 'admission.application.resubmit');
transitionRoute('VERIFIED', 'admission.application.verify');
transitionRoute('REJECTED', 'admission.application.reject');
transitionRoute('WITHDRAWN', 'admission.application.withdraw');
transitionRoute('REOPEN', 'admission.application.reopen');

router.post('/admin/admissions/applications/bulk/verify', requirePermission('admission.application.verify'), async (request, response, next) => {
  const parsed = z.object({ applicationIds: z.array(idSchema).min(1).max(500) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Bulk verification completed.', data: await bulkTransition(parsed.data.applicationIds, 'VERIFIED', undefined, undefined, actorId(request)) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/applications/bulk/reject', requirePermission('admission.application.reject'), async (request, response, next) => {
  const parsed = z.object({ applicationIds: z.array(idSchema).min(1).max(500), reasonCode: z.string().trim().min(1).max(80), note: z.string().trim().max(4000).optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Bulk rejection completed.', data: await bulkTransition(parsed.data.applicationIds, 'REJECTED', parsed.data.reasonCode, parsed.data.note, actorId(request)) }); }
  catch (error) { sendError(response, next, error); }
});

export default router;
