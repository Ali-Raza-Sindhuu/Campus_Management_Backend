import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../../../../config/env.js';
import { requireApplicantAuth } from '../../../../middlewares/auth.js';
import {
  applicantApplicationErrorResponse,
  applicantFormDefinition,
  createApplicantDraft,
  getApplicantApplication,
  listApplicantApplications,
  listOpenApplicantCycles,
  mutateApplicantEducation,
  saveApplicantDraftSection,
  saveApplicantPreferences,
  submitApplicantApplication,
  uploadApplicantDocument,
  withdrawApplicantApplication,
} from '../services/applicantApplicationService.js';

const router = Router();
const idSchema = z.coerce.number().int().positive();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize, files: 1 },
  fileFilter: (_request, file, callback) => callback(null, ['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)),
});

const educationFields = {
  qualificationLevel: z.string().trim().min(1).max(40).optional(),
  institutionName: z.string().trim().min(1).max(180).optional(),
  board: z.string().trim().max(120).nullable().optional(),
  rollNumber: z.string().trim().max(80).nullable().optional(),
  passingYear: z.coerce.number().int().min(1900).max(2200).nullable().optional(),
  obtainedMarks: z.coerce.number().int().nonnegative().nullable().optional(),
  totalMarks: z.coerce.number().int().positive().nullable().optional(),
  percentage: z.coerce.number().min(0).max(100).nullable().optional(),
  grade: z.string().trim().max(30).nullable().optional(),
  cgpa: z.coerce.number().min(0).max(99.99).nullable().optional(),
  subjects: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  subjectGroup: z.string().trim().max(100).nullable().optional(),
  resultStatus: z.enum(['DECLARED', 'AWAITED']).optional(),
  expectedResultDate: z.string().date().nullable().optional(),
};
const personalDataSchema = z.object({
  fullName: z.string().trim().min(2).max(150).optional(),
  firstName: z.string().trim().min(1).max(80).optional(),
  middleName: z.string().trim().max(80).nullable().optional(),
  dateOfBirth: z.string().date().nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  nationality: z.string().trim().max(80).nullable().optional(),
  address: z.string().trim().max(5000).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  province: z.string().trim().max(100).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  postalCode: z.string().trim().max(20).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const guardianDataSchema = z.object({
  guardianName: z.string().trim().min(1).max(150).optional(),
  relationship: z.string().trim().max(60).nullable().optional(),
  phone: z.string().trim().min(5).max(30).optional(),
  occupation: z.string().trim().max(100).nullable().optional(),
  address: z.string().trim().max(5000).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

function accountId(request: Request): number | null {
  return request.admissionAccount?.id ?? null;
}

function actorId(request: Request): number | null {
  return request.admissionAccount?.userId ?? null;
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
  const mapped = applicantApplicationErrorResponse(error);
  if (mapped) {
    response.status(mapped.status).json({ success: false, code: mapped.code, message: mapped.message, errors: mapped.errors });
    return;
  }
  next(error);
}

function requireAccount(request: Request, response: Response): number | null {
  const id = accountId(request);
  if (id == null) {
    response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Applicant authentication is required.', errors: [] });
    return null;
  }
  return id;
}

router.get('/applicant/cycles', async (_request, response, next) => {
  try {
    response.json({ success: true, message: 'Open application cycles retrieved.', data: await listOpenApplicantCycles() });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/cycles/:cycleId/form-definition', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  const cycleId = idSchema.safeParse(request.params.cycleId);
  if (account == null) return;
  if (!cycleId.success) { sendError(response, next, cycleId.error); return; }
  try {
    response.json({ success: true, message: 'Application form definition retrieved.', data: await applicantFormDefinition(account, cycleId.data) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications', requireApplicantAuth, async (request, response, next) => {
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    response.json({ success: true, message: 'Applications retrieved.', data: await listApplicantApplications(account) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({
    cycleId: idSchema,
    programOfferingId: idSchema,
    referralCode: z.string().trim().max(40).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  const account = requireAccount(request, response);
  if (account == null) return;
  try {
    const result = await createApplicantDraft({ accountId: account, ...parsed.data });
    response.status(result.created ? 201 : 200).json({ success: true, message: result.created ? 'Application draft created.' : 'Existing application draft returned.', data: result });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/applications/:applicationId', requireApplicantAuth, async (request, response, next) => {
  const parsed = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    response.json({ success: true, message: 'Application retrieved.', data: await getApplicantApplication(parsed.data, account) });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/applicant/applications/:applicationId/sections/:section', requireApplicantAuth, async (request, response, next) => {
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const section = z.enum(['personal', 'guardian', 'declaration']).safeParse(request.params.section);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!section.success) { sendError(response, next, section.error); return; }
  const sectionDataSchema = section.data === 'personal'
    ? personalDataSchema
    : section.data === 'guardian'
      ? guardianDataSchema
      : z.object({ accepted: z.literal(true) }).strict();
  const parsed = z.object({ version: idSchema, data: sectionDataSchema }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  try {
    const data = await saveApplicantDraftSection({
      applicationId: applicationId.data,
      accountId: account,
      expectedVersion: parsed.data.version,
      section: section.data,
      data: parsed.data.data,
      actorId: actorId(request),
    });
    response.json({ success: true, message: 'Application section saved.', data });
  } catch (error) { sendError(response, next, error); }
});

router.put('/applicant/applications/:applicationId/preferences', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({ version: idSchema, programOfferingIds: z.array(idSchema).min(1).max(50) }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  try {
    response.json({
      success: true,
      message: 'Program preferences saved.',
      data: await saveApplicantPreferences({
        applicationId: applicationId.data,
        accountId: account,
        expectedVersion: parsed.data.version,
        actorId: actorId(request),
        programOfferingIds: parsed.data.programOfferingIds,
      }),
    });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/education-records', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({
    version: idSchema,
    data: z.object(educationFields).strict().refine((value) => Boolean(value.qualificationLevel && value.institutionName), 'Qualification and institution are required.'),
  }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  try {
    const result = await mutateApplicantEducation({
      applicationId: applicationId.data,
      accountId: account,
      expectedVersion: parsed.data.version,
      actorId: actorId(request),
      action: 'create',
      data: parsed.data.data,
    });
    response.status(201).json({ success: true, message: 'Education record added.', data: result });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/applicant/applications/:applicationId/education-records/:recordId', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({
    version: idSchema,
    data: z.object(educationFields).strict().refine((value) => Object.keys(value).length > 0),
  }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const recordId = idSchema.safeParse(request.params.recordId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!recordId.success) { sendError(response, next, recordId.error); return; }
  try {
    const result = await mutateApplicantEducation({
      applicationId: applicationId.data,
      accountId: account,
      expectedVersion: parsed.data.version,
      actorId: actorId(request),
      action: 'update',
      recordId: recordId.data,
      data: parsed.data.data,
    });
    response.json({ success: true, message: 'Education record updated.', data: result });
  } catch (error) { sendError(response, next, error); }
});

router.delete('/applicant/applications/:applicationId/education-records/:recordId', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({ version: idSchema }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const recordId = idSchema.safeParse(request.params.recordId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!recordId.success) { sendError(response, next, recordId.error); return; }
  try {
    const result = await mutateApplicantEducation({
      applicationId: applicationId.data,
      accountId: account,
      expectedVersion: parsed.data.version,
      actorId: actorId(request),
      action: 'delete',
      recordId: recordId.data,
    });
    response.json({ success: true, message: 'Education record removed.', data: result });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/documents', requireApplicantAuth, upload.single('file'), async (request, response, next) => {
  const parsed = z.object({ version: idSchema, checklistItemId: idSchema }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!request.file) {
    response.status(422).json({ success: false, code: 'VALIDATION_FAILED', message: 'A valid document file is required.', errors: [{ field: 'file', message: 'Upload a PDF, JPEG or PNG document.' }] });
    return;
  }
  try {
    const data = await uploadApplicantDocument({
      applicationId: applicationId.data,
      accountId: account,
      expectedVersion: parsed.data.version,
      checklistItemId: parsed.data.checklistItemId,
      file: request.file,
      actorId: actorId(request),
    });
    response.status(201).json({ success: true, message: 'Document uploaded for scanning and review.', data });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/submit', requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({ version: idSchema }).strict().safeParse(request.body);
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  try {
    response.json({
      success: true,
      message: 'Application submitted.',
      data: await submitApplicantApplication({
        applicationId: applicationId.data,
        accountId: account,
        expectedVersion: parsed.data.version,
        actorId: actorId(request),
      }),
    });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:applicationId/withdraw', requireApplicantAuth, async (request, response, next) => {
  const applicationId = idSchema.safeParse(request.params.applicationId);
  const account = requireAccount(request, response);
  if (account == null) return;
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  try {
    response.json({
      success: true,
      message: 'Application withdrawn.',
      data: await withdrawApplicantApplication({ applicationId: applicationId.data, accountId: account, actorId: actorId(request) }),
    });
  } catch (error) { sendError(response, next, error); }
});

export default router;
