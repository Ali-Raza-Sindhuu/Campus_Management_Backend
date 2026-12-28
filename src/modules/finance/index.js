import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { accessOf, auditContext, can, requirePermission as needs } from '../identity/index.js';
import { publicFormLimiter } from '../../shared/http/rateLimits.js';
import { AppError } from '../../shared/errors/AppError.js';
import * as setup from './setup.service.js';
import * as billing from './billing.service.js';
import * as payments from './payments.service.js';
import * as aid from './aid.service.js';
import * as ledger from './ledger.service.js';
import * as payables from './payables.service.js';
import * as purchasing from './purchasing.service.js';
import { one, rows } from './shared.js';

/** M10 Finance v3.1 — routes per backend docs/03 §5 "Finance v3.1", rules docs/13 §10.0 (F1–F26). */

// Used by other modules (public site, HR, Admissions).
export const listFeeStructures = setup.listPublicFeeStructures;
export const { listPublicScholarships } = setup;
export const { createPayrollJournal, createSettlementJournal } = ledger;
export const { createApplicantInvoice, syncAdmissionInvoices, voucherPrintData } = billing;
export const { recordSettledPayment } = payments;
export const { endWardAwardsForEmployee } = aid;
/** For Students: discipline / ID-card fines (ST12, ST13) and the finance summary used by Student 360 and clearance (ST14, ST17). */
export { billedStudents, billService, billStudent } from './services.service.js';
export const { cancelInvoice } = billing;
export const raiseStudentFine = aid.createFine;
export const studentFinanceAccount = billing.studentAccount;

export const publicRouter = Router();
export const adminRouter = Router();
export const studentRouter = Router();

const id = z.coerce.number().int().positive();
const money = z.coerce.number().positive().max(100_000_000);
const day = z.iso.date();
const code = z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/).transform((value) => value.toUpperCase());
const version = z.object({ version: id });
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const param = (request, name = 'id') => id.parse(request.params[name]);
const route = (method, path, permission, fn) => adminRouter[method](`/finance${path}`, needs(permission), handle(fn));

// ── Public ──────────────────────────────────────────────────────────────────
publicRouter.get('/admissions/fee-structures', handle(async (request, response) => {
  const { program } = z.object({ program: z.string().trim().max(20).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase()).optional() }).parse(request.query);
  ok(response, await setup.listPublicFeeStructures({ program }));
}));
publicRouter.get('/scholarships', handle(async (_request, response) => ok(response, await setup.listPublicScholarships())));
/** F23: applicant prints a voucher from the tracker — needs application no + CNIC in the body (never in the URL). */
publicRouter.post('/admissions/applications/track/voucher', publicFormLimiter, handle(async (request, response) => {
  const body = z.object({ applicationNo: z.string().trim().min(5).max(40), cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/), voucherNo: z.string().trim().min(6).max(40) }).parse(request.body);
  const application = await one("SELECT id FROM admission_applications WHERE application_no = :applicationNo AND JSON_UNQUOTE(JSON_EXTRACT(personal, '$.cnic')) = :cnic", body, undefined, []);
  if (!application) throw new AppError(404, 'NOT_FOUND', 'No application matches this number and CNIC.');
  ok(response, await billing.voucherPrintData(body.voucherNo, { applicationId: application.id }));
}));

// ── Overview and lookups ────────────────────────────────────────────────────
route('get', '/overview', 'finance.invoices.view', async (request, response) => ok(response, await ledger.financeOverview(z.object({ termId: id.optional() }).parse(request.query).termId)));
route('get', '/lookups', 'finance.invoices.view', async (_request, response) => {
  const [terms, programs, batches, feeHeads, accounts, bankAccounts, schemes, fiscalYears, employees] = await Promise.all([
    rows("SELECT t.id, t.code, t.name, t.status, t.starts_on, y.code AS year_label FROM terms t JOIN academic_years y ON y.id = t.academic_year_id ORDER BY t.starts_on DESC", {}, undefined, []),
    rows("SELECT id, code, name FROM programs WHERE status = 'active' ORDER BY code", {}, undefined, []),
    rows(`SELECT b.id, b.code, b.name, b.program_id, p.code AS program_code, (SELECT COUNT(*) FROM students s WHERE s.batch_id = b.id AND s.status = 'active') AS students
      FROM batches b JOIN programs p ON p.id = b.program_id WHERE b.status = 'active' ORDER BY b.code`, {}, undefined, []),
    setup.listFeeHeads(),
    rows("SELECT id, code, name, account_type, is_postable, parent_id FROM chart_of_accounts WHERE status = 'active' ORDER BY code", {}, undefined, []),
    setup.listBankAccounts(),
    rows("SELECT id, code, name, scheme_type, value_type, value FROM scholarship_schemes WHERE status = 'active' ORDER BY name", {}, undefined, ['value']),
    rows('SELECT id, code, status FROM fiscal_years ORDER BY starts_on DESC', {}, undefined, []),
    rows("SELECT id, employee_no, full_name FROM employees WHERE status IN ('active','on_leave') ORDER BY full_name", {}, undefined, []),
  ]);
  ok(response, { terms, programs, batches, feeHeads, accounts, bankAccounts, schemes, fiscalYears, employees });
});

