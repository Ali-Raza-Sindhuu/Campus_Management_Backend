import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAdmissionAuth, requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { AdmissionApplication } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { issueLetter } from '../services/letterService.js';
import {
  AdmissionAccommodationRequest,
  AdmissionEnglishExemptionRule,
  AdmissionEnglishProficiencyRecord,
  AdmissionForeignCertificateEvaluation,
  AdmissionInternationalCountryRule,
  AdmissionInternationalFeeCategory,
  AdmissionQuotaType,
  AdmissionQuotaClaim,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import {
  AdmissionSpecialCaseError,
  createAccommodationRequest,
  createEnglishProficiencyRecord,
  createForeignCertificateEvaluation,
  createQuotaClaim,
  reviewAccommodationRequest,
  reviewEnglishProficiencyRecord,
  reviewForeignCertificateEvaluation,
  reviewQuotaClaim,
  saveInternationalProfile,
} from '../services/admissionSpecialCasesService.js';
import { maskedInternationalProfile } from '../services/specialCasesPolicy.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const id = z.coerce.number().int().positive();
const country = z.string().regex(/^[A-Z]{2}$/);
const dateOnly = z.string().date();
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const accountId = (request: Request): number | undefined => request.admissionAccount?.id;

async function ownedApplicantApplication(applicationId: number, admissionAccountId: number): Promise<AdmissionApplication> {
  const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId } });
  if (!application) throw new AdmissionSpecialCaseError(404, 'Admission application not found.');
  return application;
}

function applicantAccount(request: Request, response: Response): number | null {
  const id = request.admissionAccount?.id ?? null;
  if (id == null) response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] });
  return id;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionSpecialCaseError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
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

function parseId(request: Request, response: Response, field: string): number | null {
  const parsed = id.safeParse(request.params[field]);
  if (!parsed.success) {
    sendError(response, () => undefined, parsed.error);
    return null;
  }
  return parsed.data;
}

async function mutate(
  response: Response,
  next: NextFunction,
  work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>,
  status = 200,
): Promise<void> {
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

async function read(
  response: Response,
  next: NextFunction,
  work: () => Promise<unknown>,
): Promise<void> {
  try {
    response.json({ success: true, message: 'Request completed.', data: await work() });
  } catch (error) {
    sendError(response, next, error);
  }
}

const profileSchema = z.object({
  nationalityCountry: country,
  nationalityCategory: z.enum(['FOREIGN_NATIONAL', 'OVERSEAS_PAKISTANI', 'DUAL_NATIONAL', 'OTHER']).optional(),
  passportNumber: z.string().trim().min(3).max(40),
  passportIssueDate: dateOnly,
  passportExpiryDate: dateOnly,
  passportIssuingCountry: country,
  countryOfResidence: country,
  previousInstructionLanguage: z.string().trim().max(80).nullable().optional(),
  internationalFeeCategoryCode: z.string().trim().min(1).max(40).optional(),
  visaStatus: z.enum(['NOT_REQUIRED', 'NOT_STARTED', 'APPLIED', 'ISSUED', 'REFUSED', 'EXPIRED']).optional(),
  visaType: z.string().trim().max(60).nullable().optional(),
  visaNumber: z.string().trim().max(60).nullable().optional(),
  visaIssueDate: dateOnly.nullable().optional(),
  visaExpiryDate: dateOnly.nullable().optional(),
  embassyNocStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED']).optional(),
  hecNocStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED']).optional(),
  equivalenceStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED']).optional(),
  equivalenceBody: z.enum(['NONE', 'IBCC', 'HEC']).optional(),
  equivalenceCertificateNumber: z.string().trim().max(60).nullable().optional(),
  equivalenceDueDate: dateOnly.nullable().optional(),
  fundingSource: z.enum(['SELF', 'FAMILY', 'GOVERNMENT_SCHOLARSHIP', 'EMBASSY', 'EMPLOYER', 'OTHER']).optional(),
  sponsorName: z.string().trim().max(180).nullable().optional(),
  medicalClearanceStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED']).optional(),
  translationNotarised: z.boolean().optional(),
  undertakingSignedAt: z.string().datetime().nullable().optional(),
  arrivalDate: dateOnly.nullable().optional(),
  residencePermitExpiry: dateOnly.nullable().optional(),
}).strict().superRefine((value, context) => {
  if (value.passportExpiryDate <= value.passportIssueDate) {
    context.addIssue({ code: 'custom', path: ['passportExpiryDate'], message: 'Passport expiry must follow its issue date.' });
  }
  if (value.visaIssueDate && value.visaExpiryDate && value.visaExpiryDate < value.visaIssueDate) {
    context.addIssue({ code: 'custom', path: ['visaExpiryDate'], message: 'Visa expiry must follow its issue date.' });
  }
});

async function ownedInternationalApplication(applicationId: number, admissionAccountId?: number) {
  const application = await AdmissionApplication.findOne({
    where: { id: applicationId, ...(admissionAccountId ? { admissionAccountId } : {}) },
  });
  if (!application || application.applicantType !== 'INTERNATIONAL') {
    throw new AdmissionSpecialCaseError(404, 'International application not found.');
  }
  return application;
}

router.get('/student/applications/:id/international', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId, accountId(request));
    const row = await import('../../student-records/models/admissionManagement.js')
      .then(({ InternationalApplicantDetails }) => InternationalApplicantDetails.findOne({ where: { applicationId } }));
    if (!row) throw new AdmissionSpecialCaseError(404, 'International details not found.');
    response.json({ success: true, message: 'International profile retrieved.', data: maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>) });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.put('/student/applications/:id/international', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = profileSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    const row = await saveInternationalProfile({
      applicationId,
      admissionAccountId: accountId(request),
      values: body.data,
      actorId: request.admissionAccount?.userId ?? null,
      transaction,
    });
    return maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>);
  });
});

