import type { Request, Response } from 'express';
import { z } from 'zod';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrAppointment,
  HrContract,
  HrProbation,
  HrRoleAssignment,
  HrLetter,
  HrPromotion,
  HrContractTemplate,
} from '../models/appointments.js';
import { createAppointment, approveAppointment, syncRoleAssignment } from '../services/appointmentService.js';
import { changeEmployeeStatus } from '../../people/services/employeeService.js';
import { deactivateAccount } from '../../access/services/accountService.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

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

  const contract = await sequelize.transaction(async (transaction: Transaction) => {
    const appointment = await HrAppointment.findByPk(appointmentId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!appointment) throw new HrError('Appointment not found', 404);
    const [employeeOverlap] = await sequelize.query<{ id: number }>(`SELECT c.id FROM hr_contracts c JOIN hr_appointments a ON a.id = c.appointment_id WHERE a.employee_id = :employeeId AND c.status = 'ACTIVE' AND c.start_date <= :endDate AND c.end_date >= :startDate LIMIT 1 FOR UPDATE`, { replacements: { employeeId: appointment.employeeId, startDate: data.startDate, endDate: data.endDate }, type: QueryTypes.SELECT, transaction });
    if (employeeOverlap) throw new HrError('Employee already has an overlapping active contract', 409);
    const overlap = await HrContract.findOne({ where: { appointmentId, status: 'ACTIVE', startDate: { [Op.lte]: data.endDate }, endDate: { [Op.gte]: data.startDate } }, transaction, lock: transaction.LOCK.UPDATE });
    if (overlap) throw new HrError('Employee already has an overlapping active contract', 409);
    return HrContract.create({ ...data, appointmentId, status: 'ACTIVE' }, { transaction });
  });
  created(response, 'Contract created', contract.toJSON());
}

export async function endContractHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const contract = await HrContract.findByPk(id);
  if (!contract) throw new HrError('Contract not found', 404);
  if (contract.status !== 'ACTIVE') throw new HrError(`Cannot end contract in status ${contract.status}`, 409);
  await contract.update({ status: 'TERMINATED', endDate: new Date() });
  const appointment = await HrAppointment.findByPk(contract.appointmentId as number);
  if (appointment) {
    await appointment.update({ status: 'ENDED', endDate: new Date() });
    await changeEmployeeStatus(appointment.employeeId as number, 'SEPARATED', new Date().toISOString().slice(0, 10), 'Contract ended', request.authenticatedUser?.id ?? null);
    await deactivateAccount(appointment.employeeId as number, request.authenticatedUser?.id ?? null).catch((error) => { if (!(error instanceof HrError) || error.status !== 404) throw error; });
  }
  await audit(request.authenticatedUser?.id ?? null, 'HR_CONTRACT_ENDED', 'HrContract', id, { appointmentId: contract.appointmentId });
  ok(response, 'Contract ended and employee access deactivated', contract.toJSON());
}

export async function listContractTemplatesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrContractTemplate.findAll({ order: [['name', 'ASC']] });
  ok(response, 'Contract templates retrieved', rows.map((row) => row.toJSON()));
}

export async function createContractTemplateHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    code: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(180),
    employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']).nullable().optional(),
    terms: z.record(z.string(), z.unknown()),
    status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  }).strict(), request.body);
  const template = await HrContractTemplate.create({ ...data, createdBy: request.authenticatedUser?.id ?? null });
  await audit(request.authenticatedUser?.id ?? null, 'HR_CONTRACT_TEMPLATE_CREATED', 'HrContractTemplate', template.id as number, { code: data.code });
  created(response, 'Contract template created', template.toJSON());
}

export async function patchContractTemplateHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const template = await HrContractTemplate.findByPk(id);
  if (!template) throw new HrError('Contract template not found', 404);
  const data = parseBody(z.object({
    name: z.string().trim().min(1).max(180).optional(),
    employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']).nullable().optional(),
    terms: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  }).strict(), request.body);
  await template.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_CONTRACT_TEMPLATE_UPDATED', 'HrContractTemplate', id, { status: data.status });
  ok(response, 'Contract template updated', template.toJSON());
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

export async function listPromotionsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const rows = await HrPromotion.findAll({ where: employeeId ? { employeeId } : {}, order: [['createdAt', 'DESC']] });
  ok(response, 'Promotion requests retrieved', rows.map((row) => row.toJSON()));
}

export async function createPromotionHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(z.object({
    fromRank: z.string().trim().min(1).max(60),
    toRank: z.string().trim().min(1).max(60),
    effectiveDate: z.string().date(),
    committeeNotes: z.string().max(5000).optional(),
  }).strict(), request.body);
  if (data.fromRank === data.toRank) throw new HrError('Promotion target rank must differ from the current rank', 400);
  const pending = await HrPromotion.findOne({ where: { employeeId, status: { [Op.in]: ['DRAFT', 'REQUESTED', 'UNDER_REVIEW'] } } });
  if (pending) throw new HrError('This employee already has a pending promotion request', 409);
  const promotion = await HrPromotion.create({ ...data, employeeId, status: 'REQUESTED', requestedBy: request.authenticatedUser?.id ?? null });
  await audit(request.authenticatedUser?.id ?? null, 'HR_PROMOTION_REQUESTED', 'HrPromotion', promotion.id as number, { employeeId, fromRank: data.fromRank, toRank: data.toRank });
  created(response, 'Promotion request submitted', promotion.toJSON());
}

export async function decidePromotionHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { decision, committeeNotes } = parseBody(z.object({
    decision: z.enum(['RECOMMENDED', 'APPROVED', 'REJECTED']),
    committeeNotes: z.string().max(5000).optional(),
  }).strict(), request.body);
  const promotion = await HrPromotion.findByPk(id);
  if (!promotion) throw new HrError('Promotion request not found', 404);
  if (!['REQUESTED', 'UNDER_REVIEW', 'RECOMMENDED'].includes(String(promotion.status))) throw new HrError('Promotion request has already been decided', 409);
  if (decision === 'APPROVED' && promotion.requestedBy === request.authenticatedUser?.id) throw new HrError('The requester cannot approve their own promotion', 403);
  await promotion.update({
    status: decision,
    committeeNotes: committeeNotes ?? promotion.committeeNotes,
    decidedBy: decision === 'RECOMMENDED' ? null : request.authenticatedUser?.id ?? null,
    decidedAt: decision === 'RECOMMENDED' ? null : new Date(),
  });
  await audit(request.authenticatedUser?.id ?? null, 'HR_PROMOTION_DECIDED', 'HrPromotion', id, { decision });
  ok(response, `Promotion ${decision.toLowerCase()}`, promotion.toJSON());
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
