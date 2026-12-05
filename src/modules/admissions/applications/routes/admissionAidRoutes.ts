import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAdmissionAuth, requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { AdmissionApplication, ApplicationDocument } from '../../../../models/index.js';
import { ScholarshipAward } from '../../student-records/models/admissionManagement.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  createAidScheme,
  createAidSchemeVersion,
  getAidScheme,
  getScholarshipBudgetSummary,
  listAidSchemes,
  listScholarshipSchemeTypes,
  ScholarshipAidError,
  updateAidScheme,
  validateScholarshipSchemeConfig,
  type ScholarshipSchemeInput,
} from '../../scholarships/services/scholarshipAidService.js';
import {
  applicantRespondAward,
  commitMeritScholarships,
  createScholarshipApplicationOnBehalf,
  decideScholarshipAppeal,
  downloadAwardLetter,
  generateAwardLetter,
  listAwardLetters,
  listAwards,
  listScholarshipApplications,
  overAwardCheck,
  proposeMeritScholarships,
  revokeAwardBeforeEnrollment,
  submitScholarshipAppeal,
  ScholarshipAwardError,
} from '../../scholarships/services/scholarshipAwardService.js';
import { applyForScholarship, eligibleSchemes, ScholarshipError } from '../../scholarships/services/scholarshipService.js';
import {
  decideReinstatement,
  handoverAwardAtEnrollment,
  listRenewalResults,
  overrideRenewalResult,
  previewRenewalRun,
  previewScholarshipDisbursement,
  renewalRun,
  requestReinstatement,
  scholarshipRenewalReports,
  ScholarshipRenewalError,
} from '../../scholarships/services/scholarshipRenewalService.js';
import { changeAwardStatus } from '../../scholarships/services/scholarshipService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

router.get('/applicant/applications/:applicationId/scholarship-schemes', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = applicantAccountId(request);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    await ownedApplicantApplication(applicationId.data, accountId);
    const schemes = await eligibleSchemes(applicationId.data);
    return schemes.flatMap(({ scheme, eligible, reasons, suggestedPercent }) => {
      const value = scheme.get({ plain: true }) as Record<string, unknown>;
      if (value.isPublic !== true) return [];
      return [{
        scheme: {
          id: value.id,
          code: value.code,
          name: value.name,
          typeCode: value.typeCode,
          description: value.description,
          benefitType: value.benefitType,
          benefitValue: value.benefitValue,
          maxBenefitValue: value.maxBenefitValue,
          currency: value.currency,
          durationSemesters: value.durationSemesters,
          applicationStart: value.applicationStart,
          applicationEnd: value.applicationEnd,
          requiresApplication: value.requiresApplication,
          autoAward: value.autoAward,
        },
        eligible,
        reasons,
        suggestedPercent,
      }];
    });
  });
});

router.post('/applicant/applications/:applicationId/scholarship-applications', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    schemeId: id,
    requestedPercent: z.number().min(0).max(100).nullable().optional(),
    needAssessment: z.record(z.string(), z.unknown()).nullable().optional(),
    rationale: z.string().trim().max(5000).nullable().optional(),
  }).strict().safeParse(request.body);
  const accountId = applicantAccountId(request);
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await mutate(response, next, async (transaction) => {
    await ownedApplicantApplication(applicationId.data, accountId);
    const scheme = (await eligibleSchemes(applicationId.data)).find(({ scheme: candidate }) => Number(candidate.id) === body.data.schemeId);
    const schemeData = scheme?.scheme.get({ plain: true }) as Record<string, unknown> | undefined;
    if (!scheme || schemeData?.isPublic !== true || schemeData.requiresApplication !== true) {
      throw new ScholarshipAwardError(404, 'Scholarship scheme not found.');
    }
    return applyForScholarship({
      applicationId: applicationId.data,
      ...body.data,
      actorId: request.admissionAccount?.userId ?? null,
      transaction,
    });
  }, 201);
});

