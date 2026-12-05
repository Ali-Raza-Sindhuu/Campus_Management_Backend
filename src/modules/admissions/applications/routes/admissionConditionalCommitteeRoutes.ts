import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { Op } from 'sequelize';
import { z } from 'zod';
import { AdmissionApplication, AdmissionSession } from '../../../../models/index.js';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { requireApplicantAuth, requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionCommitteeError,
  assignCommitteeReview,
  consolidateCommitteeReview,
  decideCommitteeReview,
  declareReviewerConflict,
  getCommitteeReview,
  getRefereeInvitation,
  inviteReferee,
  listEligibleSupervisors,
  matchSupervisor,
  scoreCommitteeReview,
  setCommitteeRubric,
  setSupervisorEligibility,
  submitRefereeLetter,
} from '../services/admissionCommitteeService.js';
import {
  AdmissionDeferralError,
  decideAdmissionDeferral,
  expireUnusedDeferrals,
  listAdmissionDeferrals,
  requestAdmissionDeferral,
} from '../services/admissionDeferralService.js';
import {
  ConditionalOfferError,
  createOfferCondition,
  deleteOfferCondition,
  listConditions,
  resolveOfferCondition,
  submitOfferCondition,
  updateOfferCondition,
} from '../services/conditionalOfferService.js';
import { AdmissionOfferError } from '../services/admissionOfferService.js';
import {
  AdmissionCommitteeReview,
  AdmissionCondition,
  AdmissionRefereeInvitation,
} from '../../student-records/models/admissionManagement.js';

const router = Router();
const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().positive().default(1);
const pageSize = z.coerce.number().int().min(1).max(200).default(50);
const adminRefereeLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', errors: [] }),
});

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionCommitteeError
    || error instanceof AdmissionDeferralError
    || error instanceof ConditionalOfferError
    || error instanceof AdmissionOfferError) {
    response.status(error.status).json({ success: false, message: error.message, errors: [] });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues });
    return;
  }
  next(error);
}

async function respond<T>(
  response: Response,
  next: NextFunction,
  work: () => Promise<T>,
  status = 200,
): Promise<void> {
  try {
    response.status(status).json({ success: true, message: 'Request completed.', data: await work() });
  } catch (error) {
    sendError(response, next, error);
  }
}

router.use('/admin/admissions', requireAuth);

router.get('/admin/admissions/applications/:applicationId/conditions', requirePermission('admission.conditional_offer.view'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  await respond(response, next, () => listConditions({ applicationId: applicationId.data }));
});

router.get('/admin/admissions/offers/:offerId/conditions', requirePermission('admission.conditional_offer.view'), async (request, response, next) => {
  const offerId = id.safeParse(request.params.offerId);
  if (!offerId.success) { sendError(response, next, offerId.error); return; }
  await respond(response, next, () => listConditions({ offerId: offerId.data }));
});

