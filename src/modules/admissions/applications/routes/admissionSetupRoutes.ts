import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  adminSessionPrograms,
  adminSessions,
  createSession,
  updateSession,
  updateSessionProgram,
} from '../../../academic/structure/controllers/academicController.js';
import {
  AdmissionSetupError,
  cloneCycle,
  createCycle,
  createQuotaType,
  cycleLookupData,
  cycleReadiness,
  cycleSeatSummary,
  deleteCycle,
  deleteProgramSeats,
  deleteQuotaType,
  getCycle,
  getProgramSeat,
  getQuotaType,
  listCycles,
  listQuotaTypes,
  listProgramSeats,
  mapUnknownError,
  saveProgramSeats,
  serializeCycle,
  transitionCycle,
  updateCycle,
  updateQuotaType,
  type CycleValues,
} from '../services/admissionSetupService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
router.use('/admin/admission-sessions', requireAuth);

const idSchema = z.coerce.number().int().positive();
const dateTime = z.string().datetime({ offset: true });
const cycleFields = {
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(100),
  degreeLevelId: idSchema.nullable().optional(),
  intakeTermId: idSchema,
  applicationOpenAt: dateTime,
  applicationCloseAt: dateTime,
  lateCloseAt: dateTime.nullable().optional(),
  testStart: dateTime,
  testEnd: dateTime,
  meritPublishDate: dateTime,
  enrollmentDeadline: dateTime,
  notes: z.string().max(5000).nullable().optional(),
};
const createCycleSchema = z.object(cycleFields).strict();
const updateCycleSchema = z.object({
  code: cycleFields.code.optional(),
  name: cycleFields.name.optional(),
  degreeLevelId: cycleFields.degreeLevelId,
  intakeTermId: cycleFields.intakeTermId.optional(),
  applicationOpenAt: cycleFields.applicationOpenAt.optional(),
  applicationCloseAt: cycleFields.applicationCloseAt.optional(),
  lateCloseAt: cycleFields.lateCloseAt,
  testStart: cycleFields.testStart.optional(),
  testEnd: cycleFields.testEnd.optional(),
  meritPublishDate: cycleFields.meritPublishDate.optional(),
  enrollmentDeadline: cycleFields.enrollmentDeadline.optional(),
  notes: cycleFields.notes,
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const quotaTypeSchema = z.object({
  code: z.string().trim().min(1).max(40).regex(/^[A-Z0-9_]+$/),
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().nonnegative().optional(),
  description: z.string().max(5000).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();
const quotaTypeUpdateSchema = quotaTypeSchema.partial().strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const seatsSchema = z.object({
  specializationId: idSchema.nullable().optional(),
  totalSeats: z.number().int().positive(),
  unusedSeatRule: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('KEEP') }).strict(),
    z.object({ mode: z.literal('CONVERT_AFTER_ROUND'), round: z.number().int().positive() }).strict(),
  ]),
  quotas: z.array(z.object({
    quotaTypeId: idSchema,
    seats: z.number().int().nonnegative(),
    applicantTypes: z.array(z.enum(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'])).nullable().optional(),
    minimumPercentageOverride: z.number().min(0).max(100).nullable().optional(),
    requiresVerification: z.boolean().optional(),
  }).strict()).min(1).max(50),
}).strict();
const transitionSchema = z.object({ status: z.enum(['open', 'closed', 'merit', 'offers', 'enrollment', 'completed', 'archived']) }).strict();
const cycleStatusSchema = z.enum(['draft', 'upcoming', 'open', 'closed', 'merit', 'offers', 'enrollment', 'completed', 'archived']);
const emptySchema = z.object({}).strict();
const retiredQuotaResponse = (_request: Request, response: Response): void => {
  response.status(410).json({
    success: false,
    message: 'This quota editor has been retired.',
    errors: [{ field: 'route', message: 'Use /admin/admissions/cycles/:cycleId/program-seats/:programId instead.' }],
  });
};

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, error: unknown): void {
  const mapped = mapUnknownError(error);
  if (mapped) {
    response.status(mapped.status).json({ success: false, message: mapped.message, errors: mapped.errors });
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
  if (error instanceof AdmissionSetupError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  throw error;
}

function validate<T extends z.ZodType>(schema: T, request: Request, response: Response): z.infer<T> | null {
  const parsed = schema.safeParse(request.body);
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

function forwardError(response: Response, next: NextFunction, error: unknown): void {
  try { sendError(response, error); }
  catch (unmapped) { next(unmapped); }
}

function idParam(request: Request, key: string): number {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) throw new AdmissionSetupError(`Invalid ${key}.`, 422, [{ field: key, message: 'A positive integer is required.' }]);
  return parsed.data;
}

function queryInteger(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined) return fallback;
  const parsed = z.coerce.number().int().min(min).max(max).safeParse(value);
  if (!parsed.success) throw new AdmissionSetupError(`Invalid ${field}.`, 422, [{ field, message: `Enter an integer from ${min} to ${max}.` }]);
  return parsed.data;
}

async function mutate<T>(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<T>, status = 200): Promise<void> {
  let transaction: Awaited<ReturnType<typeof sequelize.transaction>> | undefined;
  let committed = false;
  try {
    transaction = await sequelize.transaction();
    const data = await work(transaction);
    await transaction.commit();
    committed = true;
    response.status(status).json({ success: true, message: 'Request completed.', data });
  } catch (error) {
    if (transaction && !committed) await transaction.rollback();
    forwardError(response, next, error);
  }
}

async function saveSeatsRequest(request: Request, response: Response, next: NextFunction, operation: 'create' | 'update'): Promise<void> {
  let cycleId: number;
  let programId: number;
  try { cycleId = idParam(request, 'cycleId'); programId = idParam(request, 'programId'); }
  catch (error) { forwardError(response, next, error); return; }
  const input = validate(seatsSchema, request, response);
  if (!input) return;
  await mutate(response, next, async (transaction) => {
    const id = await saveProgramSeats(cycleId, programId, input, actorId(request), transaction, operation);
    return await getProgramSeat(id, transaction);
  }, operation === 'create' ? 201 : 200);
}

router.get('/admin/admissions/lookups', requirePermission('admission.cycle.view'), async (_request, response, next) => {
  try { response.json({ success: true, message: 'Admission setup lookups retrieved.', data: await cycleLookupData() }); }
  catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admission-sessions', requirePermission('admission.cycle.view'), adminSessions);
router.post('/admin/admission-sessions', requirePermission('admission.cycle.create'), createSession);
router.patch('/admin/admission-sessions/:id', requirePermission('admission.cycle.update'), updateSession);
router.get('/admin/admission-sessions/:sessionId/programs', requirePermission('admission.cycle.view'), adminSessionPrograms);
router.patch('/admin/admission-sessions/:sessionId/programs/:id', requirePermission('admission.cycle.update'), updateSessionProgram);

router.get('/admin/admissions/offerings/:offeringId/quotas', retiredQuotaResponse);
router.put('/admin/admissions/offerings/:offeringId/quotas', retiredQuotaResponse);

router.get('/admin/admissions/cycles/lookups', requirePermission('admission.cycle.view'), async (_request, response, next) => {
  try { response.json({ success: true, message: 'Admission cycle lookups retrieved.', data: await cycleLookupData() }); }
  catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/cycles', requirePermission('admission.cycle.view'), async (request, response, next) => {
  try {
    const result = await listCycles({
      search: request.query.search ? String(request.query.search).trim() : undefined,
      status: request.query.status === undefined ? undefined : cycleStatusSchema.parse(String(request.query.status).toLowerCase()),
      intakeTermId: request.query.intakeTermId === undefined ? undefined : queryInteger(request.query.intakeTermId, 0, 1, Number.MAX_SAFE_INTEGER, 'intakeTermId'),
      page: queryInteger(request.query.page, 1, 1, Number.MAX_SAFE_INTEGER, 'page'),
      pageSize: queryInteger(request.query.pageSize, 25, 1, 100, 'pageSize'),
      sort: request.query.sort === undefined ? undefined : z.enum(['id', 'code', 'name', 'status', 'createdAt']).parse(String(request.query.sort)),
      direction: request.query.direction === undefined ? undefined : z.enum(['asc', 'desc']).parse(String(request.query.direction)),
    });
    response.json({ success: true, message: 'Admission cycles retrieved.', ...result });
  } catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/cycles/:id/seat-summary', requirePermission('admission.cycle.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Cycle seat summary retrieved.', data: await cycleSeatSummary(idParam(request, 'id')) }); }
  catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/cycles/:id/readiness', requirePermission('admission.cycle.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Cycle readiness retrieved.', data: await cycleReadiness(idParam(request, 'id')) }); }
  catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/cycles/:id', requirePermission('admission.cycle.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Admission cycle retrieved.', data: serializeCycle(await getCycle(idParam(request, 'id'))) }); }
  catch (error) { forwardError(response, next, error); }
});

router.post('/admin/admissions/cycles', requirePermission('admission.cycle.create'), async (request, response, next) => {
  const input = validate(createCycleSchema, request, response);
  if (!input) return;
  await mutate(response, next, async (transaction) => serializeCycle(await createCycle(input as CycleValues, actorId(request), transaction)), 201);
});

router.patch('/admin/admissions/cycles/:id', requirePermission('admission.cycle.update'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  const input = validate(updateCycleSchema, request, response);
  if (!input) return;
  await mutate(response, next, async (transaction) => serializeCycle(await updateCycle(id, input, actorId(request), transaction)));
});

router.delete('/admin/admissions/cycles/:id', requirePermission('admission.cycle.delete'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => {
    await deleteCycle(id, actorId(request), transaction);
    return { id };
  });
});

router.post('/admin/admissions/cycles/:id/open', requirePermission('admission.cycle.open'), async (request, response, next) => {
  const body = validate(emptySchema, request, response);
  if (!body) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => serializeCycle(await transitionCycle(id, 'OPEN', actorId(request), transaction)));
});

router.post('/admin/admissions/cycles/:id/close', requirePermission('admission.cycle.close'), async (request, response, next) => {
  const body = validate(emptySchema, request, response);
  if (!body) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => serializeCycle(await transitionCycle(id, 'CLOSED', actorId(request), transaction)));
});

router.post('/admin/admissions/cycles/:id/transition', requirePermission('admission.cycle.transition'), async (request, response, next) => {
  const input = validate(transitionSchema, request, response);
  if (!input) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => serializeCycle(await transitionCycle(id, input.status.toUpperCase(), actorId(request), transaction)));
});

