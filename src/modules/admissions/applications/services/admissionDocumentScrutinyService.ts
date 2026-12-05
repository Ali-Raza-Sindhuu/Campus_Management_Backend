import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { Op, type Transaction } from 'sequelize';
import { config } from '../../../../config/env.js';
import { AdmissionApplication, AdmissionStatusHistory, ApplicationDocument, Role, User } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import {
  AdmissionApplicationDocumentVersion,
  AdmissionDocumentChecklistItem,
  AdmissionDocumentType,
} from '../models/admissionDocuments.js';

export class AdmissionDocumentError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export function validateAdmissionDocumentUpload(input: {
  file: { buffer: Buffer; mimetype: string; size: number };
  allowedMimeTypes: string[];
  maximumSizeBytes: number;
}): void {
  if (!input.allowedMimeTypes.includes(input.file.mimetype)) {
    throw new AdmissionDocumentError(422, 'Uploaded file type is not allowed.', [
      { field: 'file', mimeType: input.file.mimetype, message: 'Upload an allowed file type.' },
    ]);
  }
  if (input.file.size > input.maximumSizeBytes) {
    throw new AdmissionDocumentError(422, 'Uploaded file exceeds the maximum size.', [
      { field: 'file', maximumSizeBytes: input.maximumSizeBytes, message: `Maximum file size is ${input.maximumSizeBytes} bytes.` },
    ]);
  }
  const pdf = input.file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  const jpeg = input.file.buffer[0] === 0xff && input.file.buffer[1] === 0xd8 && input.file.buffer[2] === 0xff;
  const png = input.file.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const validContent = (input.file.mimetype === 'application/pdf' && pdf)
    || (input.file.mimetype === 'image/jpeg' && jpeg)
    || (input.file.mimetype === 'image/png' && png);
  if (!validContent) {
    throw new AdmissionDocumentError(422, 'File content does not match its declared type.', [
      { field: 'file', message: 'Upload a valid PDF, JPEG or PNG file.' },
    ]);
  }
}

export async function scrutinyQueue(input: {
  cycleId?: number;
  programId?: number;
  reviewerId?: number;
  ageInDays?: number;
  page: number;
  pageSize: number;
}) {
  const where: Record<string, unknown> = { isActive: true, verificationStatus: 'PENDING' };
  if (input.reviewerId) where.reviewerId = input.reviewerId;
  if (input.ageInDays) where.uploadedAt = { [Op.lte]: new Date(Date.now() - input.ageInDays * 86400000) };
  const documents = await ApplicationDocument.findAndCountAll({
    where,
    include: [{ model: AdmissionApplication, as: 'application', where: input.cycleId || input.programId ? {
      ...(input.cycleId ? { admissionSessionId: input.cycleId } : {}),
      ...(input.programId ? { programAdmissionSessionId: input.programId } : {}),
    } : undefined }],
    order: [['uploadedAt', 'ASC'], ['id', 'ASC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  const reviewers = await User.findAll({ attributes: ['id'], include: [{ model: Role, as: 'role', attributes: ['name'], where: { name: { [Op.in]: ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER'] } } }] });
  const workloads = await Promise.all(reviewers.map(async (reviewer) => ({
    reviewerId: reviewer.id,
    pendingCount: await ApplicationDocument.count({ where: { reviewerId: reviewer.id, isActive: true, verificationStatus: 'PENDING' } }),
  })));
  return { data: documents.rows, meta: { total: documents.count, page: input.page, pageSize: input.pageSize, workloads } };
}

