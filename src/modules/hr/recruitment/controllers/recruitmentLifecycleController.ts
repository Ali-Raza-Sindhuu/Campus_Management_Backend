import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import type { Request, Response } from 'express';
import { Op, type Transaction } from 'sequelize';
import { z } from 'zod';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { created, ok, pageParams, paged, paramId, parseBody, parseQuery } from '../../access/services/hrHttp.js';
import { HrEmployee } from '../../people/models/employee.js';
import type { Row } from '../../people/models/define.js';
import {
  HrCandidate,
  HrCandidateDocument,
  HrCandidateNotification,
  HrCandidateSelectionDecision,
  HrCandidateStageHistory,
  HrInterviewPanelist,
  HrInterviewRound,
  HrInterviewRoundEvent,
  HrInterviewScore,
  HrOffer,
  HrOnboardingTask,
  HrOnboardingTemplate,
  HrRequisition,
} from '../models/recruitment.js';
import { HrEligibilityRule } from '../../people/models/qualifications.js';
import { evaluateEligibility } from '../services/eligibilityEngine.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';
import { scopeAllows } from '../../../../services/hr/scope.js';
import { todayIso } from '../../people/services/dates.js';

const privateRoot = resolve(process.cwd(), 'storage', 'private');
const candidateStatuses = [
  'APPLIED', 'SCREENED_OUT', 'ELIGIBLE', 'SHORTLISTED', 'INTERVIEWING', 'SELECTED', 'RESERVED',
  'OFFERED', 'OFFER_ACCEPTED', 'OFFER_DECLINED', 'REJECTED', 'WITHDRAWN', 'ONBOARDING', 'HIRED',
] as const;
const allowedCandidateTransitions: Record<string, readonly string[]> = {
  APPLIED: ['SCREENED_OUT', 'ELIGIBLE', 'REJECTED', 'WITHDRAWN'],
  SCREENED_OUT: ['ELIGIBLE', 'REJECTED', 'WITHDRAWN'],
  ELIGIBLE: ['SCREENED_OUT', 'SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
  SHORTLISTED: ['INTERVIEWING', 'REJECTED', 'WITHDRAWN'],
  INTERVIEWING: ['SELECTED', 'RESERVED', 'REJECTED', 'WITHDRAWN'],
  SELECTED: ['OFFERED', 'REJECTED', 'WITHDRAWN'],
  RESERVED: ['SELECTED', 'REJECTED', 'WITHDRAWN'],
  OFFERED: ['OFFER_ACCEPTED', 'OFFER_DECLINED', 'WITHDRAWN'],
  OFFER_ACCEPTED: ['ONBOARDING'],
  ONBOARDING: ['HIRED'],
};

function actorId(request: Request): number | null {
  return request.hrActorId ?? request.authenticatedUser?.id ?? null;
}

function candidatePayload(candidate: Row): Record<string, unknown> {
  const payload = candidate.toJSON() as Record<string, unknown>;
  delete payload.applicationTokenHash;
  return payload;
}

function offerPayload(offer: Row): Record<string, unknown> {
  const payload = offer.toJSON() as Record<string, unknown>;
  delete payload.offerTokenHash;
  return payload;
}

function assertScopedRequisition(request: Request, requisition: Row): void {
  const scope = request.hrScope;
  if (!scope) return;
  if (!scopeAllows(scope, {
    departmentId: requisition.departmentId == null ? null : Number(requisition.departmentId),
    academicUnitId: requisition.academicUnitId == null ? null : Number(requisition.academicUnitId),
    officeId: requisition.officeId == null ? null : Number(requisition.officeId),
  }) && Number(requisition.requestedBy) !== request.authenticatedUser?.id) {
    throw new HrError('Candidate is outside your department scope', 403);
  }
}

async function candidateWithRequisition(id: number, request: Request, transaction?: Transaction): Promise<{ candidate: Row; requisition: Row }> {
  const candidate = await HrCandidate.findByPk(id, { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!candidate) throw new HrError('Candidate not found', 404);
  const requisition = await HrRequisition.findByPk(candidate.requisitionId, { transaction });
  if (!requisition) throw new HrError('Candidate requisition not found', 404);
  assertScopedRequisition(request, requisition);
  return { candidate, requisition };
}

async function changeCandidateStatus(
  candidate: Row,
  nextStatus: typeof candidateStatuses[number],
  actor: number | null,
  reason: string | null,
  transaction?: Transaction,
): Promise<void> {
  const currentStatus = String(candidate.status);
  if (!allowedCandidateTransitions[currentStatus]?.includes(nextStatus)) {
    throw new HrError(`Candidate cannot transition from ${currentStatus} to ${nextStatus}`, 409);
  }
  await candidate.update({ status: nextStatus }, { transaction });
  await HrCandidateStageHistory.create({
    candidateId: candidate.id,
    fromStatus: currentStatus,
    toStatus: nextStatus,
    actorId: actor,
    reason,
  }, { transaction });
  await audit(actor, 'HR_CANDIDATE_STAGE_CHANGED', 'HrCandidate', Number(candidate.id), {
    fromStatus: currentStatus,
    toStatus: nextStatus,
    reason,
  }, transaction);
}

export async function listRecruitmentCandidatesHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    requisitionId: z.coerce.number().int().positive().optional(),
    status: z.enum(candidateStatuses).optional(),
    search: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  }).strict(), request.query);
  const page = pageParams(query as Record<string, unknown>, 25, 200);
  const where: Record<string | symbol, unknown> = {};
  if (query.requisitionId) where.requisitionId = query.requisitionId;
  if (query.status) where.status = query.status;
  if (query.search) {
    where[Op.or] = [
      { applicationNumber: { [Op.like]: `%${query.search}%` } },
      { firstName: { [Op.like]: `%${query.search}%` } },
      { lastName: { [Op.like]: `%${query.search}%` } },
      { email: { [Op.like]: `%${query.search}%` } },
    ];
  }
  const scope = request.hrScope;
  if (scope && scope.level !== 'ALL') {
    const requisitionWhere: Record<string, unknown> = {};
    if (scope.level === 'SELF') requisitionWhere.requestedBy = request.authenticatedUser?.id ?? 0;
    else requisitionWhere.departmentId = { [Op.in]: scope.departmentIds };
    const requisitions = await HrRequisition.findAll({ where: requisitionWhere, attributes: ['id'] });
    where.requisitionId = { [Op.in]: requisitions.map((row) => row.id) };
  }
  const { rows, count } = await HrCandidate.findAndCountAll({
    where,
    order: [['createdAt', 'DESC']],
    limit: page.limit,
    offset: page.offset,
  });
  paged(response, 'Candidates retrieved', rows.map(candidatePayload), count, page);
}