router.get('/admin/admissions/applications/:id/international', requirePermission('admission.international.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId);
    const { InternationalApplicantDetails } = await import('../../student-records/models/admissionManagement.js');
    const row = await InternationalApplicantDetails.findOne({ where: { applicationId } });
    if (!row) throw new AdmissionSpecialCaseError(404, 'International details not found.');
    response.json({ success: true, message: 'International profile retrieved.', data: maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>) });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.put('/admin/admissions/applications/:id/international', requirePermission('admission.international.update'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = profileSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    const row = await saveInternationalProfile({ applicationId, values: body.data, actorId: actorId(request), transaction });
    return maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>);
  });
});

const englishRecordSchema = z.object({
  testType: z.enum(['IELTS', 'TOEFL', 'DET', 'PTE', 'SAT_EBRW', 'MOI_LETTER']),
  score: z.number().min(0).max(100).nullable().optional(),
  testDate: dateOnly,
  expiresAt: dateOnly,
  instructionLanguage: z.string().trim().max(80).nullable().optional(),
  documentId: id.nullable().optional(),
}).strict();

router.get('/student/applications/:id/english-proficiency', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId, accountId(request));
    response.json({
      success: true,
      message: 'English proficiency records retrieved.',
      data: await AdmissionEnglishProficiencyRecord.findAll({ where: { applicationId }, order: [['id', 'DESC']] }),
    });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.post('/student/applications/:id/english-proficiency', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = englishRecordSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createEnglishProficiencyRecord({
    applicationId,
    admissionAccountId: accountId(request),
    values: body.data,
    actorId: request.admissionAccount?.userId ?? null,
    transaction,
  }), 201);
});

router.get('/admin/admissions/applications/:id/english-proficiency', requirePermission('admission.international.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  await read(response, next, () => AdmissionEnglishProficiencyRecord.findAll({ where: { applicationId }, order: [['id', 'DESC']] }));
});

