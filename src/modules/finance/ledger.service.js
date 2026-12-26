import { plural } from '../../shared/lib/plural.js';
import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { assertSod, autoJournal, exec, fail, isoDay, nextNumber, notFound, one, periodFor, round2, rows } from './shared.js';

/** Accounting — docs/13 §10.0 F21, F22 (A-609 accounting, A-610 budgets, A-611 vendors & bills, A-612 reports, A-601 overview). */

// ── Chart of accounts ───────────────────────────────────────────────────────
export const listAccounts = () => rows(`SELECT a.id, a.code, a.name, a.account_type, a.parent_id, a.is_postable, a.status,
    COALESCE(SUM(CASE WHEN j.status IN ('posted','reversed') THEN l.debit END), 0) AS debit, COALESCE(SUM(CASE WHEN j.status IN ('posted','reversed') THEN l.credit END), 0) AS credit
  FROM chart_of_accounts a LEFT JOIN journal_lines l ON l.account_id = a.id LEFT JOIN journal_entries j ON j.id = l.journal_entry_id
  GROUP BY a.id ORDER BY a.code`).then((list) => list.map((row) => ({ ...row, balance: round2(['asset', 'expense'].includes(row.accountType) ? row.debit - row.credit : row.credit - row.debit) })));

export async function createAccount(data, actor) {
  if (await one('SELECT id FROM chart_of_accounts WHERE code = :code', { code: data.code })) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This account code is already used' }]);
  if (data.parentId) {
    const parent = await one('SELECT account_type FROM chart_of_accounts WHERE id = :id', { id: data.parentId }, undefined, []);
    if (!parent) throw notFound('Parent account');
    if (parent.accountType !== data.accountType) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'parentId', message: 'The parent must be the same account type' }]);
  }
  const id = await insertRow('chart_of_accounts', { code: data.code, name: data.name, accountType: data.accountType, parentId: data.parentId ?? null, isPostable: data.isPostable ? 1 : 0, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'chart_of_account', entityId: id, after: data, context: actor.context });
  return { id, ...data };
}

// ── Fiscal years and periods (F22) ───────────────────────────────────────────
export const listFiscalYears = async () => {
  const [years, periods] = await Promise.all([
    rows('SELECT id, code, starts_on, ends_on, status FROM fiscal_years ORDER BY starts_on DESC'),
    rows(`SELECT p.id, p.fiscal_year_id, p.code, p.starts_on, p.ends_on, p.status, (SELECT COUNT(*) FROM journal_entries j WHERE j.fiscal_period_id = p.id) AS journals,
      (SELECT COUNT(*) FROM journal_entries j WHERE j.fiscal_period_id = p.id AND j.status = 'draft') AS drafts FROM fiscal_periods p ORDER BY p.starts_on`),
  ]);
  return years.map((year) => ({ ...year, periods: periods.filter((period) => Number(period.fiscalYearId) === Number(year.id)) }));
};

/** Opens a fiscal year (1 Jul – 30 Jun style) with its 12 monthly periods. */
export async function createFiscalYear(data, actor) {
  if (await one('SELECT id FROM fiscal_years WHERE starts_on <= :endsOn AND ends_on >= :startsOn', data)) throw fail(409, 'OVERLAP', 'This fiscal year overlaps an existing one.');
  const id = await sequelize.transaction(async (transaction) => {
    const yearId = await insertRow('fiscal_years', { code: data.code, startsOn: data.startsOn, endsOn: data.endsOn, status: 'open' }, transaction);
    let cursor = new Date(`${data.startsOn}T00:00:00Z`);
    const end = new Date(`${data.endsOn}T00:00:00Z`);
    while (cursor <= end) {
      const monthEnd = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0));
      const periodEnd = monthEnd > end ? end : monthEnd;
      await insertRow('fiscal_periods', { fiscalYearId: yearId, code: `${data.code.replace(/^FY/, 'P')}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`, startsOn: isoDay(cursor), endsOn: isoDay(periodEnd), status: 'open' }, transaction);
      cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    }
    return yearId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'fiscal_year', entityId: id, after: data, context: actor.context });
  return { id };
}