export async function getRecruitmentCandidateHandler(request: Request, response: Response): Promise<void> {
  const { candidate, requisition } = await candidateWithRequisition(paramId(request), request);
  const [documents, history, rounds, decision] = await Promise.all([
    HrCandidateDocument.findAll({ where: { candidateId: candidate.id }, order: [['createdAt', 'ASC']] }),
    HrCandidateStageHistory.findAll({ where: { candidateId: candidate.id }, order: [['createdAt', 'ASC']] }),
    HrInterviewRound.findAll({ where: { candidateId: candidate.id }, order: [['roundNo', 'ASC']] }),
    HrCandidateSelectionDecision.findOne({ where: { candidateId: candidate.id } }),
  ]);
  ok(response, 'Candidate retrieved', {
    ...candidatePayload(candidate),
    requisition: requisition.toJSON(),
    documents: documents.map((row) => row.toJSON()),
    stageHistory: history.map((row) => row.toJSON()),
    interviewRounds: rounds.map((row) => row.toJSON()),
    selectionDecision: decision?.toJSON() ?? null,
  });
}

export async function updateRecruitmentCandidateStatusHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status, reason } = parseBody(z.object({
    status: z.enum(['SCREENED_OUT', 'ELIGIBLE', 'SHORTLISTED', 'REJECTED']),
    reason: z.string().trim().min(3).max(2000).optional(),
  }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const { candidate } = await candidateWithRequisition(id, request, transaction);
    if (status === 'ELIGIBLE' && !candidate.eligibilityResult) {
      throw new HrError('Run eligibility screening before marking a candidate eligible', 409);
    }
    if (status === 'SHORTLISTED' && candidate.status !== 'ELIGIBLE') {
      throw new HrError('Only eligible candidates may be shortlisted', 409);
    }
    if (['SCREENED_OUT', 'REJECTED'].includes(status) && !reason) {
      throw new HrError('A reason is required for screening out or rejecting a candidate', 400);
    }
    await changeCandidateStatus(candidate, status, actorId(request), reason ?? null, transaction);
    return candidate.toJSON();
  });
  ok(response, 'Candidate stage updated', result);
}

export async function screenRecruitmentCandidateHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { candidate, requisition } = await candidateWithRequisition(id, request);
  const rank = String(requisition.academicRank ?? requisition.requiredRank ?? '');
  if (!rank) throw new HrError('Requisition has no academic rank for eligibility screening', 409);
  const today = todayIso();
  const disciplineGroup = String(requisition.disciplineGroup ?? 'GENERAL');
  const rule = await HrEligibilityRule.findOne({
    where: {
      academicRank: rank,
      disciplineGroup,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: today },
      [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }],
    },
    order: [['effectiveFrom', 'DESC']],
  });
  if (!rule) throw new HrError(`No published eligibility rule found for rank ${rank} and group ${disciplineGroup}`, 404);
  const profile = (candidate.profile ?? {}) as {
    qualifications?: Array<Record<string, unknown>>;
    experiences?: Array<Record<string, unknown>>;
    publications?: Array<Record<string, unknown>>;
  };
  const qualifications = (profile.qualifications ?? []).map((item) => ({
    level: String(item.level ?? ''),
    division: item.division == null ? null : String(item.division),
    equivalenceRequired: item.equivalenceRequired === true,
    equivalenceStatus: item.equivalenceStatus == null ? 'PENDING' : String(item.equivalenceStatus),
    verificationStatus: item.verificationStatus == null ? 'PENDING' : String(item.verificationStatus),
  }));
  const experiences = (profile.experiences ?? []).map((item) => ({
    experienceType: String(item.experienceType ?? 'TEACHING'),
    startDate: String(item.startDate ?? ''),
    endDate: item.endDate == null ? null : String(item.endDate),
    verified: item.verified === true,
  }));
  const publications = (profile.publications ?? []).map((item) => ({
    publicationYear: Number(item.publicationYear ?? 0),
    hecRecognized: item.hecRecognized !== false,
    countsTowardsCriteria: item.countsTowardsCriteria !== false,
    verificationStatus: item.verificationStatus == null ? 'PENDING' : String(item.verificationStatus),
  }));
  const result = evaluateEligibility(rule.toJSON() as Parameters<typeof evaluateEligibility>[0], qualifications, experiences, publications);
  await sequelize.transaction(async (transaction) => {
    const current = await HrCandidate.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!current) throw new HrError('Candidate not found', 404);
    await current.update({ eligibilityResult: result }, { transaction });
    if (result.overall === 'PASS' && ['APPLIED', 'SCREENED_OUT'].includes(String(current.status))) {
      await changeCandidateStatus(current, 'ELIGIBLE', actorId(request), 'Eligibility criteria passed', transaction);
    } else if (result.overall === 'FAIL' && ['APPLIED', 'ELIGIBLE'].includes(String(current.status))) {
      await changeCandidateStatus(current, 'SCREENED_OUT', actorId(request), 'Eligibility criteria failed', transaction);
    } else {
      await audit(actorId(request), 'HR_CANDIDATE_ELIGIBILITY_EVALUATED', 'HrCandidate', id, { overall: result.overall }, transaction);
    }
  });
  ok(response, 'Candidate eligibility evaluated', { candidateId: id, ruleId: rule.id, ...result });
}

export async function verifyCandidateQualificationHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const index = Number(request.params.index);
  if (!Number.isInteger(index) || index < 0) throw new HrError('Invalid qualification index', 400);
  const data = parseBody(z.object({
    verificationStatus: z.enum(['PENDING', 'VERIFIED', 'REJECTED']),
    equivalenceStatus: z.enum(['PENDING', 'VERIFIED', 'REJECTED']).optional(),
    remarks: z.string().trim().min(3).max(1000),
  }).strict(), request.body);
  await sequelize.transaction(async (transaction) => {
    const { candidate } = await candidateWithRequisition(candidateId, request, transaction);
    const profile = (candidate.profile ?? {}) as { qualifications?: Array<Record<string, unknown>> };
    const qualifications = [...(profile.qualifications ?? [])];
    if (!qualifications[index]) throw new HrError('Candidate qualification not found', 404);
    qualifications[index] = {
      ...qualifications[index],
      verificationStatus: data.verificationStatus,
      ...(data.equivalenceStatus ? { equivalenceStatus: data.equivalenceStatus } : {}),
      verificationRemarks: data.remarks,
    };
    await candidate.update({ profile: { ...profile, qualifications } }, { transaction });
    await audit(actorId(request), 'HR_CANDIDATE_QUALIFICATION_VERIFIED', 'HrCandidate', candidateId, {
      qualificationIndex: index,
      verificationStatus: data.verificationStatus,
      remarks: data.remarks,
    }, transaction);
  });
  ok(response, 'Qualification verification updated', { candidateId, index, verificationStatus: data.verificationStatus });
}

export async function listCandidateDocumentsHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  await candidateWithRequisition(candidateId, request);
  const documents = await HrCandidateDocument.findAll({ where: { candidateId }, order: [['createdAt', 'ASC']] });
  ok(response, 'Candidate documents retrieved', documents.map((document) => document.toJSON()));
}

export async function downloadCandidateDocumentHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const documentId = paramId(request, 'documentId');
  await candidateWithRequisition(candidateId, request);
  const document = await HrCandidateDocument.findOne({ where: { id: documentId, candidateId } });
  if (!document) throw new HrError('Candidate document not found', 404);
  const filePath = resolve(privateRoot, String(document.filePath));
  if (!filePath.startsWith(`${privateRoot}${sep}`)) throw new HrError('Invalid document path', 500);
  let contents: Buffer;
  try {
    contents = await readFile(filePath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new HrError('Candidate document file is unavailable', 404);
    }
    throw error;
  }
  response.type(String(document.mimeType));
  response.attachment(basename(String(document.originalName)));
  response.send(contents);
}