router.get('/applicant/applications/:applicationId/scholarship-applications', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = applicantAccountId(request);
  const query = z.object({ page, pageSize }).strict().safeParse(request.query);
  if (!applicationId.success || !query.success) { sendError(response, next, !applicationId.success ? applicationId.error : query.error); return; }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    await ownedApplicantApplication(applicationId.data, accountId);
    const result = await listScholarshipApplications({ applicationId: applicationId.data, ...query.data });
    return {
      ...result,
      items: result.items.map((row) => ({
        id: row.id,
        schemeId: row.scheme_id,
        schemeCode: row.schemeCode,
        schemeName: row.schemeName,
        status: row.status,
        requestedPercent: row.requested_percent,
        recommendedPercent: row.recommended_percent,
        approvedPercent: row.approved_percent,
        approvedAmount: row.approved_amount,
        decisionNotes: row.decision_notes,
        appealStatus: row.appeal_status,
        appealDecisionNote: row.appeal_decision_note,
        createdAt: row.created_at,
        appealedAt: row.appealed_at,
      })),
    };
  });
});

router.post('/applicant/applications/:applicationId/scholarship-applications/:scholarshipApplicationId/appeal', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const scholarshipApplicationId = id.safeParse(request.params.scholarshipApplicationId);
  const body = z.object({
    reason: z.string().trim().min(1).max(5000),
    documentIds: z.array(id).max(20).optional(),
  }).strict().safeParse(request.body);
  const accountId = applicantAccountId(request);
  if (!applicationId.success || !scholarshipApplicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : !scholarshipApplicationId.success ? scholarshipApplicationId.error : body.error);
    return;
  }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    await ownedApplicantApplication(applicationId.data, accountId);
    const documentIds = [...new Set(body.data.documentIds ?? [])];
    if (documentIds.length !== (body.data.documentIds ?? []).length) throw new ScholarshipAwardError(422, 'Duplicate supporting documents are not allowed.');
    if (documentIds.length && await ApplicationDocument.count({
      where: { id: documentIds, applicationId: applicationId.data, isActive: true },
    }) !== documentIds.length) throw new ScholarshipAwardError(422, 'A supporting document does not belong to this application or is inactive.');
    return submitScholarshipAppeal({
      applicationId: applicationId.data,
      scholarshipApplicationId: scholarshipApplicationId.data,
      reason: body.data.reason,
      documentIds,
    });
  }, 201);
});

router.get('/applicant/applications/:applicationId/scholarship-awards', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = applicantAccountId(request);
  const query = z.object({ page, pageSize }).strict().safeParse(request.query);
  if (!applicationId.success || !query.success) { sendError(response, next, !applicationId.success ? applicationId.error : query.error); return; }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    await ownedApplicantApplication(applicationId.data, accountId);
    const result = await listAwards({ applicationId: applicationId.data, ...query.data });
    return {
      ...result,
      items: result.items.map((row) => ({
        id: row.id,
        schemeId: row.scheme_id,
        schemeCode: row.schemeCode,
        schemeName: row.schemeName,
        status: row.status,
        benefitType: row.benefit_type,
        benefitPercent: row.benefit_percent,
        benefitAmount: row.benefit_amount,
        currency: row.currency,
        durationSemesters: row.duration_semesters,
        letterNumber: row.letter_number,
        letterVersion: row.letter_version,
        acceptedAt: row.accepted_at,
        createdAt: row.created_at,
      })),
    };
  });
});

router.post('/applicant/scholarship-awards/:awardId/response', requireApplicantAuth, async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  const body = z.object({ accept: z.boolean() }).strict().safeParse(request.body);
  const accountId = applicantAccountId(request);
  if (!awardId.success || !body.success) { sendError(response, next, !awardId.success ? awardId.error : body.error); return; }
  if (accountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const award = await ScholarshipAward.findByPk(awardId.data);
    if (!award) throw new ScholarshipAwardError(404, 'Scholarship award not found.');
    await ownedApplicantApplication(Number(award.applicationId), accountId);
    return applicantRespondAward(award.id, body.data.accept, request.admissionAccount?.userId ?? null);
  });
});

const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(25);

const schemeSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(180),
  typeCode: z.string().trim().min(1).max(40),
  description: z.string().max(5000).nullable().optional(),
  fundingSource: z.enum(['UNIVERSITY', 'HEC', 'GOVERNMENT', 'DONOR', 'SPONSOR']).optional(),
  sponsorId: id.nullable().optional(),
  benefitType: z.enum(['PERCENT', 'FIXED_AMOUNT', 'FULL']),
  benefitValue: z.number().min(0).nullable().optional(),
  maxBenefitValue: z.number().min(0).nullable().optional(),
  currency: z.string().length(3).optional(),
  appliesToCategories: z.array(z.string().trim().min(1).max(40)).nullable().optional(),
  applicantTypes: z.array(z.string().trim().min(1).max(40)).nullable().optional(),
  degreeAwardLevels: z.array(z.string().trim().min(1).max(40)).nullable().optional(),
  programIds: z.array(id).nullable().optional(),
  eligibility: z.record(z.string(), z.unknown()).nullable().optional(),
  requiresApplication: z.boolean().optional(),
  autoAward: z.boolean().optional(),
  durationType: z.enum(['ONE_TIME', 'FIRST_SEMESTER', 'STANDARD_DURATION', 'ACADEMIC_YEAR_RENEWABLE']).optional(),
  durationSemesters: z.number().int().positive().nullable().optional(),
  continuation: z.record(z.string(), z.unknown()).nullable().optional(),
  isStackable: z.boolean().optional(),
  exclusivityGroup: z.string().trim().max(40).nullable().optional(),
  maxCombinedPercent: z.number().min(0).max(100).optional(),
  seatsPerScope: z.number().int().positive().nullable().optional(),
  seatScope: z.enum(['NONE', 'PER_PROGRAMME', 'PER_SESSION', 'PER_PROGRAMME_SESSION']).optional(),
  applicationStart: z.string().date().nullable().optional(),
  applicationEnd: z.string().date().nullable().optional(),
  approvalTiers: z.array(z.object({
    maxPercent: z.number().min(0).max(100),
    role: z.enum(['ADMIN', 'SUPER_ADMIN']),
  }).strict()).nullable().optional(),
  effectiveFrom: z.string().date().nullable().optional(),
  effectiveUntil: z.string().date().nullable().optional(),
  isPublic: z.boolean().optional(),
  priority: z.number().int().min(0).max(10000).optional(),
  totalBudget: z.number().min(0).nullable().optional(),
  awardsCap: z.number().int().min(0).nullable().optional(),
  singleMeritPerStudent: z.boolean().optional(),
  renewalRules: z.record(z.string(), z.unknown()).nullable().optional(),
  forfeitureRules: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function applicantAccountId(request: Request): number | null {
  return request.admissionAccount?.id ?? null;
}

async function ownedApplicantApplication(applicationId: number, accountId: number): Promise<AdmissionApplication> {
  const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: accountId } });
  if (!application) throw new ScholarshipAwardError(404, 'Application not found.');
  return application;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof ScholarshipAidError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof ScholarshipError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.reasons });
    return;
  }
  if (error instanceof ScholarshipAwardError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof ScholarshipRenewalError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues });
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