export async function setPeriodStatus(id, status, actor) {
  const period = await one('SELECT id, code, status FROM fiscal_periods WHERE id = :id', { id }, undefined, []);
  if (!period) throw notFound('Fiscal period');
  if (status === 'closed') {
    const drafts = await one("SELECT COUNT(*) AS n FROM journal_entries WHERE fiscal_period_id = :id AND status = 'draft'", { id }, undefined, ['n']);
    if (drafts.n) throw fail(409, 'INVALID_STATE', `Post or delete the ${plural(drafts.n, 'draft journal')} in ${period.code} before closing it.`);
  }
  await exec('UPDATE fiscal_periods SET status = :status WHERE id = :id', { id, status });
  await audit({ userId: actor.userId, action: status === 'closed' ? 'close' : 'reopen', entityType: 'fiscal_period', entityId: id, context: actor.context });
  return { id, status };
}

// ── Journals ────────────────────────────────────────────────────────────────
export const listJournals = (filters = {}) => rows(`SELECT j.id, j.entry_no, j.entry_date, j.source_type, j.source_id, j.narration, j.status, j.created_by, fp.code AS period_code,
    COALESCE(SUM(l.debit), 0) AS debit_total, COALESCE(SUM(l.credit), 0) AS credit_total, cu.full_name AS created_by_name, pu.full_name AS posted_by_name
  FROM journal_entries j JOIN fiscal_periods fp ON fp.id = j.fiscal_period_id LEFT JOIN journal_lines l ON l.journal_entry_id = j.id
  LEFT JOIN users cu ON cu.id = j.created_by LEFT JOIN users pu ON pu.id = j.posted_by
  WHERE (:status IS NULL OR j.status = :status) AND (:source IS NULL OR (:source = 'manual' AND j.source_type IS NULL) OR j.source_type = :source)
  GROUP BY j.id ORDER BY j.status = 'draft' DESC, j.entry_date DESC, j.id DESC LIMIT 1000`, { status: filters.status ?? null, source: filters.source ?? null });

export async function getJournal(id) {
  const journal = await one(`SELECT j.id, j.entry_no, j.entry_date, j.source_type, j.source_id, j.narration, j.status, j.created_by, j.posted_at, fp.code AS period_code,
    cu.full_name AS created_by_name, pu.full_name AS posted_by_name FROM journal_entries j JOIN fiscal_periods fp ON fp.id = j.fiscal_period_id
    LEFT JOIN users cu ON cu.id = j.created_by LEFT JOIN users pu ON pu.id = j.posted_by WHERE j.id = :id`, { id });
  if (!journal) throw notFound('Journal');
  journal.lines = await rows(`SELECT l.id, l.account_id, a.code AS account_code, a.name AS account_name, l.debit, l.credit, l.memo, cc.code AS cost_center_code
    FROM journal_lines l JOIN chart_of_accounts a ON a.id = l.account_id LEFT JOIN cost_centers cc ON cc.id = l.cost_center_id WHERE l.journal_entry_id = :id ORDER BY l.id`, { id });
  return journal;
}