export async function verifyCandidateDocumentHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const documentId = paramId(request, 'documentId');
  const { verificationStatus, remarks } = parseBody(z.object({
    verificationStatus: z.enum(['VERIFIED', 'REJECTED']),
    remarks: z.string().trim().min(3).max(1000),
  }).strict(), request.body);
  await sequelize.transaction(async (transaction) => {
    await candidateWithRequisition(candidateId, request, transaction);
    const document = await HrCandidateDocument.findOne({ where: { id: documentId, candidateId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!document) throw new HrError('Candidate document not found', 404);
    await document.update({
      verificationStatus,
      verificationRemarks: remarks,
      verifiedBy: actorId(request),
      verifiedAt: new Date(),
    }, { transaction });
    await audit(actorId(request), 'HR_CANDIDATE_DOCUMENT_VERIFIED', 'HrCandidateDocument', documentId, {
      candidateId,
      verificationStatus,
      remarks,
    }, transaction);
  });
  ok(response, 'Candidate document verification updated', { candidateId, documentId, verificationStatus });
}

export async function scheduleRecruitmentRoundHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const data = parseBody(z.object({
    roundType: z.enum(['INTERVIEW', 'RESEARCH_SEMINAR', 'TEACHING_DEMONSTRATION']),
    scheduledAt: z.string().datetime(),
    mode: z.enum(['IN_PERSON', 'ONLINE', 'HYBRID']).default('IN_PERSON'),
    location: z.string().trim().max(255).nullable().optional(),
    meetingUrl: z.string().url().max(1000).nullable().optional(),
    panelistEmployeeIds: z.array(z.number().int().positive()).min(1).max(20),
  }).strict(), request.body);
  if (new Date(data.scheduledAt).getTime() <= Date.now()) throw new HrError('Interview round must be scheduled in the future', 400);
  const uniquePanelists = [...new Set(data.panelistEmployeeIds)];
  if (uniquePanelists.length !== data.panelistEmployeeIds.length) throw new HrError('Panelists must be unique', 400);
  const result = await sequelize.transaction(async (transaction) => {
    const { candidate } = await candidateWithRequisition(candidateId, request, transaction);
    if (!['SHORTLISTED', 'INTERVIEWING'].includes(String(candidate.status))) throw new HrError('Only shortlisted candidates can be scheduled', 409);
    const employees = await HrEmployee.count({ where: { id: { [Op.in]: uniquePanelists }, status: { [Op.notIn]: ['SEPARATED', 'RETIRED', 'ARCHIVED'] } }, transaction });
    if (employees !== uniquePanelists.length) throw new HrError('One or more panelists are unavailable', 400);
    const lastRound = await HrInterviewRound.max('roundNo', { where: { candidateId }, transaction });
    const round = await HrInterviewRound.create({
      candidateId,
      roundNo: Number(lastRound ?? 0) + 1,
      roundType: data.roundType,
      scheduledAt: new Date(data.scheduledAt),
      mode: data.mode,
      location: data.location ?? null,
      meetingUrl: data.meetingUrl ?? null,
      status: 'SCHEDULED',
    }, { transaction });
    await HrInterviewPanelist.bulkCreate(uniquePanelists.map((employeeId) => ({ roundId: round.id, employeeId })), { transaction });
    await HrInterviewRoundEvent.create({
      roundId: round.id,
      eventType: 'SCHEDULED',
      scheduledAt: round.scheduledAt,
      actorId: actorId(request),
      remarks: null,
    }, { transaction });
    if (candidate.status === 'SHORTLISTED') {
      await changeCandidateStatus(candidate, 'INTERVIEWING', actorId(request), `${data.roundType} scheduled`, transaction);
    }
    await HrCandidateNotification.create({
      candidateId,
      eventType: 'INTERVIEW_SCHEDULED',
      recipientEmail: String(candidate.email),
      subject: 'Recruitment assessment scheduled',
      message: `A ${data.roundType.replaceAll('_', ' ').toLowerCase()} has been scheduled for ${new Date(data.scheduledAt).toISOString()}.`,
      deliveryStatus: 'QUEUED',
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_ROUND_SCHEDULED', 'HrInterviewRound', Number(round.id), { candidateId, roundType: data.roundType }, transaction);
    return round.toJSON();
  });
  created(response, 'Recruitment assessment scheduled', result);
}

export async function listRecruitmentRoundsHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    candidateId: z.coerce.number().int().positive().optional(),
    status: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED']).optional(),
  }).strict(), request.query);
  const where: Record<string, unknown> = {};
  if (query.status) where.status = query.status;
  if (query.candidateId) {
    await candidateWithRequisition(query.candidateId, request);
    where.candidateId = query.candidateId;
  } else if (request.hrScope && request.hrScope.level !== 'ALL') {
    const requisitionWhere: Record<string, unknown> = request.hrScope.level === 'SELF'
      ? { requestedBy: request.authenticatedUser?.id ?? 0 }
      : { departmentId: { [Op.in]: request.hrScope.departmentIds } };
    const requisitions = await HrRequisition.findAll({ where: requisitionWhere, attributes: ['id'] });
    const candidates = await HrCandidate.findAll({
      where: { requisitionId: { [Op.in]: requisitions.map((row) => row.id) } },
      attributes: ['id'],
    });
    where.candidateId = { [Op.in]: candidates.map((row) => row.id) };
  }
  const rows = await HrInterviewRound.findAll({ where, order: [['scheduledAt', 'ASC']] });
  ok(response, 'Recruitment assessments retrieved', rows.map((row) => row.toJSON()));
}

