import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { getPermissionsForRole, roleHasPermission } from '../../../../services/hr/permissionService.js';
import {
  AdmissionMeritListError,
  approveMeritRun,
  candidateMeritPosition,
  compareMeritRuns,
  createOrRegenerateMeritRun,
  exportMeritRun,
  getMeritRun,
  getMeritRunEntries,
  listMeritRuns,
  meritCutoffSummary,
  publishMeritRun,
  reviewMeritRun,
  supersedeMeritRun,
} from '../services/admissionMeritListService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const idSchema = z.coerce.number().int().positive();
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).strict();
const runListSchema = pageSchema.extend({
  cycleId: idSchema.optional(),
  status: z.enum(['DRAFT', 'REVIEWED', 'APPROVED', 'PUBLISHED', 'SUPERSEDED']).optional(),
}).strict();
const entryListSchema = pageSchema.extend({
  outcome: z.enum(['SELECTED', 'WAITLISTED', 'NOT_SELECTED']).optional(),
  offeringId: idSchema.optional(),
  quotaCode: z.string().trim().min(1).max(40).optional(),
}).strict();
const createRunSchema = z.object({
  cycleId: idSchema,
  roundNumber: z.number().int().positive(),
  programOfferingId: idSchema.nullable().optional(),
}).strict();
const supersedeSchema = z.object({ replacementRunId: idSchema }).strict();
const emptySchema = z.object({}).strict();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionMeritListError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({
      success: false,
      message: 'Invalid request.',
      errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
    return;
  }
  next(error);
}

function parseId(request: Request, key: string): number {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) throw new AdmissionMeritListError(422, `Invalid ${key}.`, [{ field: key, message: 'A positive integer is required.' }]);
  return parsed.data;
}

function parseQuery<T extends z.ZodType>(schema: T, request: Request): z.infer<T> {
  const parsed = schema.safeParse(request.query);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

function parseBody<T extends z.ZodType>(schema: T, request: Request, response: Response): z.infer<T> | null {
  const parsed = schema.safeParse(request.body ?? {});
  if (!parsed.success) {
    response.status(422).json({
      success: false,
      message: 'Invalid request.',
      errors: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
    return null;
  }
  return parsed.data;
}

async function respond<T>(response: Response, next: NextFunction, work: () => Promise<T>, status = 200): Promise<void> {
  try {
    const data = await work();
    response.status(status).json({ success: true, message: 'Request completed.', data });
  } catch (error) {
    sendError(response, next, error);
  }
}

router.post('/admin/admissions/merit-runs', requirePermission('admission.merit_list.generate'), async (request, response, next) => {
  const body = parseBody(createRunSchema, request, response);
  if (!body) return;
  await respond(response, next, () => createOrRegenerateMeritRun({
    ...body,
    programOfferingId: body.programOfferingId ?? null,
    actorId: actorId(request),
  }), 201);
});

router.get('/admin/admissions/merit-runs', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  try {
    const query = parseQuery(runListSchema, request);
    response.json({ success: true, message: 'Merit runs retrieved.', ...await listMeritRuns(query) });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/merit-runs/:runId', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  await respond(response, next, () => getMeritRun(parseId(request, 'runId')));
});

router.get('/admin/admissions/merit-runs/:runId/entries', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  try {
    const runId = parseId(request, 'runId');
    const query = parseQuery(entryListSchema, request);
    response.json({ success: true, message: 'Merit list entries retrieved.', ...await getMeritRunEntries({ runId, ...query }) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/merit-runs/:runId/regenerate', requirePermission('admission.merit_list.generate'), async (request, response, next) => {
  const body = parseBody(emptySchema, request, response);
  if (!body) return;
  await respond(response, next, async () => {
    const run = await getMeritRun(parseId(request, 'runId'));
    return createOrRegenerateMeritRun({
      cycleId: Number(run.cycleId),
      roundNumber: Number(run.roundNumber),
      programOfferingId: run.programOfferingId == null ? null : Number(run.programOfferingId),
      actorId: actorId(request),
    });
  });
});

router.get('/admin/admissions/merit-runs/:runId/compare/:otherRunId', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  await respond(response, next, () => compareMeritRuns(parseId(request, 'runId'), parseId(request, 'otherRunId')));
});

router.post('/admin/admissions/merit-runs/:runId/review', requirePermission('admission.merit_list.approve'), async (request, response, next) => {
  const body = parseBody(emptySchema, request, response);
  if (!body) return;
  await respond(response, next, () => reviewMeritRun(parseId(request, 'runId'), actorId(request)));
});

router.post('/admin/admissions/merit-runs/:runId/approve', requirePermission('admission.merit_list.approve'), async (request, response, next) => {
  const body = parseBody(emptySchema, request, response);
  if (!body) return;
  await respond(response, next, () => approveMeritRun(parseId(request, 'runId'), actorId(request)));
});

router.post('/admin/admissions/merit-runs/:runId/publish', requirePermission('admission.merit_list.publish'), async (request, response, next) => {
  const body = parseBody(emptySchema, request, response);
  if (!body) return;
  try {
    const role = request.authenticatedRole;
    const permissions = role ? await getPermissionsForRole(role.name) : new Set<string>();
    const hasOverride = roleHasPermission(permissions, 'admission.merit_list.override');
    await respond(response, next, () => publishMeritRun(parseId(request, 'runId'), actorId(request), hasOverride));
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/merit-runs/:runId/supersede', requirePermission('admission.merit_list.publish'), async (request, response, next) => {
  const body = parseBody(supersedeSchema, request, response);
  if (!body) return;
  await respond(response, next, () => supersedeMeritRun(parseId(request, 'runId'), body.replacementRunId, actorId(request)));
});

router.get('/admin/admissions/merit-runs/:runId/cutoffs', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  await respond(response, next, () => meritCutoffSummary(parseId(request, 'runId')));
});

router.get('/admin/admissions/merit-runs/:runId/export', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  try {
    const runId = parseId(request, 'runId');
    const csv = await exportMeritRun(runId);
    response.status(200).type('text/csv').attachment(`merit-run-${runId}.csv`).send(csv);
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/applications/:applicationId/merit-position', requirePermission('admission.merit_list.view'), async (request, response, next) => {
  try {
    const applicationId = parseId(request, 'applicationId');
    const runId = request.query.runId == null ? undefined : idSchema.parse(request.query.runId);
    response.json({ success: true, message: 'Candidate merit position retrieved.', data: await candidateMeritPosition(applicationId, runId) });
  } catch (error) { sendError(response, next, error); }
});

export default router;