/** Manual journal (draft). F22: balanced, postable accounts, open period. */
export async function createJournal(data, actor) {
  const debit = round2(data.lines.reduce((sum, line) => sum + line.debit, 0));
  const credit = round2(data.lines.reduce((sum, line) => sum + line.credit, 0));
  if (Math.abs(debit - credit) > 0.005) throw fail(422, 'VALIDATION_FAILED', `Debits (PKR ${debit}) and credits (PKR ${credit}) must be equal.`, [{ path: 'lines', message: `Difference PKR ${round2(debit - credit)}` }]);
  if (data.lines.some((line) => line.debit > 0 && line.credit > 0)) throw fail(422, 'VALIDATION_FAILED', 'A line cannot carry both a debit and a credit.');
  const ids = [...new Set(data.lines.map((line) => line.accountId))];
  const accounts = await rows("SELECT id FROM chart_of_accounts WHERE id IN (:ids) AND is_postable = 1 AND status = 'active'", { ids }, undefined, []);
  if (accounts.length !== ids.length) throw fail(422, 'VALIDATION_FAILED', 'Every line needs an active, postable account (not a heading).');
  const id = await sequelize.transaction(async (transaction) => {
    const fiscalPeriodId = await periodFor(data.entryDate, transaction);
    const entryNo = await nextNumber('JV', data.entryDate, transaction);
    const journalId = await insertRow('journal_entries', { entryNo, entryDate: data.entryDate, fiscalPeriodId, sourceType: null, sourceId: null, narration: data.narration, status: 'draft', version: 1, createdBy: actor.userId }, transaction);
    for (const line of data.lines) await insertRow('journal_lines', { journalEntryId: journalId, accountId: line.accountId, debit: line.debit, credit: line.credit, memo: line.memo ?? null }, transaction);
    return journalId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'journal_entry', entityId: id, after: { narration: data.narration, debit }, context: actor.context });
  return getJournal(id);
}

