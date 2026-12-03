import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { z } from 'zod';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HrRequisition, HrVacancy, HrVacancyAttachment, HrVacancyPublicationHistory } from '../models/recruitment.js';
import { actorId, created, ok, pageParams, paramId, parseBody, paged } from '../../access/services/hrHttp.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';

const publicRoot = resolve(process.cwd(), 'storage', 'public', 'recruitment');
const listSchema = z.object({ status: z.enum(['DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'UNPUBLISHED', 'EXPIRED', 'ALL']).default('ALL') }).passthrough();
const contentSchema = z.object({
  publicTitle: z.string().trim().min(3).max(255), description: z.string().trim().min(10).max(10000),
  responsibilities: z.string().max(10000).default(''), qualifications: z.string().max(10000).default(''),
  experience: z.string().max(5000).default(''), skills: z.string().max(5000).default(''), salaryInformation: z.string().max(1000).nullable().optional(),
  applicationInstructions: z.string().trim().min(10).max(5000), requiredDocuments: z.string().max(5000).default(''),
  openingDate: z.string().date(), closingDate: z.string().date(), gradeLabel: z.string().max(80).nullable().optional(),
}).strict();
const actionSchema = z.object({ remarks: z.string().trim().max(1000).optional() }).strict();

type VacancyRow = InstanceType<typeof HrVacancy>;
async function decorate(vacancy: VacancyRow): Promise<Record<string, unknown>> {
  const row = vacancy.toJSON() as Record<string, unknown>;
  const attachments = await HrVacancyAttachment.findAll({ where: { vacancyId: Number(vacancy.get('id')) }, order: [['createdAt', 'ASC']] });
  return { ...row, attachments: attachments.map((item) => ({ ...item.toJSON(), url: `/api/public/hr/recruitment/vacancies/${row.slug}/attachments/${item.get('id')}` })) };
}
async function transition(vacancy: VacancyRow, status: string, remarks?: string, actor?: number | null): Promise<void> {
  const fromStatus = String(vacancy.get('status'));
  await sequelize.transaction(async (transaction) => {
    await vacancy.update({ status, publishedAt: status === 'PUBLISHED' ? new Date() : vacancy.get('publishedAt'), unpublishedAt: ['UNPUBLISHED', 'EXPIRED'].includes(status) ? new Date() : vacancy.get('unpublishedAt'), updatedBy: actor ?? null }, { transaction });
    await HrVacancyPublicationHistory.create({ vacancyId: Number(vacancy.get('id')), fromStatus, toStatus: status, actorId: actor ?? null, remarks: remarks ?? null, metadata: null }, { transaction });
    await audit(actor ?? null, `HR_VACANCY_${status}`, 'HrVacancy', Number(vacancy.get('id')), { fromStatus, toStatus: status }, transaction);
  });
}

export async function listVacancyWorkspaceHandler(request: Request, response: Response): Promise<void> {
  const query = parseBody(listSchema, request.query); const page = pageParams(request.query as Record<string, unknown>);
  const where = query.status === 'ALL' ? {} : { status: query.status };
  const { rows, count } = await HrVacancy.findAndCountAll({ where, order: [['updatedAt', 'DESC']], limit: page.limit, offset: page.offset });
  paged(response, 'Vacancies retrieved', await Promise.all(rows.map(decorate)), count, page);
}
export async function listApprovedRequisitionsAwaitingVacancyHandler(_request: Request, response: Response): Promise<void> {
  const rows = await sequelize.query<Record<string, unknown>>(`SELECT r.id, r.requisition_number AS requisitionNumber, r.requested_positions AS requestedPositions, des.title AS designation, d.name AS department, au.name AS faculty, r.application_closing_date AS closingDate FROM hr_requisitions r JOIN hr_designations des ON des.id=r.designation_id LEFT JOIN departments d ON d.id=r.department_id LEFT JOIN academic_units au ON au.id=r.academic_unit_id LEFT JOIN hr_vacancies v ON v.requisition_id=r.id WHERE r.status='APPROVED' AND v.id IS NULL ORDER BY r.approved_at DESC`, { type: QueryTypes.SELECT });
  ok(response, 'Approved requisitions awaiting publication retrieved', rows);
}
export async function createVacancyDraftHandler(request: Request, response: Response): Promise<void> {
  const requisitionId = paramId(request, 'requisitionId'); const body = parseBody(contentSchema, request.body); const actor = actorId(request);
  const createdVacancy = await sequelize.transaction(async (transaction) => {
    const req = await HrRequisition.findByPk(requisitionId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!req || !['APPROVED', 'OPEN'].includes(String(req.status))) {
      throw new HrError('Only approved or open requisitions can become vacancy drafts', 409);
    }
    const existing = await HrVacancy.findOne({ where: { requisitionId }, transaction }); if (existing) throw new HrError('A vacancy already exists for this requisition', 409);
    const [labels] = await sequelize.query<Record<string, unknown>>(`SELECT d.name AS departmentLabel, au.name AS facultyLabel, g.name AS gradeLabel FROM hr_requisitions r LEFT JOIN departments d ON d.id=r.department_id LEFT JOIN academic_units au ON au.id=r.academic_unit_id LEFT JOIN hr_grades g ON g.id=r.grade_id WHERE r.id=:id`, { replacements: { id: requisitionId }, type: QueryTypes.SELECT, transaction });
    const vacancy = await HrVacancy.create({ ...body, requisitionId, slug: `${req.requisitionNumber}-${Date.now()}`.toLowerCase(), departmentLabel: labels?.departmentLabel == null ? null : String(labels.departmentLabel), facultyLabel: labels?.facultyLabel == null ? null : String(labels.facultyLabel), gradeLabel: labels?.gradeLabel == null ? null : String(labels.gradeLabel), employmentType: req.employmentType, status: 'DRAFT', createdBy: actor, updatedBy: actor }, { transaction });
    await HrVacancyPublicationHistory.create({ vacancyId: Number(vacancy.id), fromStatus: null, toStatus: 'DRAFT', actorId: actor, remarks: 'Draft created from approved requisition', metadata: null }, { transaction });
    await audit(actor, 'HR_VACANCY_DRAFT_CREATED', 'HrVacancy', Number(vacancy.id), { requisitionId }, transaction); return vacancy;
  });
  created(response, 'Vacancy draft created', await decorate(createdVacancy));
}
export async function updateVacancyDraftHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request); const body = parseBody(contentSchema, request.body); const vacancy = await HrVacancy.findByPk(id); if (!vacancy) throw new HrError('Vacancy not found', 404);
  if (!['DRAFT', 'UNPUBLISHED'].includes(String(vacancy.status))) throw new HrError('Only draft or unpublished vacancies can be edited', 409);
  await vacancy.update({ ...body, updatedBy: actorId(request) }); await audit(actorId(request), 'HR_VACANCY_CONTENT_UPDATED', 'HrVacancy', id, {}); ok(response, 'Vacancy updated', await decorate(vacancy));
}
export async function vacancyActionHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request); const action = String(request.params.action); const body = parseBody(actionSchema, request.body); const vacancy = await HrVacancy.findByPk(id); if (!vacancy) throw new HrError('Vacancy not found', 404);
  const current = String(vacancy.status); const next = action === 'submit' ? 'PENDING_REVIEW' : action === 'publish' ? 'PUBLISHED' : action === 'unpublish' ? 'UNPUBLISHED' : action === 'expire' ? 'EXPIRED' : null;
  if (!next || (next === 'PENDING_REVIEW' && current !== 'DRAFT') || (next === 'PUBLISHED' && !['DRAFT', 'PENDING_REVIEW', 'UNPUBLISHED'].includes(current)) || (next === 'UNPUBLISHED' && current !== 'PUBLISHED')) throw new HrError('Invalid vacancy status transition', 409);
  if (next === 'PUBLISHED' && String(vacancy.openingDate) > String(vacancy.closingDate)) throw new HrError('Opening date must be on or before closing date', 400);
  await transition(vacancy, next, body.remarks, actorId(request)); ok(response, `Vacancy ${next.toLowerCase()}`, await decorate(vacancy));
}
export async function getVacancyHistoryHandler(request: Request, response: Response): Promise<void> { const id = paramId(request); ok(response, 'Publication history retrieved', await HrVacancyPublicationHistory.findAll({ where: { vacancyId: id }, order: [['createdAt', 'DESC']] })); }
export async function getPublicVacancyAttachmentHandler(request: Request, response: Response): Promise<void> {
  const vacancy = await HrVacancy.findOne({ where: { slug: request.params.slug, status: 'PUBLISHED' } }); if (!vacancy) throw new HrError('Attachment not found', 404);
  const attachment = await HrVacancyAttachment.findOne({ where: { id: paramId(request, 'attachmentId'), vacancyId: vacancy.id } }); if (!attachment) throw new HrError('Attachment not found', 404);
  response.sendFile(resolve(publicRoot, String(attachment.storagePath)), { dotfiles: 'deny' });
}

