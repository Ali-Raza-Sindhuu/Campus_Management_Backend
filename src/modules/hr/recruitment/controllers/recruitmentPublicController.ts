import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import { QueryTypes, UniqueConstraintError } from 'sequelize';
import { z } from 'zod';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { created, ok, parseBody } from '../../access/services/hrHttp.js';
import {
  HrCandidate,
  HrCandidateDocument,
  HrCandidateNotification,
  HrCandidateStageHistory,
  HrRequisition,
  HrVacancyAttachment,
} from '../models/recruitment.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';
import { todayIso } from '../../people/services/dates.js';

const storageRoot = resolve(process.cwd(), 'storage', 'private', 'recruitment');
const mimeExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
]);

function documentExtension(file: Express.Multer.File): string {
  const extension = mimeExtensions.get(file.mimetype);
  if (!extension) throw new HrError('Only PDF, JPEG, and PNG application documents are accepted', 400);
  const validSignature = file.mimetype === 'application/pdf'
    ? file.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    : file.mimetype === 'image/png'
      ? file.buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : file.buffer.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (!validSignature) throw new HrError('An uploaded file does not match its declared document type', 400);
  return extension;
}

function applicationTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function parseJsonField(value: string | undefined, fieldName: string): unknown {
  if (!value) return {};
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new HrError(`${fieldName} must contain valid JSON`, 400);
  }
}