router.post('/admin/admissions/cycles/:id/clone', requirePermission('admission.cycle.clone'), async (request, response, next) => {
  const input = validate(createCycleSchema, request, response);
  if (!input) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => serializeCycle(await cloneCycle(id, input, actorId(request), transaction)), 201);
});

router.get('/admin/admissions/quota-types', requirePermission('admission.quota.view'), async (_request, response, next) => {
  const request = _request;
  try {
    const active = request.query.active === undefined
      ? undefined
      : z.enum(['true', 'false']).parse(String(request.query.active)) === 'true';
    const result = await listQuotaTypes({
      search: request.query.search ? String(request.query.search).trim() : undefined,
      active,
      page: queryInteger(request.query.page, 1, 1, Number.MAX_SAFE_INTEGER, 'page'),
      pageSize: queryInteger(request.query.pageSize, 25, 1, 100, 'pageSize'),
      sort: request.query.sort === undefined ? undefined : z.enum(['priority', 'name', 'code']).parse(String(request.query.sort)),
      direction: request.query.direction === undefined ? undefined : z.enum(['asc', 'desc']).parse(String(request.query.direction)),
    });
    response.json({ success: true, message: 'Quota types retrieved.', ...result });
  }
  catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/quota-types/:id', requirePermission('admission.quota.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Quota type retrieved.', data: await getQuotaType(idParam(request, 'id')) }); }
  catch (error) { forwardError(response, next, error); }
});

