import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { HrContract, HrContractExpiryAlert, HrProbation, HrPromotion, HrTransfer } from '../models/appointments.js';
import { actorId, created, ok, paramId, parseBody } from '../../access/services/hrHttp.js';
import { createContract, renewContract, terminateContract, sweepContractExpiry, probationDecision, createPromotion, decidePromotion, applyPromotion, transferBlockers, createTransfer, decideTransfer, applyTransfer, listHistory } from '../services/lifecycleService.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

const router = Router();
const admin = [requireAuth, enforcePasswordChange];
const body = z.object({ appointmentId: z.number().int().positive(), contractNumber: z.string().trim().max(80).optional(), contractType: z.enum(['PERMANENT', 'FIXED_TERM', 'VISITING', 'PROBATION']).default('FIXED_TERM'), startDate: z.string().date(), endDate: z.string().date(), terms: z.record(z.string(), z.unknown()).default({}), idempotencyKey: z.string().trim().min(8).max(190).optional() }).strict();

router.get('/admin/hr/contracts', ...admin, requirePermission('hr.contract.view'), async (_req, res) => ok(res, 'Contracts retrieved', (await HrContract.findAll({ order: [['startDate', 'DESC']] })).map((x) => x.toJSON())));
router.post('/admin/hr/contracts', ...admin, requirePermission('hr.contract.create'), async (req, res) => created(res, 'Contract created', await createContract(parseBody(body, req.body), actorId(req))));
router.post('/admin/hr/contracts/:id/renew', ...admin, requirePermission('hr.contract.renew'), async (req, res) => created(res, 'Contract renewed', await renewContract(paramId(req), parseBody(body.omit({ appointmentId: true }), req.body), actorId(req))));
router.post('/admin/hr/contracts/:id/terminate', ...admin, requirePermission('hr.contract.terminate'), async (req, res) => ok(res, 'Contract terminated', await terminateContract(paramId(req), actorId(req))));
router.get('/admin/hr/contracts/expiry-alerts', ...admin, requirePermission('hr.contract.view'), async (_req, res) => ok(res, 'Expiry alerts retrieved', (await HrContractExpiryAlert.findAll({ where: { status: 'OPEN' }, order: [['alertDate', 'ASC']] })).map((x) => x.toJSON())));
router.post('/admin/hr/contracts/expiry-sweeper', ...admin, requirePermission('hr.contract.apply'), async (req, res) => ok(res, 'Contract expiry sweep completed', await sweepContractExpiry(req.body?.warningDays ? Number(req.body.warningDays) : 60)));
router.get('/admin/hr/contracts/:id/letter.pdf', ...admin, requirePermission('hr.contract.view'), async (req, res) => { const row = await HrContract.findByPk(paramId(req)); if (!row) throw new HrError('Contract not found', 404); const doc = new PDFDocument({ size: 'A4', margin: 56 }); const chunks: Buffer[] = []; doc.on('data', (chunk: Buffer) => chunks.push(chunk)); doc.fontSize(18).text('APPOINTMENT / CONTRACT LETTER'); doc.moveDown().fontSize(11).text('Minimal fallback template: Admin Document Templates did not provide a published template.'); doc.moveDown().text(`Contract number: ${row.contractNumber}`); doc.text(`Start date: ${row.startDate}`); doc.text(`End date: ${row.endDate}`); doc.text('Terms: {{terms}}'); doc.end(); await new Promise<void>((resolve) => doc.on('end', () => resolve())); res.type('application/pdf').attachment(`contract-${row.id}.pdf`).send(Buffer.concat(chunks)); });

router.get('/admin/hr/probation-confirmations', ...admin, requirePermission('hr.contract.view'), async (_req, res) => ok(res, 'Probation confirmations retrieved', (await HrProbation.findAll({ order: [['endDate', 'ASC']] })).map((x) => x.toJSON())));
router.post('/admin/hr/probation-confirmations/:id/recommend', ...admin, requirePermission('hr.contract.update'), async (req, res) => ok(res, 'Probation recommendation recorded', await probationDecision(paramId(req), 'RECOMMENDED', actorId(req), undefined, parseBody(z.object({ notes: z.string().max(5000).optional() }).strict(), req.body).notes)));
router.post('/admin/hr/probation-confirmations/:id/approve', ...admin, requirePermission('hr.contract.approve'), async (req, res) => ok(res, 'Probation confirmation approved', await probationDecision(paramId(req), 'CONFIRMED', actorId(req), parseBody(z.object({ effectiveDate: z.string().date().optional(), notes: z.string().max(5000).optional() }).strict(), req.body).effectiveDate, req.body?.notes)));

