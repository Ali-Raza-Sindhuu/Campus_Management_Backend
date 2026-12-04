import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionEligibilityError,
  createEligibilityRuleSet,
  createEligibilityRuleSetVersion,
  deleteEligibilityRuleSet,
  dryRunEligibility,
  eligibilityRuleSchema,
  eligibilitySampleSchema,
  evaluateApplicationEligibility,
  getEligibilityRuleSet,
  latestApplicationEligibility,
  listEligibilityRuleSets,
  replaceEligibilityRules,
  updateEligibilityRuleSet,
} from '../services/admissionEligibilityService.js';
import {
  AdmissionMeritFormulaError,
  createMeritFormula,
  deleteMeritFormula,
  getMeritFormula,
  listMeritFormulas,
  meritFormulaSchema,
  meritFormulaUpdateSchema,
  meritPreviewSchema,
  previewMeritFormula,
  validateMeritFormula,
  updateMeritFormula,
  type MeritFormulaInput,
} from '../services/admissionMeritFormulaService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const idSchema = z.coerce.number().int().positive();
const emptyObject = z.object({}).strict();
const createRuleSetSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(5000).nullable().optional(),
}).strict();
const updateRuleSetSchema = createRuleSetSchema.partial().strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
const replaceRulesSchema = z.object({ rules: z.array(eligibilityRuleSchema).max(100) }).strict();
const eligibilityListSchema = z.object({
  cycleId: idSchema,
  programId: idSchema,
});
const applicationIdSchema = z.object({ id: idSchema });
const formulaListSchema = z.object({
  cycleId: idSchema.optional(),
  programId: idSchema.optional(),
  quotaTypeId: idSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionEligibilityError || error instanceof AdmissionMeritFormulaError) {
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

function idParam(request: Request, key: string): number {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) throw new AdmissionEligibilityError(`Invalid ${key}.`, 422, [{ field: key, message: 'A positive integer is required.' }]);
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

async function mutate<T>(
  response: Response,
  next: NextFunction,
  work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<T>,
  status = 200,
): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const data = await work(transaction);
    await transaction.commit();
    response.status(status).json({ success: true, message: 'Request completed.', data });
  } catch (error) {
    await transaction.rollback();
    sendError(response, next, error);
  }
}

router.get('/admin/admissions/cycles/:cycleId/programs/:programId/eligibility/rule-sets', requirePermission('admission.eligibility.view'), async (request, response, next) => {
  try {
    const parsed = eligibilityListSchema.parse({ cycleId: request.params.cycleId, programId: request.params.programId });
    response.json({ success: true, message: 'Eligibility rule-set versions retrieved.', data: await listEligibilityRuleSets(parsed.cycleId, parsed.programId) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/cycles/:cycleId/programs/:programId/eligibility/rule-sets', requirePermission('admission.eligibility.create'), async (request, response, next) => {
  let cycleId: number;
  let programId: number;
  try { cycleId = idParam(request, 'cycleId'); programId = idParam(request, 'programId'); }
  catch (error) { sendError(response, next, error); return; }
  const input = parseBody(createRuleSetSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => createEligibilityRuleSet({ ...input, cycleId, programId }, actorId(request), transaction), 201);
});

router.get('/admin/admissions/eligibility/rule-sets/:id', requirePermission('admission.eligibility.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Eligibility rule set retrieved.', data: await getEligibilityRuleSet(idParam(request, 'id')) }); }
  catch (error) { sendError(response, next, error); }
});

router.patch('/admin/admissions/eligibility/rule-sets/:id', requirePermission('admission.eligibility.update'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  const input = parseBody(updateRuleSetSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => updateEligibilityRuleSet(id, input, actorId(request), transaction));
});

router.put('/admin/admissions/eligibility/rule-sets/:id/rules', requirePermission('admission.eligibility.update'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  const input = parseBody(replaceRulesSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => replaceEligibilityRules(id, input.rules, actorId(request), transaction));
});

router.delete('/admin/admissions/eligibility/rule-sets/:id', requirePermission('admission.eligibility.delete'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  await mutate(response, next, async (transaction) => {
    await deleteEligibilityRuleSet(id, actorId(request), transaction);
    return { id };
  });
});