// ── Fee setup (F1–F4) ───────────────────────────────────────────────────────
const feeHead = z.object({ code, name: z.string().trim().min(2).max(120), glAccountId: id, refundable: z.boolean().default(false), oneTime: z.boolean().default(false), sortOrder: z.coerce.number().int().min(0).max(999).default(0) });
route('get', '/fee-heads', 'finance.fee-setup.view', async (_request, response) => ok(response, await setup.listFeeHeads()));
route('post', '/fee-heads', 'finance.fee-setup.create', async (request, response) => created(response, await setup.saveFeeHead(feeHead.parse(request.body), null, actor(request)), 'Fee head created'));
route('patch', '/fee-heads/:id', 'finance.fee-setup.update', async (request, response) => ok(response, await setup.saveFeeHead(feeHead.omit({ code: true }).parse(request.body), param(request), actor(request)), 'Fee head updated'));

const structure = z.object({
  programId: id, batchId: id.nullable().optional(), name: z.string().trim().min(2).max(150), basis: z.enum(['per_term', 'per_credit_hour']),
  academicYearLabel: z.string().trim().regex(/^\d{4}-\d{2}$/, 'Use the form 2026-27'), lines: z.array(z.object({ feeHeadId: id, amount: money })).min(1).max(30),
});
route('get', '/fee-structures', 'finance.fee-setup.view', async (request, response) => ok(response, await setup.listFeeStructures(z.object({ status: z.enum(['draft', 'approved', 'retired']).optional(), programId: id.optional() }).parse(request.query))));
route('get', '/fee-structures/:id', 'finance.fee-setup.view', async (request, response) => ok(response, await setup.getFeeStructure(param(request))));
route('post', '/fee-structures', 'finance.fee-setup.create', async (request, response) => created(response, await setup.createFeeStructure(structure.parse(request.body), actor(request)), 'Fee structure saved as draft'));
route('put', '/fee-structures/:id', 'finance.fee-setup.update', async (request, response) => ok(response, await setup.updateFeeStructure(param(request), structure.extend({ version: id }).parse(request.body), actor(request)), 'Draft saved'));
route('delete', '/fee-structures/:id', 'finance.fee-setup.delete', async (request, response) => { await setup.deleteFeeStructure(param(request), actor(request)); ok(response, null, 'Deleted'); });
route('post', '/fee-structures/:id/approve', 'finance.fee-setup.approve', async (request, response) => ok(response, await setup.approveFeeStructure(param(request), version.parse(request.body).version, actor(request)), 'Fee structure approved'));
route('post', '/fee-structures/:id/new-version', 'finance.fee-setup.create', async (request, response) => created(response, await setup.newFeeStructureVersion(param(request), actor(request)), 'New draft version created'));