const reviewSchema = z.object({ note: z.string().trim().min(1).max(2000) }).strict();
router.post('/admin/admissions/english-proficiency/:recordId/verify', requirePermission('admission.international.verify'), async (request, response, next) => {
  const recordId = parseId(request, response, 'recordId');
  const body = reviewSchema.safeParse(request.body);
  if (recordId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => reviewEnglishProficiencyRecord({
    recordId, decision: 'VERIFY', note: body.data.note, actorId: actorId(request), transaction,
  }));
});
router.post('/admin/admissions/english-proficiency/:recordId/reject', requirePermission('admission.international.verify'), async (request, response, next) => {
  const recordId = parseId(request, response, 'recordId');
  const body = reviewSchema.safeParse(request.body);
  if (recordId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => reviewEnglishProficiencyRecord({
    recordId, decision: 'REJECT', note: body.data.note, actorId: actorId(request), transaction,
  }));
});

const certificateSchema = z.object({
  academicRecordId: id.nullable().optional(),
  issuingAuthority: z.string().trim().min(1).max(180),
  certificateNumber: z.string().trim().min(1).max(80),
  certificateDocumentId: id.nullable().optional(),
  equivalenceDocumentId: id.nullable().optional(),
}).strict();
router.get('/student/applications/:id/certificate-evaluations', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId, accountId(request));
    response.json({ success: true, message: 'Certificate evaluations retrieved.', data: await AdmissionForeignCertificateEvaluation.findAll({ where: { applicationId }, order: [['id', 'DESC']] }) });
  } catch (error) {
    sendError(response, next, error);
  }
});
router.post('/student/applications/:id/certificate-evaluations', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = certificateSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createForeignCertificateEvaluation({
    applicationId, admissionAccountId: accountId(request), values: body.data,
    actorId: request.admissionAccount?.userId ?? null, transaction,
  }), 201);
});
router.get('/admin/admissions/applications/:id/certificate-evaluations', requirePermission('admission.international.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  await read(response, next, () => AdmissionForeignCertificateEvaluation.findAll({ where: { applicationId }, order: [['id', 'DESC']] }));
});
router.post('/admin/admissions/certificate-evaluations/:evaluationId/verify', requirePermission('admission.international.verify'), async (request, response, next) => {
  const evaluationId = parseId(request, response, 'evaluationId');
  const body = reviewSchema.safeParse(request.body);
  if (evaluationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => reviewForeignCertificateEvaluation({
    evaluationId, decision: 'VERIFY', note: body.data.note, actorId: actorId(request), transaction,
  }));
});
router.post('/admin/admissions/certificate-evaluations/:evaluationId/reject', requirePermission('admission.international.verify'), async (request, response, next) => {
  const evaluationId = parseId(request, response, 'evaluationId');
  const body = reviewSchema.safeParse(request.body);
  if (evaluationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => reviewForeignCertificateEvaluation({
    evaluationId, decision: 'REJECT', note: body.data.note, actorId: actorId(request), transaction,
  }));
});

