import { Router } from 'express';
import multer from 'multer';
import { requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  agingReportHandler,
  bulkGenerateAssessmentsHandler,
  cancelChallanHandler,
  collectionsReportHandler,
  createFeeHead,
  createFeeStructure,
  createFeeStructureItem,
  dailyCashReportHandler,
  decideRefundHandler,
  decideReversalHandler,
  decideWaiverHandler,
  defaultersReportHandler,
  generateAssessmentHandler,
  getFinanceSettingsHandler,
  getStudentChallanDetail,
  getStudentChallans,
  getStudentClearance,
  getStudentFinanceSummary,
  getStudentLedger,
  importBankFileHandler,
  listAdminPayments,
  listFeeHeads,
  listFeeStructureItems,
  listFeeStructures,
  listRefundsHandler,
  listReversalsHandler,
  listWaiversHandler,
  payChallanSandbox,
  postCounterPaymentHandler,
  receivablesReportHandler,
  refundsReportHandler,
  requestRefundHandler,
  requestReversalHandler,
  requestWaiverHandler,
  runLateFinesJobHandler,
  sandboxCallback,
  scholarshipsReportHandler,
  searchAdminChallans,
  updateFeeHead,
  updateFeeStructure,
  updateFeeStructureItem,
  updateFinanceSettingsHandler,
} from '../controllers/financeController.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const student = [requireAuth, requireRoles('STUDENT')];
const finRead = [requireAuth, requirePermission('finance.read')];
const finManage = [requireAuth, requirePermission('finance.manage')];
const finApprove = [requireAuth, requirePermission('finance.approve')];
const finSettings = [requireAuth, requirePermission('finance.settings')];

// Student self-service
router.get('/student/finance/summary', ...student, getStudentFinanceSummary);
router.get('/student/finance/ledger', ...student, getStudentLedger);
router.get('/student/finance/challans', ...student, getStudentChallans);
router.get('/student/finance/challans/:id', ...student, getStudentChallanDetail);
router.post('/student/finance/challans/:id/pay-sandbox', ...student, payChallanSandbox);
router.get('/student/finance/clearance', ...student, getStudentClearance);

// Sandbox payment webhook callback (HMAC-verified)
router.post('/payments/sandbox/callback', sandboxCallback);

// Admin / Finance Officer
router.get('/admin/finance/fee-heads', ...finRead, listFeeHeads);
router.post('/admin/finance/fee-heads', ...finManage, createFeeHead);
router.patch('/admin/finance/fee-heads/:id', ...finManage, updateFeeHead);

router.get('/admin/finance/fee-structures', ...finRead, listFeeStructures);
router.post('/admin/finance/fee-structures', ...finManage, createFeeStructure);
router.patch('/admin/finance/fee-structures/:id', ...finManage, updateFeeStructure);
router.get('/admin/finance/fee-structures/:structureId/items', ...finRead, listFeeStructureItems);
router.post('/admin/finance/fee-structures/:structureId/items', ...finManage, createFeeStructureItem);
router.patch('/admin/finance/fee-structure-items/:id', ...finManage, updateFeeStructureItem);

router.post('/admin/finance/assessments/generate', ...finManage, generateAssessmentHandler);
router.post('/admin/finance/assessments/bulk', ...finManage, bulkGenerateAssessmentsHandler);

router.get('/admin/finance/challans', ...finRead, searchAdminChallans);
router.post('/admin/finance/challans/:id/cancel', ...finManage, cancelChallanHandler);

router.get('/admin/finance/payments', ...finRead, listAdminPayments);
router.post('/admin/finance/payments/counter', ...finManage, postCounterPaymentHandler);
router.post('/admin/finance/bank-files', ...finManage, upload.single('file'), importBankFileHandler);

router.post('/admin/finance/jobs/late-fines', ...finManage, runLateFinesJobHandler);

router.get('/admin/finance/waivers', ...finRead, listWaiversHandler);
router.post('/admin/finance/waivers', ...finManage, requestWaiverHandler);
router.post('/admin/finance/waivers/:id/decide', ...finApprove, decideWaiverHandler);

router.get('/admin/finance/refunds', ...finRead, listRefundsHandler);
router.post('/admin/finance/refunds', ...finManage, requestRefundHandler);
router.post('/admin/finance/refunds/:id/decide', ...finApprove, decideRefundHandler);

router.get('/admin/finance/reversals', ...finRead, listReversalsHandler);
router.post('/admin/finance/reversals', ...finManage, requestReversalHandler);
router.post('/admin/finance/reversals/:id/decide', ...finApprove, decideReversalHandler);

router.get('/admin/finance/settings', ...finRead, getFinanceSettingsHandler);
router.put('/admin/finance/settings', ...finSettings, updateFinanceSettingsHandler);

router.get('/admin/finance/reports/receivables', ...finRead, receivablesReportHandler);
router.get('/admin/finance/reports/defaulters', ...finRead, defaultersReportHandler);
router.get('/admin/finance/reports/collections', ...finRead, collectionsReportHandler);
router.get('/admin/finance/reports/aging', ...finRead, agingReportHandler);
router.get('/admin/finance/reports/scholarships', ...finRead, scholarshipsReportHandler);
router.get('/admin/finance/reports/refunds', ...finRead, refundsReportHandler);
router.get('/admin/finance/reports/daily-cash', ...finRead, dailyCashReportHandler);

export default router;
