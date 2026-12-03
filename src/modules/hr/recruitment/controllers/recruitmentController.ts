import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ok, created, parseBody, parseQuery, paramId, pageParams, paged } from '../../access/services/hrHttp.js';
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
  HrRequisitionApprovalDecision,
  HrRequisitionApprovalChain,
  HrCandidateStageHistory,
} from '../models/recruitment.js';
import {
  hireCandidate,
  validateRequisitionReferences,
  validateRequisitionHeadcount,
  submitRequisition,
  approveRequisitionStage,
  rejectRequisition,
  returnRequisition,
  resubmitRequisition,
  cancelRequisition,
  openRequisition,
  closeRequisition,
  fillRequisition,
  getRequisitionApprovalChain,
  assertApprovalChainStages,
  listRequisitionApprovalInbox,
  getRequisitionApprovalInboxItem,
  retryRequisitionApprovalRouting,
} from '../services/recruitmentService.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import { scopeAllows } from '../../../../services/hr/scope.js';
import { todayIso } from '../../people/services/dates.js';
import { getPermissionsForRole, roleHasPermission } from '../../../../services/hr/permissionService.js';
import { HrEmployee } from '../../people/models/employee.js';
import { HrPosition } from '../../people/models/foundation.js';
import { getPositionHeadcountSnapshot } from '../../people/services/orgService.js';

async function withLiveStaffingSnapshot<T extends { positionId?: number | null; staffingSnapshot?: Record<string, unknown> | null }>(row: T): Promise<T> {
  if (row.positionId == null) return row;
  const position = await HrPosition.findByPk(Number(row.positionId), { attributes: ['sanctionedHeadcount'] });
  if (!position) return row;
  const headcount = await getPositionHeadcountSnapshot(Number(row.positionId), Number(position.sanctionedHeadcount ?? 0));
  return { ...row, staffingSnapshot: { ...(row.staffingSnapshot ?? {}), ...headcount, existingCount: headcount.filledCount, vacantPositions: headcount.availableHeadcount, pendingRequisitions: headcount.reservedCount } };
}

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
const requisitionSchema = z.object({
  designationId: z.number().int().positive(),
  gradeId: z.number().int().positive().nullable().optional(),
  positionId: z.number().int().positive().nullable().optional(),
  departmentId: z.number().int().positive().nullable().optional(),
  academicUnitId: z.number().int().positive().nullable().optional(),
  officeId: z.number().int().positive().nullable().optional(),
  requestedPositions: z.number().int().min(1).default(1),
  employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
  academicRank: z.string().trim().max(60).nullable().optional(),
  requiredRank: z.string().trim().max(60).nullable().optional(),
  requiredQualification: z.string().trim().min(1).nullable().optional(),
  requiredExperience: z.string().trim().min(1).nullable().optional(),
  requiredSkills: z.string().trim().min(1).nullable().optional(),
  vacancyRequirements: z.string().trim().min(1).nullable().optional(),
  jobResponsibilities: z.string().trim().min(1).nullable().optional(),
  justification: z.string().trim().min(5),
  disciplineGroup: z.string().trim().max(60).nullable().optional(),
  preferredJoiningDate: z.string().date().nullable().optional(),
  applicationClosingDate: z.string().date().nullable().optional(),
  closesOn: z.string().date().nullable().optional(),
  remarks: z.string().trim().max(5000).nullable().optional(),
}).strict();

function requisitionActor(request: Request) {
  return {
    id: request.authenticatedUser?.id ?? 0,
    roleName: request.authenticatedRole?.name ?? '',
    scope: request.hrScope ?? { level: 'SELF' as const, academicUnitIds: [], departmentIds: [], officeIds: [], employeeId: null },
  };
}