const policySchema = z.object({
  voucherTemplate: z.enum(['bank3', 'bank4', 'digital', 'statement', 'compact']), billerPrefix: z.string().regex(/^\d{4}$/, 'Four digits'), validityDays: z.coerce.number().int().min(0).max(90),
  lateFee: z.object({ graceDays: z.coerce.number().int().min(0).max(60), perDay: z.coerce.number().min(0).max(10_000), cap: z.coerce.number().min(0).max(1_000_000) }),
  refundSchedule: z.array(z.object({ uptoDay: z.coerce.number().int().min(1).max(365), percent: z.coerce.number().min(0).max(100) })).min(1).max(8),
  tax236i: z.object({ enabled: z.boolean(), rate: z.coerce.number().min(0).max(50), threshold: z.coerce.number().min(0) }),
  holdGraceDays: z.coerce.number().int().min(0).max(180), voucherNotes: z.string().trim().max(600).default(''),
});
route('get', '/policies', 'finance.fee-setup.view', async (_request, response) => ok(response, await setup.getPolicies()));
route('put', '/policies', 'finance.fee-setup.update', async (request, response) => ok(response, await setup.savePolicies(policySchema.parse(request.body), actor(request)), 'Policies saved'));
const bankSchema = z.object({ bankName: z.string().trim().min(2).max(120), branchName: z.string().trim().max(120).optional(), branchCode: z.string().trim().max(20).optional(), accountTitle: z.string().trim().min(2).max(150),
  accountNo: z.string().trim().min(4).max(80), iban: z.string().trim().max(40).optional(), glAccountId: id, isCollection: z.boolean().default(true), showOnVoucher: z.boolean().default(true), sortOrder: z.coerce.number().int().min(0).default(0), status: z.enum(['active', 'inactive']).default('active') });
route('post', '/bank-accounts', 'finance.fee-setup.update', async (request, response) => created(response, await setup.saveBankAccount(bankSchema.parse(request.body), null, actor(request)), 'Bank account added'));
route('put', '/bank-accounts/:id', 'finance.fee-setup.update', async (request, response) => ok(response, await setup.saveBankAccount(bankSchema.parse(request.body), param(request), actor(request)), 'Bank account saved'));

// ── Billing, invoices, vouchers (F5–F10, F14) ───────────────────────────────
const billingSchema = z.object({ termId: id, batchIds: z.array(id).max(200).optional(), studentIds: z.array(id).max(5000).optional(), issueDate: day, dueDate: day })
  .refine((value) => value.batchIds?.length || value.studentIds?.length, { message: 'Choose at least one batch', path: ['batchIds'] })
  .refine((value) => value.dueDate >= value.issueDate, { message: 'The due date cannot be before the issue date', path: ['dueDate'] });
route('post', '/billing/preview', 'finance.invoices.view', async (request, response) => ok(response, await billing.previewTermBilling(billingSchema.parse(request.body))));
route('post', '/billing/generate', 'finance.invoices.create', async (request, response) => created(response, await billing.generateTermBilling(billingSchema.parse(request.body), actor(request)), 'Term vouchers generated'));

const listFilters = z.object({ termId: id.optional(), payerType: z.enum(['student', 'applicant']).optional(), programId: id.optional(), status: z.string().max(20).optional(), search: z.string().trim().max(60).optional(), studentId: id.optional() });
route('get', '/vouchers', 'finance.invoices.view', async (request, response) => ok(response, await billing.listVouchers(listFilters.parse(request.query))));
route('get', '/vouchers/:no/print', 'finance.invoices.view', async (request, response) => ok(response, await billing.voucherPrintData(z.string().trim().max(40).parse(request.params.no))));
route('post', '/vouchers/:id/reissue', 'finance.challans.update', async (request, response) => ok(response, await billing.reissueVoucher(param(request), z.object({ dueDate: day }).parse(request.body), actor(request)), 'Voucher reissued with a new number'));
route('get', '/invoices', 'finance.invoices.view', async (request, response) => ok(response, await billing.listInvoices(listFilters.parse(request.query))));
route('get', '/invoices/:id', 'finance.invoices.view', async (request, response) => ok(response, await billing.getInvoice(param(request))));
route('post', '/invoices', 'finance.invoices.create', async (request, response) => {
  const body = z.object({ payerType: z.enum(['student', 'applicant']), payerId: id, termId: id.nullable().optional(), issueDate: day, dueDate: day, notes: z.string().trim().max(500).optional(),
    lines: z.array(z.object({ feeHeadId: id, description: z.string().trim().min(2).max(240), amount: money })).min(1).max(30) }).parse(request.body);
  created(response, await billing.createAdhocInvoice(body, actor(request)), 'Invoice issued');
});
route('post', '/invoices/:id/installments', 'finance.challans.update', async (request, response) => {
  const body = z.object({ version: id, installments: z.array(z.object({ amount: money, dueDate: day })).min(2).max(4) }).parse(request.body);
  ok(response, await billing.splitInstallments(param(request), body, actor(request)), 'Instalment vouchers created');
});
route('post', '/invoices/:id/cancel', 'finance.invoices.update', async (request, response) => ok(response, await billing.cancelInvoice(param(request), z.object({ version: id, reason: z.string().trim().min(5).max(500) }).parse(request.body), actor(request)), 'Invoice cancelled'));