const claimSchema = z.discriminatedUnion('verificationMethod', [
  z.object({ quotaTypeId: id, verificationMethod: z.literal('SIS_STUDENT'), referenceRollNumber: z.string().trim().min(1).max(60) }).strict(),
  z.object({ quotaTypeId: id, verificationMethod: z.literal('HR_EMPLOYEE'), employeeNumber: z.string().trim().min(1).max(40) }).strict(),
  z.object({ quotaTypeId: id, verificationMethod: z.literal('SUPPORTING_DOCUMENT'), supportingDocumentId: id }).strict(),
]);
function maskedClaim(row: Row): Record<string, unknown> {
  const result = row.get({ plain: true }) as Record<string, unknown>;
  const mask = (value: unknown) => typeof value === 'string' && value.length > 3 ? `${'*'.repeat(value.length - 3)}${value.slice(-3)}` : value;
  return {
    ...result,
    referenceRollNumber: mask(result.referenceRollNumber),
    employeeNumber: mask(result.employeeNumber),
  };
}
router.get('/student/applications/:id/claims', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId, accountId(request));
    const rows = await AdmissionQuotaClaim.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
    response.json({ success: true, message: 'Quota claims retrieved.', data: rows.map(maskedClaim) });
  } catch (error) {
    sendError(response, next, error);
  }
});
router.post('/student/applications/:id/claims', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = claimSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => maskedClaim(await createQuotaClaim({
    applicationId, admissionAccountId: accountId(request), values: body.data,
    actorId: request.admissionAccount?.userId ?? null, transaction,
  })), 201);
});
router.get('/admin/admissions/applications/:id/claims', requirePermission('admission.claim.view'), async (request, response) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  const rows = await AdmissionQuotaClaim.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
  response.json({ success: true, message: 'Quota claims retrieved.', data: rows.map(maskedClaim) });
});
router.post('/admin/admissions/claims/:claimId/verify', requirePermission('admission.claim.verify'), async (request, response, next) => {
  const claimId = parseId(request, response, 'claimId');
  const body = reviewSchema.safeParse(request.body);
  if (claimId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => maskedClaim(await reviewQuotaClaim({
    claimId, decision: 'VERIFY', note: body.data.note, actorId: actorId(request), transaction,
  })));
});
router.post('/admin/admissions/claims/:claimId/reject', requirePermission('admission.claim.verify'), async (request, response, next) => {
  const claimId = parseId(request, response, 'claimId');
  const body = reviewSchema.safeParse(request.body);
  if (claimId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => maskedClaim(await reviewQuotaClaim({
    claimId, decision: 'REJECT', note: body.data.note, actorId: actorId(request), transaction,
  })));
});

const accommodationSchema = z.object({
  accommodationType: z.enum(['EXTRA_TIME', 'ACCESSIBLE_SEATING', 'OTHER']),
  details: z.string().trim().max(2000).nullable().optional(),
}).strict();
router.get('/student/applications/:id/accommodations', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    await ownedInternationalApplication(applicationId, accountId(request));
    response.json({ success: true, message: 'Accommodation requests retrieved.', data: await AdmissionAccommodationRequest.findAll({ where: { applicationId }, order: [['id', 'DESC']] }) });
  } catch (error) {
    sendError(response, next, error);
  }
});
router.post('/student/applications/:id/accommodations', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = accommodationSchema.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createAccommodationRequest({
    applicationId, admissionAccountId: accountId(request), values: body.data,
    actorId: request.admissionAccount?.userId ?? null, transaction,
  }), 201);
});
router.get('/admin/admissions/applications/:id/accommodations', requirePermission('admission.accommodation.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  await read(response, next, () => AdmissionAccommodationRequest.findAll({ where: { applicationId }, order: [['id', 'DESC']] }));
});
router.post('/admin/admissions/accommodations/:requestId/decision', requirePermission('admission.accommodation.update'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const body = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (requestId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => reviewAccommodationRequest({
    requestId, ...body.data, actorId: actorId(request), transaction,
  }));
});

router.get('/applicant/applications/:id/international', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const account = applicantAccount(request, response);
  if (applicationId == null || account == null) return;
  try {
    const application = await ownedApplicantApplication(applicationId, account);
    if (application.applicantType !== 'INTERNATIONAL') throw new AdmissionSpecialCaseError(404, 'International application not found.');
    const { InternationalApplicantDetails } = await import('../../student-records/models/admissionManagement.js');
    const row = await InternationalApplicantDetails.findOne({ where: { applicationId } });
    if (!row) throw new AdmissionSpecialCaseError(404, 'International details not found.');
    response.json({ success: true, message: 'International profile retrieved.', data: maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>) });
  } catch (error) { sendError(response, next, error); }
});

router.put('/applicant/applications/:id/international', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = profileSchema.safeParse(request.body);
  const account = applicantAccount(request, response);
  if (account == null) return;
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    const row = await saveInternationalProfile({
      applicationId,
      admissionAccountId: account,
      values: body.data,
      actorId: request.admissionAccount?.userId ?? null,
      transaction,
    });
    return maskedInternationalProfile(row.get({ plain: true }) as Record<string, unknown>);
  });
});