async function mutate<T>(
  response: Response,
  next: NextFunction,
  work: (transaction: import('sequelize').Transaction) => Promise<T>,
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

router.get('/admin/admissions/scholarship-scheme-types', requirePermission('admission.scholarship_scheme.view'), async (_request, response, next) => {
  await respond(response, next, listScholarshipSchemeTypes);
});

router.get('/admin/admissions/scholarship-schemes/lookup', requirePermission('admission.scholarship_scheme.view'), async (_request, response, next) => {
  await respond(response, next, async () => ({
    types: await listScholarshipSchemeTypes(),
  }));
});

router.post('/admin/admissions/scholarship-schemes/validate', requirePermission('admission.scholarship_scheme.view'), async (request, response, next) => {
  const body = schemeSchema.safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  try {
    validateScholarshipSchemeConfig(body.data as ScholarshipSchemeInput);
    response.json({ success: true, message: 'Scholarship scheme is valid.', data: { valid: true } });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/scholarship-schemes', requirePermission('admission.scholarship_scheme.view'), async (request, response, next) => {
  const query = z.object({
    status: z.enum(['DRAFT', 'ACTIVE', 'SUSPENDED', 'CLOSED']).optional(),
    typeCode: z.string().trim().max(40).optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listAidSchemes(query.data));
});

router.post('/admin/admissions/scholarship-schemes', requirePermission('admission.scholarship_scheme.create'), async (request, response, next) => {
  const body = schemeSchema.safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => createAidScheme(body.data as ScholarshipSchemeInput, actorId(request)), 201);
});

router.get('/admin/admissions/scholarship-schemes/:schemeId', requirePermission('admission.scholarship_scheme.view'), async (request, response, next) => {
  const schemeId = id.safeParse(request.params.schemeId);
  if (!schemeId.success) { sendError(response, next, schemeId.error); return; }
  await respond(response, next, () => getAidScheme(schemeId.data));
});

router.patch('/admin/admissions/scholarship-schemes/:schemeId', requirePermission('admission.scholarship_scheme.update'), async (request, response, next) => {
  const schemeId = id.safeParse(request.params.schemeId);
  const body = schemeSchema.partial().strict().refine((value) => Object.keys(value).length > 0).safeParse(request.body ?? {});
  if (!schemeId.success || !body.success) { sendError(response, next, !schemeId.success ? schemeId.error : body.error); return; }
  await respond(response, next, () => updateAidScheme(schemeId.data, body.data as Partial<ScholarshipSchemeInput>, actorId(request)));
});

router.post('/admin/admissions/scholarship-schemes/:schemeId/version', requirePermission('admission.scholarship_scheme.version'), async (request, response, next) => {
  const schemeId = id.safeParse(request.params.schemeId);
  if (!schemeId.success) { sendError(response, next, schemeId.error); return; }
  await respond(response, next, () => createAidSchemeVersion(schemeId.data, actorId(request)), 201);
});

router.get('/admin/admissions/scholarship-schemes/:schemeId/budget-summary', requirePermission('admission.scholarship_scheme.view'), async (request, response, next) => {
  const schemeId = id.safeParse(request.params.schemeId);
  if (!schemeId.success) { sendError(response, next, schemeId.error); return; }
  await respond(response, next, () => getScholarshipBudgetSummary(schemeId.data));
});

router.get('/admin/admissions/scholarship-applications', requirePermission('admission.scholarship_application.view'), async (request, response, next) => {
  const query = z.object({
    status: z.string().trim().min(1).max(40).optional(),
    schemeId: id.optional(),
    applicationId: id.optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listScholarshipApplications(query.data));
});

router.post('/admin/admissions/scholarship-applications/on-behalf', requirePermission('admission.scholarship_application.review'), async (request, response, next) => {
  const body = z.object({
    applicationId: id,
    schemeId: id,
    needAssessment: z.record(z.string(), z.unknown()).nullable().optional(),
    requestedPercent: z.number().min(0).max(100).nullable().optional(),
    rationale: z.string().trim().max(4000).nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => createScholarshipApplicationOnBehalf({
    ...body.data,
    actorId: actorId(request),
  }), 201);
});

router.post('/admin/admissions/scholarship-applications/:scholarshipApplicationId/appeal-decide', requirePermission('admission.scholarship_application.appeal_decide'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.scholarshipApplicationId);
  const body = z.object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().min(1).max(5000),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => decideScholarshipAppeal({
    scholarshipApplicationId: applicationId.data,
    decision: body.data.decision,
    note: body.data.note,
    reviewerId: actorId(request),
  }));
});

router.get('/admin/admissions/scholarship-awards', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const query = z.object({
    applicationId: id.optional(),
    schemeId: id.optional(),
    status: z.string().trim().min(1).max(40).optional(),
    page,
    pageSize,
  }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listAwards(query.data));
});

router.post('/admin/admissions/scholarship-awards/propose-merit/:runId', requirePermission('admission.scholarship_award.propose'), async (request, response, next) => {
  const runId = id.safeParse(request.params.runId);
  if (!runId.success) { sendError(response, next, runId.error); return; }
  await respond(response, next, () => proposeMeritScholarships(runId.data));
});

router.post('/admin/admissions/scholarship-awards/commit-merit/:runId', requirePermission('admission.scholarship_award.commit'), async (request, response, next) => {
  const runId = id.safeParse(request.params.runId);
  const body = z.object({ chunkSize: z.number().int().min(1).max(100).optional() }).strict().safeParse(request.body ?? {});
  if (!runId.success || !body.success) { sendError(response, next, !runId.success ? runId.error : body.error); return; }
  await respond(response, next, () => commitMeritScholarships({
    runId: runId.data,
    actorId: actorId(request),
    chunkSize: body.data.chunkSize,
  }), 201);
});

router.post('/admin/admissions/scholarship-awards/:awardId/revoke', requirePermission('admission.scholarship_award.revoke'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  const body = z.object({ reason: z.string().trim().min(1).max(1000) }).strict().safeParse(request.body ?? {});
  if (!awardId.success || !body.success) { sendError(response, next, !awardId.success ? awardId.error : body.error); return; }
  await respond(response, next, () => revokeAwardBeforeEnrollment(awardId.data, body.data.reason, actorId(request)));
});

router.post('/admin/admissions/scholarship-awards/:awardId/accept', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  const body = z.object({ accept: z.boolean() }).strict().safeParse(request.body ?? {});
  if (!awardId.success || !body.success) { sendError(response, next, !awardId.success ? awardId.error : body.error); return; }
  await respond(response, next, () => applicantRespondAward(awardId.data, body.data.accept, actorId(request)));
});