export async function listRequisitionsHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    status: z.enum(['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED']).optional(),
    departmentId: z.coerce.number().int().positive().optional(),
    search: z.string().trim().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  }).strict(), request.query);
  const page = pageParams(query as Record<string, unknown>, 25, 200);
  const where: Record<string, unknown> = {};
  if (query.status) where.status = query.status;
  if (query.departmentId) where.departmentId = query.departmentId;
  if (query.search) {
    where[Op.or as unknown as string] = [
      { requisitionNumber: { [Op.like]: `%${query.search}%` } },
      { justification: { [Op.like]: `%${query.search}%` } },
    ];
  }
  const scope = request.hrScope;
  if (scope && scope.level === 'DEPARTMENT') where.departmentId = { [Op.in]: scope.departmentIds };
  if (scope && scope.level === 'UNIT') where.departmentId = { [Op.in]: scope.departmentIds };
  if (scope && scope.level === 'SELF') where.requestedBy = request.authenticatedUser?.id ?? 0;
  const { rows, count } = await HrRequisition.findAndCountAll({ where, order: [['createdAt', 'DESC']], limit: page.limit, offset: page.offset });
  paged(response, 'Requisitions retrieved', await Promise.all(rows.map(async (row) => withLiveStaffingSnapshot(row.toJSON()))), count, page);
}

export async function getRequisitionHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const req = await HrRequisition.findByPk(id);
  if (!req) throw new HrError('Requisition not found', 404);
  const scope = request.hrScope;
  if (scope && !scopeAllows(scope, {
    departmentId: req.departmentId == null ? null : Number(req.departmentId),
    academicUnitId: req.academicUnitId == null ? null : Number(req.academicUnitId),
    officeId: req.officeId == null ? null : Number(req.officeId),
  }) && Number(req.requestedBy) !== request.authenticatedUser?.id) {
    throw new HrError('Requisition is outside your department scope', 403);
  }
  const history = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: id }, order: [['approvalCycle', 'ASC'], ['stageNo', 'ASC'], ['decidedAt', 'ASC']] });
  const chain = await getRequisitionApprovalChain(req);
  const live = await withLiveStaffingSnapshot(req.toJSON());
  ok(response, 'Requisition retrieved', { ...live, approvalChain: chain, approvalHistory: history.map((row) => row.toJSON()) });
}

export async function createRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(requisitionSchema, request.body);
  const actor = requisitionActor(request);
  if (!scopeAllows(actor.scope, { departmentId: data.departmentId, academicUnitId: data.academicUnitId, officeId: data.officeId })) {
    throw new HrError('Cannot create a requisition outside your department scope', 403);
  }
  const requisition = await sequelize.transaction(async (transaction) => {
    const references = await validateRequisitionReferences(data, transaction);
    const headcount = await validateRequisitionHeadcount(data.positionId ?? null, data.departmentId ?? null, data.requestedPositions, transaction, undefined, false);
    const date = new Date();
    const number = `REQ-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}-${String(date.getTime()).slice(-6)}-${String(actor.id).padStart(3, '0')}`;
    const row = await HrRequisition.create({
      ...data,
      academicRank: data.academicRank ?? references.academicRank,
      closesOn: data.applicationClosingDate ?? data.closesOn ?? null,
      requisitionNumber: number,
      status: 'DRAFT',
      requestedBy: actor.id,
      staffingSnapshot: headcount.snapshot,
      staffingWarnings: headcount.warnings,
    }, { transaction });
    await audit(actor.id, 'HR_REQUISITION_CREATED', 'HrRequisition', Number(row.id), { requisitionNumber: number, requestedPositions: data.requestedPositions }, transaction);
    return row;
  });
  created(response, 'Requisition created', requisition.toJSON());
}