export async function reuploadDocument(input: {
  applicationId: number;
  documentType: string;
  checklistItemId?: number;
  file: { buffer: Buffer; originalname: string; mimetype: string; size: number };
  actorId: number | null;
  transaction: Transaction;
  allowMultipleActive?: boolean;
}) {
  const application = await AdmissionApplication.findByPk(input.applicationId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionDocumentError(404, 'Application not found');

  let checklist: AdmissionDocumentChecklistItem | null = null;
  let documentType: AdmissionDocumentType | null = null;
  if (input.checklistItemId) {
    checklist = await AdmissionDocumentChecklistItem.findByPk(input.checklistItemId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
    if (!checklist) throw new AdmissionDocumentError(404, 'Checklist item not found');
    documentType = await AdmissionDocumentType.findByPk(checklist.documentTypeId, { transaction: input.transaction });
  } else {
    documentType = await AdmissionDocumentType.findOne({ where: { code: input.documentType, isActive: true }, transaction: input.transaction });
  }
  if (!documentType) throw new AdmissionDocumentError(422, 'Invalid document type.', [{ field: 'documentType', message: 'Select an active document type.' }]);
  if (input.documentType !== documentType.code) throw new AdmissionDocumentError(422, 'Document type does not match checklist item.', [{ field: 'documentType', message: `Expected ${documentType.code}.` }]);

  const allowedMimeTypes = checklist?.allowedMimeTypes ?? documentType.allowedMimeTypes;
  const maximumSize = checklist?.maximumSizeBytes ?? documentType.maximumSizeBytes;
  validateAdmissionDocumentUpload({ file: input.file, allowedMimeTypes, maximumSizeBytes: maximumSize });

  const active = input.allowMultipleActive ? null : await ApplicationDocument.findOne({
    where: {
      applicationId: input.applicationId,
      ...(checklist ? { checklistItemId: checklist.id } : { documentType: documentType.code }),
      isActive: true,
    },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (active) await active.update({ isActive: false }, { transaction: input.transaction });
  const nextVersion = active ? Number(active.version) + 1 : 1;

  const extension = input.file.mimetype === 'application/pdf' ? 'pdf' : input.file.mimetype === 'image/png' ? 'png' : 'jpg';
  const uploadNonce = input.allowMultipleActive ? `:${randomBytes(16).toString('hex')}` : '';
  const filename = `${createHmac('sha256', 'admission-document').update(`${input.applicationId}:${input.checklistItemId ?? documentType.code}:${nextVersion}:${Date.now()}${uploadNonce}`).digest('hex')}.${extension}`;
  const relativePath = `${input.applicationId}/${filename}`;
  const baseDirectory = resolve(config.uploads.directory);
  const filePath = resolve(baseDirectory, relativePath);
  const relativeFromBase = relative(baseDirectory, filePath);
  if (isAbsolute(relativeFromBase) || relativeFromBase.startsWith('..')) throw new AdmissionDocumentError(422, 'Invalid upload path.');
  await mkdir(resolve(filePath, '..'), { recursive: true });
  await writeFile(filePath, input.file.buffer, { flag: 'wx' });

  try {
    const document = await ApplicationDocument.create({
      applicationId: input.applicationId,
      documentType: documentType.code,
      checklistItemId: checklist?.id ?? null,
      version: nextVersion,
      isActive: true,
      filePath: relativePath,
      originalFilename: input.file.originalname.slice(0, 255),
      mimeType: input.file.mimetype,
      fileSize: input.file.size,
      verificationStatus: 'PENDING',
      verificationRemarks: null,
      uploadedBy: input.actorId,
      uploadedAt: new Date(),
      scanStatus: 'PENDING',
    }, { transaction: input.transaction });
    await AdmissionApplicationDocumentVersion.create({
      documentId: document.id,
      applicationId: input.applicationId,
      checklistItemId: checklist?.id ?? null,
      version: nextVersion,
      filePath: relativePath,
      originalFilename: document.originalFilename,
      mimeType: document.mimeType,
      fileSize: document.fileSize,
      uploadedBy: input.actorId,
      uploadedAt: new Date(),
      status: 'PENDING',
      reasonCode: null,
      scanStatus: 'PENDING',
    }, { transaction: input.transaction });
    await audit(input.actorId, 'ADMISSION_DOCUMENT_UPLOADED', 'ApplicationDocument', document.id, { applicationId: input.applicationId, version: nextVersion }, input.transaction);
    return document;
  } catch (error) {
    try {
      await unlink(filePath);
    } catch (cleanupError) {
      if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
        throw new AggregateError([error, cleanupError], 'The uploaded file could not be removed after a failed document write.');
      }
    }
    throw error;
  }
}

export async function documentVersions(documentId: number) {
  const document = await ApplicationDocument.findByPk(documentId);
  if (!document) throw new AdmissionDocumentError(404, 'Document not found');
  return AdmissionApplicationDocumentVersion.findAll({ where: { documentId }, order: [['version', 'DESC'], ['uploadedAt', 'DESC']] });
}

export async function assignDocuments(input: {
  documentIds: number[];
  reviewerId?: number;
  roundRobin: boolean;
  actorId: number | null;
  transaction: Transaction;
}) {
  let reviewerIds: number[] = [];
  if (input.reviewerId) reviewerIds = [input.reviewerId];
  if (input.roundRobin) {
    const users = await User.findAll({
      attributes: ['id'],
      include: [{ model: Role, as: 'role', attributes: ['id'], where: { name: { [Op.in]: ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER'] } } }],
      transaction: input.transaction,
    });
    reviewerIds = users.map((user) => user.id);
  }
  if (!reviewerIds.length) throw new AdmissionDocumentError(422, 'No eligible reviewer is available.', [{ field: 'reviewerId', message: 'Select a reviewer or enable round robin.' }]);

  const results: Array<Record<string, unknown>> = [];
  for (const documentId of input.documentIds) {
    const document = await ApplicationDocument.findByPk(documentId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
    if (!document) {
      results.push({ id: documentId, success: false, status: 404, message: 'Document not found.' });
      continue;
    }
    let reviewerId = reviewerIds[0];
    if (input.roundRobin) {
      const workloads = await Promise.all(reviewerIds.map(async (id) => ({
        id,
        count: await ApplicationDocument.count({ where: { reviewerId: id, isActive: true, verificationStatus: 'PENDING' }, transaction: input.transaction }),
      })));
      workloads.sort((left, right) => left.count - right.count || left.id - right.id);
      reviewerId = workloads[0].id;
    }
    await document.update({ reviewerId, assignedAt: new Date() }, { transaction: input.transaction });
    await audit(input.actorId, 'ADMISSION_DOCUMENT_ASSIGNED', 'ApplicationDocument', documentId, { reviewerId }, input.transaction);
    results.push({ id: documentId, success: true, reviewerId });
  }
  return { processed: results.filter((item) => item.success).length, failed: results.filter((item) => !item.success).length, results };
}

async function moveApplicationCorrection(applicationId: number, actorId: number | null, note: string, transaction: Transaction) {
  const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionDocumentError(404, 'Application not found');
  if (application.applicationStatus === 'NEEDS_CORRECTION') return;
  const previous = application.applicationStatus;
  await application.update({ applicationStatus: 'NEEDS_CORRECTION', updatedBy: actorId }, { transaction });
  await AdmissionStatusHistory.create({ applicationId, previousStatus: previous, newStatus: 'NEEDS_CORRECTION', changedBy: actorId, remarks: note }, { transaction });
  const event = await AdmissionApplicationEvent.create({ applicationId, eventType: 'DOCUMENT_CORRECTION_REQUESTED', actorId, note, reasonCode: 'DOCUMENT_RESUBMISSION', metadata: {}, occurredAt: new Date() }, { transaction });
  const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
  await notifyApplication(application, `application-document-correction:${event.id}`, 'CORRECTION_REQUESTED', 'Application returned for correction', note, transaction);
}

export async function reviewDocumentAction(input: {
  documentId: number;
  action: 'accept' | 'reject' | 'request_resubmission';
  reasonCode?: string;
  note?: string;
  actorId: number | null;
  transaction: Transaction;
}) {
  const document = await ApplicationDocument.findByPk(input.documentId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!document) throw new AdmissionDocumentError(404, 'Document not found');
  if (!document.isActive) throw new AdmissionDocumentError(409, 'Only an active document version can be reviewed.');
  if (document.verificationStatus !== 'PENDING') throw new AdmissionDocumentError(409, 'Only pending documents can be reviewed.');
  if (input.action !== 'accept' && !input.reasonCode) throw new AdmissionDocumentError(422, 'A reason code is required.', [{ field: 'reasonCode', message: 'Provide a reason code.' }]);

  const previous = document.verificationStatus;
  const next = input.action === 'accept' ? 'VERIFIED' : input.action === 'reject' ? 'REJECTED' : 'CORRECTION_REQUIRED';
  await document.update({
    verificationStatus: next,
    verificationRemarks: input.note ?? null,
    reasonCode: input.reasonCode ?? null,
    verifiedBy: input.actorId,
    verifiedAt: new Date(),
  }, { transaction: input.transaction });
  await audit(input.actorId, `ADMISSION_DOCUMENT_${input.action.toUpperCase()}`, 'ApplicationDocument', document.id, { previousStatus: previous, newStatus: next, reasonCode: input.reasonCode ?? null }, input.transaction);
  const version = await AdmissionApplicationDocumentVersion.findOne({ where: { documentId: document.id, version: document.version }, transaction: input.transaction });
  if (version) await version.update({ status: next, reasonCode: input.reasonCode ?? null, reviewedBy: input.actorId, reviewedAt: new Date() }, { transaction: input.transaction });
  if (next !== 'VERIFIED') await moveApplicationCorrection(document.applicationId, input.actorId, input.note ?? `Document ${input.action === 'reject' ? 'rejected' : 'requires resubmission'}: ${input.reasonCode}`, input.transaction);
  return document;
}

export async function bulkAccept(documentIds: number[], actorId: number | null, transaction: Transaction) {
  const results: Array<Record<string, unknown>> = [];
  for (const documentId of documentIds) {
    try {
      await reviewDocumentAction({ documentId, action: 'accept', actorId, transaction });
      results.push({ id: documentId, success: true });
    } catch (error) {
      results.push({ id: documentId, success: false, status: error instanceof AdmissionDocumentError ? error.status : 500, message: error instanceof Error ? error.message : 'Review failed.', errors: error instanceof AdmissionDocumentError ? error.errors : [] });
    }
  }
  return { processed: results.filter((item) => item.success).length, failed: results.filter((item) => !item.success).length, results };
}

function signedValue(documentId: number, expiresAt: number): string {
  return createHmac('sha256', config.payment.sandboxSecret).update(`${documentId}:${expiresAt}`).digest('hex');
}

export function createSignedDownload(documentId: number, ttlMinutes = 15) {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlMinutes * 60;
  const signature = signedValue(documentId, expiresAt);
  return { expiresAt, signature, url: `/api/v1/admin/admissions/documents/${documentId}/download?expiresAt=${expiresAt}&signature=${signature}` };
}

export function verifySignedDownload(documentId: number, expiresAt: number, signature: string): boolean {
  if (!Number.isInteger(expiresAt) || expiresAt < Math.floor(Date.now() / 1000)) return false;
  const expected = signedValue(documentId, expiresAt);
  const actual = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  return actual.length === expectedBuffer.length && timingSafeEqual(actual, expectedBuffer);
}