/** Draft → posted by a different user (payroll and settlement drafts from HR included). */
export async function postJournal(id, actor) {
  await sequelize.transaction(async (transaction) => {
    const journal = await one('SELECT j.id, j.status, j.created_by, p.status AS period_status, p.code AS period_code FROM journal_entries j JOIN fiscal_periods p ON p.id = j.fiscal_period_id WHERE j.id = :id FOR UPDATE', { id }, transaction, []);
    if (!journal) throw notFound('Journal');
    if (journal.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft journal can be posted.');
    if (journal.periodStatus !== 'open') throw fail(409, 'PERIOD_CLOSED', `Period ${journal.periodCode} is closed.`);
    assertSod(journal.createdBy, actor, 'You prepared this journal, so someone else must post it.');
    const totals = await one('SELECT COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit, COUNT(*) AS line_count FROM journal_lines WHERE journal_entry_id = :id', { id }, transaction, ['debit', 'credit', 'lineCount']);
    if (totals.lineCount < 2 || Math.abs(totals.debit - totals.credit) > 0.005) throw fail(422, 'VALIDATION_FAILED', 'This journal does not balance.');
    await exec("UPDATE journal_entries SET status = 'posted', posted_by = :userId, posted_at = NOW(3), version = version + 1 WHERE id = :id", { id, userId: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'post', entityType: 'journal_entry', entityId: id, context: actor.context });
  return getJournal(id);
}

export async function deleteDraftJournal(id, actor) {
  const journal = await one('SELECT status, source_type FROM journal_entries WHERE id = :id', { id }, undefined, []);
  if (!journal) throw notFound('Journal');
  if (journal.status !== 'draft' || journal.sourceType) throw fail(409, 'INVALID_STATE', 'Only a manual draft journal can be deleted.');
  await exec('DELETE FROM journal_entries WHERE id = :id', { id });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'journal_entry', entityId: id, context: actor.context });
}

export async function reverseJournal(id, reason, actor) {
  const reversal = await sequelize.transaction(async (transaction) => {
    const original = await one('SELECT id, entry_no, status, created_by FROM journal_entries WHERE id = :id FOR UPDATE', { id }, transaction, []);
    if (!original) throw notFound('Journal');
    if (original.status !== 'posted') throw fail(409, 'INVALID_STATE', 'Only a posted journal can be reversed.');
    const lines = await rows('SELECT account_id, debit, credit, memo FROM journal_lines WHERE journal_entry_id = :id', { id }, transaction);
    const entry = await autoJournal({ sourceType: 'journal_reversal', sourceId: id, date: isoDay(), narration: `Reversal of ${original.entryNo}: ${reason}`,
      lines: lines.map((line) => ({ accountId: line.accountId, debit: line.credit, credit: line.debit, memo: line.memo })), userId: actor.userId }, transaction);
    await exec("UPDATE journal_entries SET status = 'reversed', version = version + 1 WHERE id = :id", { id }, transaction);
    return entry;
  });
  await audit({ userId: actor.userId, action: 'reverse', entityType: 'journal_entry', entityId: id, after: { reason, reversalId: reversal.id }, context: actor.context });
  return getJournal(reversal.id);
}

/** F21: HR payroll → draft journal (Dr Salaries / Cr Salaries payable + Cr Deductions payable). */
export async function createPayrollJournal(runId, actor) {
  const run = await one('SELECT id, month, status, gross_total, net_total, deductions_total, tax_total FROM payroll_runs WHERE id = :runId', { runId }, undefined, ['grossTotal', 'netTotal', 'deductionsTotal', 'taxTotal']);
  if (!run) throw notFound('Payroll run');
  if (run.status !== 'approved') throw fail(409, 'INVALID_STATE', 'Only an approved payroll run can be sent to Finance.');
  const [year, month] = run.month.split('-').map(Number);
  const date = isoDay(new Date(Date.UTC(year, month, 0)));
  return sequelize.transaction((transaction) => autoJournal({ sourceType: 'payroll_run', sourceId: runId, date, status: 'draft', narration: `Payroll ${run.month} (from HR)`,
    lines: [{ code: '5110', debit: run.grossTotal, memo: 'Gross salaries' }, { code: '2110', credit: run.netTotal, memo: 'Net pay' }, { code: '2170', credit: round2(run.taxTotal + run.deductionsTotal), memo: 'Tax and deductions' }],
    userId: actor.userId }, transaction));
}

/** F21: completed separation → draft final-settlement journal. */
export async function createSettlementJournal({ separationId, employeeName, settlement }, actor, transaction) {
  if (!settlement || Number(settlement.total) <= 0) return null;
  const expense = round2(Number(settlement.salaryAmount) + Number(settlement.leaveEncashment));
  return autoJournal({ sourceType: 'separation', sourceId: separationId, date: isoDay(), status: 'draft', narration: `Final settlement — ${employeeName} (from HR)`,
    lines: [{ code: '5110', debit: expense, memo: 'Unpaid salary and leave encashment' }, { code: '1140', credit: Number(settlement.loanRecovery), memo: 'Loan recovered' }, { code: '2140', credit: Number(settlement.total), memo: 'Payable to employee' }],
    userId: actor.userId }, transaction);
}

// ── Budgets, vendors, bills ─────────────────────────────────────────────────
export const listBudgets = () => rows(`SELECT b.id, b.name, b.amount, b.spent, b.status, b.version, b.created_by, y.code AS fiscal_year_code, d.name AS department_name, u.full_name AS created_by_name
  FROM budgets b JOIN fiscal_years y ON y.id = b.fiscal_year_id LEFT JOIN departments d ON d.id = b.department_id LEFT JOIN users u ON u.id = b.created_by ORDER BY y.starts_on DESC, b.name`);
export async function createBudget(data, actor) {
  if (!await one('SELECT id FROM fiscal_years WHERE id = :id', { id: data.fiscalYearId }, undefined, [])) throw notFound('Fiscal year');
  const id = await insertRow('budgets', { fiscalYearId: data.fiscalYearId, departmentId: data.departmentId ?? null, name: data.name, amount: data.amount, spent: 0, status: 'draft', version: 1, createdBy: actor.userId });
  await audit({ userId: actor.userId, action: 'create', entityType: 'budget', entityId: id, after: data, context: actor.context });
  return { id, status: 'draft' };
}
export async function approveBudget(id, version, actor) {
  const row = await one('SELECT status, version, created_by FROM budgets WHERE id = :id', { id }, undefined, []);
  if (!row) throw notFound('Budget');
  if (row.status !== 'draft' || Number(row.version) !== version) throw fail(409, 'VERSION_CONFLICT', 'Only the current draft budget can be approved.');
  assertSod(row.createdBy, actor, 'You prepared this budget, so someone else must approve it.');
  await exec("UPDATE budgets SET status = 'approved', version = version + 1 WHERE id = :id", { id });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'budget', entityId: id, context: actor.context });
  return { id, status: 'approved' };
}
export const listVendors = () => rows(`SELECT v.id, v.code, v.name, v.tax_id, v.email, v.phone, v.address, v.status, (SELECT COUNT(*) FROM bills b WHERE b.vendor_id = v.id) AS bills,
  (SELECT COALESCE(SUM(total - paid), 0) FROM bills b WHERE b.vendor_id = v.id AND b.status = 'approved') AS payable FROM vendors v ORDER BY v.name`, {}, undefined, ['payable']);
