import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../lib/hrHttp.js';
import {
  HrRequisition,
  HrCandidate,
  HrInterviewRound,
  HrInterviewPanelist,
  HrInterviewScore,
  HrOffer,
  HrStaffingNorm,
  HrOnboardingTask,
  HrOnboardingTemplate,
} from '../../models/hr/recruitment.js';
import { checkStaffingNorm, hireCandidate } from '../../services/hr/recruitmentService.js';
import { HrError } from '../../services/hr/hrErrors.js';
import { audit } from '../../services/hr/audit.js';

// ---- STAFFING NORMS ----
export async function listStaffingNormsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrStaffingNorm.findAll({ order: [['effectiveFrom', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createStaffingNormHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      scopeType: z.enum(['UNIVERSITY', 'DEPARTMENT', 'PROGRAMME']),
      scopeId: z.number().int().positive().optional(),
      normType: z.enum(['STUDENT_FACULTY_RATIO', 'PHD_SHARE_MIN', 'VISITING_SHARE_MAX']),
      value: z.number().positive(),
      effectiveFrom: z.string().date(),
      effectiveUntil: z.string().date().optional(),
      enforcementMode: z.enum(['ADVISORY', 'STRICT']).optional(),
      sourceNote: z.string().optional(),
    }).strict(),
    request.body
  );

  const norm = await HrStaffingNorm.create(data);
  created(response, 'Staffing norm created', norm.toJSON());
}

// ---- REQUISITIONS ----
export async function listRequisitionsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrRequisition.findAll({ order: [['createdAt', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      designationId: z.number().int().positive(),
      positionId: z.number().int().positive().nullable().optional(),
      departmentId: z.number().int().positive().nullable().optional(),
      academicUnitId: z.number().int().positive().nullable().optional(),
      officeId: z.number().int().positive().nullable().optional(),
      requestedPositions: z.number().int().min(1).optional(),
      employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
      justification: z.string().min(5),
      requiredRank: z.string().optional(),
      disciplineGroup: z.string().optional(),
      closesOn: z.string().date().optional(),
    }).strict(),
    request.body
  );

  const staffing = await checkStaffingNorm(data.departmentId);
  const reqNum = `REQ-${Date.now().toString().slice(-6)}`;

  const requisition = await HrRequisition.create({
    ...data,
    requisitionNumber: reqNum,
    status: 'DRAFT',
    requestedBy: request.authenticatedUser?.id ?? null,
    staffingSnapshot: staffing.snapshot,
  });

  created(response, 'Requisition created', requisition.toJSON());
}

export async function approveRequisitionHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const req = await HrRequisition.findByPk(id);
  if (!req) throw new HrError('Requisition not found', 404);

  if (req.requestedBy && req.requestedBy === request.authenticatedUser?.id) {
    throw new HrError('Separation of duties: approver must differ from requester', 403);
  }

  await req.update({
    status: 'OPEN',
    approvedBy: request.authenticatedUser?.id ?? null,
    approvedAt: new Date(),
  });

  ok(response, 'Requisition approved and opened', req.toJSON());
}

// ---- CANDIDATES ----
export async function listCandidatesHandler(request: Request, response: Response): Promise<void> {
  const requisitionId = request.query.requisitionId ? Number(request.query.requisitionId) : undefined;
  const where: Record<string, any> = {};
  if (requisitionId) where.requisitionId = requisitionId;
  const rows = await HrCandidate.findAll({ where, order: [['createdAt', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createCandidateHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      requisitionId: z.number().int().positive(),
      firstName: z.string().min(1).max(80),
      lastName: z.string().min(1).max(80),
      cnic: z.string().optional(),
      email: z.string().email(),
      phone: z.string().optional(),
      nationality: z.string().length(2).optional(),
      source: z.string().optional(),
      profile: z.record(z.string(), z.any()).optional(),
    }).strict(),
    request.body
  );

  const candidate = await HrCandidate.create({ ...data, status: 'APPLIED' });
  created(response, 'Candidate applied', candidate.toJSON());
}

export async function updateCandidateStatusHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status } = parseBody(
    z.object({
      status: z.enum([
        'APPLIED',
        'SCREENED_OUT',
        'SHORTLISTED',
        'INTERVIEWING',
        'SELECTED',
        'OFFERED',
        'OFFER_ACCEPTED',
        'OFFER_DECLINED',
        'REJECTED',
        'WITHDRAWN',
      ]),
    }).strict(),
    request.body
  );

  const candidate = await HrCandidate.findByPk(id);
  if (!candidate) throw new HrError('Candidate not found', 404);

  await candidate.update({ status });
  ok(response, `Candidate status updated to ${status}`, candidate.toJSON());
}

// ---- INTERVIEWS ----
export async function scheduleInterviewRoundHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const data = parseBody(
    z.object({
      roundNo: z.number().int().min(1).optional(),
      scheduledAt: z.string(),
      mode: z.enum(['IN_PERSON', 'ONLINE', 'HYBRID']).optional(),
      panelistEmployeeIds: z.array(z.number().int().positive()).min(1),
    }).strict(),
    request.body
  );

  const round = await HrInterviewRound.create({
    candidateId,
    roundNo: data.roundNo ?? 1,
    scheduledAt: new Date(data.scheduledAt),
    mode: data.mode ?? 'IN_PERSON',
    status: 'SCHEDULED',
  });

  for (const empId of data.panelistEmployeeIds) {
    await HrInterviewPanelist.create({ roundId: round.id as number, employeeId: empId });
  }

  created(response, 'Interview scheduled', round.toJSON());
}

