import { Router, type Request, type Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication } from '../../../../models/index.js';
import { FeeChallan, FeeFineLedger, FeeFinePolicy } from '../../student-records/models/admissionManagement.js';
import { requireAdmissionAuth, requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { runLateFeeAccrual } from '../services/lateFeeService.js';

const router = Router();
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
const id = z.coerce.number().int().positive();
const date = z.string().date();
const actor = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const fail = (response: Response, message: string, errors: unknown[] = [], status = 400): void => { response.status(status).json({ success: false, message, errors }); };

const policySchema = z.object({
  code: z.string().trim().min(1).max(60), name: z.string().trim().min(2).max(180), fineType: z.enum(['FIXED', 'PERCENT']), frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  graceDays: z.number().int().nonnegative(), rate: z.number().positive(), maximumFine: z.number().positive().nullable().optional(), compounding: z.boolean().default(false), admissionSessionId: id.nullable().optional(), programId: id.nullable().optional(), effectiveFrom: date, effectiveUntil: date.nullable().optional(), isActive: z.boolean().default(false),
}).strict().refine((value) => !value.effectiveUntil || value.effectiveUntil >= value.effectiveFrom, { message: 'Effective end date must be on or after the start date', path: ['effectiveUntil'] }).refine((value) => value.fineType !== 'PERCENT' || value.rate <= 100, { message: 'Percentage fine rate cannot exceed 100', path: ['rate'] });

router.get('/admin/admissions/fine-policies', ...admin, async (request, response) => {
  const where = request.query.active === undefined ? {} : { isActive: String(request.query.active) === 'true' };
  response.json({ success: true, message: 'Fine policies retrieved', data: await FeeFinePolicy.findAll({ where, order: [['effectiveFrom', 'DESC'], ['id', 'DESC']] }) });
});

router.post('/admin/admissions/fine-policies', ...admin, async (request, response) => {
  const parsed = policySchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid fine policy', parsed.error.issues);
  const row = await FeeFinePolicy.create({ ...parsed.data, createdBy: actor(request), updatedBy: actor(request) });
  await audit(actor(request), 'ADMISSION_FINE_POLICY_CREATED', 'FeeFinePolicy', row.id, {});
  response.status(201).json({ success: true, message: 'Fine policy created', data: row });
});

router.patch('/admin/admissions/fine-policies/:id', ...admin, async (request, response) => {
  const key = id.safeParse(request.params.id); const parsed = policySchema.partial().safeParse(request.body);
  if (!key.success || !parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid fine policy update', [...(key.success ? [] : key.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  const row = await FeeFinePolicy.findByPk(key.data);
  if (!row) return fail(response, 'Fine policy not found', [], 404);
  const update = parsed.data as Record<string, unknown>;
  const merged = policySchema.safeParse(Object.assign({}, row.toJSON() as Record<string, unknown>, update));
  if (!merged.success) return fail(response, 'Invalid fine policy update', merged.error.issues);
  await row.update({ ...update, updatedBy: actor(request) });
  await audit(actor(request), 'ADMISSION_FINE_POLICY_UPDATED', 'FeeFinePolicy', row.id, {});
  response.json({ success: true, message: 'Fine policy updated', data: row });
});

router.post('/admin/admissions/fines/run', ...admin, async (request, response) => {
  const parsed = z.object({ asOf: date.optional() }).strict().safeParse(request.body ?? {});
  if (!parsed.success) return fail(response, 'Invalid fine run request', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const summary = await runLateFeeAccrual(parsed.data.asOf ?? new Date().toISOString().slice(0, 10), actor(request), transaction);
    await audit(actor(request), 'ADMISSION_FINE_ACCRUAL_RUN', 'FeeFineLedger', null, summary, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Fine accrual completed', data: summary });
  } catch (error) { await transaction.rollback(); throw error; }
});

router.get('/admin/admissions/fines/overdue', ...admin, async (_request, response) => {
  const rows = await FeeChallan.findAll({ where: { status: { [Op.in]: ['OVERDUE', 'PARTIALLY_PAID'] } }, order: [['dueDate', 'ASC']] });
  response.json({ success: true, message: 'Overdue installments retrieved', data: rows });
});

router.get('/admin/admissions/fines/ledger', ...admin, async (request, response) => {
  const applicationId = request.query.applicationId ? id.parse(request.query.applicationId) : undefined;
  const rows = await FeeFineLedger.findAll({ where: applicationId ? { applicationId } : {}, order: [['periodEnd', 'DESC'], ['id', 'DESC']], limit: 500 });
  response.json({ success: true, message: 'Fine ledger retrieved', data: rows });
});

router.get('/admin/admissions/applications/:id/statement', ...admin, async (request, response) => {
  const applicationId = id.parse(request.params.id);
  const application = await AdmissionApplication.findByPk(applicationId);
  if (!application) return fail(response, 'Application not found', [], 404);
  const transaction = await sequelize.transaction();
  try {
    await runLateFeeAccrual(new Date().toISOString().slice(0, 10), actor(request), transaction);
    const rows = await FeeFineLedger.findAll({ where: { applicationId }, order: [['periodEnd', 'ASC']], transaction });
    const challans = await FeeChallan.findAll({ where: { applicationId }, order: [['installmentNumber', 'ASC']], transaction });
    await transaction.commit();
    response.json({ success: true, message: 'Admission fee statement retrieved', data: { challans, fines: rows } });
  } catch (error) { await transaction.rollback(); throw error; }
});

router.get('/student/applications/:id/fines', requireAdmissionAuth, async (request, response) => {
  const applicationId = id.parse(request.params.id);
  const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: request.admissionAccount?.id } });
  if (!application) return fail(response, 'Application not found', [], 404);
  const transaction = await sequelize.transaction();
  try {
    await runLateFeeAccrual(new Date().toISOString().slice(0, 10), request.admissionAccount?.userId ?? null, transaction);
    const rows = await FeeFineLedger.findAll({ where: { applicationId }, order: [['periodEnd', 'ASC']], transaction });
    await transaction.commit();
    response.json({ success: true, message: 'Admission fines retrieved', data: rows });
  } catch (error) { await transaction.rollback(); throw error; }
});

export default router;