// ── Payments (F11–F13) ──────────────────────────────────────────────────────
route('get', '/payers', 'finance.invoices.view', async (request, response) => ok(response, await billing.searchPayers(z.object({ q: z.string().trim().min(2).max(60) }).parse(request.query).q)));
route('get', '/open-vouchers', 'finance.payments.view', async (request, response) => {
  const query = z.object({ payerType: z.enum(['student', 'applicant']).optional(), payerId: id.optional(), search: z.string().trim().max(40).optional(), paidOn: day.optional() })
    .refine((value) => value.search || (value.payerType && value.payerId), { path: ['search'], message: 'Choose a payer or type a voucher number' }).parse(request.query);
  ok(response, await billing.openVouchers(query));
});
route('get', '/payments', 'finance.payments.view', async (request, response) => ok(response, await payments.listPayments(z.object({ status: z.enum(['pending_verification', 'verified', 'rejected', 'reversed']).optional(), method: z.string().max(30).optional(), from: day.optional(), to: day.optional(), search: z.string().trim().max(60).optional() }).parse(request.query))));
route('get', '/payments/:id', 'finance.payments.view', async (request, response) => ok(response, await payments.getPayment(param(request))));
route('get', '/payments/:id/receipt', 'finance.payments.view', async (request, response) => ok(response, await payments.receiptData(param(request))));
route('post', '/payments', 'finance.payments.create', async (request, response) => {
  const body = z.object({ allocations: z.array(z.object({ challanId: id, amount: money })).min(1).max(12), amount: money.optional(), method: z.enum(['bank_challan', 'online_gateway', 'cash', 'cheque', 'bank_transfer']),
    bankReference: z.string().trim().max(120).optional(), bankAccountId: id.optional(), paidOn: day, waiveLateFee: z.boolean().default(false), notes: z.string().trim().max(500).optional() }).parse(request.body);
  if (body.method !== 'cash' && !body.bankReference) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'bankReference', message: 'Enter the bank / transaction reference' }]);
  const canWaive = can(await accessOf(request), 'finance.fines.update');
  created(response, await payments.recordPayment(body, request.get('Idempotency-Key'), { ...actor(request), canWaive }), 'Payment recorded — waiting for verification');
});
route('post', '/payments/:id/verify', 'finance.payments.approve', async (request, response) => ok(response, await payments.verifyPayment(param(request), 'verified', actor(request), z.object({ note: z.string().trim().max(300).optional() }).parse(request.body ?? {}).note), 'Payment verified'));
route('post', '/payments/:id/reject', 'finance.payments.approve', async (request, response) => ok(response, await payments.verifyPayment(param(request), 'rejected', actor(request), z.object({ note: z.string().trim().min(3).max(300) }).parse(request.body).note), 'Payment rejected'));
route('post', '/payments/:id/reverse', 'finance.payments.approve', async (request, response) => ok(response, await payments.reversePayment(param(request), z.object({ reason: z.string().trim().min(5).max(500) }).parse(request.body).reason, actor(request)), 'Payment reversed'));

// ── Reconciliation (F15) ────────────────────────────────────────────────────
route('get', '/reconciliation/lines', 'finance.reconciliation.view', async (request, response) => ok(response, await payments.listStatementLines(z.object({ status: z.enum(['matched', 'suggested', 'unmatched', 'duplicate']).optional() }).parse(request.query))));
route('post', '/reconciliation/import', 'finance.reconciliation.create', async (request, response) => {
  const body = z.object({ bankAccountId: id.optional(), channel: z.enum(['bank_challan', 'online_gateway']).default('bank_challan'), fileName: z.string().trim().min(1).max(255),
    lines: z.array(z.object({ date: day, reference: z.string().trim().max(120).optional(), description: z.string().trim().max(500).optional(), amount: money })).min(1).max(5000) }).parse(request.body);
  created(response, await payments.importStatement(body, actor(request)), 'Statement imported');
});
route('post', '/reconciliation/lines/:id/match', 'finance.reconciliation.approve', async (request, response) => {
  const body = z.object({ paymentId: id.optional(), voucherId: id.optional() }).refine((value) => value.paymentId || value.voucherId, { message: 'Choose a payment or a voucher' }).parse(request.body);
  ok(response, await payments.matchStatementLine(param(request), body, actor(request)), 'Line matched');
});

