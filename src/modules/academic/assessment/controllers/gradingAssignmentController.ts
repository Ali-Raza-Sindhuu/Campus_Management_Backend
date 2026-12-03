import type { Request, Response } from 'express';
import { DatabaseError, UniqueConstraintError } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionSession, GradingSystem, GradingSystemVersion, ProgrammeGradingAssignment, ProgrammeGradingAssignmentHistory, ProgrammeGradingAssignmentScope, Program } from '../../../../models/index.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { audit } from '../../../../services/admission/auditLog.js';

const idSchema = z.coerce.number().int().positive();
const assignmentInput = z.object({
  gradingSystemVersionId: idSchema,
  admissionSessionId: idSchema.nullable().optional(),
}).strict();
const endInput = z.object({
  version: z.coerce.number().int().nonnegative(),
  reason: z.string().trim().max(2000).nullable().optional(),
}).strict();

function requestId(request: Request, key: string): number | undefined {
  const parsed = idSchema.safeParse(request.params[key]);
  return parsed.success ? parsed.data : undefined;
}

function isDuplicateKey(error: unknown): boolean {
  if (error instanceof UniqueConstraintError) return true;
  if (!(error instanceof DatabaseError)) return false;
  return (error.original as { code?: string } | undefined)?.code === 'ER_DUP_ENTRY';
}

export async function listProgrammeGradingAssignments(request: Request, response: Response): Promise<void> {
  const programId = requestId(request, 'programId');
  if (!programId) { response.status(400).json({ success: false, message: 'Invalid programme id', errors: [] }); return; }
  const sessionId = request.query.admissionSessionId === undefined ? undefined : idSchema.safeParse(request.query.admissionSessionId);
  if (sessionId && !sessionId.success) { response.status(400).json({ success: false, message: 'Invalid admission session id', errors: [] }); return; }
  const includeEnded = request.query.includeEnded === 'true';
  const where = {
    programId,
    ...(sessionId ? { admissionSessionId: sessionId.data } : {}),
    ...(!includeEnded ? { endedAt: null } : {}),
  };
  const rows = await ProgrammeGradingAssignment.findAll({
    where,
    include: [
      { model: AdmissionSession, as: 'admissionSession', attributes: ['id', 'name', 'academicYear', 'sessionType'] },
      { model: GradingSystemVersion, as: 'gradingSystemVersion', include: [{ model: GradingSystem, as: 'gradingSystem', attributes: ['id', 'code', 'name'] }] },
      { model: ProgrammeGradingAssignmentHistory, as: 'history', order: [['createdAt', 'ASC']] },
    ],
    order: [['createdAt', 'DESC']],
  });
  response.json({ success: true, message: 'Programme grading assignments retrieved', data: rows });
}

