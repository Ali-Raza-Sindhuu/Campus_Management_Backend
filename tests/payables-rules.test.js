import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { insert, query, startApi } from './support/people.js';

/** Vendor bills and budgets — docs/13 §10.0 rules F25, F26. The budget uses its own account, so real budgets are not touched. */
let api; const w = {};
const today = new Date().toISOString().slice(0, 10);
const bill = (extra = {}) => ({ vendorId: w.vendor, billNo: `B-${api.suffix}`, billDate: today, description: 'Printing of answer books', tax: 500, lines: [{ description: 'Answer books', amount: 10_000, expenseAccountId: w.account }], ...extra });
const pay = (extra = {}) => ({ amount: 4000, paidOn: today, bankAccountId: w.bank, method: 'bank_transfer', reference: 'TT-1', ...extra });

before(async () => {
  api = await startApi('pay');
  await api.person('clerk', 'admin', 'ACCOUNTANT'); await api.person('manager', 'admin', 'FINANCE_MANAGER'); await api.person('officer', 'admin', 'FINANCE_OFFICER');
  w.account = await insert("INSERT INTO chart_of_accounts (code, name, account_type, is_postable, status) VALUES (:code, 'Payables test account', 'expense', 1, 'active')", { code: `T${api.suffix}`.slice(0, 20) });
  [w.bank, w.year] = [(await query("SELECT id FROM bank_accounts WHERE status = 'active' LIMIT 1"))[0].id, (await query('SELECT id FROM fiscal_years WHERE CURRENT_DATE BETWEEN starts_on AND ends_on'))[0].id];
});
after(() => api.stop([
  'DELETE l FROM journal_lines l JOIN journal_entries j ON j.id = l.journal_entry_id WHERE j.created_by IN (:users)', 'DELETE FROM journal_entries WHERE created_by IN (:users)', 'DELETE FROM bill_payments WHERE paid_by IN (:users)',
  'DELETE l FROM bill_lines l JOIN bills b ON b.id = l.bill_id WHERE b.created_by IN (:users)', 'DELETE FROM bills WHERE created_by IN (:users)', 'DELETE FROM vendors WHERE created_by IN (:users)', 'DELETE FROM budgets WHERE created_by IN (:users)', 'DELETE FROM chart_of_accounts WHERE id = :account',
], w));

describe('Payables', () => {
  test('F26 one budget per account and year, approved by another person', async () => {
    const budget = { fiscalYearId: w.year, expenseAccountId: w.account, name: `Printing ${api.suffix}`, amount: 21_000 };
    const { id } = await api.good('/admin/finance/budgets', { method: 'POST', body: budget, as: 'manager' }, 201);
    assert.equal((await api.call('/admin/finance/budgets', { method: 'POST', body: budget, as: 'manager' })).code, 'DUPLICATE_BUDGET');
    assert.equal((await api.call(`/admin/finance/budgets/${id}/approve`, { method: 'POST', body: { version: 1 }, as: 'manager' })).code, 'SOD_VIOLATION');
    w.budget = id;
  });
  test('F25 entered, approved by another person, paid in parts by someone else than the approver', async () => {
    w.vendor = (await api.good('/admin/finance/vendors', { method: 'POST', body: { code: `V${api.suffix}`, name: 'Payables test vendor' }, as: 'clerk' }, 201)).id;
    assert.equal((await api.call('/admin/finance/vendors', { as: 'officer' })).status, 403);
    assert.deepEqual((await api.call('/admin/finance/bills', { method: 'POST', body: bill({ dueDate: '2020-01-01' }), as: 'clerk' })).paths, ['dueDate']);
    const { id } = await api.good('/admin/finance/bills', { method: 'POST', body: bill(), as: 'clerk' }, 201); const path = `/admin/finance/bills/${id}`;
    assert.equal((await api.call(`${path}/pay`, { method: 'POST', body: pay(), as: 'clerk' })).code, 'INVALID_STATE');
    assert.equal((await api.call(`${path}/approve`, { method: 'POST', as: 'clerk' })).code, 'SOD_VIOLATION');
    await api.good(`${path}/approve`, { method: 'POST', as: 'manager' });
    assert.equal((await api.call(`${path}/pay`, { method: 'POST', body: pay(), as: 'manager' })).code, 'SOD_VIOLATION');
    assert.deepEqual((await api.call(`${path}/pay`, { method: 'POST', body: pay({ amount: 10_501 }), as: 'clerk' })).paths, ['amount']);
    assert.equal((await api.good(`${path}/pay`, { method: 'POST', body: pay(), as: 'clerk' }, 201)).status, 'partially_paid');
    assert.equal((await api.good('/admin/finance/vendors', { as: 'clerk' })).find((row) => row.id === w.vendor).payable, 6500);
    assert.equal((await api.good(`${path}/pay`, { method: 'POST', body: pay({ amount: 6500 }), as: 'clerk' }, 201)).status, 'paid');
    assert.equal((await api.call(`${path}/pay`, { method: 'POST', body: pay({ amount: 1 }), as: 'clerk' })).code, 'INVALID_STATE');
    const detail = await api.good(path, { as: 'clerk' });
    assert.equal(detail.payments.length, 2); assert.equal(detail.balance, 0); assert.ok(detail.payments.every((row) => row.entryNo));
    const [open] = await query("SELECT SUM(l.credit - l.debit) AS amount FROM journal_lines l JOIN chart_of_accounts a ON a.id = l.account_id AND a.code = '2150' JOIN journal_entries j ON j.id = l.journal_entry_id WHERE j.created_by IN (:users)", { users: [api.people.clerk.id, api.people.manager.id] });
    assert.equal(Number(open.amount), 0);
    assert.equal((await api.good('/admin/finance/budgets', { as: 'clerk' })).find((row) => row.id === w.budget).spent, 10_000);
  });
  test('F25 a cancelled draft frees its number', async () => {
    const number = { billNo: `C-${api.suffix}` }; const { id } = await api.good('/admin/finance/bills', { method: 'POST', body: bill(number), as: 'clerk' }, 201);
    assert.equal((await api.call('/admin/finance/bills', { method: 'POST', body: bill(number), as: 'clerk' })).code, 'DUPLICATE_CODE');
    await api.good(`/admin/finance/bills/${id}/cancel`, { method: 'POST', as: 'clerk' });
    await api.good('/admin/finance/bills', { method: 'POST', body: bill(number), as: 'clerk' }, 201);
    assert.equal((await api.call(`/admin/finance/bills/${id}/approve`, { method: 'POST', as: 'manager' })).code, 'INVALID_STATE');
  });
});