// ── Student accounts, defaulters, holds (F7, F16) ───────────────────────────
route('get', '/students/:id/account', 'finance.invoices.view', async (request, response) => ok(response, await billing.studentAccount(param(request))));
route('put', '/students/:id/profile', 'finance.invoices.update', async (request, response) => ok(response, await setup.saveStudentProfile(param(request), z.object({ guardianAtl: z.boolean(), guardianNtn: z.string().trim().max(20).optional(), notes: z.string().trim().max(500).optional() }).parse(request.body), actor(request)), 'Account details saved'));
route('get', '/defaulters', 'finance.reports.view', async (_request, response) => ok(response, await payments.listDefaulters()));
route('post', '/defaulters/holds', 'students.holds.create', async (request, response) => ok(response, await payments.placeFinanceHolds(z.object({ studentIds: z.array(id).min(1).max(1000) }).parse(request.body).studentIds, actor(request)), 'Finance holds placed'));

// ── Scholarships (F6, F21) ──────────────────────────────────────────────────
const scheme = z.object({ code, name: z.string().trim().min(2).max(150), type: z.enum(['merit', 'need_based', 'sports', 'employee_ward', 'hafiz', 'external']), funding: z.string().trim().max(150).optional(),
  valueType: z.enum(['percent', 'fixed']), value: money, summary: z.string().max(400).optional(), eligibility: z.string().max(5000).optional(), howToApply: z.string().max(5000).optional(),
  renewalMinCgpa: z.coerce.number().min(0).max(4).nullable().optional(), isPublic: z.boolean().default(true), status: z.enum(['active', 'inactive']).default('active'), version: id.optional() });
route('get', '/scholarship-schemes', 'finance.scholarships.view', async (_request, response) => ok(response, await aid.listSchemes()));
route('post', '/scholarship-schemes', 'finance.scholarships.create', async (request, response) => created(response, await aid.saveScheme(scheme.parse(request.body), actor(request)), 'Scheme created'));
route('patch', '/scholarship-schemes/:id', 'finance.scholarships.update', async (request, response) => ok(response, await aid.saveScheme(scheme.parse(request.body), actor(request), param(request)), 'Scheme updated'));
route('get', '/scholarship-applications', 'finance.scholarships.view', async (_request, response) => ok(response, await aid.listApplications()));
route('post', '/scholarship-applications/:id/review', 'finance.scholarships.approve', async (request, response) => {
  const body = z.object({ decision: z.enum(['approve', 'reject']), version: id, termFromId: id.optional(), termToId: id.optional(), value: money.optional(), employeeId: id.optional() })
    .refine((value) => value.decision === 'reject' || (value.termFromId && value.termToId), { message: 'Choose the award terms', path: ['termToId'] }).parse(request.body);
  ok(response, await aid.reviewApplication(param(request), body, actor(request)), body.decision === 'approve' ? 'Scholarship awarded' : 'Application rejected');
});
route('get', '/scholarship-awards', 'finance.scholarships.view', async (_request, response) => ok(response, await aid.listAwards()));
route('post', '/scholarship-awards', 'finance.scholarships.approve', async (request, response) => created(response, await aid.createAward(z.object({ schemeId: id, studentId: id, termFromId: id, termToId: id, value: money.optional(), employeeId: id.optional() }).parse(request.body), actor(request)), 'Scholarship awarded'));
route('post', '/scholarship-awards/:id/end', 'finance.scholarships.approve', async (request, response) => ok(response, await aid.endAward(param(request), z.object({ reason: z.string().trim().min(3).max(300) }).parse(request.body).reason, actor(request)), 'Award ended'));

