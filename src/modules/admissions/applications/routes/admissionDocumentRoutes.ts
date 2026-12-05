import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { resolve, relative, isAbsolute } from 'node:path';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { config } from '../../../../config/env.js';
import { requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { AdmissionApplication, ApplicationDocument } from '../../../../models/index.js';
import {
  AdmissionDocumentError,
  assignDocuments,
  bulkAccept,
  createSignedDownload,
  documentVersions,
  reuploadDocument,
  reviewDocumentAction,
  scrutinyQueue,
  verifySignedDownload,
} from '../services/admissionDocumentScrutinyService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize },
  fileFilter: (_request, file, callback) => callback(null, ['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)),
});
const idSchema = z.coerce.number().int().positive();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionDocumentError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) });
    return;
  }
  next(error);
}

function parseId(request: Request, response: Response, key = 'id'): number | null {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) {
    response.status(422).json({ success: false, message: `Invalid ${key}.`, errors: [{ field: key, message: 'A positive integer is required.' }] });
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

router.get('/admin/admissions/documents/scrutiny', requirePermission('admission.document.view'), async (request, response, next) => {
  const parsed = z.object({
    cycleId: idSchema.optional(),
    programId: idSchema.optional(),
    reviewerId: idSchema.optional(),
    ageInDays: z.coerce.number().int().min(0).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Scrutiny queue retrieved.', data: await scrutinyQueue(parsed.data) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/applications/:id/documents/reupload', requirePermission('admission.document.review'), upload.single('file'), async (request, response, next) => {
  const applicationId = parseId(request, response);
  if (applicationId == null) return;
  if (!request.file) {
    response.status(422).json({ success: false, message: 'A file is required.', errors: [{ field: 'file', message: 'Upload a PDF, JPEG or PNG file.' }] });
    return;
  }
  const parsed = z.object({
    documentType: z.string().trim().min(1).max(80),
    checklistItemId: idSchema.optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => reuploadDocument({
    applicationId,
    documentType: parsed.data.documentType,
    checklistItemId: parsed.data.checklistItemId,
    file: request.file!,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.post('/applicant/applications/:id/documents/supplemental', requireApplicantAuth, upload.single('file'), async (request, response, next) => {
  const applicationId = parseId(request, response);
  const accountId = request.admissionAccount?.id;
  if (applicationId == null) return;
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  if (!request.file) {
    response.status(422).json({ success: false, message: 'A file is required.', errors: [{ field: 'file', message: 'Upload a PDF, JPEG or PNG file.' }] });
    return;
  }
  const parsed = z.object({
    documentType: z.enum(['ADDITIONAL', 'TRANSCRIPT', 'MATRIC_TRANSCRIPT', 'INTERMEDIATE_TRANSCRIPT', 'PREVIOUS_DEGREE']),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: accountId } });
    if (!application || ['WITHDRAWN', 'REJECTED', 'INELIGIBLE', 'ENROLLED'].includes(application.applicationStatus)) {
      throw new AdmissionDocumentError(404, 'Application not found.');
    }
    await mutate(response, next, async (transaction) => {
      const document = await reuploadDocument({
        applicationId,
        documentType: parsed.data.documentType,
        file: request.file!,
        actorId: request.admissionAccount?.userId ?? actorId(request),
        transaction,
        allowMultipleActive: true,
      });
      return {
        id: document.id,
        documentType: document.documentType,
        version: document.version,
        isActive: document.isActive,
        originalFilename: document.originalFilename,
        mimeType: document.mimeType,
        fileSize: document.fileSize,
        verificationStatus: document.verificationStatus,
        uploadedAt: document.uploadedAt,
      };
    }, 201);
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/documents/:documentId/versions', requirePermission('admission.document.view'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  try { response.json({ success: true, message: 'Document version history retrieved.', data: await documentVersions(id) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/documents/assign', requirePermission('admission.scrutiny.assign'), async (request, response, next) => {
  const parsed = z.object({
    documentIds: z.array(idSchema).min(1).max(500),
    reviewerId: idSchema.optional(),
    roundRobin: z.boolean().optional().default(false),
  }).strict().refine((value) => value.reviewerId != null || value.roundRobin, 'A reviewer or round robin assignment is required.')
    .safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => assignDocuments({
    documentIds: parsed.data.documentIds,
    reviewerId: parsed.data.reviewerId,
    roundRobin: parsed.data.roundRobin,
    actorId: actorId(request),
    transaction,
  }));
});

router.post('/admin/admissions/documents/:documentId/accept', requirePermission('admission.document.review'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  const parsed = z.object({ note: z.string().trim().max(4000).optional() }).strict().safeParse(request.body ?? {});
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => reviewDocumentAction({ documentId: id, action: 'accept', note: parsed.data.note, actorId: actorId(request), transaction }));
});

router.post('/admin/admissions/documents/:documentId/reject', requirePermission('admission.document.review'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  const parsed = z.object({ reasonCode: z.string().trim().min(1).max(80), note: z.string().trim().max(4000).optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => reviewDocumentAction({ documentId: id, action: 'reject', reasonCode: parsed.data.reasonCode, note: parsed.data.note, actorId: actorId(request), transaction }));
});

router.post('/admin/admissions/documents/:documentId/request-resubmission', requirePermission('admission.document.review'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  const parsed = z.object({ reasonCode: z.string().trim().min(1).max(80), note: z.string().trim().max(4000).optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => reviewDocumentAction({ documentId: id, action: 'request_resubmission', reasonCode: parsed.data.reasonCode, note: parsed.data.note, actorId: actorId(request), transaction }));
});

router.post('/admin/admissions/documents/bulk-accept', requirePermission('admission.document.review'), async (request, response, next) => {
  const parsed = z.object({ documentIds: z.array(idSchema).min(1).max(500) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => bulkAccept(parsed.data.documentIds, actorId(request), transaction));
});

router.post('/admin/admissions/documents/:documentId/signed-download', requirePermission('admission.document.view'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  try {
    const document = await ApplicationDocument.findByPk(id);
    if (!document) throw new AdmissionDocumentError(404, 'Document not found');
    response.json({ success: true, message: 'Signed download URL created.', data: createSignedDownload(id, 15) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/documents/:documentId/download', requirePermission('admission.document.view'), async (request, response, next) => {
  const id = parseId(request, response, 'documentId');
  if (id == null) return;
  const expiresAt = Number(request.query.expiresAt);
  const signature = typeof request.query.signature === 'string' ? request.query.signature : '';
  if (!verifySignedDownload(id, expiresAt, signature)) {
    response.status(410).json({ success: false, message: 'Signed download URL is invalid or expired.', errors: [] });
    return;
  }
  try {
    const document = await ApplicationDocument.findByPk(id);
    if (!document) throw new AdmissionDocumentError(404, 'Document not found');
    const baseDirectory = resolve(config.uploads.directory);
    const filePath = resolve(baseDirectory, document.filePath);
    const pathFromBase = relative(baseDirectory, filePath);
    if (isAbsolute(pathFromBase) || pathFromBase.startsWith('..')) throw new AdmissionDocumentError(422, 'Invalid document path.');
    response.type(document.mimeType);
    response.setHeader('Content-Disposition', `inline; filename="${document.originalFilename.replace(/["\\]/g, '_')}"`);
    response.sendFile(filePath);
  } catch (error) { sendError(response, next, error); }
});

export default router;