router.post('/admin/admissions/scholarship-awards/:awardId/over-award-check', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  if (!awardId.success) { sendError(response, next, awardId.error); return; }
  await respond(response, next, async () => {
    const { ScholarshipAward } = await import('../../student-records/models/admissionManagement.js');
    const award = await ScholarshipAward.findByPk(awardId.data);
    if (!award) throw new ScholarshipAwardError(404, 'Scholarship award not found.');
    return overAwardCheck(award.applicationId);
  });
});

router.post('/admin/admissions/scholarship-awards/:awardId/letters', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  if (!awardId.success) { sendError(response, next, awardId.error); return; }
  try {
    const pdf = await generateAwardLetter(awardId.data, actorId(request));
    response.status(201).type('application/pdf').attachment(`scholarship-award-${awardId.data}.pdf`).send(pdf);
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/scholarship-awards/:awardId/letters', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  if (!awardId.success) { sendError(response, next, awardId.error); return; }
  await respond(response, next, () => listAwardLetters(awardId.data));
});

router.get('/admin/admissions/scholarship-award-letters/:letterId/pdf', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const letterId = id.safeParse(request.params.letterId);
  if (!letterId.success) { sendError(response, next, letterId.error); return; }
  try {
    const pdf = await downloadAwardLetter(letterId.data);
    response.status(200).type('application/pdf').attachment(`scholarship-award-${letterId.data}.pdf`).send(pdf);
  } catch (error) {
    sendError(response, next, error);
  }
});

router.post('/admin/admissions/applications/:applicationId/scholarship-disbursement/preview', requirePermission('admission.scholarship_award.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => previewScholarshipDisbursement(applicationId.data));
});

router.post('/admin/admissions/applications/:applicationId/scholarship-handover', requirePermission('admission.scholarship_award.commit'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ studentUserId: id }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : body.error);
    return;
  }
  await respond(response, next, () => handoverAwardAtEnrollment({
    applicationId: applicationId.data,
    studentUserId: body.data.studentUserId,
    actorId: actorId(request),
  }), 201);
});

router.post('/admin/admissions/scholarship-renewal/dry-run', requirePermission('admission.scholarship_renewal.view'), async (request, response, next) => {
  const body = z.object({ termSemesterId: id }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => previewRenewalRun(body.data.termSemesterId));
});