// ── Fines and refunds (F17, F18) ────────────────────────────────────────────
route('get', '/fines', 'finance.fines.view', async (_request, response) => ok(response, await aid.listFines()));
route('post', '/fines', 'finance.fines.create', async (request, response) => created(response, await aid.createFine(z.object({ studentId: id, type: z.enum(['late_fee', 'library', 'discipline', 'hostel', 'other']), amount: money, reason: z.string().trim().min(4).max(1000) }).parse(request.body), actor(request)), 'Fine recorded'));
route('post', '/fines/:id/waive', 'finance.fines.update', async (request, response) => ok(response, await aid.waiveFine(param(request), z.object({ reason: z.string().trim().min(5).max(500) }).parse(request.body).reason, actor(request)), 'Fine waived'));
route('post', '/fines/:id/invoice', 'finance.fines.update', async (request, response) => created(response, await aid.invoiceFine(param(request), z.object({ termId: id.optional(), dueDate: day }).parse(request.body), actor(request)), 'Fine voucher issued'));
route('get', '/refunds', 'finance.refunds.view', async (_request, response) => ok(response, await aid.listRefunds()));
route('get', '/refunds/quote', 'finance.refunds.view', async (request, response) => ok(response, await aid.refundQuote(z.object({ invoiceId: id }).parse(request.query).invoiceId)));
route('post', '/refunds', 'finance.refunds.create', async (request, response) => created(response, await aid.requestRefund(z.object({ invoiceId: id, amount: money, reason: z.string().trim().min(5).max(1000) }).parse(request.body), actor(request)), 'Refund requested'));
route('post', '/refunds/:id/:action', 'finance.refunds.approve', async (request, response) => {
  const action = z.enum(['approve', 'reject', 'pay']).parse(request.params.action);
  const body = z.object({ version: id, note: z.string().trim().max(300).optional(), paidOn: day.optional(), reference: z.string().trim().max(120).optional() }).parse(request.body);
  if (action === 'reject' && !body.note) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'note', message: 'Give a reason for rejecting' }]);
  ok(response, await aid.transitionRefund(param(request), action, body, actor(request)), { approve: 'Refund approved', reject: 'Refund rejected', pay: 'Refund paid' }[action]);
});

