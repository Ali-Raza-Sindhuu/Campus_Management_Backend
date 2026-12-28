import * as aid from '../../modules/finance/aid.service.js';
import * as billing from '../../modules/finance/billing.service.js';
import * as ledger from '../../modules/finance/ledger.service.js';
import * as payables from '../../modules/finance/payables.service.js';
import * as payments from '../../modules/finance/payments.service.js';
import { saveStudentProfile } from '../../modules/finance/setup.service.js';
import { insertRow } from '../../shared/db/query.js';
import { day, demoTools } from './demo.js';

/**
 * Finance in daily use (docs/13 §10.0): scholarships, spring billing, payments in every state, refunds, fines, a bank statement,
 * vendor bills, budgets and journals. One person enters, another approves and a third pays, as the rules ask.
 */
export const productionSafe = false;

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'finance');
  const { rows, one, actor, part } = tools;
  const officer = await actor('finance.officer'); const manager = await actor('finance.manager'); const accountant = await actor('accountant'); const admin = await actor('Admin');
  const student = async (no) => Number((await one('SELECT id FROM students WHERE registration_no = :no', { no: `NBU-${no}` })).id);
  const term = await one("SELECT id FROM terms WHERE CURRENT_DATE BETWEEN starts_on AND ends_on ORDER BY starts_on DESC LIMIT 1") ?? await one('SELECT id FROM terms ORDER BY starts_on DESC LIMIT 1');
  const next = await one("SELECT id FROM terms WHERE starts_on > CURRENT_DATE AND status = 'planned' ORDER BY starts_on LIMIT 1");
  const accounts = new Map((await rows('SELECT id, code FROM chart_of_accounts')).map((row) => [row.code, Number(row.id)]));
  const [bank, secondBank] = (await rows("SELECT id FROM bank_accounts WHERE status = 'active' ORDER BY sort_order, id LIMIT 2")).map((row) => Number(row.id));
  const newStudents = (await rows("SELECT s.id FROM students s JOIN batches b ON b.id = s.batch_id WHERE b.intake_term_id = :id ORDER BY s.registration_no", { id: next?.id ?? 0 })).map((row) => Number(row.id));
  const openVoucher = (studentId) => one("SELECT c.id, c.challan_no, c.amount - c.paid AS open FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE i.payer_type = 'student' AND i.payer_id = :studentId AND c.status IN ('unpaid', 'partially_paid') ORDER BY c.id LIMIT 1", { studentId });
  const receive = async (studentId, { amount, method, reference, paidOn = day(-2), waiveLateFee = true }) => {
    const voucher = await openVoucher(studentId);
    return payments.recordPayment({ allocations: [{ challanId: Number(voucher.id), amount: amount ?? Number(voucher.open) }], method, bankReference: reference, bankAccountId: method === 'cash' ? undefined : bank, paidOn, waiveLateFee }, `demo-${reference}`, { ...officer, canWaive: true });
  };

  await part('tax details of guardians', 'student_finance_profiles', async () => {
    const list = [['FA24-000101', true, '3520212-7'], ['FA24-000103', true, '4412087-1'], ['FA25-000101', false, undefined], ['FA25-000152', true, '2901334-5']];
    for (const [no, guardianAtl, guardianNtn] of list) await saveStudentProfile(await student(no), { guardianAtl, guardianNtn }, officer);
    return list.length;
  });

  await part('scholarships', 'scholarship_applications', async () => {
    const schemes = new Map((await rows('SELECT id, code FROM scholarship_schemes')).map((row) => [row.code, Number(row.id)]));
    const until = Number(next?.id ?? term.id);
    const list = [
      ['FA24-000105', 'NEED', 'My father drives a rickshaw and we are five brothers and sisters at school.', 'approve'],
      ['FA25-000107', 'NEED', 'My mother is a widow and works from home as a tailor.', null],
      ['FA25-000106', 'SPORTS', 'I play for the Lahore under-21 hockey team.', null],
      ['FA24-000108', 'MERIT50', 'I would like support with my tuition fee.', 'reject'],
    ];
    for (const [no, code, statement, decision] of list) {
      const id = await insertRow('scholarship_applications', { schemeId: schemes.get(code), studentId: await student(no), statement, status: 'submitted' });
      if (decision) await aid.reviewApplication(id, { decision, version: 1, termFromId: Number(term.id), termToId: until }, manager);
    }
    const parent = await one("SELECT id FROM employees WHERE status = 'active' AND is_faculty = 1 ORDER BY id LIMIT 1 OFFSET 7");
    await aid.createAward({ schemeId: schemes.get('MERIT'), studentId: await student('FA24-000101'), termFromId: Number(term.id), termToId: until }, manager);
    await aid.createAward({ schemeId: schemes.get('EMP_WARD'), studentId: await student('FA25-000151'), termFromId: Number(term.id), termToId: until, employeeId: Number(parent.id) }, manager);
    if (newStudents.length > 1) await aid.createAward({ schemeId: schemes.get('MERIT50'), studentId: newStudents[1], termFromId: until, termToId: until }, manager);
    const ended = await aid.createAward({ schemeId: schemes.get('HAFIZ'), studentId: await student('FA24-000104'), termFromId: Number(term.id), termToId: Number(term.id) }, manager);
    await aid.endAward(ended.id, 'CGPA fell below the renewal limit', manager);
    return list.length + 4;
  });

  await part('vouchers for the next term', 'payments', async () => {
    if (!next || !newStudents.length) return 0;
    const { created } = await billing.generateTermBilling({ termId: Number(next.id), studentIds: newStudents, issueDate: day(-6), dueDate: day(20) }, officer);
    const paid = [];
    for (const [index, id] of newStudents.slice(0, 3).entries()) paid.push(await receive(id, { method: ['bank_challan', 'online_gateway', 'bank_transfer'][index], reference: `NXT-${7710 + index}`, paidOn: day(-4 + index) }));
    for (const payment of paid) await payments.verifyPayment(payment.id, 'verified', manager);
    return created;
  }, "idempotency_key LIKE 'demo-NXT-%'");

  await part('payments to check', 'payments', async () => {
    const [first, second, third] = [await student('FA24-000106'), await student('FA25-000104'), await student('FA25-000152')];
    await receive(first, { amount: 60_000, method: 'bank_transfer', reference: 'IBFT-448120' });
    const bounced = await receive(third, { amount: 100_000, method: 'cheque', reference: 'CHQ-00318', paidOn: day(-12) });
    await payments.verifyPayment(bounced.id, 'rejected', manager, 'The bank returned the cheque: not enough balance');
    const invoice = await one("SELECT id, version, balance FROM invoices WHERE payer_type = 'student' AND payer_id = :id AND balance > 0 ORDER BY id LIMIT 1", { id: second });
    const parts = [Math.floor(Number(invoice.balance) / 3), Math.floor(Number(invoice.balance) / 3)]; parts.push(Number(invoice.balance) - parts[0] * 2);
    await billing.splitInstallments(Number(invoice.id), { version: Number(invoice.version), installments: parts.map((amount, index) => ({ amount, dueDate: day(10 + index * 30) })) }, officer);
    await receive(second, { method: 'cash', reference: 'CTR-90871', paidOn: day(-1) });
    return 3;
  }, "idempotency_key LIKE 'demo-IBFT-%'");

  await part('refunds', 'refunds', async () => {
    const paid = await rows("SELECT i.id FROM invoices i WHERE i.payer_type = 'student' AND i.term_id = :term AND i.source_type = 'term_billing' AND i.status = 'paid' ORDER BY i.id LIMIT 3", { term: next?.id ?? 0 });
    const list = [[25_000, 'Got a brother discount after paying the full fee.'], [40_000, 'A donor paid part of the fee straight to the university.'], [18_000, 'Paid the lab fee twice by mistake.']];
    const version = async (id) => Number((await one('SELECT version FROM refunds WHERE id = :id', { id })).version);
    for (const [index, invoice] of paid.entries()) {
      const refund = await aid.requestRefund({ invoiceId: Number(invoice.id), amount: list[index][0], reason: list[index][1] }, officer);
      if (index > 0) await aid.transitionRefund(refund.id, 'approve', { version: await version(refund.id) }, manager);
      if (index > 1) await aid.transitionRefund(refund.id, 'pay', { version: await version(refund.id), paidOn: day(-1), reference: 'IBFT-551902' }, accountant);
    }
    return paid.length;
  });

  await part('fines', 'fines', async () => {
    const glass = await one("SELECT id FROM fines WHERE status = 'pending' AND source_type = 'disciplinary_case' ORDER BY id LIMIT 1");
    if (glass) await aid.invoiceFine(Number(glass.id), { termId: Number(term.id), dueDate: day(14) }, officer);
    const late = await aid.createFine({ studentId: await student('FA24-000103'), type: 'library', amount: 240, reason: 'Two books returned 6 days late.' }, officer);
    await aid.waiveFine(late.id, 'The library was closed for the holidays', manager);
    await aid.createFine({ studentId: await student('FA25-000154'), type: 'other', amount: 1500, reason: 'Lost the lab access card.' }, officer);
    return 3;
  }, "fine_type = 'library'");

  await part('vendors and bills', 'vendors', async () => {
    const vendors = {};
    for (const [code, name, taxId, phone, address] of [
      ['PAPERLINE', 'Paperline Stationers', '3811204-6', '042-37231180', 'Urdu Bazaar, Lahore'], ['COOLAIR', 'Cool Air Engineering', '4420917-3', '042-35881207', 'Ferozepur Road, Lahore'],
      ['NETSPAN', 'Netspan Internet', '2290184-0', '042-111638772', 'Gulberg III, Lahore'], ['GREENSCAPE', 'Greenscape Gardens', '5107733-9', '0321-4408812', 'Raiwind Road, Lahore'],
    ]) vendors[code] = (await payables.createVendor({ code, name, taxId, phone, address, email: `accounts@${code.toLowerCase()}.example` }, accountant)).id;
    const list = [
      ['PAPERLINE', 'PL-2291', -48, 'Answer books for the midterm exams', [['Answer books, 6,000 copies', 186_000], ['Graph paper', 9_500]], 9_775, ['pay', 1]],
      ['COOLAIR', 'CA-0871', -34, 'Air conditioner service, engineering block', [['Service of 22 units', 154_000], ['Gas refill, 5 units', 41_000]], 0, ['pay', 0.5]],
      ['NETSPAN', 'NS-11-26', -20, 'Internet for November', [['1 Gbps link', 210_000]], 33_600, ['approve']],
      ['PAPERLINE', 'PL-2344', -6, 'Answer books for the final exams', [['Answer books, 9,000 copies', 279_000]], 13_950, []],
      ['GREENSCAPE', 'GS-114', -9, 'Lawn care for December', [['Monthly lawn care', 65_000]], 0, ['cancel']],
    ];
    for (const [vendor, billNo, ago, description, lines, tax, [step, share]] of list) {
      const { id } = await payables.createBill({ vendorId: vendors[vendor], billNo, billDate: day(ago), dueDate: day(ago + 30), description, tax, lines: lines.map(([text, amount]) => ({ description: text, amount, expenseAccountId: accounts.get('5140') })) }, accountant);
      if (step === 'cancel') { await payables.cancelBill(id, accountant); continue; }
      if (!step) continue;
      await payables.approveBill(id, manager);
      const total = lines.reduce((sum, line) => sum + line[1], tax);
      if (share) await payables.payBill(id, { amount: Math.round(total * share), paidOn: day(Math.min(ago + 12, -1)), bankAccountId: secondBank ?? bank, method: 'cheque', reference: `CHQ-${1040 + id}` }, accountant);
    }
    return list.length;
  });

  await part('budgets', 'budgets', async () => {
    const year = await one("SELECT id FROM fiscal_years WHERE CURRENT_DATE BETWEEN starts_on AND ends_on LIMIT 1");
    const list = [['5110', 'Salaries and wages', 96_000_000, true], ['5120', 'Scholarships', 14_000_000, true], ['5140', 'Running costs of the campus', 9_500_000, true], ['5130', 'Refunds', 1_500_000, false]];
    for (const [code, name, amount, approve] of list) {
      const { id } = await payables.createBudget({ fiscalYearId: Number(year.id), expenseAccountId: accounts.get(code), name, amount }, manager);
      if (approve) await payables.approveBudget(id, 1, admin);
    }
    return list.length;
  });

  await part('journals', 'journal_entries', async () => {
    const line = (code, debit, credit, memo) => ({ accountId: accounts.get(code), debit, credit, memo });
    const cash = await ledger.createJournal({ entryDate: day(-15), narration: 'Cash from the counter deposited in the bank', lines: [line('1120', 54_000, 0), line('1110', 0, 54_000)] }, accountant);
    await ledger.postJournal(cash.id, manager);
    const wrong = await ledger.createJournal({ entryDate: day(-11), narration: 'Generator diesel for the exam week', lines: [line('5140', 88_000, 0), line('1120', 0, 88_000)] }, accountant);
    await ledger.postJournal(wrong.id, manager);
    await ledger.reverseJournal(wrong.id, 'Booked twice, the vendor bill already covers it', accountant);
    await ledger.createJournal({ entryDate: day(-1), narration: 'Water filters for the hostels', lines: [line('5140', 32_500, 0, 'Boys and girls hostel'), line('1120', 0, 32_500)] }, accountant);
    const payroll = await one("SELECT id FROM journal_entries WHERE source_type = 'payroll_run' AND status = 'draft' ORDER BY entry_date LIMIT 1");
    if (payroll) await ledger.postJournal(Number(payroll.id), manager);
    return 4;
  }, 'source_type IS NULL');

  await part('bank statement', 'bank_statement_imports', async () => {
    const known = await one("SELECT bank_reference, amount, paid_on FROM payments WHERE status = 'verified' AND bank_reference IS NOT NULL AND method = 'bank_challan' ORDER BY id DESC LIMIT 1");
    const waiting = await one("SELECT bank_reference, amount, paid_on FROM payments WHERE status = 'pending_verification' AND bank_reference IS NOT NULL ORDER BY id LIMIT 1");
    const voucher = await openVoucher(await student('FA25-000152'));
    const lines = [
      { date: String(known.paid_on), reference: known.bank_reference, description: 'Fee collection', amount: Number(known.amount) },
      { date: String(waiting.paid_on), reference: waiting.bank_reference, description: 'Funds transfer', amount: Number(waiting.amount) },
      { date: day(-3), reference: voucher.challan_no, description: 'Fee collection, part payment', amount: 75_000 },
      { date: day(-3), reference: 'IBFT-902113', description: 'Funds transfer, sender not known', amount: 12_500 },
      { date: String(known.paid_on), reference: known.bank_reference, description: 'Fee collection', amount: Number(known.amount) },
    ];
    await payments.importStatement({ bankAccountId: bank, fileName: `HBL-statement-${day(-1)}.csv`, lines }, manager);
    return lines.length;
  });
}