export async function createProgrammeGradingAssignment(request: Request, response: Response): Promise<void> {
  const programId = requestId(request, 'programId');
  const parsed = assignmentInput.safeParse(request.body);
  if (!programId) { response.status(400).json({ success: false, message: 'Invalid programme id', errors: [] }); return; }
  if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid grading assignment details', errors: parsed.error.issues }); return; }

  try {
    const assignmentId = await sequelize.transaction(async (transaction) => {
      const program = await Program.findByPk(programId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!program) throw new NotFoundError('Programme not found');
      if (parsed.data.admissionSessionId != null) {
        const session = await AdmissionSession.findByPk(parsed.data.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!session) throw new NotFoundError('Admission session not found');
      }
      const gradingVersion = await GradingSystemVersion.findByPk(parsed.data.gradingSystemVersionId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!gradingVersion) throw new NotFoundError('Grading system version not found');
      if (gradingVersion.status !== 'PUBLISHED') throw new ConflictError('Only a published grading system version can be assigned');

      const assignment = await ProgrammeGradingAssignment.create({
        programId,
        admissionSessionId: parsed.data.admissionSessionId ?? null,
        gradingSystemVersionId: gradingVersion.id,
        version: 0,
        createdBy: request.authenticatedUser?.id ?? null,
        updatedBy: request.authenticatedUser?.id ?? null,
      }, { transaction });
      const scopeKey = `${programId}:${parsed.data.admissionSessionId ?? 'ALL'}`;
      await ProgrammeGradingAssignmentScope.create({ scopeKey, assignmentId: assignment.id, createdAt: new Date() }, { transaction });
      await ProgrammeGradingAssignmentHistory.create({
        assignmentId: assignment.id, action: 'ASSIGNED', fromVersion: null, toVersion: 0,
        actorId: request.authenticatedUser?.id ?? null,
      }, { transaction });
      await audit(request.authenticatedUser?.id ?? null, 'GRADING_ASSIGNMENT_CREATED', 'ProgrammeGradingAssignment', assignment.id, {
        programId, admissionSessionId: parsed.data.admissionSessionId ?? null, gradingSystemVersionId: gradingVersion.id,
      }, transaction);
      return assignment.id;
    });
    const assignment = await ProgrammeGradingAssignment.findByPk(assignmentId, {
      include: [
        { model: AdmissionSession, as: 'admissionSession', attributes: ['id', 'name', 'academicYear', 'sessionType'] },
        { model: GradingSystemVersion, as: 'gradingSystemVersion', include: [{ model: GradingSystem, as: 'gradingSystem', attributes: ['id', 'code', 'name'] }] },
        { model: ProgrammeGradingAssignmentHistory, as: 'history' },
      ],
    });
    response.status(201).json({ success: true, message: 'Grading system assigned to programme', data: assignment });
  } catch (error) {
    if (isDuplicateKey(error)) { response.status(409).json({ success: false, message: 'An active grading assignment already exists for this programme and intake', errors: [] }); return; }
    throw error;
  }
}

export async function endProgrammeGradingAssignment(request: Request, response: Response): Promise<void> {
  const assignmentId = requestId(request, 'id');
  const parsed = endInput.safeParse(request.body);
  if (!assignmentId) { response.status(400).json({ success: false, message: 'Invalid grading assignment id', errors: [] }); return; }
  if (!parsed.success) { response.status(400).json({ success: false, message: 'A version is required to end the assignment', errors: parsed.error.issues }); return; }

  const result = await sequelize.transaction(async (transaction) => {
    const assignment = await ProgrammeGradingAssignment.findByPk(assignmentId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!assignment) return { status: 404 as const };
    if (assignment.endedAt) throw new ConflictError('This grading assignment has already ended');
    const previousVersion = assignment.version;
    await updateWithVersion(assignment, parsed.data.version, {
      endedAt: new Date(),
      endedBy: request.authenticatedUser?.id ?? null,
      updatedBy: request.authenticatedUser?.id ?? null,
    }, transaction);
    const deleted = await ProgrammeGradingAssignmentScope.destroy({ where: { assignmentId }, transaction });
    if (deleted !== 1) throw new ConflictError('The active assignment scope no longer exists; reload and try again');
    await ProgrammeGradingAssignmentHistory.create({
      assignmentId,
      action: 'ENDED',
      fromVersion: previousVersion,
      toVersion: assignment.version,
      reason: parsed.data.reason ?? null,
      actorId: request.authenticatedUser?.id ?? null,
    }, { transaction });
    await audit(request.authenticatedUser?.id ?? null, 'GRADING_ASSIGNMENT_ENDED', 'ProgrammeGradingAssignment', assignmentId, {
      programId: assignment.programId, admissionSessionId: assignment.admissionSessionId, reason: parsed.data.reason ?? null,
    }, transaction);
    return { status: 200 as const, assignmentId: assignment.id };
  });
  if (result.status === 404) { response.status(404).json({ success: false, message: 'Grading assignment not found', errors: [] }); return; }
  const assignment = await ProgrammeGradingAssignment.findByPk(result.assignmentId, {
    include: [
      { model: AdmissionSession, as: 'admissionSession', attributes: ['id', 'name', 'academicYear', 'sessionType'] },
      { model: GradingSystemVersion, as: 'gradingSystemVersion', include: [{ model: GradingSystem, as: 'gradingSystem', attributes: ['id', 'code', 'name'] }] },
      { model: ProgrammeGradingAssignmentHistory, as: 'history' },
    ],
  });
  if (!assignment) throw new NotFoundError('Grading assignment not found');
  response.json({ success: true, message: 'Grading assignment ended', data: assignment });
}