export function vacancyPayload(row: Record<string, unknown>) {
  const title = String(row.public_title ?? row.designation_title ?? 'University position');
  const requirements = String(row.public_qualifications ?? row.required_qualification ?? '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const experience = String(row.public_experience ?? row.required_experience ?? '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const skills = String(row.public_skills ?? row.required_skills ?? '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const responsibilities = String(row.public_responsibilities ?? row.job_responsibilities ?? '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  return {
    id: String(row.vacancy_id ?? row.id),
    slug: String(row.vacancy_slug ?? row.requisition_number),
    title,
    department: String(row.department_name ?? 'University'),
    facultyName: String(row.academic_unit_name ?? ''),
    positionCode: row.position_code == null ? null : String(row.position_code),
    vacancyCount: Number(row.requested_positions ?? 0),
    positionType: title,
    employmentType: String(row.employment_type).replaceAll('_', ' ').toLowerCase(),
    location: String(row.office_name ?? row.academic_unit_name ?? 'University campus'),
    deadline: String(row.closing_date ?? row.application_closing_date ?? row.closes_on ?? ''),
    preferredJoiningDate: String(row.preferred_joining_date ?? ''),
    overview: String(row.public_description ?? row.vacancy_requirements ?? row.justification ?? ''),
    responsibilities,
    qualifications: requirements,
    experience,
    requiredSkills: skills,
    preferredQualifications: [],
    applicationInstructions: String(row.application_instructions ?? 'Submit the online application with accurate information and supporting documents before the closing date.'),
    salaryInformation: row.salary_information == null ? null : String(row.salary_information),
    requiredDocuments: String(row.required_documents ?? ''),
    attachments: row.attachments ?? [],
  };
}

async function findOpenVacancies(whereClause = '', replacements: Record<string, unknown> = {}) {
  return sequelize.query<Record<string, unknown>>(
    `SELECT r.id, v.id AS vacancy_id, v.slug AS vacancy_slug, v.public_title, v.description AS public_description,
            v.application_instructions, v.required_documents, v.salary_information, v.responsibilities AS public_responsibilities,
            v.qualifications AS public_qualifications, v.experience AS public_experience, v.skills AS public_skills,
            v.opening_date, v.closing_date,
            r.requisition_number, r.requested_positions, r.employment_type,
            r.required_qualification, r.required_experience, r.required_skills,
            r.preferred_joining_date, r.vacancy_requirements, r.job_responsibilities, r.justification,
            r.application_closing_date, r.closes_on, d.name AS department_name,
            des.title AS designation_title, p.code AS position_code,
            o.name AS office_name, au.name AS academic_unit_name
     FROM hr_requisitions r
     JOIN hr_designations des ON des.id = r.designation_id
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN hr_positions p ON p.id = r.position_id
     LEFT JOIN org_offices o ON o.id = r.office_id
     LEFT JOIN academic_units au ON au.id = r.academic_unit_id
     JOIN hr_vacancies v ON v.requisition_id = r.id AND v.status = 'PUBLISHED'
     WHERE r.status IN ('APPROVED', 'OPEN')
       AND v.opening_date <= :today AND v.closing_date >= :today
       ${whereClause}
     ORDER BY COALESCE(r.application_closing_date, r.closes_on) ASC, r.id DESC`,
    { replacements: { today: todayIso(), ...replacements }, type: QueryTypes.SELECT },
  );
}

export async function listPublicVacanciesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await findOpenVacancies();
  const attachments = await HrVacancyAttachment.findAll({ where: { vacancyId: rows.map((row) => Number(row.vacancy_id)) } });
  const byVacancy = new Map<number, unknown[]>(); for (const item of attachments) { const id = Number(item.vacancyId); const source = rows.find((candidate) => Number(candidate.vacancy_id) === id); byVacancy.set(id, [...(byVacancy.get(id) ?? []), { id: item.id, type: item.attachmentType, name: item.originalName, mimeType: item.mimeType, url: `/api/public/hr/recruitment/vacancies/${source?.vacancy_slug ?? ''}/attachments/${item.id}` }]); }
  ok(response, 'Open vacancies retrieved', rows.map((row) => vacancyPayload({ ...row, attachments: byVacancy.get(Number(row.vacancy_id)) ?? [] })));
}

export async function getPublicVacancyHandler(request: Request, response: Response): Promise<void> {
  const slug = String(request.params.slug ?? '');
  const where = /^\d+$/.test(slug) ? 'AND (r.id = :identifier OR v.id = :identifier)' : 'AND (r.requisition_number = :identifier OR v.slug = :identifier)';
  const rows = await findOpenVacancies(where, { identifier: /^\d+$/.test(slug) ? Number(slug) : slug });
  if (!rows.length) throw new HrError('Vacancy not found or no longer accepting applications', 404);
  const attachments = await HrVacancyAttachment.findAll({ where: { vacancyId: Number(rows[0].vacancy_id) } });
  ok(response, 'Vacancy retrieved', vacancyPayload({ ...rows[0], attachments: attachments.map((item) => ({ id: item.id, type: item.attachmentType, name: item.originalName, mimeType: item.mimeType, url: `/api/public/hr/recruitment/vacancies/${rows[0].vacancy_slug}/attachments/${item.id}` })) }));
}

const profileSchema = z.object({
  qualifications: z.array(z.object({
    level: z.enum(['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE']),
    degreeTitle: z.string().trim().min(1).max(150),
    fieldOfStudy: z.string().trim().min(1).max(150),
    institution: z.string().trim().min(1).max(180),
    endYear: z.number().int().min(1900).max(2100),
    division: z.enum(['FIRST', 'SECOND', 'THIRD', 'NOT_APPLICABLE']).optional(),
    cgpa: z.number().min(0).max(4).optional(),
  }).strict()).min(1).max(20).default([]),
  experiences: z.array(z.object({
    employer: z.string().trim().min(1).max(180),
    roleTitle: z.string().trim().min(1).max(150),
    experienceType: z.enum(['TEACHING', 'RESEARCH', 'INDUSTRY', 'ADMINISTRATIVE']).default('TEACHING'),
    startDate: z.string().date(),
    endDate: z.string().date().nullable().optional(),
  }).strict()).max(30).default([]),
  publications: z.array(z.object({
    title: z.string().trim().min(1).max(255),
    venue: z.string().trim().min(1).max(200),
    publicationYear: z.number().int().min(1900).max(2100),
    publicationType: z.enum(['JOURNAL', 'CONFERENCE', 'BOOK', 'CHAPTER', 'PATENT', 'OTHER']).default('JOURNAL'),
  }).strict()).max(100).default([]),
}).strict();

const applicationSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  cnic: z.string().regex(/^\d{13}$/).optional().or(z.literal('')),
  email: z.string().trim().email().max(150),
  phone: z.string().trim().min(7).max(40),
  nationality: z.string().length(2).default('PK'),
  profile: z.string().optional(),
  privacyConsent: z.enum(['true', 'on', '1']),
  documentTypes: z.string().optional(),
}).strict();

