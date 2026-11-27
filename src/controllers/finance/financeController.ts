import type { Request, Response } from 'express';
import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../db/connection.js';
import { updateWithVersion } from '../../lib/concurrency.js';
import { NotFoundError } from '../../lib/errors.js';
import { listMeta, parseListQuery } from '../../lib/listQuery.js';
import {
  FeeAdjustment,
  FeeChallan,
  FeeHead,
  FeePayment,
  FeeStructure,
  FeeStructureItem,
  RefundRequest,
  ScholarshipAward,
} from '../../models/admissionManagement.js';
import { LedgerReversalRequest, StudentLedgerEntry } from '../../models/finance/index.js';
import { bulkGenerateAssessments, generateStudentSemesterAssessment } from '../../services/finance/assessmentService.js';
import { cancelChallan } from '../../services/finance/challanService.js';
import {
  getAgingReport,
  getCollectionsReport,
  getDefaultersReport,
  getFeeClearance,
  getReceivablesReport,
  updateFinanceSettings,
} from '../../services/finance/clearanceService.js';
import {
  decideAndApplyRefund,
  decideAndApplyReversal,
  decideAndApplyWaiver,
  requestRefund,
  requestReversal,
  requestWaiver,
  runDailyChallanLateFines,
} from '../../services/finance/adjustmentService.js';
import { getStudentBalance, loadFinanceSettings } from '../../services/finance/ledgerService.js';
import {
  createSandboxPaymentIntent,
  handleSandboxCallback,
  importBankFile,
  postPayment,
} from '../../services/finance/paymentService.js';

const idSchema = z.string().regex(/^\d+$/).transform(Number).refine((n) => Number.isSafeInteger(n) && n > 0);
const actor = (req: Request): number | null => req.authenticatedUser?.id ?? null;

