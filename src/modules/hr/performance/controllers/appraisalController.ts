import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrRatingScale,
  HrAppraisalTemplate,
  HrAppraisalCycle,
  HrAppraisal,
  HrTenureReview,
} from '../models/appraisal.js';
import { HrEmployee } from '../../people/models/employee.js';
import { calculateOverallAppraisalScore } from '../services/appraisalEngine.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

// ---- RATING SCALES ----
export async function listRatingScalesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrRatingScale.findAll();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createRatingScaleHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(120),
      levels: z.array(z.object({ label: z.string(), minScore: z.number().min(0) })).min(2),
    }).strict(),
    request.body
  );

  const scale = await HrRatingScale.create(data);
  created(response, 'Rating scale created', scale.toJSON());
}

// ---- APPRAISAL TEMPLATES ----
export async function listAppraisalTemplatesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrAppraisalTemplate.findAll();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createAppraisalTemplateHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(150),
      appliesToCategory: z.string().optional(),
      sections: z.array(
        z.object({
          key: z.string(),
          title: z.string(),
          weight: z.number().positive(),
          criteria: z.array(z.string()).optional(),
        })
      ).min(1),
    }).strict(),
    request.body
  );

  const template = await HrAppraisalTemplate.create(data);
  created(response, 'Appraisal template created', template.toJSON());
}

// ---- APPRAISAL CYCLES ----
export async function listCyclesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrAppraisalCycle.findAll({ order: [['periodStart', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createCycleHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(150),
      periodStart: z.string().date(),
      periodEnd: z.string().date(),
      templateId: z.number().int().positive(),
      ratingScaleId: z.number().int().positive(),
    }).strict(),
    request.body
  );

  const cycle = await HrAppraisalCycle.create({ ...data, status: 'DRAFT' });
  created(response, 'Cycle created', cycle.toJSON());
}

export async function openCycleHandler(request: Request, response: Response): Promise<void> {
  const cycleId = paramId(request);
  const cycle = await HrAppraisalCycle.findByPk(cycleId);
  if (!cycle) throw new HrError('Cycle not found', 404);

  await cycle.update({ status: 'OPEN' });

  // Generate appraisals for active employees
  const employees = await HrEmployee.findAll({ where: { status: 'ACTIVE' } });
  for (const emp of employees) {
    await HrAppraisal.findOrCreate({
      where: { cycleId: cycle.id as number, employeeId: emp.id as number },
      defaults: {
        cycleId: cycle.id as number,
        employeeId: emp.id as number,
        reviewerEmployeeId: emp.reportingManagerEmployeeId as number | null,
        status: 'SELF_REVIEW',
      },
    });
  }

  ok(response, `Cycle opened and appraisals generated for ${employees.length} employees`, cycle.toJSON());
}

// ---- APPRAISALS ----
export async function listAppraisalsHandler(request: Request, response: Response): Promise<void> {
  const cycleId = request.query.cycleId ? Number(request.query.cycleId) : undefined;
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (cycleId) where.cycleId = cycleId;
  if (employeeId) where.employeeId = employeeId;

  const rows = await HrAppraisal.findAll({ where });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function submitSelfScoresHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { selfScores } = parseBody(
    z.object({
      selfScores: z.array(z.object({ key: z.string(), score: z.number().min(0).max(100) })),
    }).strict(),
    request.body
  );

  const appraisal = await HrAppraisal.findByPk(id);
  if (!appraisal) throw new HrError('Appraisal not found', 404);
  const actorEmployee = await HrEmployee.findOne({ where: { userId: request.authenticatedUser?.id ?? 0 } });
  if (actorEmployee && Number(actorEmployee.id) === Number(appraisal.reviewerEmployeeId ?? 0)) throw new HrError('A reviewer cannot submit the self review', 403);
  if (!['SELF_REVIEW', 'NOT_STARTED'].includes(String(appraisal.status))) throw new HrError('Self review is not the current appraisal stage', 409);

  await appraisal.update({
    selfScores,
    status: 'MANAGER_REVIEW',
  });

  ok(response, 'Self review submitted', appraisal.toJSON());
}

export async function submitManagerReviewHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { managerScores, recommendation, comments, expectedVersion } = parseBody(
    z.object({
      managerScores: z.array(z.object({ key: z.string(), score: z.number().min(0).max(100), weight: z.number() })),
      recommendation: z.enum(['NONE', 'INCREMENT', 'PROMOTION', 'TENURE', 'IMPROVEMENT_PLAN', 'NO_ACTION']).optional(),
      comments: z.record(z.string(), z.any()).optional(),
      expectedVersion: z.number().int().nonnegative(),
    }).strict(),
    request.body
  );

  const appraisal = await HrAppraisal.findByPk(id);
  if (!appraisal) throw new HrError('Appraisal not found', 404);
  const actorEmployee = await HrEmployee.findOne({ where: { userId: request.authenticatedUser?.id ?? 0 } });
  if (actorEmployee && Number(actorEmployee.id) === Number(appraisal.employeeId)) throw new HrError('The appraisee cannot submit the manager review', 403);
  if (appraisal.status !== 'MANAGER_REVIEW') throw new HrError('Manager review is not the current appraisal stage', 409);
  if (appraisal.approvedAt) throw new HrError('Approved appraisals are locked', 409);

  const cycle = await HrAppraisalCycle.findByPk(appraisal.cycleId as number);
  const scale = cycle ? await HrRatingScale.findByPk(cycle.ratingScaleId as number) : null;
  const levels = (scale?.levels as any) ?? [{ label: 'SATISFACTORY', minScore: 50 }];

  const scoreRes = calculateOverallAppraisalScore(managerScores, levels);
  if (!scoreRes.valid) throw new HrError(scoreRes.error ?? 'Invalid scores or weights', 400);

  const [updated] = await HrAppraisal.update({
    managerScores,
    finalScores: managerScores,
    overallScore: scoreRes.overallScore,
    ratingLabel: scoreRes.ratingLabel,
    recommendation: recommendation ?? 'NONE',
    comments: comments ?? null,
    status: 'FINAL',
    version: Number(appraisal.version) + 1,
  }, { where: { id, version: expectedVersion } });
  if (updated !== 1) throw new HrError('Appraisal was changed by another reviewer; reload before saving', 409);
  await appraisal.reload();

  ok(response, 'Manager review finalized', appraisal.toJSON());
}

// ---- TENURE REVIEWS ----
export async function listTenureReviewsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrTenureReview.findAll({ order: [['dueDate', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function scheduleTenureReviewHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      milestone: z.enum(['MID_TERM', 'FINAL']),
      dueDate: z.string().date(),
    }).strict(),
    request.body
  );

  const review = await HrTenureReview.create({ ...data, status: 'SCHEDULED', decision: 'PENDING' });
  created(response, 'Tenure review scheduled', review.toJSON());
}