router.post('/admin/admissions/applications/:applicationId/conditions', requirePermission('admission.conditional_offer.manage'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    offerId: id.optional(),
    conditionType: z.enum(['RESULT_PENDING', 'EQUIVALENCE_CERTIFICATE', 'ENGLISH_PROFICIENCY', 'VISA', 'HEC_NOC', 'EMBASSY_NOC', 'MEDICAL_CLEARANCE', 'GUARDIAN_UNDERTAKING', 'SIGNED_UNDERTAKING', 'DOCUMENT_ORIGINALS', 'OTHER']),
    title: z.string().trim().min(1).max(180),
    description: z.string().max(5000).nullable().optional(),
    requiredBefore: z.enum(['OFFER', 'ENROLLMENT', 'CLASSES_START']),
    deadline: z.string().date().nullable().optional(),
    verifierId: id.nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findByPk(applicationId.data);
    if (!application) throw new ConditionalOfferError(404, 'Application not found.');
    const { offerId: requestedOfferId, ...conditionFields } = body.data;
    let offerId = requestedOfferId;
    if (!offerId) {
      const activeOffer = await (await import('../models/admissionWorkflow.js')).AdmissionOffer.findOne({
        where: { applicationId: application.id, status: { [Op.in]: ['ISSUED', 'ACCEPTED_PENDING_FEE', 'ACCEPTED', 'CONFIRMED'] } },
        order: [['id', 'DESC']],
      });
      offerId = activeOffer?.id;
    }
    if (offerId) {
      return createOfferCondition({ applicationId: application.id, offerId, ...conditionFields, actorId: actorId(request) });
    }
    return sequelize.transaction(async (transaction) => {
      const condition = await AdmissionCondition.create({
        applicationId: application.id,
        conditionType: conditionFields.conditionType,
        title: conditionFields.title,
        description: conditionFields.description ?? null,
        requiredBefore: conditionFields.requiredBefore,
        deadline: conditionFields.deadline ?? null,
        verifierId: conditionFields.verifierId ?? null,
        status: 'PENDING',
        autoGenerated: false,
        createdBy: actorId(request),
      }, { transaction });
      await audit(actorId(request), 'ADMISSION_CONDITION_CREATED', 'AdmissionCondition', condition.id, {}, transaction);
      return condition;
    });
  }, 201);
});