function parseId(req: Request, res: Response, key = 'id'): number | null {
  const parsed = idSchema.safeParse(req.params[key]);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: `Invalid ${key}`, errors: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

function parseBody<T extends z.ZodType>(schema: T, req: Request, res: Response): z.infer<T> | null {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: 'Invalid request body', errors: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

/* ------------------------------------------------------------------ Student Finance */

export async function getStudentFinanceSummary(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const [balance, clearance, openChallansCount] = await Promise.all([
    getStudentBalance(studentUserId),
    getFeeClearance(studentUserId),
    FeeChallan.count({ where: { studentUserId, status: { [Op.in]: ['UNPAID', 'PARTIAL', 'OVERDUE'] } } }),
  ]);
  res.json({
    success: true,
    message: 'Student finance summary retrieved',
    data: { balance, clearance, openChallansCount },
  });
}

export async function getStudentLedger(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const query = parseListQuery(req, {
    sortFields: ['id', 'postedAt', 'amount'],
    defaultSort: [['postedAt', 'DESC']],
    filters: z.object({ semesterId: z.coerce.number().int().positive().optional() }).strict(),
  });
  const where: Record<string, unknown> = { studentUserId };
  if (query.filters.semesterId) where.semesterId = query.filters.semesterId;
  if (query.q) where.description = { [Op.like]: `%${query.q}%` };
  const result = await StudentLedgerEntry.findAndCountAll({
    where,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  res.json({ success: true, message: 'Student ledger retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function getStudentChallans(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const query = parseListQuery(req, {
    sortFields: ['id', 'dueDate', 'issuedAt'],
    defaultSort: [['id', 'DESC']],
    filters: z.object({ status: z.string().optional(), semesterId: z.coerce.number().int().positive().optional() }).strict(),
  });
  const where: Record<string, unknown> = { studentUserId };
  if (query.filters.status) where.status = query.filters.status;
  if (query.filters.semesterId) where.semesterId = query.filters.semesterId;
  if (query.q) where.challanReference = { [Op.like]: `%${query.q}%` };
  const result = await FeeChallan.findAndCountAll({
    where,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  res.json({ success: true, message: 'Student challans retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function getStudentChallanDetail(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const challanId = parseId(req, res);
  if (challanId == null) return;
  const [challan, settings] = await Promise.all([
    FeeChallan.findOne({ where: { id: challanId, studentUserId } }),
    loadFinanceSettings(),
  ]);
  if (!challan) throw new NotFoundError('Challan not found');
  res.json({
    success: true,
    message: 'Challan details retrieved',
    data: { challan, bankInstructions: settings.bankAccounts ?? [] },
  });
}

export async function payChallanSandbox(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const challanId = parseId(req, res);
  if (challanId == null) return;
  const body = parseBody(z.object({ idempotencyKey: z.string().trim().min(1).max(150) }).strict(), req, res);
  if (!body) return;
  const intent = await createSandboxPaymentIntent({ challanId, studentUserId, idempotencyKey: body.idempotencyKey });
  res.status(201).json({ success: true, message: 'Sandbox payment intent created', data: intent });
}

export async function getStudentClearance(req: Request, res: Response): Promise<void> {
  const studentUserId = req.authenticatedUser!.id;
  const semesterId = req.query.semesterId ? Number(req.query.semesterId) : undefined;
  const clearance = await getFeeClearance(studentUserId, Number.isFinite(semesterId) ? semesterId : undefined);
  res.json({ success: true, message: 'Fee clearance retrieved', data: clearance });
}

/* ------------------------------------------------------------------ Sandbox Gateway Callback */

export async function sandboxCallback(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      intentId: z.coerce.number().int().positive(),
      status: z.enum(['SUCCEEDED', 'FAILED']),
      gatewayReference: z.string().trim().min(1).max(120),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const signature = String(req.headers['x-sandbox-signature'] ?? '');
  const rawPayload = JSON.stringify(req.body);
  const result = await handleSandboxCallback({ ...body, signature, rawPayload });
  res.json({ success: true, message: 'Sandbox callback processed', data: result });
}

/* ------------------------------------------------------------------ Admin CRUD & Operations */

export async function listFeeHeads(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['id', 'code', 'name', 'displayOrder'], defaultSort: [['displayOrder', 'ASC']], filters: z.object({}).strict() });
  const where: Record<string, unknown> = {};
  if (query.q) where[Op.or as unknown as string] = [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }];
  const result = await FeeHead.findAndCountAll({ where, order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Fee heads retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function createFeeHead(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      code: z.string().trim().min(1).max(40),
      name: z.string().trim().min(1).max(150),
      category: z.enum(['ADMISSION', 'REGISTRATION', 'TUITION', 'SECURITY', 'LIBRARY', 'LAB', 'EXAM', 'TRANSPORT', 'HOSTEL', 'UTILITIES', 'INSURANCE', 'TAX', 'OTHER']),
      refundClass: z.enum(['NON_REFUNDABLE', 'REFUNDABLE_ON_CLEARANCE', 'SCHEDULE', 'PRO_RATA', 'FULL_BEFORE_CLASSES']).optional(),
      isScholarshipEligible: z.boolean().optional(),
      displayOrder: z.number().int().nonnegative().optional(),
      isActive: z.boolean().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeHead.create({ ...body, version: 0 });
  res.status(201).json({ success: true, message: 'Fee head created', data: row });
}

export async function updateFeeHead(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(
    z.object({
      version: z.number().int().nonnegative(),
      name: z.string().trim().min(1).max(150).optional(),
      isScholarshipEligible: z.boolean().optional(),
      displayOrder: z.number().int().nonnegative().optional(),
      isActive: z.boolean().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeHead.findByPk(id);
  if (!row) throw new NotFoundError('Fee head not found');
  const { version, ...changes } = body;
  await updateWithVersion(row, version, changes);
  res.json({ success: true, message: 'Fee head updated', data: row });
}

export async function listFeeStructures(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['id', 'code', 'effectiveFrom'], defaultSort: [['id', 'DESC']], filters: z.object({}).strict() });
  const result = await FeeStructure.findAndCountAll({ order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Fee structures retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function createFeeStructure(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      code: z.string().trim().min(1).max(60),
      name: z.string().trim().min(1).max(180),
      programId: z.number().int().positive(),
      admissionSessionId: z.number().int().positive().nullable().optional(),
      semesterNumber: z.number().int().positive().nullable().optional(),
      feeGroup: z.enum(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL']).optional(),
      currency: z.string().length(3).optional(),
      effectiveFrom: z.string().date(),
      effectiveUntil: z.string().date().nullable().optional(),
      status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
      firstSemesterCreditHours: z.number().int().positive().nullable().optional(),
      lateFeePerDay: z.number().nonnegative().optional(),
      lateFeeCap: z.number().nonnegative().nullable().optional(),
      graceDays: z.number().int().nonnegative().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeStructure.create({ ...body, version: 0, createdBy: actor(req) });
  res.status(201).json({ success: true, message: 'Fee structure created', data: row });
}

export async function updateFeeStructure(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(
    z.object({
      version: z.number().int().nonnegative(),
      name: z.string().trim().min(1).max(180).optional(),
      status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
      semesterNumber: z.number().int().positive().nullable().optional(),
      effectiveUntil: z.string().date().nullable().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeStructure.findByPk(id);
  if (!row) throw new NotFoundError('Fee structure not found');
  const { version, ...changes } = body;
  await updateWithVersion(row, version, { ...changes, updatedBy: actor(req) });
  res.json({ success: true, message: 'Fee structure updated', data: row });
}

export async function listFeeStructureItems(req: Request, res: Response): Promise<void> {
  const structureId = parseId(req, res, 'structureId');
  if (structureId == null) return;
  const items = await FeeStructureItem.findAll({ where: { feeStructureId: structureId }, order: [['displayOrder', 'ASC']] });
  res.json({ success: true, message: 'Fee structure items retrieved', data: items });
}

export async function createFeeStructureItem(req: Request, res: Response): Promise<void> {
  const structureId = parseId(req, res, 'structureId');
  if (structureId == null) return;
  const body = parseBody(
    z.object({
      feeHeadId: z.number().int().positive(),
      basis: z.enum(['FIXED', 'PER_CREDIT_HOUR', 'PER_COURSE', 'PERCENT_OF_TUITION']),
      amount: z.number().nonnegative(),
      internationalAmount: z.number().nonnegative().nullable().optional(),
      semesterNumber: z.number().int().positive().nullable().optional(),
      appliesTo: z.enum(['ADMISSION_STAGE', 'FIRST_SEMESTER', 'EVERY_SEMESTER', 'SUMMER_SEMESTER', 'ONE_TIME']).optional(),
      isOptional: z.boolean().optional(),
      displayOrder: z.number().int().nonnegative().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeStructureItem.create({ ...body, feeStructureId: structureId, version: 0 });
  res.status(201).json({ success: true, message: 'Fee structure item created', data: row });
}

export async function updateFeeStructureItem(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(
    z.object({
      version: z.number().int().nonnegative(),
      basis: z.enum(['FIXED', 'PER_CREDIT_HOUR', 'PER_COURSE', 'PERCENT_OF_TUITION']).optional(),
      amount: z.number().nonnegative().optional(),
      internationalAmount: z.number().nonnegative().nullable().optional(),
      semesterNumber: z.number().int().positive().nullable().optional(),
      isOptional: z.boolean().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await FeeStructureItem.findByPk(id);
  if (!row) throw new NotFoundError('Fee structure item not found');
  const { version, ...changes } = body;
  await updateWithVersion(row, version, changes);
  res.json({ success: true, message: 'Fee structure item updated', data: row });
}

export async function generateAssessmentHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      studentUserId: z.number().int().positive(),
      semesterId: z.number().int().positive(),
      installmentPlanId: z.number().int().positive().nullable().optional(),
      selectedOptionalHeadIds: z.array(z.number().int().positive()).optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const data = await generateStudentSemesterAssessment({ ...body, actorId: actor(req) });
  res.status(201).json({ success: true, message: 'Semester fee assessment generated', data });
}

export async function bulkGenerateAssessmentsHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      semesterId: z.number().int().positive(),
      programId: z.number().int().positive().optional(),
      cohortId: z.number().int().positive().optional(),
      periodKey: z.string().trim().min(1).max(100).optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const data = await bulkGenerateAssessments({ ...body, actorId: actor(req) });
  res.json({ success: true, message: 'Bulk assessment run completed', data });
}

export async function searchAdminChallans(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, {
    sortFields: ['id', 'dueDate', 'issuedAt'],
    defaultSort: [['id', 'DESC']],
    filters: z.object({ studentUserId: z.coerce.number().int().positive().optional(), status: z.string().optional() }).strict(),
  });
  const where: Record<string, unknown> = {};
  if (query.filters.studentUserId) where.studentUserId = query.filters.studentUserId;
  if (query.filters.status) where.status = query.filters.status;
  if (query.q) {
    where[Op.or as unknown as string] = [
      { challanReference: { [Op.like]: `%${query.q}%` } },
      { challanNumber: { [Op.like]: `%${query.q}%` } },
    ];
  }
  const result = await FeeChallan.findAndCountAll({ where, order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Challans retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function cancelChallanHandler(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(z.object({ reason: z.string().trim().min(1).max(500) }).strict(), req, res);
  if (!body) return;
  const challan = await cancelChallan(id, body.reason, actor(req));
  res.json({ success: true, message: 'Challan cancelled and ledger entries reversed', data: challan });
}

export async function listAdminPayments(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, {
    sortFields: ['id', 'paidAt', 'amount'],
    defaultSort: [['id', 'DESC']],
    filters: z.object({ studentUserId: z.coerce.number().int().positive().optional(), channel: z.string().optional() }).strict(),
  });
  const where: Record<string, unknown> = {};
  if (query.filters.studentUserId) where.studentUserId = query.filters.studentUserId;
  if (query.filters.channel) where.paymentChannel = query.filters.channel;
  if (query.q) where.bankReference = { [Op.like]: `%${query.q}%` };
  const result = await FeePayment.findAndCountAll({ where, order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Payments retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function postCounterPaymentHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      challanReference: z.string().trim().min(1).max(60),
      amount: z.number().positive(),
      bankReference: z.string().trim().max(120).nullable().optional(),
      paidAt: z.string().optional(),
      idempotencyKey: z.string().trim().min(1).max(150),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const result = await postPayment({
    challanReference: body.challanReference,
    amount: body.amount,
    channel: 'COUNTER',
    bankReference: body.bankReference ?? null,
    paidAt: body.paidAt ? new Date(body.paidAt) : new Date(),
    idempotencyKey: body.idempotencyKey,
    actorId: actor(req),
  });
  res.status(result.idempotentReplay ? 200 : 201).json({ success: true, message: 'Counter payment posted', data: result });
}

export async function importBankFileHandler(req: Request, res: Response): Promise<void> {
  let fileName = 'bank-import.csv';
  let csvText = '';
  if (req.file) {
    fileName = req.file.originalname || fileName;
    csvText = req.file.buffer.toString('utf8');
  } else {
    const body = parseBody(
      z.object({ fileName: z.string().trim().min(1).max(255).optional(), csvText: z.string().min(1) }).strict(),
      req,
      res,
    );
    if (!body) return;
    fileName = body.fileName ?? fileName;
    csvText = body.csvText;
  }
  const result = await importBankFile({ fileName, csvText, uploadedBy: actor(req) });
  res.status(result.duplicateFile ? 200 : 201).json({ success: true, message: 'Bank file processed', data: result });
}

export async function runLateFinesJobHandler(req: Request, res: Response): Promise<void> {
  const periodKey = typeof req.body?.periodKey === 'string' ? req.body.periodKey : undefined;
  const data = await runDailyChallanLateFines(periodKey);
  res.json({ success: true, message: 'Late fine accrual job completed', data });
}

export async function listWaiversHandler(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['id'], defaultSort: [['id', 'DESC']], filters: z.object({}).strict() });
  const result = await FeeAdjustment.findAndCountAll({
    where: { adjustmentType: 'WAIVER' },
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  res.json({ success: true, message: 'Waivers retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function requestWaiverHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      studentUserId: z.number().int().positive(),
      semesterId: z.number().int().positive().nullable().optional(),
      feeHeadId: z.number().int().positive().nullable().optional(),
      amount: z.number().positive(),
      reason: z.string().trim().min(1).max(2000),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await requestWaiver({ ...body, requestedBy: actor(req)! });
  res.status(201).json({ success: true, message: 'Waiver requested', data: row });
}

export async function decideWaiverHandler(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(z.object({ decision: z.enum(['APPROVE', 'REJECT']), notes: z.string().max(2000).nullable().optional() }).strict(), req, res);
  if (!body) return;
  const row = await decideAndApplyWaiver({ waiverId: id, decision: body.decision, approverId: actor(req)!, notes: body.notes ?? null });
  res.json({ success: true, message: `Waiver ${body.decision.toLowerCase()}d`, data: row });
}

export async function listRefundsHandler(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['id'], defaultSort: [['id', 'DESC']], filters: z.object({}).strict() });
  const result = await RefundRequest.findAndCountAll({ order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Refunds retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function requestRefundHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      studentUserId: z.number().int().positive(),
      semesterId: z.number().int().positive().nullable().optional(),
      policyId: z.number().int().positive().nullable().optional(),
      grossPaid: z.number().nonnegative(),
      refundableAmount: z.number().positive(),
      payoutMethod: z.enum(['BANK_TRANSFER', 'CHEQUE', 'CASH', 'CREDIT_TO_DEFERRAL']),
      payoutAccountTitle: z.string().max(180).nullable().optional(),
      payoutAccountNumber: z.string().max(80).nullable().optional(),
      reason: z.string().trim().min(1).max(2000),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await requestRefund({ ...body, requestedBy: actor(req)! });
  res.status(201).json({ success: true, message: 'Refund requested', data: row });
}

export async function decideRefundHandler(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(
    z.object({
      decision: z.enum(['APPROVE', 'REJECT']),
      payoutReference: z.string().max(120).nullable().optional(),
      rejectionReason: z.string().max(500).nullable().optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await decideAndApplyRefund({ refundId: id, ...body, approverId: actor(req)! });
  res.json({ success: true, message: `Refund ${body.decision.toLowerCase()}d`, data: row });
}

export async function listReversalsHandler(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['id'], defaultSort: [['id', 'DESC']], filters: z.object({}).strict() });
  const result = await LedgerReversalRequest.findAndCountAll({ order: query.order, limit: query.pageSize, offset: query.offset });
  res.json({ success: true, message: 'Reversals retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function requestReversalHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({ targetEntryId: z.number().int().positive(), reason: z.string().trim().min(1).max(2000) }).strict(),
    req,
    res,
  );
  if (!body) return;
  const row = await requestReversal({ ...body, requestedBy: actor(req)! });
  res.status(201).json({ success: true, message: 'Reversal requested', data: row });
}

export async function decideReversalHandler(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res);
  if (id == null) return;
  const body = parseBody(z.object({ decision: z.enum(['APPROVE', 'REJECT']), notes: z.string().max(2000).nullable().optional() }).strict(), req, res);
  if (!body) return;
  const row = await decideAndApplyReversal({ reversalRequestId: id, decision: body.decision, approverId: actor(req)!, notes: body.notes ?? null });
  res.json({ success: true, message: `Reversal ${body.decision.toLowerCase()}d`, data: row });
}

export async function getFinanceSettingsHandler(_req: Request, res: Response): Promise<void> {
  const settings = await loadFinanceSettings();
  res.json({ success: true, message: 'Finance settings retrieved', data: settings });
}

export async function updateFinanceSettingsHandler(req: Request, res: Response): Promise<void> {
  const body = parseBody(
    z.object({
      version: z.number().int().nonnegative(),
      graceDays: z.number().int().nonnegative().optional(),
      minPaymentPercentForRegistration: z.number().min(0).max(100).optional(),
      fineCapPerChallan: z.number().nonnegative().optional(),
      dailyFineAmount: z.number().nonnegative().optional(),
      challanPrefix: z.string().trim().min(1).max(20).optional(),
      challanValidityDays: z.number().int().positive().optional(),
      bankAccounts: z.array(z.record(z.string(), z.unknown())).optional(),
    }).strict(),
    req,
    res,
  );
  if (!body) return;
  const updated = await updateFinanceSettings({ ...body, updatedBy: actor(req) });
  res.json({ success: true, message: 'Finance settings updated', data: updated });
}

export async function receivablesReportHandler(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['balance'], defaultSort: [['balance', 'DESC']], filters: z.object({}).strict() });
  const data = await getReceivablesReport(query.pageSize, query.offset);
  res.json({ success: true, message: 'Receivables report retrieved', data });
}

export async function defaultersReportHandler(req: Request, res: Response): Promise<void> {
  const query = parseListQuery(req, { sortFields: ['dueDate'], defaultSort: [['dueDate', 'ASC']], filters: z.object({}).strict() });
  const data = await getDefaultersReport(query.pageSize, query.offset);
  res.json({ success: true, message: 'Defaulters report retrieved', data });
}

export async function collectionsReportHandler(req: Request, res: Response): Promise<void> {
  const fromDate = typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined;
  const toDate = typeof req.query.toDate === 'string' ? req.query.toDate : undefined;
  const data = await getCollectionsReport(fromDate, toDate);
  res.json({ success: true, message: 'Collections report retrieved', data });
}

export async function agingReportHandler(_req: Request, res: Response): Promise<void> {
  const [data] = await getAgingReport();
  res.json({ success: true, message: 'Aging report retrieved', data: data ?? {} });
}

export async function scholarshipsReportHandler(_req: Request, res: Response): Promise<void> {
  const data = await ScholarshipAward.findAll({ order: [['id', 'DESC']], limit: 100 });
  res.json({ success: true, message: 'Scholarships report retrieved', data });
}

export async function refundsReportHandler(_req: Request, res: Response): Promise<void> {
  const data = await RefundRequest.findAll({ order: [['id', 'DESC']], limit: 100 });
  res.json({ success: true, message: 'Refunds report retrieved', data });
}

export async function dailyCashReportHandler(req: Request, res: Response): Promise<void> {
  const day = typeof req.query.date === 'string' ? req.query.date : new Date().toISOString().slice(0, 10);
  const data = await sequelize.query(
    `SELECT COALESCE(payment_channel, channel) AS channel, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS totalAmount
     FROM fee_payments
     WHERE status = 'VERIFIED' AND DATE(COALESCE(paid_at, created_at)) = :day
     GROUP BY COALESCE(payment_channel, channel)`,
    { replacements: { day }, type: QueryTypes.SELECT },
  );
  res.json({ success: true, message: 'Daily cash summary retrieved', data });
}
