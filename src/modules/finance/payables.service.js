import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { checkOrderBill, openCostCenter } from './purchasing.service.js';
import { assertSod, autoJournal, exec, fail, notFound, one, round2, rows } from './shared.js';

/** Budgets, vendors and vendor bills — docs/13 §10.0 F25, F26 (A-610, A-611, A-613). */

const wrongField = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
async function expenseAccount(id, path, transaction) {
  const account = await one("SELECT id FROM chart_of_accounts WHERE id = :id AND account_type = 'expense' AND is_postable = 1 AND status = 'active'", { id }, transaction, []);
  if (!account) throw wrongField(path, 'Choose an active expense account');
}

// ── Budgets (F26): spent is the posted movement of the account inside the year ─
export const listBudgets = () => rows(`SELECT b.id, b.name, b.amount, b.status, b.version, b.created_by, y.code AS fiscal_year_code, a.code AS account_code, a.name AS account_name, u.full_name AS created_by_name,
    IF(b.expense_account_id IS NULL, NULL, (SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l JOIN journal_entries j ON j.id = l.journal_entry_id
      WHERE l.account_id = b.expense_account_id AND j.status IN ('posted', 'reversed') AND j.entry_date BETWEEN y.starts_on AND y.ends_on)) AS spent
  FROM budgets b JOIN fiscal_years y ON y.id = b.fiscal_year_id LEFT JOIN chart_of_accounts a ON a.id = b.expense_account_id LEFT JOIN users u ON u.id = b.created_by
  ORDER BY y.starts_on DESC, a.code, b.name`, {}, undefined, ['amount', 'version', 'createdBy']).then((list) => list.map((row) => ({ ...row, spent: row.spent === null ? null : Number(row.spent) })));