export async function createVendor(data, actor) {
  if (await one('SELECT id FROM vendors WHERE code = :code', { code: data.code }, undefined, [])) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This vendor code is already used' }]);
  const id = await insertRow('vendors', { code: data.code, name: data.name, taxId: data.taxId ?? null, email: data.email ?? null, phone: data.phone ?? null, address: data.address ?? null, status: 'active', createdBy: actor.userId });
  await audit({ userId: actor.userId, action: 'create', entityType: 'vendor', entityId: id, after: data, context: actor.context });
  return { id };
}
export const listBills = () => rows(`SELECT b.id, b.bill_no, b.bill_date, b.due_date, b.description, b.subtotal, b.tax, b.total, b.paid, b.status, b.created_by, v.code AS vendor_code, v.name AS vendor_name,
  cu.full_name AS created_by_name, au.full_name AS approved_by_name FROM bills b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN users cu ON cu.id = b.created_by LEFT JOIN users au ON au.id = b.approved_by
  ORDER BY b.bill_date DESC, b.id DESC`);
export async function createBill(data, actor) {
  if (!await one("SELECT id FROM vendors WHERE id = :id AND status = 'active'", { id: data.vendorId }, undefined, [])) throw notFound('Vendor');
  if (await one('SELECT id FROM bills WHERE vendor_id = :vendorId AND bill_no = :billNo', data, undefined, [])) throw fail(409, 'DUPLICATE_CODE', 'This vendor bill number is already recorded.', [{ path: 'billNo', message: 'Duplicate bill number' }]);
  const subtotal = round2(data.lines.reduce((sum, line) => sum + line.amount, 0));
  const id = await sequelize.transaction(async (transaction) => {
    const billId = await insertRow('bills', { vendorId: data.vendorId, billNo: data.billNo, billDate: data.billDate, dueDate: data.dueDate ?? null, description: data.description, subtotal, tax: data.tax, total: round2(subtotal + data.tax), paid: 0, status: 'draft', createdBy: actor.userId }, transaction);
    for (const line of data.lines) await insertRow('bill_lines', { billId, description: line.description, amount: line.amount, expenseAccountId: line.expenseAccountId ?? null }, transaction);
    return billId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'bill', entityId: id, after: data, context: actor.context });
  return { id, status: 'draft' };
}
/** Approval books the payable: Dr expense accounts / Cr 2150. */
export async function approveBill(id, actor) {
  await sequelize.transaction(async (transaction) => {
    const bill = await one('SELECT id, bill_no, bill_date, status, total, tax, created_by FROM bills WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!bill) throw notFound('Bill');
    if (bill.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft bill can be approved.');
    assertSod(bill.createdBy, actor, 'You entered this bill, so someone else must approve it.');
    const lines = await rows('SELECT amount, expense_account_id FROM bill_lines WHERE bill_id = :id', { id }, transaction);
    await exec("UPDATE bills SET status = 'approved', approved_by = :userId WHERE id = :id", { id, userId: actor.userId }, transaction);
    await autoJournal({ sourceType: 'bill', sourceId: id, date: bill.billDate, narration: `Vendor bill ${bill.billNo} approved`,
      lines: [...lines.map((line) => (line.expenseAccountId ? { accountId: line.expenseAccountId, debit: line.amount } : { code: '5140', debit: line.amount })), { code: '5140', debit: bill.tax, memo: 'Tax' }, { code: '2150', credit: bill.total }], userId: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'bill', entityId: id, context: actor.context });
  return { id, status: 'approved' };
}

// ── Reports and overview ────────────────────────────────────────────────────
const POSTED = "j.status IN ('posted','reversed')";
export async function financeReport(name, filters = {}) {
  const range = { fromDate: filters.fromDate ?? null, toDate: filters.toDate ?? null };
  if (name === 'trial-balance') return rows(`SELECT a.code, a.name, a.account_type, SUM(l.debit) AS debit, SUM(l.credit) AS credit FROM chart_of_accounts a JOIN journal_lines l ON l.account_id = a.id
    JOIN journal_entries j ON j.id = l.journal_entry_id AND ${POSTED} WHERE (:fromDate IS NULL OR j.entry_date >= :fromDate) AND (:toDate IS NULL OR j.entry_date <= :toDate) GROUP BY a.id ORDER BY a.code`, range);
  if (name === 'income-statement') return rows(`SELECT a.code, a.name, a.account_type, SUM(IF(a.account_type = 'revenue', l.credit - l.debit, l.debit - l.credit)) AS amount FROM chart_of_accounts a
    JOIN journal_lines l ON l.account_id = a.id JOIN journal_entries j ON j.id = l.journal_entry_id AND ${POSTED} WHERE a.account_type IN ('revenue','expense')
    AND (:fromDate IS NULL OR j.entry_date >= :fromDate) AND (:toDate IS NULL OR j.entry_date <= :toDate) GROUP BY a.id ORDER BY a.account_type DESC, a.code`, range);
  if (name === 'balance-sheet') return rows(`SELECT a.code, a.name, a.account_type, SUM(IF(a.account_type = 'asset', l.debit - l.credit, l.credit - l.debit)) AS amount FROM chart_of_accounts a
    JOIN journal_lines l ON l.account_id = a.id JOIN journal_entries j ON j.id = l.journal_entry_id AND ${POSTED} WHERE a.account_type IN ('asset','liability','equity')
    AND (:toDate IS NULL OR j.entry_date <= :toDate) GROUP BY a.id ORDER BY FIELD(a.account_type, 'asset', 'liability', 'equity'), a.code`, range);
  if (name === 'aging') return rows(`SELECT CASE WHEN due_date >= CURRENT_DATE THEN 'Not due' WHEN DATEDIFF(CURRENT_DATE, due_date) <= 30 THEN '0-30' WHEN DATEDIFF(CURRENT_DATE, due_date) <= 60 THEN '31-60'
    WHEN DATEDIFF(CURRENT_DATE, due_date) <= 90 THEN '61-90' ELSE '90+' END AS bucket, COUNT(*) AS invoices, SUM(balance) AS amount FROM invoices
    WHERE balance > 0 AND status IN ('issued','partially_paid') GROUP BY bucket ORDER BY FIELD(bucket, 'Not due', '0-30', '31-60', '61-90', '90+')`);
  if (name === 'collections') return rows(`SELECT paid_on, method, COUNT(*) AS payments, SUM(amount) AS amount, SUM(late_fee) AS late_fee FROM payments WHERE status = 'verified'
    AND (:fromDate IS NULL OR paid_on >= :fromDate) AND (:toDate IS NULL OR paid_on <= :toDate) GROUP BY paid_on, method ORDER BY paid_on DESC, method`, range, undefined, ['amount', 'lateFee']);
  if (name === 'scholarships') return rows(`SELECT s.code, s.name, s.scheme_type, COUNT(DISTINCT w.id) AS awards,
    COALESCE((SELECT -SUM(l.amount) FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN scholarship_awards w2 ON w2.id = l.source_id
      WHERE l.source_type = 'scholarship_award' AND w2.scheme_id = s.id AND i.status <> 'cancelled'), 0) AS amount
    FROM scholarship_schemes s LEFT JOIN scholarship_awards w ON w.scheme_id = s.id AND w.status = 'active' GROUP BY s.id ORDER BY amount DESC, s.name`);
  if (name === 'programmes') return rows(`SELECT p.code, p.name, COUNT(i.id) AS invoices, SUM(i.total) AS billed, SUM(i.paid) AS collected, SUM(i.balance) AS outstanding
    FROM invoices i JOIN students s ON i.payer_type = 'student' AND s.id = i.payer_id JOIN programs p ON p.id = s.program_id WHERE i.status <> 'cancelled'
    AND (:termId IS NULL OR i.term_id = :termId) GROUP BY p.id ORDER BY billed DESC`, { termId: filters.termId ?? null }, undefined, ['billed', 'collected', 'outstanding']);
  throw notFound('Finance report');
}

export async function financeOverview(termId) {
  const term = termId ? await one('SELECT id, code, name FROM terms WHERE id = :termId', { termId }, undefined, [])
    : await one(`SELECT t.id, t.code, t.name FROM terms t WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.term_id = t.id) ORDER BY t.starts_on DESC LIMIT 1`, {}, undefined, [])
      ?? await one("SELECT id, code, name FROM terms ORDER BY starts_on DESC LIMIT 1", {}, undefined, []);
  const scope = { termId: term?.id ?? 0 };
  const [totals, pending, refunds, drafts, expiring, weekly, aging, programmes, awards] = await Promise.all([
    one(`SELECT COALESCE(SUM(total), 0) AS billed, COALESCE(SUM(paid), 0) AS collected, COALESCE(SUM(balance), 0) AS outstanding,
      COALESCE(SUM(CASE WHEN due_date < CURRENT_DATE THEN balance END), 0) AS overdue, COUNT(*) AS invoices FROM invoices WHERE status <> 'cancelled' AND term_id = :termId`, scope, undefined, ['billed', 'collected', 'outstanding', 'overdue']),
    rows(`SELECT p.id, p.receipt_no, p.amount, p.method, p.paid_on, COALESCE(s.full_name, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName'))) AS payer_name, u.full_name AS recorded_by_name
      FROM payments p LEFT JOIN students s ON p.payer_type = 'student' AND s.id = p.payer_id LEFT JOIN admission_applications a ON p.payer_type = 'applicant' AND a.id = p.payer_id
      LEFT JOIN users u ON u.id = p.created_by WHERE p.status = 'pending_verification' ORDER BY p.paid_on LIMIT 8`),
    rows(`SELECT r.id, r.refund_no, r.amount, r.status FROM refunds r WHERE r.status IN ('requested','approved') ORDER BY r.created_at LIMIT 8`),
    rows(`SELECT j.id, j.entry_no, j.narration, j.source_type, j.entry_date FROM journal_entries j WHERE j.status = 'draft' ORDER BY j.entry_date LIMIT 8`),
    one(`SELECT COUNT(*) AS n FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE c.status IN ('unpaid','partially_paid') AND i.status IN ('issued','partially_paid')
      AND c.due_date BETWEEN CURRENT_DATE AND DATE_ADD(CURRENT_DATE, INTERVAL 7 DAY)`, {}, undefined, ['n']),
    rows(`SELECT YEARWEEK(paid_on, 3) AS week, MIN(paid_on) AS week_start, SUM(amount) AS amount, COUNT(*) AS payments FROM payments WHERE status = 'verified' AND paid_on >= DATE_SUB(CURRENT_DATE, INTERVAL 12 WEEK)
      GROUP BY YEARWEEK(paid_on, 3) ORDER BY week`),
    financeReport('aging'),
    financeReport('programmes', { termId: term?.id ?? null }),
    one(`SELECT COUNT(*) AS awards, COALESCE((SELECT -SUM(l.amount) FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.source_type = 'scholarship_award' AND i.status <> 'cancelled' AND i.term_id = :termId), 0) AS amount
      FROM scholarship_awards WHERE status = 'active'`, scope, undefined, ['amount']),
  ]);
  const pendingCount = await one("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE status = 'pending_verification'", {}, undefined, ['n', 'amount']);
  return { term, ...totals, collectionRate: totals.billed ? round2(totals.collected / totals.billed * 100) : 0, pendingVerification: pendingCount, expiringVouchers: expiring.n,
    scholarships: awards, attention: { payments: pending, refunds, drafts }, weekly, aging, programmes };
}