router.patch('/admin/admissions/conditions/:conditionId', requirePermission('admission.conditional_offer.verify'), async (request, response, next) => {
  const conditionId = id.safeParse(request.params.conditionId);
  const body = z.object({
    action: z.enum(['SUBMIT', 'VERIFY', 'WAIVE', 'FAIL', 'EXTEND']),
    reason: z.string().trim().max(2000).optional(),
    deadline: z.string().date().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!conditionId.success || !body.success) { sendError(response, next, !conditionId.success ? conditionId.error : body.error); return; }
  await respond(response, next, async () => {
    if (body.data.action === 'SUBMIT') return submitOfferCondition({ conditionId: conditionId.data, actorId: actorId(request) });
    if (body.data.action === 'EXTEND') {
      if (!body.data.reason || !body.data.deadline) throw new ConditionalOfferError(422, 'A reason and new deadline are required.');
      const condition = await AdmissionCondition.findByPk(conditionId.data);
      if (!condition) throw new ConditionalOfferError(404, 'Condition not found.');
      const previousDeadline = condition.deadline ? String(condition.deadline).slice(0, 10) : new Date().toISOString().slice(0, 10);
      if (body.data.deadline <= previousDeadline) throw new ConditionalOfferError(422, 'The extended deadline must be later than the current deadline.');
      return updateOfferCondition({
        conditionId: conditionId.data,
        changes: { deadline: body.data.deadline, resolutionNotes: `Extended: ${body.data.reason}` },
        actorId: actorId(request),
      });
    }
    return resolveOfferCondition({
      conditionId: conditionId.data,
      action: body.data.action,
      note: body.data.reason,
      actorId: actorId(request),
    });
  });
});

router.delete('/admin/admissions/conditional-offers/conditions/:conditionId', requirePermission('admission.conditional_offer.manage'), async (request, response, next) => {
  const conditionId = id.safeParse(request.params.conditionId);
  if (!conditionId.success) { sendError(response, next, conditionId.error); return; }
  await respond(response, next, async () => {
    await deleteOfferCondition(conditionId.data, actorId(request));
    return { deleted: true };
  });
});

router.patch('/admin/admissions/conditional-offers/conditions/:conditionId', requirePermission('admission.conditional_offer.manage'), async (request, response, next) => {
  const conditionId = id.safeParse(request.params.conditionId);
  const body = z.object({
    title: z.string().trim().min(1).max(180).optional(),
    description: z.string().max(5000).nullable().optional(),
    requiredBefore: z.enum(['OFFER', 'ENROLLMENT', 'CLASSES_START']).optional(),
    deadline: z.string().date().nullable().optional(),
    verifierId: id.nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!conditionId.success || !body.success) { sendError(response, next, !conditionId.success ? conditionId.error : body.error); return; }
  await respond(response, next, () => updateOfferCondition({ conditionId: conditionId.data, changes: body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/applications/:applicationId/deferrals', requirePermission('admission.deferral.request'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ toSessionId: id, reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  await respond(response, next, () => requestAdmissionDeferral({
    applicationId: applicationId.data,
    targetSessionId: body.data.toSessionId,
    reason: body.data.reason,
    actorId: actorId(request),
  }), 201);
});

router.post('/admin/admissions/applications/:applicationId/deferments', requirePermission('admission.deferment.request'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({
    toSessionId: id,
    reason: z.string().trim().min(1).max(4000),
    expiresAt: z.string().datetime().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  await respond(response, next, () => requestAdmissionDeferral({
    applicationId: applicationId.data,
    targetSessionId: body.data.toSessionId,
    reason: body.data.reason,
    actorId: actorId(request),
  }), 201);
});

router.get('/admin/admissions/deferrals', requirePermission('admission.deferral.view'), async (request, response, next) => {
  const query = z.object({ status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'EXPIRED']).optional(), page, pageSize }).strict().safeParse(request.query);
  if (!query.success) { sendError(response, next, query.error); return; }
  await respond(response, next, () => listAdmissionDeferrals(query.data));
});

router.post('/admin/admissions/deferrals/:deferralId/decision', requirePermission('admission.deferral.decide'), async (request, response, next) => {
  const deferralId = id.safeParse(request.params.deferralId);
  const body = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body ?? {});
  if (!deferralId.success || !body.success) { sendError(response, next, !deferralId.success ? deferralId.error : body.error); return; }
  await respond(response, next, () => decideAdmissionDeferral({ deferralId: deferralId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/deferments/:deferralId/decision', requirePermission('admission.deferment.approve'), async (request, response, next) => {
  const deferralId = id.safeParse(request.params.deferralId);
  const body = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body ?? {});
  if (!deferralId.success || !body.success) { sendError(response, next, !deferralId.success ? deferralId.error : body.error); return; }
  await respond(response, next, () => decideAdmissionDeferral({ deferralId: deferralId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/deferrals/expire', requirePermission('admission.deferral.decide'), async (_request, response, next) => {
  await respond(response, next, async () => {
    const { sequelize } = await import('../../../../db/connection.js');
    return sequelize.transaction((transaction) => expireUnusedDeferrals(transaction));
  });
});

router.post('/admin/admissions/deferrals/:deferralId/complete', requirePermission('admission.deferral.decide'), async (_request, _response, next) => {
  sendError(_response, next, new AdmissionDeferralError(409, 'Deferrals complete automatically when the target-cycle offer is accepted.'));
});

router.get('/admin/admissions/cycles/:cycleId/deferral-policy', requirePermission('admission.deferral.view'), async (request, response, next) => {
  const cycleId = id.safeParse(request.params.cycleId);
  if (!cycleId.success) { sendError(response, next, cycleId.error); return; }
  await respond(response, next, async () => {
    const cycle = await AdmissionSession.findByPk(cycleId.data);
    if (!cycle) throw new AdmissionDeferralError(404, 'Admission cycle not found.');
    return {
      cycleId: cycle.id,
      deferralRequestDeadline: cycle.deferralRequestDeadline,
      maximumDeferralMonths: cycle.maximumDeferralMonths,
      maximumDeferrals: cycle.maximumDeferrals,
    };
  });
});

router.put('/admin/admissions/cycles/:cycleId/deferral-policy', requirePermission('admission.deferral.policy.manage'), async (request, response, next) => {
  const cycleId = id.safeParse(request.params.cycleId);
  const body = z.object({
    deferralRequestDeadline: z.string().date().nullable(),
    maximumDeferralMonths: z.number().int().min(1).max(60),
    maximumDeferrals: z.number().int().min(1).max(3),
  }).strict().safeParse(request.body ?? {});
  if (!cycleId.success || !body.success) { sendError(response, next, !cycleId.success ? cycleId.error : body.error); return; }
  await respond(response, next, async () => {
    return sequelize.transaction(async (transaction) => {
      const cycle = await AdmissionSession.findByPk(cycleId.data, { transaction, lock: transaction.LOCK.UPDATE });
      if (!cycle) throw new AdmissionDeferralError(404, 'Admission cycle not found.');
      if (body.data.deferralRequestDeadline && cycle.enrollmentDeadline
        && body.data.deferralRequestDeadline > String(cycle.enrollmentDeadline).slice(0, 10)) {
        throw new AdmissionDeferralError(422, 'The deferral request deadline cannot be after the cycle enrollment deadline.');
      }
      await cycle.update(body.data, { transaction });
      await audit(actorId(request), 'ADMISSION_DEFERRAL_POLICY_UPDATED', 'AdmissionSession', cycle.id, body.data, transaction);
      return cycle;
    });
  });
});

router.put('/admin/admissions/offerings/:offeringId/committee-rubric', requirePermission('admission.committee_review.assign'), async (request, response, next) => {
  const offeringId = id.safeParse(request.params.offeringId);
  const body = z.object({
    criteria: z.array(z.object({ code: z.string().trim().min(2).max(40), label: z.string().trim().min(1).max(120), weight: z.number().gt(0).max(100) }).strict()).min(1).max(12),
    isHolisticReview: z.boolean().default(true),
  }).strict().safeParse(request.body ?? {});
  if (!offeringId.success || !body.success) { sendError(response, next, !offeringId.success ? offeringId.error : body.error); return; }
  await respond(response, next, () => setCommitteeRubric({ offeringId: offeringId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/applications/:applicationId/committee-review', requirePermission('admission.committee_review.assign'), async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ offeringId: id, employeeIds: z.array(id).min(1).max(20) }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  await respond(response, next, () => assignCommitteeReview({ applicationId: applicationId.data, ...body.data, actorId: actorId(request) }), 201);
});

router.get('/admin/admissions/committee-reviews/:reviewId', requirePermission('admission.committee_review.view'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  if (!reviewId.success) { sendError(response, next, reviewId.error); return; }
  await respond(response, next, () => getCommitteeReview(reviewId.data));
});

router.post('/admin/admissions/committee-reviews/:reviewId/conflict', requirePermission('admission.committee_review.conflict'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  const body = z.object({ note: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body ?? {});
  if (!reviewId.success || !body.success) { sendError(response, next, !reviewId.success ? reviewId.error : body.error); return; }
  await respond(response, next, () => declareReviewerConflict({ reviewId: reviewId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/committee-reviews/:reviewId/scores', requirePermission('admission.committee_review.score'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  const body = z.object({ scores: z.record(z.string(), z.number().min(0).max(100)), comments: z.string().max(5000).nullable().optional() }).strict().safeParse(request.body ?? {});
  if (!reviewId.success || !body.success) { sendError(response, next, !reviewId.success ? reviewId.error : body.error); return; }
  await respond(response, next, () => scoreCommitteeReview({ reviewId: reviewId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/committee-reviews/:reviewId/consolidate', requirePermission('admission.committee_review.decide'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  if (!reviewId.success) { sendError(response, next, reviewId.error); return; }
  await respond(response, next, () => consolidateCommitteeReview(reviewId.data, actorId(request)));
});

router.post('/admin/admissions/committee-reviews/:reviewId/decision', requirePermission('admission.committee_review.decide'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  const body = z.object({ decision: z.enum(['ACCEPT', 'REJECT', 'DEFER']), note: z.string().trim().min(1).max(3000) }).strict().safeParse(request.body ?? {});
  if (!reviewId.success || !body.success) { sendError(response, next, !reviewId.success ? reviewId.error : body.error); return; }
  await respond(response, next, () => decideCommitteeReview({ reviewId: reviewId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admin/admissions/committee-reviews/:reviewId/referees', requirePermission('admission.referee.invite'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  const body = z.object({
    refereeName: z.string().trim().min(1).max(150),
    email: z.string().trim().email().max(190),
    relationship: z.string().trim().max(120).nullable().optional(),
    expiresAt: z.string().datetime({ offset: true }),
  }).strict().safeParse(request.body ?? {});
  if (!reviewId.success || !body.success) { sendError(response, next, !reviewId.success ? reviewId.error : body.error); return; }
  await respond(response, next, () => inviteReferee({ reviewId: reviewId.data, ...body.data, expiresAt: new Date(body.data.expiresAt), actorId: actorId(request) }), 201);
});

router.put('/admin/admissions/supervisors/:employeeId/eligibility', requirePermission('admission.supervisor.manage'), async (request, response, next) => {
  const employeeId = id.safeParse(request.params.employeeId);
  const body = z.object({
    eligible: z.boolean(),
    maximumSupervisions: z.number().int().min(0).max(100),
    programIds: z.array(id).nullable().optional(),
  }).strict().safeParse(request.body ?? {});
  if (!employeeId.success || !body.success) { sendError(response, next, !employeeId.success ? employeeId.error : body.error); return; }
  await respond(response, next, () => setSupervisorEligibility({ employeeId: employeeId.data, ...body.data, actorId: actorId(request) }));
});

router.get('/admin/admissions/programs/:programId/supervisors', requirePermission('admission.committee_review.view'), async (request, response, next) => {
  const programId = id.safeParse(request.params.programId);
  if (!programId.success) { sendError(response, next, programId.error); return; }
  await respond(response, next, () => listEligibleSupervisors(programId.data));
});

router.post('/admin/admissions/committee-reviews/:reviewId/supervisor', requirePermission('admission.supervisor.manage'), async (request, response, next) => {
  const reviewId = id.safeParse(request.params.reviewId);
  const body = z.object({ employeeId: id }).strict().safeParse(request.body ?? {});
  if (!reviewId.success || !body.success) { sendError(response, next, !reviewId.success ? reviewId.error : body.error); return; }
  await respond(response, next, () => matchSupervisor({ reviewId: reviewId.data, ...body.data, actorId: actorId(request) }));
});

router.post('/admissions/referees/:token', adminRefereeLimit, async (request, response, next) => {
  const params = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(request.params);
  const body = z.object({ letter: z.string().trim().min(50).max(20000) }).strict().safeParse(request.body ?? {});
  if (!params.success || !body.success) { sendError(response, next, !params.success ? params.error : body.error); return; }
  await respond(response, next, async () => {
    await submitRefereeLetter(params.data.token, body.data.letter);
    return { submitted: true };
  }, 201);
});

router.get('/admissions/referees/:token', adminRefereeLimit, async (request, response, next) => {
  const params = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(request.params);
  if (!params.success) { sendError(response, next, params.error); return; }
  await respond(response, next, () => getRefereeInvitation(params.data.token));
});

router.use('/student/applications', requireApplicantAuth);

router.get('/student/applications/:applicationId/deferrals', async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  const accountId = request.admissionAccount?.id;
  if (!accountId) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId.data, admissionAccountId: accountId } });
    if (!application) throw new AdmissionDeferralError(404, 'Application not found.');
    return listAdmissionDeferrals({ applicationId: application.id, page: 1, pageSize: 50 });
  });
});

router.post('/student/applications/:applicationId/deferrals', async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ toSessionId: id, reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body ?? {});
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  const account = request.admissionAccount;
  if (!account) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, () => requestAdmissionDeferral({
    applicationId: applicationId.data,
    targetSessionId: body.data.toSessionId,
    reason: body.data.reason,
    actorId: account.userId,
    admissionAccountId: account.id,
  }), 201);
});

router.get('/applicant/applications/:applicationId/conditions', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = request.admissionAccount?.id;
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!accountId) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId.data, admissionAccountId: accountId } });
    if (!application) throw new ConditionalOfferError(404, 'Application not found.');
    const conditions = await listConditions({ applicationId: application.id });
    return conditions.map((condition) => ({
      id: condition.id,
      conditionType: condition.conditionType,
      title: condition.title,
      description: condition.description,
      requiredBefore: condition.requiredBefore,
      deadline: condition.deadline,
      status: condition.status,
      supportingDocumentIds: condition.supportingDocumentIds ?? [],
      resolvedAt: condition.resolvedAt,
      resolutionNotes: condition.resolutionNotes,
    }));
  });
});

router.post('/applicant/applications/:applicationId/conditions/:conditionId/submit', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const conditionId = id.safeParse(request.params.conditionId);
  const body = z.object({ documentIds: z.array(id).min(1).max(20) }).strict().safeParse(request.body ?? {});
  const account = request.admissionAccount;
  if (!applicationId.success || !conditionId.success || !body.success) {
    sendError(response, next, !applicationId.success ? applicationId.error : !conditionId.success ? conditionId.error : body.error);
    return;
  }
  if (!account) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId.data, admissionAccountId: account.id } });
    if (!application) throw new ConditionalOfferError(404, 'Application not found.');
    const condition = await AdmissionCondition.findOne({ where: { id: conditionId.data, applicationId: application.id } });
    if (!condition) throw new ConditionalOfferError(404, 'Condition not found.');
    return submitOfferCondition({
      conditionId: condition.id,
      actorId: account.userId,
      documentIds: body.data.documentIds,
    });
  });
});