router.post('/admin/admissions/scholarship-renewal/run', requirePermission('admission.scholarship_renewal.run'), async (request, response, next) => {
  const body = z.object({ termSemesterId: id }).strict().safeParse(request.body ?? {});
  if (!body.success) { sendError(response, next, body.error); return; }
  await respond(response, next, () => renewalRun({ termSemesterId: body.data.termSemesterId, dryRun: false, actorId: actorId(request) }));
});

router.get('/admin/admissions/scholarship-renewal/results', requirePermission('admission.scholarship_renewal.view'), async (request, response, next) => {
  const query = z.object({ termSemesterId: id.optional(), page, pageSize }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listRenewalResults(query.data.termSemesterId, query.data.page, query.data.pageSize));
});

router.post('/admin/admissions/scholarship-renewal/results/:resultId/override', requirePermission('admission.scholarship_renewal.override'), async (request, response, next) => {
  const resultId = id.safeParse(request.params.resultId);
  const body = z.object({
    outcome: z.enum(['RENEWED', 'WARNING', 'SUSPENDED', 'REVOKED']),
    reason: z.string().trim().min(1).max(2000),
  }).strict().safeParse(request.body ?? {});
  if (!resultId.success || !body.success) { sendError(response, next, !resultId.success ? resultId.error : body.error); return; }
  await respond(response, next, () => overrideRenewalResult({
    resultId: resultId.data,
    outcome: body.data.outcome,
    reason: body.data.reason,
    actorId: actorId(request),
  }));
});

router.post('/admin/admissions/scholarship-reinstatements/:requestId/decision', requirePermission('admission.scholarship_renewal.run'), async (request, response, next) => {
  const requestId = id.safeParse(request.params.requestId);
  const body = z.object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().min(1).max(2000),
  }).strict().safeParse(request.body ?? {});
  if (!requestId.success || !body.success) { sendError(response, next, !requestId.success ? requestId.error : body.error); return; }
  await respond(response, next, () => decideReinstatement({
    requestId: requestId.data,
    decision: body.data.decision,
    note: body.data.note,
    actorId: actorId(request),
  }));
});

router.post('/admin/admissions/scholarship-awards/:awardId/suspend', requirePermission('admission.scholarship_award.revoke'), async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  const body = z.object({ reason: z.string().trim().min(1).max(1000) }).strict().safeParse(request.body ?? {});
  if (!awardId.success || !body.success) { sendError(response, next, !awardId.success ? awardId.error : body.error); return; }
  await respond(response, next, () => {
    return sequelize.transaction((transaction) => changeAwardStatus({
      awardId: awardId.data,
      status: 'SUSPENDED',
      reason: body.data.reason,
      actorId: actorId(request),
      transaction,
    }));
  });
});

router.get('/admin/admissions/scholarship-reports', requirePermission('admission.scholarship_report.view'), async (_request, response, next) => {
  await respond(response, next, scholarshipRenewalReports);
});

router.post('/student/scholarship-awards/:awardId/reinstatement-request', requireAdmissionAuth, async (request, response, next) => {
  const awardId = id.safeParse(request.params.awardId);
  const body = z.object({
    reason: z.string().trim().min(1).max(5000),
    supportingDocumentIds: z.array(id).max(20).optional(),
  }).strict().safeParse(request.body ?? {});
  if (!awardId.success || !body.success) { sendError(response, next, !awardId.success ? awardId.error : body.error); return; }
  try {
    const award = await ScholarshipAward.findByPk(awardId.data);
    if (!award) { response.status(404).json({ success: false, message: 'Scholarship award not found.', errors: [] }); return; }
    const application = await AdmissionApplication.findByPk(award.applicationId);
    if (!application || application.admissionAccountId !== request.admissionAccount?.id) {
      response.status(404).json({ success: false, message: 'Scholarship award not found.', errors: [] });
      return;
    }
    await respond(response, next, () => requestReinstatement({
      awardId: awardId.data,
      studentUserId: award.studentUserId ?? request.admissionAccount?.userId ?? 0,
      reason: body.data.reason,
      supportingDocumentIds: body.data.supportingDocumentIds,
    }), 201);
  } catch (error) {
    sendError(response, next, error);
  }
});

export default router;
