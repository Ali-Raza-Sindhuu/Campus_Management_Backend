import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../lib/hrHttp.js';
import {
  HrAppointment,
  HrContract,
  HrProbation,
  HrRoleAssignment,
  HrLetter,
} from '../../models/hr/appointments.js';
import { createAppointment, approveAppointment, syncRoleAssignment } from '../../services/hr/appointmentService.js';
import { HrError } from '../../services/hr/hrErrors.js';

// ---- APPOINTMENTS ----
export async function listAppointmentsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await HrAppointment.findAll({ where, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createAppointmentHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      positionId: z.number().int().positive().nullable().optional(),
      designationId: z.number().int().positive(),
      departmentId: z.number().int().positive().nullable().optional(),
      academicUnitId: z.number().int().positive().nullable().optional(),
      officeId: z.number().int().positive().nullable().optional(),
      gradeId: z.number().int().positive().nullable().optional(),
      employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
      startDate: z.string().date(),
      endDate: z.string().date().nullable().optional(),
      probationEndDate: z.string().date().nullable().optional(),
      reportingManagerEmployeeId: z.number().int().positive().nullable().optional(),
      workingPattern: z.enum(['FULL_TIME', 'PART_TIME', 'HOURLY']).optional(),
      weeklyHours: z.number().int().min(1).nullable().optional(),
      isPrimary: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const result = await createAppointment(data, request.authenticatedUser?.id ?? null);
  created(response, 'Appointment created', result);
}

export async function approveAppointmentHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { overrideReason } = parseBody(
    z.object({ overrideReason: z.string().optional() }).strict(),
    request.body
  );

  const result = await approveAppointment(id, request.authenticatedUser?.id ?? null, overrideReason);
  ok(response, 'Appointment approved and activated', result);
}

// ---- CONTRACTS ----
export async function listContractsHandler(request: Request, response: Response): Promise<void> {
  const appointmentId = paramId(request);
  const rows = await HrContract.findAll({ where: { appointmentId }, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createContractHandler(request: Request, response: Response): Promise<void> {
  const appointmentId = paramId(request);
  const data = parseBody(
    z.object({
      contractNumber: z.string().min(1).max(80),
      startDate: z.string().date(),
      endDate: z.string().date(),
      terms: z.record(z.string(), z.any()).optional(),
    }).strict(),
    request.body
  );

  const contract = await HrContract.create({ ...data, appointmentId, status: 'ACTIVE' });
  created(response, 'Contract created', contract.toJSON());
}

// ---- PROBATIONS ----
export async function listProbationsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrProbation.findAll({ where: { status: 'RUNNING' }, order: [['endDate', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function decideProbationHandler(request: Request, response: Response): Promise<void> {
  const probationId = paramId(request);
  const { decision, extendedUntil, notes } = parseBody(
    z.object({
      decision: z.enum(['CONFIRMED', 'EXTENDED', 'FAILED']),
      extendedUntil: z.string().date().optional(),
      notes: z.string().optional(),
    }).strict(),
    request.body
  );

  const prob = await HrProbation.findByPk(probationId);
  if (!prob) throw new HrError('Probation not found', 404);

  await prob.update({
    status: decision,
    extendedUntil: extendedUntil ?? null,
    notes: notes ?? null,
    decidedBy: request.authenticatedUser?.id ?? null,
    decidedAt: new Date(),
  });

  ok(response, `Probation ${decision.toLowerCase()}`, prob.toJSON());
}

// ---- ROLE ASSIGNMENTS ----
export async function listRoleAssignmentsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await HrRoleAssignment.findAll({ where, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createRoleAssignmentHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      roleType: z.enum(['HEAD_OF_DEPARTMENT', 'DEAN', 'PROGRAMME_COORDINATOR', 'COMMITTEE_MEMBER', 'COMMITTEE_CHAIR', 'DIRECTOR', 'OTHER']),
      scopeType: z.enum(['DEPARTMENT', 'ACADEMIC_UNIT', 'OFFICE', 'PROGRAMME', 'COMMITTEE']),
      scopeId: z.number().int().positive().optional(),
      committeeCode: z.string().optional(),
      startDate: z.string().date(),
      endDate: z.string().date().nullable().optional(),
      workloadReliefCreditHours: z.number().min(0).max(18).optional(),
    }).strict(),
    request.body
  );

  const assignment = await HrRoleAssignment.create({ ...data, status: 'ACTIVE' });
  await syncRoleAssignment(assignment.id as number, request.authenticatedUser?.id ?? null);
  created(response, 'Role assigned', assignment.toJSON());
}

export async function endRoleAssignmentHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const assignment = await HrRoleAssignment.findByPk(id);
  if (!assignment) throw new HrError('Role assignment not found', 404);

  await assignment.update({ status: 'ENDED', endDate: new Date() });
  await syncRoleAssignment(assignment.id as number, request.authenticatedUser?.id ?? null);
  ok(response, 'Role assignment ended', assignment.toJSON());
}

// ---- LETTERS ----
export async function listLettersHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrLetter.findAll({ where: { employeeId }, order: [['issuedAt', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function getLetterHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const letter = await HrLetter.findByPk(id);
  if (!letter) throw new HrError('Letter not found', 404);
  ok(response, 'OK', letter.toJSON());
}
