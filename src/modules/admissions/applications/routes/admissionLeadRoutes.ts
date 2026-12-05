import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionLeadError,
  addLeadActivity,
  assignLeads,
  changeLeadStatus,
  convertLead,
  exportLeads,
  getLead,
  leadSummary,
  listLeads,
  updateLead,
} from '../services/admissionLeadService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const idSchema = z.coerce.number().int().positive();
const leadStatusSchema = z.enum(['NEW', 'CONTACTED', 'INTERESTED', 'APPLIED', 'CONVERTED', 'LOST']);
const leadSourceSchema = z.enum(['WEBSITE', 'WALK_IN', 'SOCIAL', 'CAMPAIGN', 'REFERRAL', 'CALL']);

function actorId(request: Request): number | null {
  return request.authenticatedUser?.id ?? null;
}

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionLeadError) {
    response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) });
    return;
  }
  next(error);
}

function parseId(request: Request, response: Response): number | null {
  const parsed = idSchema.safeParse(request.params.id);
  if (!parsed.success) {
    response.status(422).json({ success: false, message: 'Invalid lead id.', errors: [{ field: 'id', message: 'A positive integer is required.' }] });
    return null;
  }
  return parsed.data;
}

async function mutate(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>, status = 200): Promise<void> {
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

const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  cycleId: idSchema.optional(),
  programId: idSchema.optional(),
  status: leadStatusSchema.optional(),
  source: leadSourceSchema.optional(),
  assignedTo: idSchema.optional(),
  overdue: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(200).optional(),
}).strict();

router.get('/admin/admissions/leads', requirePermission('admission.lead.view'), async (request, response, next) => {
  try {
    const query = listSchema.parse(request.query);
    const result = await listLeads({ ...query, overdue: query.overdue === 'true' });
    response.json({ success: true, message: 'Leads retrieved.', data: result.data, meta: result.meta });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/leads/summary', requirePermission('admission.lead.view'), async (request, response, next) => {
  const parsed = z.object({ cycleId: idSchema.optional() }).strict().safeParse(request.query);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Lead summary retrieved.', data: await leadSummary(parsed.data.cycleId) }); }
  catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/leads/export', requirePermission('admission.lead.export'), async (request, response, next) => {
  try {
    const query = listSchema.parse(request.query);
    const csv = await exportLeads({ ...query, overdue: query.overdue === 'true' }, 5000);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="admission-leads.csv"');
    response.send(csv);
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/leads/:id', requirePermission('admission.lead.view'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  try { response.json({ success: true, message: 'Lead retrieved.', data: await getLead(id) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/leads', requirePermission('admission.lead.create'), async (request, response, next) => {
  const parsed = z.object({
    name: z.string().trim().min(2).max(150),
    phone: z.string().trim().max(30).nullable().optional(),
    email: z.string().email().max(190),
    programInterestId: idSchema.nullable().optional(),
    cycleId: idSchema.nullable().optional(),
    source: leadSourceSchema,
    utmSource: z.string().trim().max(120).nullable().optional(),
    utmMedium: z.string().trim().max(120).nullable().optional(),
    utmCampaign: z.string().trim().max(120).nullable().optional(),
    utmTerm: z.string().trim().max(120).nullable().optional(),
    utmContent: z.string().trim().max(120).nullable().optional(),
    message: z.string().trim().max(2000).nullable().optional(),
    consent: z.boolean(),
    referralCode: z.string().trim().max(40).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const { createOrDedupeLead } = await import('../services/admissionLeadService.js');
    return createOrDedupeLead({ ...parsed.data, actorId: actorId(request) }, transaction);
  }, 201);
});

router.patch('/admin/admissions/leads/:id', requirePermission('admission.lead.update'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length > 0, 'At least one field is required.').safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => updateLead(id, parsed.data, actorId(request), transaction));
});

router.post('/admin/admissions/leads/:id/activities', requirePermission('admission.lead.activity'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = z.object({ type: z.enum(['CALL', 'MESSAGE', 'NOTE']), note: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => addLeadActivity(id, { type: parsed.data.type, note: parsed.data.note, actorId: actorId(request) }, transaction));
});

router.post('/admin/admissions/leads/:id/status', requirePermission('admission.lead.update'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = z.object({
    status: leadStatusSchema,
    lostReason: z.string().trim().max(120).nullable().optional(),
    nextFollowUpAt: z.string().datetime().nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => changeLeadStatus(
    id,
    parsed.data.status,
    parsed.data.lostReason ?? null,
    parsed.data.nextFollowUpAt ? new Date(parsed.data.nextFollowUpAt) : null,
    actorId(request),
    transaction,
  ));
});

router.post('/admin/admissions/leads/assign', requirePermission('admission.lead.assign'), async (request, response, next) => {
  const parsed = z.object({ leadIds: z.array(idSchema).min(1).max(500), assignedTo: idSchema.nullable() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => assignLeads(parsed.data.leadIds, parsed.data.assignedTo, actorId(request), transaction));
});

router.post('/admin/admissions/leads/:id/assign', requirePermission('admission.lead.assign'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = z.object({ assignedTo: idSchema.nullable() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => assignLeads([id], parsed.data.assignedTo, actorId(request), transaction));
});

router.post('/admin/admissions/leads/:id/convert', requirePermission('admission.lead.convert'), async (request, response, next) => {
  const id = parseId(request, response);
  if (id == null) return;
  const parsed = z.object({}).strict().safeParse(request.body ?? {});
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, (transaction) => convertLead(id, actorId(request), transaction), 201);
});

export default router;