router.get('/admin/hr/promotions', ...admin, requirePermission('hr.promotion.view'), async (_req, res) => ok(res, 'Promotions retrieved', (await HrPromotion.findAll({ order: [['createdAt', 'DESC']] })).map((x) => x.toJSON())));
router.post('/admin/hr/employees/:id/promotions', ...admin, requirePermission('hr.promotion.create'), async (req, res) => created(res, 'Promotion requested', await createPromotion(paramId(req), parseBody(z.object({ fromDesignationId: z.number().int().positive().nullable().optional(), toDesignationId: z.number().int().positive().nullable().optional(), fromPayScale: z.string().max(80).nullable().optional(), toPayScale: z.string().max(80).nullable().optional(), effectiveDate: z.string().date(), reason: z.string().min(1).max(5000), requestId: z.string().max(190).nullable().optional() }).strict(), req.body), actorId(req))));
router.post('/admin/hr/promotions/:id/approve', ...admin, requirePermission('hr.promotion.approve'), async (req, res) => ok(res, 'Promotion approved', await decidePromotion(paramId(req), 'APPROVED', actorId(req))));
router.post('/admin/hr/promotions/:id/reject', ...admin, requirePermission('hr.promotion.approve'), async (req, res) => ok(res, 'Promotion rejected', await decidePromotion(paramId(req), 'REJECTED', actorId(req))));
router.post('/admin/hr/promotions/:id/apply', ...admin, requirePermission('hr.promotion.apply'), async (req, res) => ok(res, 'Promotion applied', await applyPromotion(paramId(req), actorId(req))));

router.get('/admin/hr/transfers', ...admin, requirePermission('hr.transfer.view'), async (_req, res) => ok(res, 'Transfers retrieved', (await HrTransfer.findAll({ order: [['createdAt', 'DESC']] })).map((x) => x.toJSON())));
router.get('/admin/hr/employees/:id/transfer-blockers', ...admin, requirePermission('hr.transfer.view'), async (req, res) => ok(res, 'Transfer blockers retrieved', await transferBlockers(paramId(req))));
router.post('/admin/hr/employees/:id/transfers', ...admin, requirePermission('hr.transfer.create'), async (req, res) => created(res, 'Transfer requested', await createTransfer(paramId(req), parseBody(z.object({ fromDepartmentId: z.number().int().positive().nullable().optional(), toDepartmentId: z.number().int().positive().nullable().optional(), toOrgUnitId: z.number().int().positive().nullable().optional(), effectiveDate: z.string().date(), reason: z.string().min(1).max(5000), handoverPlan: z.string().max(10000).nullable().optional(), requestId: z.string().max(190).nullable().optional() }).strict(), req.body), actorId(req))));
router.post('/admin/hr/transfers/:id/approve', ...admin, requirePermission('hr.transfer.approve'), async (req, res) => ok(res, 'Transfer approved', await decideTransfer(paramId(req), 'APPROVED', actorId(req))));
router.post('/admin/hr/transfers/:id/reject', ...admin, requirePermission('hr.transfer.approve'), async (req, res) => ok(res, 'Transfer rejected', await decideTransfer(paramId(req), 'REJECTED', actorId(req))));
router.post('/admin/hr/transfers/:id/apply', ...admin, requirePermission('hr.transfer.apply'), async (req, res) => ok(res, 'Transfer applied', await applyTransfer(paramId(req), actorId(req))));
router.get('/admin/hr/employees/:id/employment-history', ...admin, requirePermission('hr.employee.view'), async (req, res) => ok(res, 'Employment history retrieved', await listHistory(paramId(req))));

export default router;
