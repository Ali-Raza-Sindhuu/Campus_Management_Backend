import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAdmissionAuth, requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionTransferCreditError,
  addTransferLine,
  createTransferRequest,
  decideTransferReevaluation,
  decideTransferRequest,
  evaluateTransferRequest,
  getReapplicationPolicy,
  getTransferCreditPolicy,
  getTransferRequest,
  getTransferRequestById,
  listTransferRequests,
  reapplicationHistory,
  removeTransferLine,
  requestTransferReevaluation,
  saveTransferCreditPolicy,
  saveReapplicationPolicy,
  updateTransferLine,
} from '../services/admissionTransferCreditService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const id = z.coerce.number().int().positive();
const requirementType = z.enum(['CORE', 'ELECTIVE', 'GENERAL_EDUCATION', 'OTHER']);
const mappingType = z.enum(['ACADEMIC_COURSE', 'ELECTIVE_CREDIT', 'NOT_ACCEPTED']);
const transferLine = z.object({
  externalCourseCode: z.string().trim().min(1).max(40),
  externalCourseName: z.string().trim().min(1).max(180),
  externalCourseDescription: z.string().trim().max(5000).nullable().optional(),
  externalCredits: z.number().int().positive().max(100),
  externalGrade: z.string().trim().min(1).max(10),
  completedAt: z.string().date().nullable().optional(),
  mappingType: mappingType.optional(),
  mappedCourseId: id.nullable().optional(),
  requirementType: requirementType.nullable().optional(),
  electiveGroupId: id.nullable().optional(),
}).strict();
const createRequest = z.object({
  pathwayId: id.nullable().optional(),
  previousInstitution: z.string().trim().min(1).max(180),
  previousProgram: z.string().trim().max(180).nullable().optional(),
  previousCgpa: z.number().min(0).max(4).nullable().optional(),
  transcriptDocumentIds: z.array(id).min(1).max(20),
  lines: z.array(transferLine).min(1).max(100),
}).strict();
const evaluateRequest = z.object({
  stage: z.enum(['PRELIMINARY', 'FULL']),
  lines: z.array(z.object({
    lineId: id,
    mappingType,
    mappedCourseId: id.nullable(),
    requirementType: requirementType.nullable(),
    electiveGroupId: id.nullable(),
    proposedCredits: z.number().int().nonnegative().max(100),
    externalCourseDescription: z.string().trim().max(5000).nullable().optional(),
    completedAt: z.string().date().nullable().optional(),
    remarks: z.string().trim().max(500).nullable().optional(),
  }).strict()).min(1).max(100),
}).strict();
const policyInput = z.object({
  maximumTransferPercent: z.number().min(0).max(100),
  minimumGrade: z.string().trim().min(1).max(10),
  maximumCourseAgeYears: z.number().int().min(0).max(100).nullable(),
}).strict();
const reapplicationPolicyInput = z.object({
  policy: z.enum(['ALLOW', 'DENY', 'PRIOR_REJECTED_ONLY']),
  maximumApplications: z.number().int().min(1).max(100).nullable(),
}).strict();
const reevalDecision = z.object({
  decision: z.enum(['UPHOLD', 'APPROVE', 'REJECT']),
  note: z.string().trim().min(1).max(2000),
  mappingType: mappingType.optional(),
  mappedCourseId: id.nullable().optional(),
  requirementType: requirementType.nullable().optional(),
  electiveGroupId: id.nullable().optional(),
  proposedCredits: z.number().int().nonnegative().max(100).optional(),
  externalCourseDescription: z.string().trim().max(5000).nullable().optional(),
  completedAt: z.string().date().nullable().optional(),
}).strict();

const actorId = (request: Request): number => Number(request.authenticatedUser?.id ?? request.admissionAccount?.userId ?? 0);
const accountId = (request: Request): number | undefined => request.admissionAccount?.id;

function respondError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionTransferCreditError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
  } else if (error instanceof z.ZodError) {
    response.status(422).json({
      success: false,
      message: 'Invalid request.',
      errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
  } else {
    next(error);
  }
}

function parseId(request: Request, response: Response, key: string): number | null {
  const parsed = id.safeParse(request.params[key]);
  if (!parsed.success) {
    respondError(response, () => undefined, parsed.error);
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
    response.status(status).json({ success: true, message: 'Transfer-credit request completed.', data });
  } catch (error) {
    await transaction.rollback();
    respondError(response, next, error);
  }
}

router.get('/student/applications/:id/transfer-credit', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    response.json({
      success: true,
      message: 'Transfer-credit record retrieved.',
      data: await getTransferRequest(applicationId, accountId(request)),
    });
  } catch (error) { respondError(response, next, error); }
});