export async function uploadVacancyAttachmentHandler(request: Request, response: Response): Promise<void> {
  const vacancy = await HrVacancy.findByPk(paramId(request)); if (!vacancy) throw new HrError('Vacancy not found', 404); if (!['DRAFT', 'UNPUBLISHED'].includes(String(vacancy.status))) throw new HrError('Attachments can only be changed on drafts', 409);
  const file = request.file; if (!file || !['application/pdf', 'image/png', 'image/jpeg'].includes(file.mimetype)) throw new HrError('Only PDF, PNG, and JPEG files are accepted', 400); if (file.size > 10 * 1024 * 1024) throw new HrError('Attachment exceeds the 10MB limit', 400);
  const type = request.body.attachmentType === 'BANNER' ? 'BANNER' : 'PUBLIC_DOCUMENT';
  const validSignature = file.mimetype === 'application/pdf' ? file.buffer.subarray(0, 5).toString('ascii') === '%PDF-' : file.mimetype === 'image/png' ? file.buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' : file.buffer.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (!validSignature) throw new HrError('The uploaded file does not match its declared type', 400);
  const storagePath = `${vacancy.id}/${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`; await mkdir(resolve(publicRoot, String(vacancy.id)), { recursive: true }); await writeFile(resolve(publicRoot, storagePath), file.buffer, { flag: 'wx' });
  const attachment = await HrVacancyAttachment.create({ vacancyId: vacancy.id, attachmentType: type, originalName: file.originalname.slice(0, 255), storagePath, mimeType: file.mimetype, sizeBytes: file.size }); await audit(actorId(request), 'HR_VACANCY_ATTACHMENT_ADDED', 'HrVacancy', Number(vacancy.id), { attachmentType: type }); created(response, 'Attachment uploaded', attachment);
}

export async function deleteVacancyAttachmentHandler(request: Request, response: Response): Promise<void> {
  const vacancy = await HrVacancy.findByPk(paramId(request)); if (!vacancy) throw new HrError('Vacancy not found', 404);
  if (!['DRAFT', 'UNPUBLISHED'].includes(String(vacancy.status))) throw new HrError('Attachments can only be removed from drafts', 409);
  const attachment = await HrVacancyAttachment.findOne({ where: { id: paramId(request, 'attachmentId'), vacancyId: vacancy.id } }); if (!attachment) throw new HrError('Attachment not found', 404);
  await attachment.destroy(); await unlink(resolve(publicRoot, String(attachment.storagePath)).replace(/[\\/]$/, '')).catch(() => undefined);
  await audit(actorId(request), 'HR_VACANCY_ATTACHMENT_REMOVED', 'HrVacancy', Number(vacancy.id), { attachmentId: Number(attachment.id) }); ok(response, 'Attachment removed', null);
}