router.post('/admin/admissions/quota-types', requirePermission('admission.quota.create'), async (request, response, next) => {
  const input = validate(quotaTypeSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => createQuotaType(input, actorId(request), transaction), 201);
});

router.patch('/admin/admissions/quota-types/:id', requirePermission('admission.quota.update'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  const input = validate(quotaTypeUpdateSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => updateQuotaType(id, input, actorId(request), transaction));
});

router.delete('/admin/admissions/quota-types/:id', requirePermission('admission.quota.delete'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => {
    await deleteQuotaType(id, actorId(request), transaction);
    return { id };
  });
});

router.get('/admin/admissions/program-seats', requirePermission('admission.program_seat.view'), async (request, response, next) => {
  try {
    const cycleId = request.query.cycleId === undefined ? undefined : queryInteger(request.query.cycleId, 0, 1, Number.MAX_SAFE_INTEGER, 'cycleId');
    const programId = request.query.programId === undefined ? undefined : queryInteger(request.query.programId, 0, 1, Number.MAX_SAFE_INTEGER, 'programId');
    const result = await listProgramSeats({
      cycleId,
      programId,
      search: request.query.search ? String(request.query.search).trim() : undefined,
      page: queryInteger(request.query.page, 1, 1, Number.MAX_SAFE_INTEGER, 'page'),
      pageSize: queryInteger(request.query.pageSize, 25, 1, 100, 'pageSize'),
      sort: request.query.sort === undefined ? undefined : z.enum(['cycleId', 'programId', 'totalSeats']).parse(String(request.query.sort)),
      direction: request.query.direction === undefined ? undefined : z.enum(['asc', 'desc']).parse(String(request.query.direction)),
    });
    response.json({ success: true, message: 'Program seats retrieved.', ...result });
  } catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/cycles/:cycleId/program-seats', requirePermission('admission.program_seat.view'), async (request, response, next) => {
  try {
    const result = await listProgramSeats({
      cycleId: idParam(request, 'cycleId'),
      search: request.query.search ? String(request.query.search).trim() : undefined,
      page: queryInteger(request.query.page, 1, 1, Number.MAX_SAFE_INTEGER, 'page'),
      pageSize: queryInteger(request.query.pageSize, 25, 1, 100, 'pageSize'),
      sort: request.query.sort === undefined ? undefined : z.enum(['cycleId', 'programId', 'totalSeats']).parse(String(request.query.sort)),
      direction: request.query.direction === undefined ? undefined : z.enum(['asc', 'desc']).parse(String(request.query.direction)),
    });
    response.json({ success: true, message: 'Program seats retrieved.', ...result });
  } catch (error) { forwardError(response, next, error); }
});

router.get('/admin/admissions/program-seats/:id', requirePermission('admission.program_seat.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Program seat retrieved.', data: await getProgramSeat(idParam(request, 'id')) }); }
  catch (error) { forwardError(response, next, error); }
});

router.post('/admin/admissions/cycles/:cycleId/program-seats/:programId', requirePermission('admission.program_seat.create'), async (request, response, next) => saveSeatsRequest(request, response, next, 'create'));
router.put('/admin/admissions/cycles/:cycleId/program-seats/:programId', requirePermission('admission.program_seat.update'), async (request, response, next) => saveSeatsRequest(request, response, next, 'update'));

router.delete('/admin/admissions/program-seats/:id', requirePermission('admission.program_seat.delete'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { forwardError(response, next, error); return; }
  await mutate(response, next, async (transaction) => {
    await deleteProgramSeats(id, actorId(request), transaction);
    return { id };
  });
});

export default router;