// ── Accounting (F21, F22) ───────────────────────────────────────────────────
route('get', '/accounts', 'finance.accounts.view', async (_request, response) => ok(response, await ledger.listAccounts()));
route('post', '/accounts', 'finance.accounts.create', async (request, response) => created(response, await ledger.createAccount(z.object({ code: z.string().trim().regex(/^\d{4,6}$/, 'Use a 4–6 digit code'), name: z.string().trim().min(2).max(150), accountType: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']), parentId: id.optional(), isPostable: z.boolean().default(true) }).parse(request.body), actor(request)), 'Account created'));
route('get', '/fiscal-years', 'finance.accounts.view', async (_request, response) => ok(response, await ledger.listFiscalYears()));
route('post', '/fiscal-years', 'finance.accounts.create', async (request, response) => created(response, await ledger.createFiscalYear(z.object({ code: z.string().trim().min(4).max(20), startsOn: day, endsOn: day }).refine((value) => value.startsOn < value.endsOn, { message: 'The end must be after the start', path: ['endsOn'] }).parse(request.body), actor(request)), 'Fiscal year opened with monthly periods'));
route('post', '/fiscal-periods/:id/:action', 'finance.accounts.update', async (request, response) => ok(response, await ledger.setPeriodStatus(param(request), z.enum(['close', 'open']).parse(request.params.action) === 'close' ? 'closed' : 'open', actor(request))));
route('get', '/journals', 'finance.journals.view', async (request, response) => ok(response, await ledger.listJournals(z.object({ status: z.enum(['draft', 'posted', 'reversed']).optional(), source: z.string().max(30).optional() }).parse(request.query))));
route('get', '/journals/:id', 'finance.journals.view', async (request, response) => ok(response, await ledger.getJournal(param(request))));
route('post', '/journals', 'finance.journals.create', async (request, response) => {
  const body = z.object({ entryDate: day, narration: z.string().trim().min(3).max(500), lines: z.array(z.object({ accountId: id, debit: z.coerce.number().min(0), credit: z.coerce.number().min(0), memo: z.string().trim().max(240).optional(), costCenterId: id.optional() })
    .refine((line) => line.debit > 0 || line.credit > 0, { message: 'Enter a debit or a credit' })).min(2).max(40) }).parse(request.body);
  created(response, await ledger.createJournal(body, actor(request)), 'Journal saved as draft');
});
route('post', '/journals/:id/post', 'finance.journals.post', async (request, response) => ok(response, await ledger.postJournal(param(request), actor(request)), 'Journal posted'));
route('post', '/journals/:id/reverse', 'finance.journals.post', async (request, response) => ok(response, await ledger.reverseJournal(param(request), z.object({ reason: z.string().trim().min(5).max(500) }).parse(request.body).reason, actor(request)), 'Journal reversed'));
route('delete', '/journals/:id', 'finance.journals.delete', async (request, response) => { await ledger.deleteDraftJournal(param(request), actor(request)); ok(response, null, 'Deleted'); });

route('get', '/budgets', 'finance.budgets.view', async (_request, response) => ok(response, await payables.listBudgets()));
route('post', '/budgets', 'finance.budgets.create', async (request, response) => created(response, await payables.createBudget(z.object({ fiscalYearId: id, expenseAccountId: id, name: z.string().trim().min(2).max(150), amount: money }).parse(request.body), actor(request)), 'Budget saved as draft'));
route('post', '/budgets/:id/approve', 'finance.budgets.approve', async (request, response) => ok(response, await payables.approveBudget(param(request), version.parse(request.body).version, actor(request)), 'Budget approved'));
route('get', '/vendors', 'finance.vendors.view', async (_request, response) => ok(response, await payables.listVendors()));
route('post', '/vendors', 'finance.vendors.create', async (request, response) => created(response, await payables.createVendor(z.object({ code, name: z.string().trim().min(2).max(180), taxId: z.string().trim().max(60).optional(), email: z.email().optional(), phone: z.string().trim().max(50).optional(), address: z.string().trim().max(500).optional() }).parse(request.body), actor(request)), 'Vendor added'));
route('get', '/bills', 'finance.vendors.view', async (_request, response) => ok(response, await payables.listBills()));
route('get', '/bills/:id', 'finance.vendors.view', async (request, response) => ok(response, await payables.getBill(param(request))));
route('post', '/bills', 'finance.vendors.create', async (request, response) => {
  const body = z.object({ vendorId: id, billNo: z.string().trim().min(2).max(60), billDate: day, dueDate: day.optional(), description: z.string().trim().min(3).max(500), tax: z.coerce.number().min(0).default(0), purchaseOrderId: id.optional(), costCenterId: id.optional(),
    lines: z.array(z.object({ description: z.string().trim().min(2).max(240), amount: money, expenseAccountId: id.optional() })).min(1).max(30) }).parse(request.body);
  created(response, await payables.createBill(body, actor(request)), 'Bill saved as draft');
});
route('post', '/bills/:id/approve', 'finance.vendors.update', async (request, response) => ok(response, await payables.approveBill(param(request), actor(request)), 'Bill approved and booked'));
route('post', '/bills/:id/cancel', 'finance.vendors.update', async (request, response) => ok(response, await payables.cancelBill(param(request), actor(request)), 'Bill cancelled'));
route('post', '/bills/:id/pay', 'finance.vendors.update', async (request, response) => {
  const body = z.object({ amount: money, paidOn: day, bankAccountId: id, method: z.enum(['bank_transfer', 'cheque', 'cash']), reference: z.string().trim().max(120).optional() }).parse(request.body);
  created(response, await payables.payBill(param(request), body, actor(request)), 'Payment recorded and booked');
});

// Cost centres (F28) and purchase orders (F27)
const centre = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, 'Use 2–30 letters, digits or -'), name: z.string().trim().min(2, 'Enter a name').max(150), departmentId: id.nullish(), status: z.enum(['active', 'inactive']).default('active') });
route('get', '/cost-centers', 'finance.accounts.view', async (_request, response) => ok(response, await purchasing.listCostCenters()));
route('post', '/cost-centers', 'finance.accounts.create', async (request, response) => created(response, await purchasing.saveCostCenter(null, centre.parse(request.body), actor(request)), 'Cost centre added'));
route('put', '/cost-centers/:id', 'finance.accounts.update', async (request, response) => ok(response, await purchasing.saveCostCenter(param(request), centre.parse(request.body), actor(request)), 'Cost centre saved'));
const quantity = z.coerce.number().positive('Enter a number above 0').max(1_000_000);
const order = z.object({ vendorId: id, costCenterId: id.optional(), orderDate: day, neededBy: day.optional(), description: z.string().trim().min(3, 'Say what the order is for').max(500), tax: z.coerce.number().min(0).max(1e10).default(0),
  lines: z.array(z.object({ description: z.string().trim().min(2).max(240), quantity, unitPrice: money, expenseAccountId: id.optional() })).min(1).max(40) });
route('get', '/purchase-orders', 'finance.vendors.view', async (_request, response) => ok(response, await purchasing.listOrders()));
route('get', '/purchase-orders/:id', 'finance.vendors.view', async (request, response) => ok(response, await purchasing.getOrder(param(request))));
route('post', '/purchase-orders', 'finance.vendors.create', async (request, response) => created(response, await purchasing.saveOrder(null, order.parse(request.body), actor(request)), 'Order saved as draft'));
route('put', '/purchase-orders/:id', 'finance.vendors.update', async (request, response) => ok(response, await purchasing.saveOrder(param(request), order.extend({ version: id }).parse(request.body), actor(request)), 'Order saved'));
route('post', '/purchase-orders/:id/approve', 'finance.vendors.update', async (request, response) => ok(response, await purchasing.approveOrder(param(request), version.parse(request.body).version, actor(request)), 'Order approved'));
route('post', '/purchase-orders/:id/receive', 'finance.vendors.update', async (request, response) => ok(response, await purchasing.receiveOrder(param(request), z.object({ version: id, lines: z.array(z.object({ id, quantity })).min(1, 'Enter what arrived') }).parse(request.body), actor(request)), 'Goods received'));
route('post', '/purchase-orders/:id/cancel', 'finance.vendors.update', async (request, response) => ok(response, await purchasing.cancelOrder(param(request), version.parse(request.body).version, actor(request)), 'Order cancelled'));

route('get', '/reports/:name', 'finance.reports.view', async (request, response) => {
  const name = z.enum(['trial-balance', 'income-statement', 'balance-sheet', 'aging', 'collections', 'scholarships', 'programmes', 'defaulters']).parse(request.params.name);
  const filters = z.object({ fromDate: day.optional(), toDate: day.optional(), termId: id.optional() }).parse(request.query);
  ok(response, name === 'defaulters' ? await payments.listDefaulters() : await ledger.financeReport(name, filters));
});

// ── Student portal (F23) ────────────────────────────────────────────────────
async function ownStudent(request) {
  const student = await one('SELECT id FROM students WHERE user_id = :userId', { userId: request.auth.userId }, undefined, []);
  if (!student) throw new AppError(403, 'STUDENT_RECORD_REQUIRED', 'No student record is linked to this account.');
  return student.id;
}
studentRouter.get('/finance/account', handle(async (request, response) => {
  const account = await billing.studentAccount(await ownStudent(request));
  ok(response, { ...account, student: { ...account.student, financeNotes: undefined, userId: undefined } });
}));
studentRouter.get('/finance/vouchers/:no/print', handle(async (request, response) => ok(response, await billing.voucherPrintData(z.string().trim().max(40).parse(request.params.no), { studentUserId: request.auth.userId }))));
studentRouter.get('/finance/payments/:id/receipt', handle(async (request, response) => ok(response, await payments.receiptData(param(request), { studentUserId: request.auth.userId }))));
// Backwards-compatible reads used by the student portal before v3.1.
studentRouter.get('/finance/invoices', handle(async (request, response) => ok(response, (await billing.studentAccount(await ownStudent(request))).invoices)));
studentRouter.get('/finance/payments', handle(async (request, response) => ok(response, (await billing.studentAccount(await ownStudent(request))).payments)));
studentRouter.get('/finance/scholarships', handle(async (request, response) => {
  const studentId = await ownStudent(request);
  ok(response, { schemes: await setup.listPublicScholarships(), applications: await rows(`SELECT a.id, a.status, a.statement, a.created_at, s.code AS scheme_code, s.name AS scheme_name
    FROM scholarship_applications a JOIN scholarship_schemes s ON s.id = a.scheme_id WHERE a.student_id = :studentId ORDER BY a.created_at DESC`, { studentId }, undefined, []) });
}));
studentRouter.post('/finance/scholarships/applications', handle(async (request, response) => {
  const studentId = await ownStudent(request);
  const body = z.object({ schemeId: id, statement: z.string().trim().min(10).max(2000) }).parse(request.body);
  if (!await one("SELECT id FROM scholarship_schemes WHERE id = :id AND status = 'active'", { id: body.schemeId }, undefined, [])) throw new AppError(404, 'NOT_FOUND', 'Scholarship scheme not found.');
  if (await one("SELECT id FROM scholarship_applications WHERE scheme_id = :schemeId AND student_id = :studentId AND status IN ('submitted','approved')", { schemeId: body.schemeId, studentId }, undefined, [])) throw new AppError(409, 'DUPLICATE_APPLICATION', 'You already have an active application for this scheme.');
  const { insertRow } = await import('../../shared/db/query.js');
  const newId = await insertRow('scholarship_applications', { schemeId: body.schemeId, studentId, statement: body.statement, status: 'submitted' });
  created(response, { id: newId }, 'Scholarship application submitted');
}));