export async function updateRequisitionHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(requisitionSchema.partial().strict(), request.body);
  const actor = requisitionActor(request);
  const result = await sequelize.transaction(async (transaction) => {
    const req = await HrRequisition.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    if (!['DRAFT', 'NEEDS_CORRECTION'].includes(String(req.status))) throw new HrError(`Cannot update requisition in ${req.status} status`, 409);
    if (actor.scope.level !== 'ALL' && !scopeAllows(actor.scope, {
      departmentId: req.departmentId == null ? null : Number(req.departmentId),
      academicUnitId: req.academicUnitId == null ? null : Number(req.academicUnitId),
      officeId: req.officeId == null ? null : Number(req.officeId),
    }) && actor.id !== Number(req.requestedBy)) {
      throw new HrError('Requisition is outside your department scope', 403);
    }
    if (req.requestedBy && actor.id !== Number(req.requestedBy) && actor.roleName !== 'HR_MANAGER' && actor.roleName !== 'SUPER_ADMIN') throw new HrError('Only the requester or authorized HR staff can update this requisition', 403);
    const merged = { ...req.toJSON(), ...data };
    await validateRequisitionReferences(merged, transaction);
    const headcount = await validateRequisitionHeadcount(merged.positionId ?? null, merged.departmentId ?? null, Number(merged.requestedPositions), transaction, id, false);
    await req.update({ ...data, closesOn: data.applicationClosingDate ?? data.closesOn ?? req.closesOn, staffingSnapshot: headcount.snapshot, staffingWarnings: headcount.warnings }, { transaction });
    await audit(actor.id, 'HR_REQUISITION_UPDATED', 'HrRequisition', id, { status: req.status }, transaction);
    return req;
  });
  ok(response, 'Requisition updated', result.toJSON());
}

export async function submitRequisitionHandler(request: Request, response: Response): Promise<void> {
  const result = await submitRequisition(paramId(request), requisitionActor(request));
  ok(response, 'Requisition submitted', result);
}

export async function approveRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({ remarks: z.string().trim().max(5000).optional() }).strict(), request.body);
  const result = await approveRequisitionStage(paramId(request), requisitionActor(request), data.remarks);
  ok(response, 'Requisition approval recorded', result);
}

export async function rejectRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({ reason: z.string().trim().min(5).max(5000) }).strict(), request.body);
  const result = await rejectRequisition(paramId(request), requisitionActor(request), data.reason);
  ok(response, 'Requisition rejected', result);
}

export async function returnRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({ remarks: z.string().trim().min(5).max(5000) }).strict(), request.body);
  const result = await returnRequisition(paramId(request), requisitionActor(request), data.remarks);
  ok(response, 'Requisition returned for correction', result);
}

export async function listRequisitionApprovalInboxHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    tab: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'ALL', 'BLOCKED']).default('PENDING'),
    search: z.string().trim().max(120).optional(),
    fromDate: z.string().date().optional(),
    toDate: z.string().date().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).default(0),
  }).strict(), request.query);
  if (query.fromDate && query.toDate && query.fromDate > query.toDate) {
    throw new HrError('Start date must not be after end date.', 400);
  }
  const result = await listRequisitionApprovalInbox(requisitionActor(request), query);
  ok(response, 'Approval inbox retrieved', result);
}

export async function getRequisitionApprovalInboxItemHandler(request: Request, response: Response): Promise<void> {
  const result = await getRequisitionApprovalInboxItem(paramId(request), requisitionActor(request));
  ok(response, 'Approval review details retrieved', result);
}

export async function retryRequisitionApprovalRoutingHandler(request: Request, response: Response): Promise<void> {
  const result = await retryRequisitionApprovalRouting(paramId(request), requisitionActor(request));
  ok(response, result.approvalBlockReason ? 'Approval routing remains blocked' : 'Approval routing assigned', result);
}

export async function resubmitRequisitionHandler(request: Request, response: Response): Promise<void> {
  const result = await resubmitRequisition(paramId(request), requisitionActor(request));
  ok(response, 'Requisition resubmitted', result);
}

export async function cancelRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({ reason: z.string().trim().min(5).max(5000) }).strict(), request.body);
  const result = await cancelRequisition(paramId(request), requisitionActor(request), data.reason);
  ok(response, 'Requisition cancelled', result);
}

export async function openRequisitionHandler(request: Request, response: Response): Promise<void> {
  const result = await openRequisition(paramId(request), requisitionActor(request));
  ok(response, 'Requisition opened', result);
}

export async function closeRequisitionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({ reason: z.string().trim().min(5).max(5000).optional() }).strict(), request.body);
  const result = await closeRequisition(paramId(request), requisitionActor(request), data.reason);
  ok(response, 'Requisition closed', result);
}

export async function fillRequisitionHandler(request: Request, response: Response): Promise<void> {
  const result = await fillRequisition(paramId(request), requisitionActor(request));
  ok(response, 'Requisition marked fully filled', result);
}

export async function getRequisitionApprovalHistoryHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const req = await HrRequisition.findByPk(id);
  if (!req) throw new HrError('Requisition not found', 404);
  const scope = request.hrScope;
  if (scope && !scopeAllows(scope, {
    departmentId: req.departmentId == null ? null : Number(req.departmentId),
    academicUnitId: req.academicUnitId == null ? null : Number(req.academicUnitId),
    officeId: req.officeId == null ? null : Number(req.officeId),
  }) && Number(req.requestedBy) !== request.authenticatedUser?.id) {
    throw new HrError('Requisition is outside your department scope', 403);
  }
  const history = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: id }, order: [['approvalCycle', 'ASC'], ['stageNo', 'ASC'], ['decidedAt', 'ASC']] });
  ok(response, 'Approval history retrieved', { requisitionId: id, chain: await getRequisitionApprovalChain(req), history: history.map((row) => row.toJSON()) });
}

export async function listRequisitionApprovalChainsHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    scopeType: z.enum(['UNIVERSITY', 'DEPARTMENT', 'ACADEMIC_UNIT', 'DESIGNATION']).optional(),
    scopeId: z.coerce.number().int().positive().optional(),
  }).strict(), request.query);
  const where: Record<string, unknown> = {};
  if (query.scopeType) where.scopeType = query.scopeType;
  if (query.scopeId) where.scopeId = query.scopeId;
  const rows = await HrRequisitionApprovalChain.findAll({ where, order: [['scopeType', 'ASC'], ['scopeId', 'ASC'], ['stageNo', 'ASC']] });
  ok(response, 'Approval chains retrieved', rows.map((row) => row.toJSON()));
}

export async function configureRequisitionApprovalChainHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    scopeType: z.enum(['UNIVERSITY', 'DEPARTMENT', 'ACADEMIC_UNIT', 'DESIGNATION']),
    scopeId: z.number().int().positive().nullable().optional(),
    stages: z.array(z.object({
      stageNo: z.number().int().min(1),
      roleName: z.string().trim().min(1).max(60),
    }).strict()).min(1),
  }).strict(), request.body);
  if (data.scopeType === 'UNIVERSITY' && data.scopeId != null) throw new HrError('University approval chains cannot have a scope ID', 400);
  if (data.scopeType !== 'UNIVERSITY' && data.scopeId == null) throw new HrError('A scoped approval chain requires a scope ID', 400);
  assertApprovalChainStages(data.stages);

  await sequelize.transaction(async (transaction) => {
    if (data.scopeType !== 'UNIVERSITY') {
      const tables: Record<Exclude<typeof data.scopeType, 'UNIVERSITY'>, string> = {
        DEPARTMENT: 'departments',
        ACADEMIC_UNIT: 'academic_units',
        DESIGNATION: 'hr_designations',
      };
      const exists = await sequelize.query<{ id: number }>(
        `SELECT id FROM ${tables[data.scopeType]} WHERE id = :scopeId LIMIT 1`,
        { replacements: { scopeId: data.scopeId }, type: QueryTypes.SELECT, transaction }
      );
      if (!exists.length) throw new HrError(`${data.scopeType.replaceAll('_', ' ').toLowerCase()} scope record not found`, 404);
    }
    const roleNames = [...new Set(data.stages.map((stage) => stage.roleName.trim().toUpperCase()))];
    const existingRoles = await sequelize.query<{ name: string }>(
      'SELECT name FROM roles WHERE UPPER(name) IN (:roleNames)',
      { replacements: { roleNames }, type: QueryTypes.SELECT, transaction }
    );
    if (existingRoles.length !== roleNames.length) {
      const existing = new Set(existingRoles.map((role) => role.name.toUpperCase()));
      const missingRoles = roleNames.filter((roleName) => !existing.has(roleName));
      throw new HrError(`Unknown approval roles: ${missingRoles.join(', ')}`, 400);
    }
    for (const roleName of roleNames) {
      if (!roleHasPermission(await getPermissionsForRole(roleName), 'hr.recruitment.requisition.approve')) {
        throw new HrError(`Role ${roleName} does not have requisition approval permission`, 400);
      }
    }
    await HrRequisitionApprovalChain.destroy({
      where: { scopeType: data.scopeType, scopeId: data.scopeType === 'UNIVERSITY' ? null : data.scopeId },
      transaction,
    });
    for (const stage of data.stages) {
      await HrRequisitionApprovalChain.create({
        scopeType: data.scopeType,
        scopeId: data.scopeType === 'UNIVERSITY' ? null : data.scopeId,
        stageNo: stage.stageNo,
        roleName: stage.roleName,
        isActive: true,
      }, { transaction });
    }
    await audit(
      request.authenticatedUser?.id ?? null,
      'HR_REQUISITION_APPROVAL_CHAIN_CONFIGURED',
      'HrRequisitionApprovalChain',
      null,
      { scopeType: data.scopeType, scopeId: data.scopeId ?? null, stages: data.stages },
      transaction
    );
  });
  created(response, 'Approval chain configured', data);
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

  const applicationNumber = `HR-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
  try {
    const candidate = await sequelize.transaction(async (transaction) => {
      const requisition = await HrRequisition.findByPk(data.requisitionId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!requisition) throw new HrError('Requisition not found', 404);
      if (requisition.status !== 'OPEN') throw new HrError('Candidates can only be added to an open requisition', 409);
      if (request.hrScope && !scopeAllows(request.hrScope, {
        departmentId: requisition.departmentId == null ? null : Number(requisition.departmentId),
        academicUnitId: requisition.academicUnitId == null ? null : Number(requisition.academicUnitId),
        officeId: requisition.officeId == null ? null : Number(requisition.officeId),
      })) throw new HrError('Requisition is outside your department scope', 403);
      const row = await HrCandidate.create({
        ...data,
        email: data.email.toLowerCase(),
        applicationNumber,
        source: data.source ?? 'HR_ENTRY',
        status: 'APPLIED',
      }, { transaction });
      await HrCandidateStageHistory.create({
        candidateId: row.id,
        fromStatus: null,
        toStatus: 'APPLIED',
        actorId: request.authenticatedUser?.id ?? null,
        reason: 'Candidate entered by HR',
      }, { transaction });
      await audit(request.authenticatedUser?.id ?? null, 'HR_CANDIDATE_CREATED', 'HrCandidate', Number(row.id), { requisitionId: data.requisitionId }, transaction);
      return row;
    });
    created(response, 'Candidate created', candidate.toJSON());
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw new HrError('A candidate with this email already exists for the requisition', 409);
    throw error;
  }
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

  if (data.expiresOn < data.startDate) throw new HrError('Offer expiry must be on or after the proposed start date', 400);
  const offer = await sequelize.transaction(async (transaction) => {
    const candidate = await HrCandidate.findByPk(candidateId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!candidate) throw new HrError('Candidate not found', 404);
    if (!['SELECTED', 'OFFERED'].includes(String(candidate.status))) throw new HrError('Only selected candidates can receive a job offer', 409);
    const row = await HrOffer.create({ ...data, candidateId, status: 'ISSUED' }, { transaction });
    await candidate.update({ status: 'OFFERED' }, { transaction });
    return row;
  });
  created(response, 'Offer issued', offer.toJSON());
}

export async function acceptOfferHandler(request: Request, response: Response): Promise<void> {
  const offerId = paramId(request, 'offerId');
  const result = await sequelize.transaction(async (transaction) => {
    const offer = await HrOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new HrError('Offer not found', 404);
    if (offer.status !== 'ISSUED') throw new HrError(`Cannot accept an offer in ${offer.status} status`, 409);
    if (String(offer.expiresOn) < todayIso()) {
      await offer.update({ status: 'EXPIRED' }, { transaction });
      return { offer: offer.toJSON(), expired: true };
    }
    const candidate = await HrCandidate.findByPk(offer.candidateId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!candidate) throw new HrError('Candidate not found', 404);
    if (candidate.status !== 'OFFERED') throw new HrError('Candidate is not awaiting an offer decision', 409);
    await offer.update({ status: 'ACCEPTED' }, { transaction });
    await candidate.update({ status: 'OFFER_ACCEPTED' }, { transaction });
    return { offer: offer.toJSON(), expired: false };
  });
  if (result.expired) throw new HrError('Offer has expired and cannot be accepted', 409);
  ok(response, 'Offer accepted', result.offer);
}

// ---- HIRE CANDIDATE ----
export async function hireCandidateHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const { createAccount } = parseBody(
    z.object({
      createAccount: z.boolean().optional(),
    }).strict(),
    request.body
  );
  const candidate = await HrCandidate.findByPk(candidateId);
  if (!candidate) throw new HrError('Candidate not found', 404);
  const requisition = await HrRequisition.findByPk(candidate.requisitionId);
  if (!requisition) throw new HrError('Candidate requisition not found', 404);
  if (request.hrScope && !scopeAllows(request.hrScope, {
    departmentId: requisition.departmentId == null ? null : Number(requisition.departmentId),
    academicUnitId: requisition.academicUnitId == null ? null : Number(requisition.academicUnitId),
    officeId: requisition.officeId == null ? null : Number(requisition.officeId),
  }) && Number(requisition.requestedBy) !== request.authenticatedUser?.id) {
    throw new HrError('Candidate is outside your department scope', 403);
  }

  const result = await hireCandidate(
    candidateId,
    createAccount ?? true,
    request.authenticatedUser?.id ?? null
  );

  created(response, 'Candidate hired successfully', result);
}

export async function listOnboardingTasksHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, unknown> = employeeId ? { employeeId } : { employeeId: { [Op.ne]: null } };
  if (request.hrScope?.level === 'SELF') {
    if (employeeId && employeeId !== request.hrScope.employeeId) throw new HrError('Employee is outside your scope', 403);
    where.employeeId = request.hrScope.employeeId ?? 0;
  } else if (request.hrScope && request.hrScope.level !== 'ALL') {
    const employees = await HrEmployee.findAll({
      where: { primaryDepartmentId: { [Op.in]: request.hrScope.departmentIds } },
      attributes: ['id'],
    });
    const allowedIds = employees.map((employee) => Number(employee.id));
    if (employeeId && !allowedIds.includes(employeeId)) throw new HrError('Employee is outside your department scope', 403);
    where.employeeId = { [Op.in]: employeeId ? [employeeId] : allowedIds };
  }
  const rows = await HrOnboardingTask.findAll({
    where,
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
  const employee = await HrEmployee.findByPk(data.employeeId);
  if (!employee) throw new HrError('Employee not found', 404);
  if (request.hrScope && !scopeAllows(request.hrScope, { departmentId: employee.primaryDepartmentId == null ? null : Number(employee.primaryDepartmentId) })) {
    throw new HrError('Employee is outside your department scope', 403);
  }
  const task = await HrOnboardingTask.create({ ...data, status: 'PENDING' });
  await audit(request.authenticatedUser?.id ?? null, 'HR_ONBOARDING_TASK_CREATED', 'HrOnboardingTask', task.id as number, { employeeId: data.employeeId });
  created(response, 'Onboarding task created', task.toJSON());
}

export async function updateOnboardingTaskHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status, reason } = parseBody(z.object({
    status: z.enum(['PENDING', 'DONE', 'WAIVED']),
    reason: z.string().trim().min(5).max(1000).optional(),
  }).strict(), request.body);
  const task = await HrOnboardingTask.findByPk(id);
  if (!task) throw new HrError('Onboarding task not found', 404);
  if (!task.employeeId) throw new HrError('Candidate onboarding tasks must use the candidate workflow', 409);
  const employee = await HrEmployee.findByPk(task.employeeId);
  if (!employee) throw new HrError('Employee not found', 404);
  if (request.hrScope && !scopeAllows(request.hrScope, { departmentId: employee.primaryDepartmentId == null ? null : Number(employee.primaryDepartmentId) })) {
    throw new HrError('Employee is outside your department scope', 403);
  }
  if (status === 'WAIVED' && !reason) throw new HrError('A reason is required to waive an onboarding task', 400);
  if (task.status === status) throw new HrError('Onboarding task already has that status', 409);
  await task.update({
    status,
    completedBy: status === 'PENDING' ? null : request.authenticatedUser?.id ?? null,
    completedAt: status === 'PENDING' ? null : new Date(),
    completionRemarks: reason ?? null,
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