export async function submitPublicApplicationHandler(request: Request, response: Response): Promise<void> {
  const body = parseBody(applicationSchema, request.body);
  const parsedProfile = profileSchema.safeParse(parseJsonField(body.profile, 'Application profile'));
  if (!parsedProfile.success) throw new HrError('Application profile is invalid', 400, parsedProfile.error.issues);
  const files = Array.isArray(request.files) ? request.files as Express.Multer.File[] : [];
  if (files.length > 6) throw new HrError('No more than six supporting documents may be submitted', 400);
  const documentTypes = body.documentTypes ? parseJsonField(body.documentTypes, 'Document types') : [];
  const parsedDocumentTypes = z.array(z.enum(['CV', 'CNIC', 'QUALIFICATION', 'EXPERIENCE', 'PUBLICATION', 'OTHER'])).safeParse(documentTypes);
  if (!parsedDocumentTypes.success || (parsedDocumentTypes.data.length > 0 && parsedDocumentTypes.data.length !== files.length)) {
    throw new HrError('Document types must match the uploaded documents', 400);
  }
  const vacancyRows = await findOpenVacancies(
    /^\d+$/.test(String(request.params.slug)) ? 'AND (r.id = :identifier OR v.id = :identifier)' : 'AND (r.requisition_number = :identifier OR v.slug = :identifier)',
    { identifier: /^\d+$/.test(String(request.params.slug)) ? Number(request.params.slug) : String(request.params.slug) },
  );
  const vacancy = vacancyRows[0];
  if (!vacancy) throw new HrError('Vacancy not found or no longer accepting applications', 404);

  const applicationToken = randomBytes(32).toString('base64url');
  const tokenHash = applicationTokenHash(applicationToken);
  const applicationNumber = `APP-${new Date().getFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
  const candidateDirectory = randomUUID();
  const storedFiles = files.map((file, index) => {
    const extension = documentExtension(file);
    return {
      file,
      filePath: `recruitment/${candidateDirectory}/${randomUUID()}${extension}`,
      documentType: parsedDocumentTypes.data[index] ?? 'OTHER',
    };
  });
  for (const item of storedFiles) {
    const absolutePath = resolve(storageRoot, '..', item.filePath);
    await mkdir(resolve(absolutePath, '..'), { recursive: true });
    await writeFile(absolutePath, item.file.buffer, { flag: 'wx' });
  }

  try {
    const result = await sequelize.transaction(async (transaction) => {
      const currentVacancy = await HrRequisition.findByPk(Number(vacancy.id), {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!currentVacancy || currentVacancy.status !== 'OPEN'
        || (currentVacancy.applicationClosingDate && String(currentVacancy.applicationClosingDate) < todayIso())) {
        throw new HrError('Vacancy is no longer accepting applications', 409);
      }
      const candidate = await HrCandidate.create({
        requisitionId: Number(vacancy.id),
        firstName: body.firstName,
        lastName: body.lastName,
        cnic: body.cnic || null,
        email: body.email.toLowerCase(),
        phone: body.phone,
        nationality: body.nationality.toUpperCase(),
        source: 'PUBLIC_CAREERS',
        status: 'APPLIED',
        profile: parsedProfile.data,
        applicationNumber,
        applicationTokenHash: tokenHash,
        privacyConsentAt: new Date(),
      }, { transaction });
      for (const item of storedFiles) {
        await HrCandidateDocument.create({
          candidateId: candidate.id,
          documentType: item.documentType,
          filePath: item.filePath,
          originalName: item.file.originalname.slice(0, 255),
          mimeType: item.file.mimetype,
          sizeBytes: item.file.size,
          verificationStatus: 'PENDING',
        }, { transaction });
      }
      await HrCandidateStageHistory.create({
        candidateId: candidate.id,
        fromStatus: null,
        toStatus: 'APPLIED',
        actorId: null,
        reason: 'Public application received',
      }, { transaction });
      await HrCandidateNotification.create({
        candidateId: candidate.id,
        eventType: 'APPLICATION_RECEIVED',
        recipientEmail: body.email.toLowerCase(),
        subject: 'Application received',
        message: `Your application ${applicationNumber} was received. Keep your tracking token to check its status.`,
        deliveryStatus: 'QUEUED',
      }, { transaction });
      await audit(null, 'HR_CANDIDATE_APPLICATION_RECEIVED', 'HrCandidate', Number(candidate.id), {
        requisitionId: Number(vacancy.id),
        documentCount: files.length,
      }, transaction);
      return { candidate, applicationNumber };
    });
    created(response, 'Application received', {
      applicationNumber: result.applicationNumber,
      trackingToken: applicationToken,
      status: result.candidate.status,
    });
  } catch (error) {
    for (const item of storedFiles) {
      try {
        await unlink(resolve(storageRoot, '..', item.filePath));
      } catch (cleanupError) {
        if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
          console.error('Unable to remove a recruitment upload after application failure.', cleanupError);
        }
      }
    }
    if (error instanceof UniqueConstraintError) {
      throw new HrError('An application with this email already exists for the vacancy', 409);
    }
    throw error;
  }
}

export async function getPublicApplicationStatusHandler(request: Request, response: Response): Promise<void> {
  const { trackingToken } = parseBody(z.object({ trackingToken: z.string().min(32).max(128) }).strict(), request.body);
  const candidate = await HrCandidate.findOne({
    where: { applicationTokenHash: applicationTokenHash(trackingToken) },
    attributes: ['applicationNumber', 'requisitionId', 'status', 'updatedAt'],
  });
  if (!candidate) throw new HrError('Application tracking token is invalid', 404);
  const requisition = await HrRequisition.findByPk(candidate.requisitionId, { attributes: ['requisitionNumber'] });
  ok(response, 'Application status retrieved', {
    applicationNumber: candidate.applicationNumber,
    requisitionNumber: requisition?.requisitionNumber ?? null,
    status: candidate.status,
    updatedAt: candidate.updatedAt,
  });
}

export async function withdrawPublicApplicationHandler(request: Request, response: Response): Promise<void> {
  const { trackingToken, reason } = parseBody(z.object({
    trackingToken: z.string().min(32).max(128),
    reason: z.string().trim().min(5).max(1000),
  }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const candidate = await HrCandidate.findOne({
      where: { applicationTokenHash: applicationTokenHash(trackingToken) },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!candidate) throw new HrError('Application tracking token is invalid', 404);
    if (!['APPLIED', 'ELIGIBLE', 'SHORTLISTED', 'INTERVIEWING'].includes(String(candidate.status))) {
      throw new HrError(`Application cannot be withdrawn in ${candidate.status} status`, 409);
    }
    const previousStatus = String(candidate.status);
    await candidate.update({ status: 'WITHDRAWN' }, { transaction });
    await HrCandidateStageHistory.create({
      candidateId: candidate.id,
      fromStatus: previousStatus,
      toStatus: 'WITHDRAWN',
      actorId: null,
      reason,
    }, { transaction });
    await audit(null, 'HR_CANDIDATE_WITHDRAWN', 'HrCandidate', Number(candidate.id), { reason }, transaction);
    return candidate.applicationNumber;
  });
  ok(response, 'Application withdrawn', { applicationNumber: result, status: 'WITHDRAWN' });
}