export async function rescheduleRecruitmentRoundHandler(request: Request, response: Response): Promise<void> {
  const roundId = paramId(request, 'roundId');
  const data = parseBody(z.object({
    scheduledAt: z.string().datetime(),
    remarks: z.string().trim().min(3).max(1000),
  }).strict(), request.body);
  if (new Date(data.scheduledAt).getTime() <= Date.now()) throw new HrError('Rescheduled assessment must be in the future', 400);
  const result = await sequelize.transaction(async (transaction) => {
    const round = await HrInterviewRound.findByPk(roundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!round) throw new HrError('Assessment round not found', 404);
    await candidateWithRequisition(Number(round.candidateId), request, transaction);
    if (round.status !== 'SCHEDULED') throw new HrError(`Cannot reschedule a ${round.status.toLowerCase()} round`, 409);
    const previousScheduledAt = round.scheduledAt;
    await round.update({ scheduledAt: new Date(data.scheduledAt) }, { transaction });
    await HrInterviewRoundEvent.create({
      roundId,
      eventType: 'RESCHEDULED',
      previousScheduledAt,
      scheduledAt: round.scheduledAt,
      remarks: data.remarks,
      actorId: actorId(request),
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_ROUND_RESCHEDULED', 'HrInterviewRound', roundId, { remarks: data.remarks }, transaction);
    return round.toJSON();
  });
  ok(response, 'Recruitment assessment rescheduled', result);
}

export async function cancelRecruitmentRoundHandler(request: Request, response: Response): Promise<void> {
  const roundId = paramId(request, 'roundId');
  const { reason } = parseBody(z.object({ reason: z.string().trim().min(5).max(1000) }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const round = await HrInterviewRound.findByPk(roundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!round) throw new HrError('Assessment round not found', 404);
    await candidateWithRequisition(Number(round.candidateId), request, transaction);
    if (round.status !== 'SCHEDULED') throw new HrError(`Cannot cancel a ${round.status.toLowerCase()} round`, 409);
    await round.update({ status: 'CANCELLED', cancellationReason: reason }, { transaction });
    await HrInterviewRoundEvent.create({
      roundId,
      eventType: 'CANCELLED',
      previousScheduledAt: round.scheduledAt,
      scheduledAt: null,
      remarks: reason,
      actorId: actorId(request),
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_ROUND_CANCELLED', 'HrInterviewRound', roundId, { reason }, transaction);
    return round.toJSON();
  });
  ok(response, 'Recruitment assessment cancelled', result);
}

export async function submitRecruitmentScoreHandler(request: Request, response: Response): Promise<void> {
  const roundId = paramId(request, 'roundId');
  const data = parseBody(z.object({
    criteria: z.record(z.string(), z.number().min(0).max(100)).refine((items) => Object.keys(items).length > 0),
    recommendation: z.enum(['STRONG_HIRE', 'HIRE', 'RESERVE', 'REJECT']),
    notes: z.string().trim().max(5000).optional(),
  }).strict(), request.body);
  const totalScore = Object.values(data.criteria).reduce((sum, score) => sum + score, 0);
  if (totalScore > 100) throw new HrError('Total assessment score cannot exceed 100', 400);
  const result = await sequelize.transaction(async (transaction) => {
    const round = await HrInterviewRound.findByPk(roundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!round) throw new HrError('Assessment round not found', 404);
    await candidateWithRequisition(Number(round.candidateId), request, transaction);
    if (round.status !== 'SCHEDULED') throw new HrError('Scores may only be submitted for a scheduled round', 409);
    const employee = await HrEmployee.findOne({ where: { userId: request.authenticatedUser?.id ?? 0 }, transaction });
    if (!employee) throw new HrError('Your CMS identity is not linked to an HR employee record', 403);
    const panelist = await HrInterviewPanelist.findOne({ where: { roundId, employeeId: employee.id }, transaction });
    if (!panelist) throw new HrError('Only assigned panelists may submit this assessment', 403);
    const existingScore = await HrInterviewScore.findOne({
      where: { roundId, panelistEmployeeId: employee.id },
      transaction,
    });
    if (existingScore) throw new HrError('You have already submitted a score for this assessment', 409);
    const score = await HrInterviewScore.create({
      roundId,
      panelistEmployeeId: employee.id,
      criteria: data.criteria,
      totalScore,
      recommendation: data.recommendation,
      notes: data.notes ?? null,
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_SCORE_SUBMITTED', 'HrInterviewScore', Number(score.id), { roundId, totalScore }, transaction);
    return score.toJSON();
  });
  created(response, 'Assessment score submitted', result);
}

export async function completeRecruitmentRoundHandler(request: Request, response: Response): Promise<void> {
  const roundId = paramId(request, 'roundId');
  const { remarks } = parseBody(z.object({ remarks: z.string().trim().max(1000).optional() }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const round = await HrInterviewRound.findByPk(roundId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!round) throw new HrError('Assessment round not found', 404);
    await candidateWithRequisition(Number(round.candidateId), request, transaction);
    if (round.status !== 'SCHEDULED') throw new HrError(`Cannot complete a ${round.status.toLowerCase()} round`, 409);
    const panelists = await HrInterviewPanelist.count({ where: { roundId }, transaction });
    const scores = await HrInterviewScore.count({ where: { roundId }, transaction });
    if (!panelists || scores !== panelists) throw new HrError('Every assigned panelist must submit a score before completion', 409);
    await round.update({ status: 'COMPLETED' }, { transaction });
    await HrInterviewRoundEvent.create({ roundId, eventType: 'COMPLETED', scheduledAt: round.scheduledAt, remarks: remarks ?? null, actorId: actorId(request) }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_ROUND_COMPLETED', 'HrInterviewRound', roundId, { remarks: remarks ?? null }, transaction);
    return round.toJSON();
  });
  ok(response, 'Recruitment assessment completed', result);
}

export async function recordSelectionDecisionHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const data = parseBody(z.object({
    decision: z.enum(['SELECTED', 'RESERVED', 'REJECTED']),
    boardMemberEmployeeIds: z.array(z.number().int().positive()).min(3).max(15),
    rationale: z.string().trim().min(10).max(5000),
  }).strict(), request.body);
  if (new Set(data.boardMemberEmployeeIds).size !== data.boardMemberEmployeeIds.length) throw new HrError('Selection board members must be unique', 400);
  const result = await sequelize.transaction(async (transaction) => {
    const { candidate, requisition } = await candidateWithRequisition(candidateId, request, transaction);
    if (candidate.status !== 'INTERVIEWING') throw new HrError('Candidate must complete assessments before a board decision', 409);
    const rounds = await HrInterviewRound.findAll({ where: { candidateId, status: 'COMPLETED' }, transaction });
    const requiredTypes = String(requisition.academicRank ?? requisition.requiredRank ?? '')
      ? ['INTERVIEW', 'RESEARCH_SEMINAR', 'TEACHING_DEMONSTRATION']
      : ['INTERVIEW'];
    const completedTypes = new Set(rounds.map((round) => String(round.roundType)));
    if (requiredTypes.some((type) => !completedTypes.has(type))) {
      throw new HrError('Required assessment rounds are incomplete', 409);
    }
    const existingDecision = await HrCandidateSelectionDecision.findOne({ where: { candidateId }, transaction });
    if (existingDecision) throw new HrError('A selection board decision has already been recorded', 409);
    const members = await HrEmployee.count({ where: { id: { [Op.in]: data.boardMemberEmployeeIds } }, transaction });
    if (members !== data.boardMemberEmployeeIds.length) throw new HrError('One or more selection board members do not exist', 400);
    const decision = await HrCandidateSelectionDecision.create({
      candidateId,
      decision: data.decision,
      boardMembers: data.boardMemberEmployeeIds,
      rationale: data.rationale,
      decidedBy: actorId(request),
      decidedAt: new Date(),
    }, { transaction });
    await changeCandidateStatus(candidate, data.decision, actorId(request), data.rationale, transaction);
    await audit(actorId(request), 'HR_RECRUITMENT_SELECTION_DECIDED', 'HrCandidateSelectionDecision', Number(decision.id), {
      candidateId,
      decision: data.decision,
    }, transaction);
    return decision.toJSON();
  });
  created(response, 'Selection decision recorded', result);
}

export async function createRecruitmentOfferHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  const data = parseBody(z.object({
    designationId: z.number().int().positive(),
    gradeId: z.number().int().positive().nullable().optional(),
    startDate: z.string().date(),
    expiresOn: z.string().date(),
    proposedSalary: z.number().nonnegative().optional(),
    onboardingTemplateId: z.number().int().positive(),
  }).strict(), request.body);
  if (data.startDate < todayIso() || data.expiresOn < todayIso() || data.expiresOn > data.startDate) {
    throw new HrError('The start date must be in the future and offer expiry must be between today and the proposed start date', 400);
  }
  const offer = await sequelize.transaction(async (transaction) => {
    const { candidate, requisition } = await candidateWithRequisition(candidateId, request, transaction);
    if (candidate.status !== 'SELECTED') throw new HrError('Only a selected candidate may receive an offer', 409);
    const existing = await HrOffer.findOne({ where: { candidateId, status: { [Op.in]: ['DRAFT', 'APPROVED', 'ISSUED', 'ACCEPTED'] } }, transaction });
    if (existing) throw new HrError('Candidate already has an active offer', 409);
    if (data.designationId !== Number(requisition.designationId)) throw new HrError('Offer designation must match the approved requisition', 409);
    if (data.onboardingTemplateId && !(await HrOnboardingTemplate.findByPk(data.onboardingTemplateId, { transaction }))) {
      throw new HrError('Onboarding template not found', 404);
    }
    const createdOffer = await HrOffer.create({
      ...data,
      candidateId,
      createdBy: actorId(request),
      status: 'DRAFT',
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_OFFER_CREATED', 'HrOffer', Number(createdOffer.id), { candidateId }, transaction);
    return createdOffer.toJSON();
  });
  created(response, 'Offer draft created', offer);
}

export async function approveRecruitmentOfferHandler(request: Request, response: Response): Promise<void> {
  const offerId = paramId(request, 'offerId');
  const { remarks } = parseBody(z.object({ remarks: z.string().trim().min(3).max(2000) }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const offer = await HrOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new HrError('Offer not found', 404);
    if (offer.status !== 'DRAFT') throw new HrError(`Cannot approve an offer in ${offer.status} status`, 409);
    const { candidate } = await candidateWithRequisition(Number(offer.candidateId), request, transaction);
    if (candidate.status !== 'SELECTED') throw new HrError('Candidate is no longer selected', 409);
    if (Number(offer.createdBy) === actorId(request)) throw new HrError('Offer creator cannot approve their own offer', 403);
    await offer.update({ status: 'APPROVED', approvedBy: actorId(request), approvedAt: new Date(), approvalRemarks: remarks }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_OFFER_APPROVED', 'HrOffer', offerId, { remarks }, transaction);
    return offerPayload(offer);
  });
  ok(response, 'Offer approved', result);
}

export async function issueRecruitmentOfferHandler(request: Request, response: Response): Promise<void> {
  const offerId = paramId(request, 'offerId');
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const result = await sequelize.transaction(async (transaction) => {
    const offer = await HrOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new HrError('Offer not found', 404);
    if (offer.status !== 'APPROVED') throw new HrError(`Cannot issue an offer in ${offer.status} status`, 409);
    const { candidate } = await candidateWithRequisition(Number(offer.candidateId), request, transaction);
    if (candidate.status !== 'SELECTED') throw new HrError('Candidate is no longer selected', 409);
    await offer.update({ status: 'ISSUED', offerTokenHash: tokenHash, issuedAt: new Date() }, { transaction });
    await changeCandidateStatus(candidate, 'OFFERED', actorId(request), 'Approved offer issued', transaction);
    await HrCandidateNotification.create({
      candidateId: candidate.id,
      eventType: 'OFFER_ISSUED',
      recipientEmail: String(candidate.email),
      subject: 'University job offer',
      message: 'A job offer is ready for your decision. The decision token is provided once to the authorized HR user.',
      deliveryStatus: 'QUEUED',
    }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_OFFER_ISSUED', 'HrOffer', offerId, {}, transaction);
    return offerPayload(offer);
  });
  ok(response, 'Offer issued', { ...result, acceptanceToken: token });
}

export async function decidePublicOfferHandler(request: Request, response: Response): Promise<void> {
  const token = String(request.params.token ?? '');
  const data = parseBody(z.object({
    decision: z.enum(['ACCEPT', 'DECLINE']),
    remarks: z.string().trim().max(1000).optional(),
  }).strict(), request.body);
  if (data.decision === 'DECLINE' && !data.remarks) throw new HrError('A reason is required to decline an offer', 400);
  const hash = createHash('sha256').update(token).digest('hex');
  const result = await sequelize.transaction(async (transaction) => {
    const offer = await HrOffer.findOne({ where: { offerTokenHash: hash }, transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new HrError('Offer decision token is invalid', 404);
    if (offer.status !== 'ISSUED') throw new HrError(`Offer is already ${String(offer.status).toLowerCase()}`, 409);
    const candidate = await HrCandidate.findByPk(offer.candidateId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!candidate) throw new HrError('Candidate not found', 404);
    if (String(offer.expiresOn) < todayIso() || (data.decision === 'ACCEPT' && String(offer.startDate) < todayIso())) {
      await offer.update({ status: 'EXPIRED', decisionAt: new Date() }, { transaction });
      await changeCandidateStatus(candidate, 'OFFER_DECLINED', null, 'Offer expired before a decision', transaction);
      return { status: 'EXPIRED' as const };
    }
    const status = data.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
    await offer.update({ status, decisionAt: new Date(), decisionRemarks: data.remarks ?? null, offerTokenHash: null }, { transaction });
    await changeCandidateStatus(candidate, data.decision === 'ACCEPT' ? 'OFFER_ACCEPTED' : 'OFFER_DECLINED', null, data.remarks ?? null, transaction);
    if (data.decision === 'ACCEPT') {
      if (!offer.onboardingTemplateId) throw new HrError('The offer has no onboarding template configured', 409);
      const template = await HrOnboardingTemplate.findByPk(offer.onboardingTemplateId, { transaction });
      if (!template || !Array.isArray(template.items) || !template.items.length) throw new HrError('The configured onboarding template has no tasks', 409);
      for (const item of template.items as Array<{ task: string; ownerRole: string; dueDays?: number }>) {
        const dueDate = new Date(String(offer.startDate));
        dueDate.setDate(dueDate.getDate() + Number(item.dueDays ?? 0));
        await HrOnboardingTask.create({
          candidateId: candidate.id,
          employeeId: null,
          task: item.task,
          ownerRole: item.ownerRole,
          dueDate: dueDate.toISOString().slice(0, 10),
          isRequired: true,
          status: 'PENDING',
        }, { transaction });
      }
      await changeCandidateStatus(candidate, 'ONBOARDING', null, 'Offer accepted; onboarding started', transaction);
    }
    await HrCandidateNotification.create({
      candidateId: candidate.id,
      eventType: `OFFER_${data.decision}`,
      recipientEmail: String(candidate.email),
      subject: data.decision === 'ACCEPT' ? 'Offer accepted' : 'Offer declined',
      message: data.remarks ?? `Your offer was ${data.decision.toLowerCase()}.`,
      deliveryStatus: 'QUEUED',
    }, { transaction });
    await audit(null, `HR_RECRUITMENT_OFFER_${data.decision}`, 'HrOffer', Number(offer.id), { remarks: data.remarks ?? null }, transaction);
    return { status };
  });
  if (result.status === 'EXPIRED') throw new HrError('Offer has expired and cannot be accepted', 409);
  ok(response, `Offer ${data.decision.toLowerCase()}ed`, result);
}

export async function withdrawRecruitmentOfferHandler(request: Request, response: Response): Promise<void> {
  const offerId = paramId(request, 'offerId');
  const { reason } = parseBody(z.object({ reason: z.string().trim().min(5).max(1000) }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const offer = await HrOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new HrError('Offer not found', 404);
    if (!['DRAFT', 'APPROVED', 'ISSUED'].includes(String(offer.status))) throw new HrError(`Cannot withdraw an offer in ${offer.status} status`, 409);
    const { candidate } = await candidateWithRequisition(Number(offer.candidateId), request, transaction);
    if (candidate.status === 'OFFERED') await changeCandidateStatus(candidate, 'WITHDRAWN', actorId(request), reason, transaction);
    await offer.update({ status: 'WITHDRAWN', offerTokenHash: null, decisionAt: new Date(), decisionRemarks: reason }, { transaction });
    await audit(actorId(request), 'HR_RECRUITMENT_OFFER_WITHDRAWN', 'HrOffer', offerId, { reason }, transaction);
    return offer.toJSON();
  });
  ok(response, 'Offer withdrawn', result);
}

export async function listCandidateNotificationsHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  await candidateWithRequisition(candidateId, request);
  const rows = await HrCandidateNotification.findAll({ where: { candidateId }, order: [['createdAt', 'DESC']] });
  ok(response, 'Candidate notifications retrieved', rows.map((row) => row.toJSON()));
}

export async function listRecruitmentOffersHandler(request: Request, response: Response): Promise<void> {
  const query = parseQuery(z.object({
    candidateId: z.coerce.number().int().positive().optional(),
    status: z.enum(['DRAFT', 'APPROVED', 'ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN']).optional(),
  }).strict(), request.query);
  const where: Record<string, unknown> = {};
  if (query.candidateId) {
    await candidateWithRequisition(query.candidateId, request);
    where.candidateId = query.candidateId;
  } else if (request.hrScope && request.hrScope.level !== 'ALL') {
    const requisitionWhere: Record<string, unknown> = request.hrScope.level === 'SELF'
      ? { requestedBy: request.authenticatedUser?.id ?? 0 }
      : { departmentId: { [Op.in]: request.hrScope.departmentIds } };
    const requisitions = await HrRequisition.findAll({ where: requisitionWhere, attributes: ['id'] });
    const candidates = await HrCandidate.findAll({
      where: { requisitionId: { [Op.in]: requisitions.map((row) => row.id) } },
      attributes: ['id'],
    });
    where.candidateId = { [Op.in]: candidates.map((row) => row.id) };
  }
  if (query.status) where.status = query.status;
  const rows = await HrOffer.findAll({ where, order: [['createdAt', 'DESC']] });
  ok(response, 'Offers retrieved', rows.map(offerPayload));
}

export async function listCandidateOnboardingTasksHandler(request: Request, response: Response): Promise<void> {
  const candidateId = paramId(request);
  await candidateWithRequisition(candidateId, request);
  const rows = await HrOnboardingTask.findAll({ where: { candidateId }, order: [['dueDate', 'ASC']] });
  ok(response, 'Candidate onboarding tasks retrieved', rows.map((row) => row.toJSON()));
}

export async function completeCandidateOnboardingTaskHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status, reason } = parseBody(z.object({
    status: z.enum(['DONE', 'WAIVED']),
    reason: z.string().trim().min(5).max(1000).optional(),
  }).strict(), request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const task = await HrOnboardingTask.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!task || !task.candidateId) throw new HrError('Candidate onboarding task not found', 404);
    await candidateWithRequisition(Number(task.candidateId), request, transaction);
    if (task.status !== 'PENDING') throw new HrError(`Onboarding task is already ${String(task.status).toLowerCase()}`, 409);
    if (status === 'WAIVED' && !reason) throw new HrError('A reason is required to waive an onboarding task', 400);
    await task.update({
      status,
      completedBy: actorId(request),
      completedAt: new Date(),
      completionRemarks: reason ?? null,
    }, { transaction });
    await audit(actorId(request), 'HR_CANDIDATE_ONBOARDING_TASK_COMPLETED', 'HrOnboardingTask', id, { status }, transaction);
    return task.toJSON();
  });
  ok(response, 'Candidate onboarding task updated', result);
}
