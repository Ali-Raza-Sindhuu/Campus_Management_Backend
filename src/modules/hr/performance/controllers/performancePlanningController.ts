import type { Request, Response } from 'express';
import { z } from 'zod';
import { Op } from 'sequelize';
import { created, ok, paramId, parseBody } from '../../access/services/hrHttp.js';
import { HrDevelopmentPlan, HrFeedback360, HrPerformanceGoal } from '../models/appraisal.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

function employeeFilter(request: Request): Record<string, unknown> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  return employeeId && Number.isInteger(employeeId) && employeeId > 0 ? { employeeId } : {};
}

export async function listGoalsHandler(request: Request, response: Response): Promise<void> {
  const rows = await HrPerformanceGoal.findAll({ where: employeeFilter(request), order: [['dueDate', 'ASC']] });
  ok(response, 'Performance goals retrieved', rows.map((row) => row.toJSON()));
}

export async function createGoalHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    employeeId: z.number().int().positive(),
    title: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(80),
    target: z.string().trim().max(2000).nullable().optional(),
    dueDate: z.string().date(),
  }).strict(), request.body);
  const row = await HrPerformanceGoal.create({ ...data, progress: 0, status: 'NOT_STARTED', createdBy: request.authenticatedUser?.id ?? null });
  await audit(request.authenticatedUser?.id ?? null, 'HR_PERFORMANCE_GOAL_CREATED', 'HrPerformanceGoal', row.id as number, { employeeId: data.employeeId, category: data.category });
  created(response, 'Performance goal created', row.toJSON());
}

export async function updateGoalProgressHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { progress } = parseBody(z.object({ progress: z.number().int().min(0).max(100) }).strict(), request.body);
  const row = await HrPerformanceGoal.findByPk(id);
  if (!row) throw new HrError('Performance goal not found', 404);
  const status = progress === 100 ? 'COMPLETED' : progress > 0 ? 'IN_PROGRESS' : 'NOT_STARTED';
  await row.update({ progress, status });
  await audit(request.authenticatedUser?.id ?? null, 'HR_PERFORMANCE_GOAL_PROGRESS_UPDATED', 'HrPerformanceGoal', id, { progress, status });
  ok(response, 'Goal progress updated', row.toJSON());
}

export async function listDevelopmentPlansHandler(request: Request, response: Response): Promise<void> {
  const rows = await HrDevelopmentPlan.findAll({ where: employeeFilter(request), order: [['targetDate', 'ASC']] });
  ok(response, 'Development plans retrieved', rows.map((row) => row.toJSON()));
}

export async function createDevelopmentPlanHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    employeeId: z.number().int().positive(),
    objective: z.string().trim().min(1).max(200),
    activity: z.string().trim().min(1).max(5000),
    owner: z.string().trim().min(1).max(80),
    targetDate: z.string().date(),
  }).strict(), request.body);
  const row = await HrDevelopmentPlan.create({ ...data, status: 'PLANNED', createdBy: request.authenticatedUser?.id ?? null });
  await audit(request.authenticatedUser?.id ?? null, 'HR_DEVELOPMENT_PLAN_CREATED', 'HrDevelopmentPlan', row.id as number, { employeeId: data.employeeId });
  created(response, 'Development action created', row.toJSON());
}

export async function updateDevelopmentPlanStatusHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status } = parseBody(z.object({ status: z.enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED']) }).strict(), request.body);
  const row = await HrDevelopmentPlan.findByPk(id);
  if (!row) throw new HrError('Development plan not found', 404);
  await row.update({ status });
  await audit(request.authenticatedUser?.id ?? null, 'HR_DEVELOPMENT_PLAN_STATUS_UPDATED', 'HrDevelopmentPlan', id, { status });
  ok(response, 'Development plan updated', row.toJSON());
}

export async function listFeedback360Handler(request: Request, response: Response): Promise<void> {
  const actorId = request.authenticatedUser?.id;
  const rows = await HrFeedback360.findAll({
    where: { ...employeeFilter(request), [Op.or]: [{ visibility: { [Op.ne]: 'PRIVATE' } }, { createdBy: actorId }] },
    order: [['createdAt', 'DESC']],
  });
  ok(response, '360-degree feedback retrieved', rows.map((row) => row.toJSON()));
}

export async function createFeedback360Handler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    employeeId: z.number().int().positive(),
    reviewerEmployeeId: z.number().int().positive().nullable().optional(),
    relationship: z.enum(['MANAGER', 'PEER', 'DIRECT_REPORT', 'SELF']),
    strengths: z.string().trim().min(1).max(5000),
    improvement: z.string().trim().min(1).max(5000),
    visibility: z.enum(['PRIVATE', 'REVIEWERS', 'HR']).default('HR'),
  }).strict(), request.body);
  const row = await HrFeedback360.create({ ...data, createdBy: request.authenticatedUser?.id ?? null });
  await audit(request.authenticatedUser?.id ?? null, 'HR_FEEDBACK_360_CREATED', 'HrFeedback360', row.id as number, { employeeId: data.employeeId, visibility: data.visibility });
  created(response, '360-degree feedback saved', row.toJSON());
}