router.get('/applicant/applications/:id/english-tests', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const account = applicantAccount(request, response);
  if (applicationId == null || account == null) return;
  try {
    const application = await ownedApplicantApplication(applicationId, account);
    if (application.applicantType !== 'INTERNATIONAL') throw new AdmissionSpecialCaseError(404, 'International application not found.');
    const rows = await AdmissionEnglishProficiencyRecord.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
    response.json({
      success: true,
      message: 'English proficiency records retrieved.',
      data: rows.map((row) => ({
        id: row.id,
        testType: row.testType,
        score: row.score,
        testDate: row.testDate,
        expiresAt: row.expiresAt,
        instructionLanguage: row.instructionLanguage,
        documentId: row.documentId,
        status: row.status,
        reviewedAt: row.reviewedAt,
        reviewNote: row.reviewNote,
      })),
    });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:id/english-tests', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = englishRecordSchema.safeParse(request.body);
  const account = applicantAccount(request, response);
  if (account == null) return;
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createEnglishProficiencyRecord({
    applicationId,
    admissionAccountId: account,
    values: body.data,
    actorId: request.admissionAccount?.userId ?? null,
    transaction,
  }), 201);
});

router.get('/applicant/applications/:id/certificate-evaluations', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const account = applicantAccount(request, response);
  if (applicationId == null || account == null) return;
  try {
    const application = await ownedApplicantApplication(applicationId, account);
    if (application.applicantType !== 'INTERNATIONAL') throw new AdmissionSpecialCaseError(404, 'International application not found.');
    const rows = await AdmissionForeignCertificateEvaluation.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
    response.json({ success: true, message: 'Certificate evaluations retrieved.', data: rows.map((row) => ({
      id: row.id,
      issuingAuthority: row.issuingAuthority,
      certificateNumber: row.certificateNumber,
      certificateDocumentId: row.certificateDocumentId,
      equivalenceDocumentId: row.equivalenceDocumentId,
      equivalenceRequired: row.equivalenceRequired,
      status: row.status,
      reviewNote: row.reviewNote,
      reviewedAt: row.reviewedAt,
    })) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:id/certificate-evaluations', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = certificateSchema.safeParse(request.body);
  const account = applicantAccount(request, response);
  if (account == null) return;
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createForeignCertificateEvaluation({
    applicationId,
    admissionAccountId: account,
    values: body.data,
    actorId: request.admissionAccount?.userId ?? null,
    transaction,
  }), 201);
});

router.get('/applicant/quota-types', requireApplicantAuth, async (_request, response, next) => {
  await read(response, next, () => AdmissionQuotaType.findAll({
    where: { isActive: true },
    attributes: ['id', 'code', 'name'],
    order: [['name', 'ASC']],
  }));
});

router.get('/applicant/applications/:id/claims', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const account = applicantAccount(request, response);
  if (applicationId == null || account == null) return;
  try {
    await ownedApplicantApplication(applicationId, account);
    const rows = await AdmissionQuotaClaim.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
    response.json({ success: true, message: 'Quota claims retrieved.', data: rows.map((row) => {
      const value = maskedClaim(row);
      return {
        id: value.id,
        quotaTypeId: value.quotaTypeId,
        verificationMethod: value.verificationMethod,
        referenceRollNumber: value.referenceRollNumber,
        employeeNumber: value.employeeNumber,
        supportingDocumentId: value.supportingDocumentId,
        status: value.status,
        verificationNote: value.verificationNote,
        verifiedAt: value.verifiedAt,
        createdAt: value.createdAt,
      };
    }) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:id/claims', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = claimSchema.safeParse(request.body);
  const account = applicantAccount(request, response);
  if (account == null) return;
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    await ownedApplicantApplication(applicationId, account);
    const row = await createQuotaClaim({
      applicationId,
      admissionAccountId: account,
      values: body.data,
      actorId: request.admissionAccount?.userId ?? null,
      transaction,
    });
    const value = maskedClaim(row);
    return {
      id: value.id,
      quotaTypeId: value.quotaTypeId,
      verificationMethod: value.verificationMethod,
      referenceRollNumber: value.referenceRollNumber,
      employeeNumber: value.employeeNumber,
      supportingDocumentId: value.supportingDocumentId,
      status: value.status,
      createdAt: value.createdAt,
    };
  }, 201);
});

router.get('/applicant/applications/:id/accommodations', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const account = applicantAccount(request, response);
  if (applicationId == null || account == null) return;
  try {
    await ownedApplicantApplication(applicationId, account);
    const rows = await AdmissionAccommodationRequest.findAll({ where: { applicationId }, order: [['id', 'DESC']] });
    response.json({ success: true, message: 'Accommodation requests retrieved.', data: rows.map((row) => ({
      id: row.id,
      accommodationType: row.accommodationType,
      details: row.details,
      status: row.status,
      reviewNote: row.reviewNote,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
    })) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/applications/:id/accommodations', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = accommodationSchema.safeParse(request.body);
  const account = applicantAccount(request, response);
  if (account == null) return;
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    await ownedApplicantApplication(applicationId, account);
    return createAccommodationRequest({
      applicationId,
      admissionAccountId: account,
      values: body.data,
      actorId: request.admissionAccount?.userId ?? null,
      transaction,
    });
  }, 201);
});

const exemptionRuleSchema = z.object({
  countryCode: country.nullable().optional(),
  instructionLanguage: z.string().trim().min(1).max(80).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => Boolean(value.countryCode || value.instructionLanguage), {
  message: 'Specify a country, an instruction language, or both.',
});
router.get('/admin/admissions/english-exemption-rules', requirePermission('admission.international.view'), async (_request, response, next) => {
  await read(response, next, () => AdmissionEnglishExemptionRule.findAll({ order: [['id', 'ASC']] }));
});
router.post('/admin/admissions/english-exemption-rules', requirePermission('admission.international.configure'), async (request, response, next) => {
  const body = exemptionRuleSchema.safeParse(request.body);
  if (!body.success) { sendError(response, next, body.error); return; }
  await mutate(response, next, async (transaction) => {
    const row = await AdmissionEnglishExemptionRule.create({
      ...body.data,
      countryCode: body.data.countryCode?.toUpperCase() ?? null,
      createdBy: actorId(request),
      updatedBy: actorId(request),
    }, { transaction });
    await audit(actorId(request), 'ENGLISH_EXEMPTION_RULE_CREATED', 'AdmissionEnglishExemptionRule', row.id, {}, transaction);
    return row;
  }, 201);
});
router.patch('/admin/admissions/english-exemption-rules/:ruleId', requirePermission('admission.international.configure'), async (request, response, next) => {
  const ruleId = parseId(request, response, 'ruleId');
  const body = exemptionRuleSchema.partial().strict().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (ruleId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    const row = await AdmissionEnglishExemptionRule.findByPk(ruleId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new AdmissionSpecialCaseError(404, 'English exemption rule not found.');
    await row.update({
      ...body.data,
      ...(body.data.countryCode ? { countryCode: body.data.countryCode.toUpperCase() } : {}),
      updatedBy: actorId(request),
    }, { transaction });
    await audit(actorId(request), 'ENGLISH_EXEMPTION_RULE_UPDATED', 'AdmissionEnglishExemptionRule', row.id, {}, transaction);
    return row;
  });
});

const feeCategorySchema = z.object({
  code: z.string().trim().min(1).max(40).transform((value) => value.toUpperCase()),
  name: z.string().trim().min(1).max(120),
  financeFeeGroup: z.enum(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL']),
  isActive: z.boolean().optional(),
}).strict();
router.get('/admin/admissions/international-fee-categories', requirePermission('admission.international.view'), async (_request, response, next) => {
  await read(response, next, () => AdmissionInternationalFeeCategory.findAll({ order: [['code', 'ASC']] }));
});
router.post('/admin/admissions/international-fee-categories', requirePermission('admission.international.configure'), async (request, response, next) => {
  const body = feeCategorySchema.safeParse(request.body);
  if (!body.success) { sendError(response, next, body.error); return; }
  await mutate(response, next, async (transaction) => {
    const row = await AdmissionInternationalFeeCategory.create(body.data, { transaction });
    await audit(actorId(request), 'INTERNATIONAL_FEE_CATEGORY_CREATED', 'AdmissionInternationalFeeCategory', row.id, {}, transaction);
    return row;
  }, 201);
});
router.patch('/admin/admissions/international-fee-categories/:categoryId', requirePermission('admission.international.configure'), async (request, response, next) => {
  const categoryId = parseId(request, response, 'categoryId');
  const body = feeCategorySchema.partial().strict().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (categoryId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    const row = await AdmissionInternationalFeeCategory.findByPk(categoryId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new AdmissionSpecialCaseError(404, 'International fee category not found.');
    await row.update(body.data, { transaction });
    await audit(actorId(request), 'INTERNATIONAL_FEE_CATEGORY_UPDATED', 'AdmissionInternationalFeeCategory', row.id, {}, transaction);
    return row;
  });
});

const countryRuleSchema = z.object({
  countryCode: country,
  equivalenceRequired: z.boolean(),
  equivalenceBody: z.enum(['NONE', 'IBCC', 'HEC']),
  feeCategoryCode: z.string().trim().max(40).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => !value.equivalenceRequired || value.equivalenceBody !== 'NONE', {
  message: 'Choose IBCC or HEC when equivalence is required.',
});
router.get('/admin/admissions/international-country-rules', requirePermission('admission.international.view'), async (_request, response, next) => {
  await read(response, next, () => AdmissionInternationalCountryRule.findAll({ order: [['countryCode', 'ASC']] }));
});
router.put('/admin/admissions/international-country-rules/:countryCode', requirePermission('admission.international.configure'), async (request, response, next) => {
  const countryCode = country.safeParse(request.params.countryCode);
  const body = countryRuleSchema.omit({ countryCode: true }).safeParse(request.body);
  if (!countryCode.success || !body.success) {
    sendError(response, next, !countryCode.success ? countryCode.error : body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    if (body.data.feeCategoryCode && !await AdmissionInternationalFeeCategory.findOne({
      where: { code: body.data.feeCategoryCode, isActive: true },
      transaction,
    })) throw new AdmissionSpecialCaseError(422, 'The mapped international fee category is not active.');
    const [row] = await AdmissionInternationalCountryRule.findOrCreate({
      where: { countryCode: countryCode.data.toUpperCase() },
      defaults: {
        ...body.data,
        countryCode: countryCode.data.toUpperCase(),
        createdBy: actorId(request),
        updatedBy: actorId(request),
      },
      transaction,
    });
    await row.update({ ...body.data, updatedBy: actorId(request) }, { transaction });
    await audit(actorId(request), 'INTERNATIONAL_COUNTRY_RULE_UPDATED', 'AdmissionInternationalCountryRule', row.id, {}, transaction);
    return row;
  });
});

router.post('/admin/admissions/applications/:id/visa-support-letter', requirePermission('admission.international.verify'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = z.object({}).strict().safeParse(request.body ?? {});
  if (applicationId == null || !body.success) {
    if (!body.success) sendError(response, next, body.error);
    return;
  }
  await mutate(response, next, async (transaction) => {
    await ownedInternationalApplication(applicationId);
    return issueLetter({
      applicationId,
      type: 'VISA_SUPPORT',
      actorId: actorId(request),
      transaction,
      eventKey: `VISA_SUPPORT:${applicationId}`,
    });
  }, 201);
});

export default router;