export async function createBudget(data, actor) {
  if (!await one('SELECT id FROM fiscal_years WHERE id = :id', { id: data.fiscalYearId }, undefined, [])) throw notFound('Fiscal year');
  await expenseAccount(data.expenseAccountId, 'expenseAccountId');
  if (await one('SELECT id FROM budgets WHERE fiscal_year_id = :fiscalYearId AND expense_account_id = :expenseAccountId', data, undefined, [])) throw fail(409, 'DUPLICATE_BUDGET', 'This account already has a budget for the year.', [{ path: 'expenseAccountId', message: 'Already has a budget for this year' }]);
  const id = await insertRow('budgets', { fiscalYearId: data.fiscalYearId, expenseAccountId: data.expenseAccountId, name: data.name, amount: data.amount, status: 'draft', version: 1, createdBy: actor.userId });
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

// ── Vendors ─────────────────────────────────────────────────────────────────
export const listVendors = () => rows(`SELECT v.id, v.code, v.name, v.tax_id, v.email, v.phone, v.address, v.status, (SELECT COUNT(*) FROM bills b WHERE b.vendor_id = v.id AND b.status <> 'cancelled') AS bills,
  (SELECT COALESCE(SUM(total - paid), 0) FROM bills b WHERE b.vendor_id = v.id AND b.status IN ('approved', 'partially_paid')) AS payable FROM vendors v ORDER BY v.name`, {}, undefined, ['payable']);
export async function createVendor(data, actor) {
  if (await one('SELECT id FROM vendors WHERE code = :code', { code: data.code }, undefined, [])) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This vendor code is already used' }]);
  const id = await insertRow('vendors', { code: data.code, name: data.name, taxId: data.taxId ?? null, email: data.email ?? null, phone: data.phone ?? null, address: data.address ?? null, status: 'active', createdBy: actor.userId });
  await audit({ userId: actor.userId, action: 'create', entityType: 'vendor', entityId: id, after: data, context: actor.context });
  return { id };
}

// ── Vendor bills (F25): entered → approved by another person → paid by someone other than the approver ─
const BILL = `SELECT b.id, b.bill_no, b.bill_date, b.due_date, b.description, b.subtotal, b.tax, b.total, b.paid, b.total - b.paid AS balance, b.status, b.created_by, b.approved_by, b.purchase_order_id, o.order_no, cc.code AS cost_center_code, cc.name AS cost_center_name, v.code AS vendor_code, v.name AS vendor_name,
  cu.full_name AS created_by_name, au.full_name AS approved_by_name FROM bills b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN purchase_orders o ON o.id = b.purchase_order_id LEFT JOIN cost_centers cc ON cc.id = b.cost_center_id LEFT JOIN users cu ON cu.id = b.created_by LEFT JOIN users au ON au.id = b.approved_by`;
const BILL_NUMBERS = ['subtotal', 'tax', 'total', 'paid', 'balance'];
export const listBills = () => rows(`${BILL} ORDER BY b.bill_date DESC, b.id DESC`, {}, undefined, BILL_NUMBERS);
export async function getBill(id) {
  const bill = await one(`${BILL} WHERE b.id = :id`, { id }, undefined, BILL_NUMBERS);
  if (!bill) throw notFound('Bill');
  const lines = await rows('SELECT l.id, l.description, l.amount, a.code AS account_code, a.name AS account_name FROM bill_lines l LEFT JOIN chart_of_accounts a ON a.id = l.expense_account_id WHERE l.bill_id = :id ORDER BY l.id', { id }, undefined, ['amount']);
  const payments = await rows(`SELECT p.id, p.amount, p.paid_on, p.method, p.reference, u.full_name AS paid_by_name, b.bank_name, j.entry_no FROM bill_payments p JOIN bank_accounts b ON b.id = p.bank_account_id LEFT JOIN users u ON u.id = p.paid_by
    LEFT JOIN journal_entries j ON j.source_type = 'bill_payment' AND j.source_id = p.id WHERE p.bill_id = :id ORDER BY p.paid_on, p.id`, { id }, undefined, ['amount']);
  const banks = ['approved', 'partially_paid'].includes(bill.status) ? await rows("SELECT id, bank_name, account_no FROM bank_accounts WHERE status = 'active' ORDER BY bank_name") : [];
  return { ...bill, lines, payments, banks };
}

export async function createBill(data, actor) {
  if (!await one("SELECT id FROM vendors WHERE id = :id AND status = 'active'", { id: data.vendorId }, undefined, [])) throw notFound('Vendor');
  if (data.dueDate && data.dueDate < data.billDate) throw wrongField('dueDate', 'The due date cannot be before the bill date');
  for (const [index, line] of data.lines.entries()) if (line.expenseAccountId) await expenseAccount(line.expenseAccountId, `lines.${index}.expenseAccountId`);
  const subtotal = round2(data.lines.reduce((sum, line) => sum + line.amount, 0));
  const id = await sequelize.transaction(async (transaction) => {
    await openCostCenter(data.costCenterId, 'costCenterId', transaction);
    const orderCenter = data.purchaseOrderId ? await checkOrderBill({ ...data, total: round2(subtotal + data.tax) }, transaction) : null;
    const same = await one('SELECT id, status FROM bills WHERE vendor_id = :vendorId AND bill_no = :billNo FOR UPDATE', { vendorId: data.vendorId, billNo: data.billNo }, transaction, []);
    if (same && same.status !== 'cancelled') throw fail(409, 'DUPLICATE_CODE', 'This vendor bill number is already recorded.', [{ path: 'billNo', message: 'Duplicate bill number' }]);
    if (same) await exec("UPDATE bills SET bill_no = CONCAT(LEFT(bill_no, 40), ' (cancelled ', id, ')') WHERE id = :id", { id: same.id }, transaction);
    const billId = await insertRow('bills', { vendorId: data.vendorId, purchaseOrderId: data.purchaseOrderId ?? null, costCenterId: data.costCenterId ?? orderCenter, billNo: data.billNo, billDate: data.billDate, dueDate: data.dueDate ?? null, description: data.description, subtotal, tax: data.tax, total: round2(subtotal + data.tax), paid: 0, status: 'draft', createdBy: actor.userId }, transaction);
    for (const line of data.lines) await insertRow('bill_lines', { billId, description: line.description, amount: line.amount, expenseAccountId: line.expenseAccountId ?? null }, transaction);
    return billId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'bill', entityId: id, after: data, context: actor.context });
  return { id, status: 'draft' };
}

const lockedBill = async (id, transaction) => {
  const bill = await one('SELECT id, bill_no, bill_date, status, total, tax, paid, created_by, approved_by, cost_center_id FROM bills WHERE id = :id FOR UPDATE', { id }, transaction, ['total', 'tax', 'paid']);
  if (!bill) throw notFound('Bill');
  return bill;
};
/** Approval books the payable: Dr expense accounts / Cr 2150. */
export async function approveBill(id, actor) {
  await sequelize.transaction(async (transaction) => {
    const bill = await lockedBill(id, transaction);
    if (bill.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft bill can be approved.');
    assertSod(bill.createdBy, actor, 'You entered this bill, so someone else must approve it.');
    const lines = await rows('SELECT amount, expense_account_id FROM bill_lines WHERE bill_id = :id', { id }, transaction);
    await exec("UPDATE bills SET status = 'approved', approved_by = :userId WHERE id = :id", { id, userId: actor.userId }, transaction);
    await autoJournal({ sourceType: 'bill', sourceId: id, date: bill.billDate, narration: `Vendor bill ${bill.billNo} approved`,
      lines: [...lines.map((line) => ({ ...(line.expenseAccountId ? { accountId: line.expenseAccountId } : { code: '5140' }), debit: line.amount, costCenterId: bill.costCenterId })), { code: '5140', debit: bill.tax, memo: 'Tax', costCenterId: bill.costCenterId }, { code: '2150', credit: bill.total }], userId: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'bill', entityId: id, context: actor.context });
  return { id, status: 'approved' };
}
export async function cancelBill(id, actor) {
  await sequelize.transaction(async (transaction) => {
    if ((await lockedBill(id, transaction)).status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft bill can be cancelled.');
    await exec("UPDATE bills SET status = 'cancelled' WHERE id = :id", { id }, transaction);
  });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'bill', entityId: id, context: actor.context });
  return { id, status: 'cancelled' };
}
/** Pays a bill in full or in part: Dr 2150 / Cr the ledger account of the chosen bank account. */
export async function payBill(id, data, actor) {
  const result = await sequelize.transaction(async (transaction) => {
    const bill = await lockedBill(id, transaction);
    if (!['approved', 'partially_paid'].includes(bill.status)) throw fail(409, 'INVALID_STATE', 'Only an approved bill with an open balance can be paid.');
    assertSod(bill.approvedBy, actor, 'You approved this bill, so someone else must pay it.');
    const balance = round2(bill.total - bill.paid);
    if (data.amount > balance + 0.005) throw wrongField('amount', `At most PKR ${balance.toLocaleString('en-US')} is open on this bill`);
    if (data.paidOn < String(bill.billDate).slice(0, 10)) throw wrongField('paidOn', 'The payment date cannot be before the bill date');
    const bank = await one("SELECT id, gl_account_id FROM bank_accounts WHERE id = :id AND status = 'active'", { id: data.bankAccountId }, transaction, []);
    if (!bank) throw wrongField('bankAccountId', 'Choose an active bank account');
    const paymentId = await insertRow('bill_payments', { billId: id, bankAccountId: bank.id, amount: data.amount, paidOn: data.paidOn, method: data.method, reference: data.reference ?? null, paidBy: actor.userId }, transaction);
    const paid = round2(bill.paid + data.amount); const status = paid >= bill.total - 0.005 ? 'paid' : 'partially_paid';
    await exec('UPDATE bills SET paid = :paid, status = :status WHERE id = :id', { id, paid, status }, transaction);
    await autoJournal({ sourceType: 'bill_payment', sourceId: paymentId, date: data.paidOn, narration: `Vendor bill ${bill.billNo} paid${data.reference ? ` (${data.reference})` : ''}`,
      lines: [{ code: '2150', debit: data.amount }, bank.glAccountId ? { accountId: bank.glAccountId, credit: data.amount } : { code: '1120', credit: data.amount }], userId: actor.userId }, transaction);
    return { id, paymentId, status, paid };
  });
  await audit({ userId: actor.userId, action: 'pay', entityType: 'bill', entityId: id, after: data, context: actor.context });
  return result;
}