router.post('/student/applications/:id/transfer-credit', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = createRequest.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createTransferRequest({
    applicationId,
    admissionAccountId: accountId(request),
    ...body.data,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.get('/student/applications/:id/reapplication-history', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    response.json({
      success: true,
      message: 'Previous applications retrieved.',
      data: await reapplicationHistory(applicationId, accountId(request)),
    });
  } catch (error) { respondError(response, next, error); }
});

router.get('/admin/admissions/transfer-credit/reapplication-policy/:cycleId', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const cycleId = parseId(request, response, 'cycleId');
  if (cycleId == null) return;
  try {
    const policy = await getReapplicationPolicy(cycleId);
    if (!policy) {
      response.status(404).json({ success: false, message: 'Admission cycle not found.', errors: [] });
      return;
    }
    response.json({ success: true, message: 'Reapplication policy retrieved.', data: policy });
  } catch (error) { respondError(response, next, error); }
});

router.put('/admin/admissions/transfer-credit/reapplication-policy/:cycleId', requirePermission('admission.reapplication_policy.manage'), async (request, response, next) => {
  const cycleId = parseId(request, response, 'cycleId');
  const body = reapplicationPolicyInput.safeParse(request.body);
  if (cycleId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => saveReapplicationPolicy({
    cycleId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }));
});

router.get('/admin/admissions/transfer-credit/requests', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const status = typeof request.query.status === 'string' ? request.query.status : undefined;
  const parsed = request.query.applicationId == null ? null : id.safeParse(request.query.applicationId);
  if (parsed && !parsed.success) { respondError(response, next, parsed.error); return; }
  try {
    response.json({
      success: true,
      message: 'Transfer-credit requests retrieved.',
      data: await listTransferRequests({ status, applicationId: parsed?.data }),
    });
  } catch (error) { respondError(response, next, error); }
});

router.get('/admin/admissions/transfer-credit/requests/:requestId', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  if (requestId == null) return;
  try {
    const transfer = await getTransferRequestById(requestId);
    if (!transfer) {
      response.status(404).json({ success: false, message: 'Transfer-credit request not found.', errors: [] });
      return;
    }
    response.json({ success: true, message: 'Transfer-credit request retrieved.', data: transfer });
  } catch (error) { respondError(response, next, error); }
});

router.get('/admin/admissions/applications/:id/credit-transfer', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    response.json({
      success: true,
      message: 'Transfer-credit record retrieved.',
      data: await getTransferRequest(applicationId),
    });
  } catch (error) { respondError(response, next, error); }
});