export async function listInterviewRoundsHandler(request: Request, response: Response): Promise<void> {
  const candidateId = request.query.candidateId ? Number(request.query.candidateId) : undefined;
  const where: Record<string, unknown> = {};
  if (candidateId) where.candidateId = candidateId;
  const rounds = await HrInterviewRound.findAll({ where, order: [['scheduledAt', 'DESC']] });
  ok(response, 'OK', rounds.map((round) => round.toJSON()));
}

export async function submitInterviewScoreHandler(request: Request, response: Response): Promise<void> {
  const roundId = paramId(request, 'roundId');
  const data = parseBody(
    z.object({
      panelistEmployeeId: z.number().int().positive(),
      criteria: z.record(z.string(), z.any()).optional(),
      totalScore: z.number().min(0).max(100),
      recommendation: z.enum(['STRONG_HIRE', 'HIRE', 'RESERVE', 'REJECT']),
      notes: z.string().optional(),
    }).strict(),
    request.body
  );

  // Validate panelist membership
  const panelist = await HrInterviewPanelist.findOne({
    where: { roundId, employeeId: data.panelistEmployeeId },
  });
  if (!panelist) throw new HrError('Employee is not listed as a panelist for this round', 403);

  const score = await HrInterviewScore.create({
    roundId,
    panelistEmployeeId: data.panelistEmployeeId,
    criteria: data.criteria,
    totalScore: data.totalScore,
    recommendation: data.recommendation,
    notes: data.notes ?? null,
  });

  created(response, 'Score submitted', score.toJSON());
}

// ---- OFFERS ----
export async function listOffersHandler(request: Request, response: Response): Promise<void> {
  const candidateId = request.query.candidateId ? Number(request.query.candidateId) : undefined;
  const where: Record<string, unknown> = {};
  if (candidateId) where.candidateId = candidateId;
  const offers = await HrOffer.findAll({ where, order: [['createdAt', 'DESC']] });
  ok(response, 'OK', offers.map((offer) => offer.toJSON()));
}

export async function createOfferHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const data = parseBody(
    z.object({
      designationId: z.number().int().positive(),
      gradeId: z.number().int().positive().nullable().optional(),
      startDate: z.string().date(),
      expiresOn: z.string().date(),
      proposedSalary: z.number().min(0).optional(),
    }).strict(),
    request.body
  );

  const offer = await HrOffer.create({ ...data, candidateId, status: 'ISSUED' });
  created(response, 'Offer issued', offer.toJSON());
}

export async function acceptOfferHandler(request: Request, response: Response): Promise<void> {
  const offerId = paramId(request, 'offerId');
  const offer = await HrOffer.findByPk(offerId);
  if (!offer) throw new HrError('Offer not found', 404);

  await offer.update({ status: 'ACCEPTED' });
  await HrCandidate.update({ status: 'OFFER_ACCEPTED' }, { where: { id: offer.candidateId } });

  ok(response, 'Offer accepted', offer.toJSON());
}

// ---- HIRE CANDIDATE ----
export async function hireCandidateHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const { templateCode, createAccount } = parseBody(
    z.object({
      templateCode: z.string().optional(),
      createAccount: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const result = await hireCandidate(
    candidateId,
    templateCode,
    createAccount ?? true,
    request.authenticatedUser?.id ?? null
  );

  created(response, 'Candidate hired successfully', result);
}

export async function listOnboardingTasksHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const rows = await HrOnboardingTask.findAll({
    where: employeeId ? { employeeId } : {},
    order: [['dueDate', 'ASC']],
  });
  ok(response, 'Onboarding tasks retrieved', rows.map((row) => row.toJSON()));
}

export async function createOnboardingTaskHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    employeeId: z.number().int().positive(),
    task: z.string().trim().min(1).max(255),
    ownerRole: z.string().trim().min(1).max(60),
    dueDate: z.string().date().nullable().optional(),
  }).strict(), request.body);
  const task = await HrOnboardingTask.create({ ...data, status: 'PENDING' });
  await audit(request.authenticatedUser?.id ?? null, 'HR_ONBOARDING_TASK_CREATED', 'HrOnboardingTask', task.id as number, { employeeId: data.employeeId });
  created(response, 'Onboarding task created', task.toJSON());
}

export async function updateOnboardingTaskHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status } = parseBody(z.object({ status: z.enum(['PENDING', 'DONE', 'WAIVED']) }).strict(), request.body);
  const task = await HrOnboardingTask.findByPk(id);
  if (!task) throw new HrError('Onboarding task not found', 404);
  if (task.status === status) throw new HrError('Onboarding task already has that status', 409);
  await task.update({
    status,
    completedBy: status === 'DONE' ? request.authenticatedUser?.id ?? null : null,
    completedAt: status === 'DONE' ? new Date() : null,
  });
  await audit(request.authenticatedUser?.id ?? null, 'HR_ONBOARDING_TASK_STATUS_UPDATED', 'HrOnboardingTask', id, { status });
  ok(response, 'Onboarding task updated', task.toJSON());
}

export async function listOnboardingTemplatesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrOnboardingTemplate.findAll({ order: [['name', 'ASC']] });
  ok(response, 'Onboarding templates retrieved', rows.map((row) => row.toJSON()));
}

export async function createOnboardingTemplateHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    code: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(150),
    items: z.array(z.object({ task: z.string().trim().min(1).max(255), ownerRole: z.string().trim().min(1).max(60), dueDays: z.number().int().min(0).optional() }).strict()).min(1),
  }).strict(), request.body);
  const template = await HrOnboardingTemplate.create(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_ONBOARDING_TEMPLATE_CREATED', 'HrOnboardingTemplate', template.id as number, { code: data.code });
  created(response, 'Onboarding template created', template.toJSON());
}