router.get('/applicant/applications/:applicationId/deferrals', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = request.admissionAccount?.id;
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!accountId) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId.data, admissionAccountId: accountId } });
    if (!application) throw new AdmissionDeferralError(404, 'Application not found.');
    return listAdmissionDeferrals({ applicationId: application.id, page: 1, pageSize: 50 });
  });
});

router.post('/applicant/applications/:applicationId/deferrals', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const body = z.object({ targetSessionId: id, reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body ?? {});
  const account = request.admissionAccount;
  if (!applicationId.success || !body.success) { sendError(response, next, !applicationId.success ? applicationId.error : body.error); return; }
  if (!account) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, () => requestAdmissionDeferral({
    applicationId: applicationId.data,
    targetSessionId: body.data.targetSessionId,
    reason: body.data.reason,
    actorId: account.userId,
    admissionAccountId: account.id,
  }), 201);
});

router.get('/applicant/applications/:applicationId/referee-invitations', requireApplicantAuth, async (request, response, next) => {
  const applicationId = id.safeParse(request.params.applicationId);
  const accountId = request.admissionAccount?.id;
  if (!applicationId.success) { sendError(response, next, applicationId.error); return; }
  if (!accountId) { response.status(401).json({ success: false, message: 'Applicant authentication is required.', errors: [] }); return; }
  await respond(response, next, async () => {
    const application = await AdmissionApplication.findOne({ where: { id: applicationId.data, admissionAccountId: accountId } });
    if (!application) throw new AdmissionCommitteeError(404, 'Application not found.');
    const reviews = await AdmissionCommitteeReview.findAll({ where: { applicationId: application.id }, attributes: ['id'] });
    if (!reviews.length) return [];
    const invitations = await AdmissionRefereeInvitation.findAll({
      where: { reviewId: reviews.map((review) => review.id) },
      attributes: ['id', 'refereeName', 'relationship', 'status', 'expiresAt', 'submittedAt'],
      order: [['id', 'DESC']],
    });
    return invitations.map((invitation) => ({
      id: invitation.id,
      refereeName: invitation.refereeName,
      relationship: invitation.relationship,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      submittedAt: invitation.submittedAt,
    }));
  });
});

export default router;