router.post('/admin/admissions/eligibility/rule-sets/:id/versions', requirePermission('admission.eligibility.version'), async (request, response, next) => {
  const body = parseBody(emptyObject, request, response);
  if (!body) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  await mutate(response, next, (transaction) => createEligibilityRuleSetVersion(id, actorId(request), transaction), 201);
});

router.post('/admin/admissions/eligibility/rule-sets/:id/dry-run', requirePermission('admission.eligibility.evaluate'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  const sample = parseBody(eligibilitySampleSchema, request, response);
  if (!sample) return;
  try { response.json({ success: true, message: 'Eligibility dry run completed.', data: await dryRunEligibility(id, sample) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/applications/:id/eligibility/evaluate', requirePermission('admission.eligibility.evaluate'), async (request, response, next) => {
  const body = parseBody(z.object({ programOfferingId: idSchema.optional() }).strict(), request, response);
  if (!body) return;
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  await mutate(response, next, (transaction) => evaluateApplicationEligibility(id, actorId(request), transaction, body.programOfferingId), 201);
});

router.get('/admin/admissions/applications/:id/eligibility', requirePermission('admission.eligibility.view'), async (request, response, next) => {
  try {
    const parsed = applicationIdSchema.parse({ id: request.params.id });
    response.json({ success: true, message: 'Application eligibility evaluation retrieved.', data: await latestApplicationEligibility(parsed.id) });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/merit-formulas/validate', requirePermission('admission.merit_formula.validate'), async (request, response, next) => {
  const input = parseBody(meritFormulaSchema, request, response);
  if (!input) return;
  try {
    validateMeritFormula(input);
    response.json({ success: true, message: 'Merit formula is valid.', data: { valid: true, totalWeight: input.components.reduce((total, component) => total + component.weight, 0) } });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/merit-formulas', requirePermission('admission.merit_formula.view'), async (request, response, next) => {
  try {
    const query = formulaListSchema.parse(request.query);
    const result = await listMeritFormulas(query);
    response.json({ success: true, message: 'Merit formulas retrieved.', ...result });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/merit-formulas', requirePermission('admission.merit_formula.create'), async (request, response, next) => {
  const input = parseBody(meritFormulaSchema, request, response);
  if (!input) return;
  await mutate(response, next, (transaction) => createMeritFormula(input, actorId(request), transaction), 201);
});

router.get('/admin/admissions/merit-formulas/:id/lock-state', requirePermission('admission.merit_formula.view'), async (request, response, next) => {
  try {
    const formula = await getMeritFormula(idParam(request, 'id'));
    response.json({ success: true, message: 'Merit formula lock state retrieved.', data: { id: formula.id, locked: formula.locked, lockedAt: formula.lockedAt } });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/merit-formulas/:id', requirePermission('admission.merit_formula.view'), async (request, response, next) => {
  try { response.json({ success: true, message: 'Merit formula retrieved.', data: await getMeritFormula(idParam(request, 'id')) }); }
  catch (error) { sendError(response, next, error); }
});

router.patch('/admin/admissions/merit-formulas/:id', requirePermission('admission.merit_formula.update'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  const input = parseBody(meritFormulaUpdateSchema, request, response);
  if (!input) return;
  if (!Object.keys(input).length) {
    response.status(422).json({ success: false, message: 'At least one field is required.', errors: [{ field: 'body', message: 'Provide formula fields to update.' }] });
    return;
  }
  await mutate(response, next, (transaction) => updateMeritFormula(id, input, actorId(request), transaction));
});

router.delete('/admin/admissions/merit-formulas/:id', requirePermission('admission.merit_formula.delete'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  await mutate(response, next, async (transaction) => {
    await deleteMeritFormula(id, actorId(request), transaction);
    return { id };
  });
});

router.post('/admin/admissions/merit-formulas/:id/preview', requirePermission('admission.merit_formula.preview'), async (request, response, next) => {
  let id: number;
  try { id = idParam(request, 'id'); } catch (error) { sendError(response, next, error); return; }
  const input = parseBody(meritPreviewSchema, request, response);
  if (!input) return;
  try {
    const formula = await getMeritFormula(id);
    response.json({
      success: true,
      message: 'Merit formula preview completed.',
      data: previewMeritFormula({
        components: formula.components as MeritFormulaInput['components'],
        tieBreakOrder: formula.tieBreakOrder as MeritFormulaInput['tieBreakOrder'],
        randomSeed: formula.randomSeed,
      }, input),
    });
  } catch (error) { sendError(response, next, error); }
});

export default router;