router.post('/admin/admissions/applications/:id/credit-transfer', requirePermission('admission.transfer_credit.evaluate'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = createRequest.safeParse(request.body);
  if (applicationId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => createTransferRequest({
    applicationId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.get('/admin/admissions/transfer-credit/policies/:programId', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const programId = parseId(request, response, 'programId');
  if (programId == null) return;
  try {
    response.json({ success: true, message: 'Transfer-credit policy retrieved.', data: await getTransferCreditPolicy(programId) });
  } catch (error) { respondError(response, next, error); }
});

router.put('/admin/admissions/transfer-credit/policies/:programId', requirePermission('admission.transfer_credit.policy.manage'), async (request, response, next) => {
  const programId = parseId(request, response, 'programId');
  const body = policyInput.safeParse(request.body);
  if (programId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => saveTransferCreditPolicy({
    programId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }));
});

router.post('/admin/admissions/transfer-credit/requests/:requestId/lines', requirePermission('admission.transfer_credit.evaluate'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const body = transferLine.safeParse(request.body);
  if (requestId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => addTransferLine({ requestId, values: body.data, transaction }), 201);
});

router.patch('/admin/admissions/transfer-credit/requests/:requestId/lines/:lineId', requirePermission('admission.transfer_credit.evaluate'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const lineId = parseId(request, response, 'lineId');
  const body = transferLine.partial().strict().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (requestId == null || lineId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => updateTransferLine({ requestId, lineId, values: body.data, transaction }));
});

router.delete('/admin/admissions/transfer-credit/requests/:requestId/lines/:lineId', requirePermission('admission.transfer_credit.evaluate'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const lineId = parseId(request, response, 'lineId');
  if (requestId == null || lineId == null) return;
  await mutate(response, next, async (transaction) => {
    await removeTransferLine({ requestId, lineId, transaction });
    return { deleted: true };
  });
});

router.post('/admin/admissions/transfer-credit/requests/:requestId/evaluate', requirePermission('admission.transfer_credit.evaluate'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const body = evaluateRequest.safeParse(request.body);
  if (requestId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => evaluateTransferRequest({
    requestId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }));
});

router.post('/admin/admissions/transfer-credit/requests/:requestId/approve', requirePermission('admission.transfer_credit.approve'), async (request, response, next) => {
  const requestId = parseId(request, response, 'requestId');
  const body = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (requestId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => decideTransferRequest({
    requestId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }));
});

router.post('/admin/admissions/credit-transfer/:id/decision', requirePermission('admission.transfer_credit.approve'), async (request, response, next) => {
  const requestId = parseId(request, response, 'id');
  const body = z.object({
    decision: z.enum(['APPROVE', 'PARTIALLY_APPROVE', 'REJECT']),
    notes: z.string().max(2000).nullable().optional(),
  }).strict().safeParse(request.body);
  if (requestId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => decideTransferRequest({
    requestId,
    decision: body.data.decision === 'REJECT' ? 'REJECT' : 'APPROVE',
    note: body.data.notes ?? '',
    actorId: actorId(request),
    transaction,
  }));
});

router.post('/student/applications/:id/transfer-credit/lines/:lineId/reevaluation', requireAdmissionAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const lineId = parseId(request, response, 'lineId');
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (applicationId == null || lineId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  const applicantAccountId = accountId(request);
  if (applicantAccountId == null) {
    response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] });
    return;
  }
  await mutate(response, next, (transaction) => requestTransferReevaluation({
    applicationId,
    admissionAccountId: applicantAccountId,
    lineId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.post('/admin/admissions/transfer-credit/lines/:lineId/reevaluation/decision', requirePermission('admission.transfer_credit.reevaluate'), async (request, response, next) => {
  const lineId = parseId(request, response, 'lineId');
  const body = reevalDecision.safeParse(request.body);
  if (lineId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  await mutate(response, next, (transaction) => decideTransferReevaluation({
    lineId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }));
});

router.get('/admin/admissions/applications/:id/reapplication-history', requirePermission('admission.transfer_credit.view'), async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  if (applicationId == null) return;
  try {
    response.json({ success: true, message: 'Previous applications retrieved.', data: await reapplicationHistory(applicationId) });
  } catch (error) { respondError(response, next, error); }
});

router.get('/applicant/applications/:id/transfer-credit', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const applicantAccountId = accountId(request);
  if (applicationId == null) return;
  if (applicantAccountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  try {
    response.json({
      success: true,
      message: 'Transfer-credit record retrieved.',
      data: await getTransferRequest(applicationId, applicantAccountId),
    });
  } catch (error) { respondError(response, next, error); }
});

router.post('/applicant/applications/:id/transfer-credit', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const body = createRequest.safeParse(request.body);
  const applicantAccountId = accountId(request);
  if (applicationId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  if (applicantAccountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await mutate(response, next, (transaction) => createTransferRequest({
    applicationId,
    admissionAccountId: applicantAccountId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.post('/applicant/applications/:id/transfer-credit/lines/:lineId/reevaluation', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const lineId = parseId(request, response, 'lineId');
  const body = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  const applicantAccountId = accountId(request);
  if (applicationId == null || lineId == null || !body.success) {
    if (!body.success) respondError(response, next, body.error);
    return;
  }
  if (applicantAccountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await mutate(response, next, (transaction) => requestTransferReevaluation({
    applicationId,
    admissionAccountId: applicantAccountId,
    lineId,
    ...body.data,
    actorId: actorId(request),
    transaction,
  }), 201);
});

router.get('/applicant/applications/:id/reapplication-history', requireApplicantAuth, async (request, response, next) => {
  const applicationId = parseId(request, response, 'id');
  const applicantAccountId = accountId(request);
  if (applicationId == null) return;
  if (applicantAccountId == null) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  try {
    response.json({
      success: true,
      message: 'Previous applications retrieved.',
      data: await reapplicationHistory(applicationId, applicantAccountId),
    });
  } catch (error) { respondError(response, next, error); }
});

export default router;
