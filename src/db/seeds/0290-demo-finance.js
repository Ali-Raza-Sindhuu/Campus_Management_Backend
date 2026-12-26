import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { hashPassword, publicId } from '../../modules/identity/crypto.js';
import { createAward } from '../../modules/finance/aid.service.js';
import { createFine } from '../../modules/finance/aid.service.js';
import { backfillAdmissionInvoices, generateTermBilling, splitInstallments } from '../../modules/finance/billing.service.js';
import { importStatement, recordPayment, verifyPayment } from '../../modules/finance/payments.service.js';

/**
 * Finance demo (docs/13 §10.0 data-entry rehearsal): finance staff, collection banks, Admissions challans backfilled into
 * Finance (F19), Spring 2027 term billing with concessions (Hafiz, employee ward), one on-time payment, one late payment
 * (late fee), instalments paid through the bank settlement file, one payment waiting for verification and one defaulter.
 */
export const productionSafe = false;

const rows = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const exec = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements });

async function staffUser(sequelize, { username, fullName, role }) {
  const [existing] = await rows(sequelize, 'SELECT id FROM users WHERE username = :username', { username });
  if (existing) return existing.id;
  const hash = await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026');
  const [userId] = await sequelize.query(`INSERT INTO users (public_id, username, email, password_hash, full_name, phone, status, must_change_password)
    VALUES (:publicId, :username, :email, :hash, :fullName, NULL, 'active', 0)`, { replacements: { publicId: publicId(), username, email: `${username}@northbridge.edu.pk`, hash, fullName }, type: QueryTypes.INSERT });
  await exec(sequelize, "INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :userId, id, 'global', 0 FROM roles WHERE code = :role", { userId, role });
  return userId;
}

export async function run(sequelize) {
  const manager = { userId: await staffUser(sequelize, { username: 'finance.manager', fullName: 'Imran Qureshi', role: 'FINANCE_MANAGER' }), context: {}, canWaive: true };
  const officer = { userId: await staffUser(sequelize, { username: 'finance.officer', fullName: 'Sana Javed', role: 'FINANCE_OFFICER' }), context: {} };

  const [{ banks }] = await rows(sequelize, 'SELECT COUNT(*) AS banks FROM bank_accounts');
  if (!Number(banks)) {
    await exec(sequelize, `INSERT INTO bank_accounts (bank_name, branch_name, branch_code, account_title, account_no, iban, gl_account_id, is_collection, show_on_voucher, sort_order, status)
      SELECT 'Habib Bank Limited', 'Main Boulevard Gulberg, Lahore', '0412', 'Northbridge University Fee Collection', '0412-7900-1234-01', 'PK36HABB0004127900123401', id, 1, 1, 1, 'active' FROM chart_of_accounts WHERE code = '1120'`);
    await exec(sequelize, `INSERT INTO bank_accounts (bank_name, branch_name, branch_code, account_title, account_no, iban, gl_account_id, is_collection, show_on_voucher, sort_order, status)
      SELECT 'Meezan Bank Limited', 'Model Town, Lahore', '0237', 'Northbridge University Fee Collection', '0237-0104-5678-90', 'PK70MEZN0002370104567890', id, 1, 1, 2, 'active' FROM chart_of_accounts WHERE code = '1120'`);
  }

  // F19: challans issued by Admissions before Finance v3.1 get their Finance invoices (paid ones with a settled payment).
  await backfillAdmissionInvoices(manager);

  const [already] = await rows(sequelize, "SELECT id FROM invoices WHERE source_type = 'term_billing' LIMIT 1");
  if (already) return;
  const [term] = await rows(sequelize, "SELECT id FROM terms WHERE code = 'SP27'");
  if (!term) return;
  const students = Object.fromEntries((await rows(sequelize, "SELECT id, full_name FROM students WHERE status = 'active'")).map((row) => [row.full_name, row.id]));
  const batches = (await rows(sequelize, "SELECT DISTINCT batch_id AS id FROM students WHERE status = 'active' AND batch_id IS NOT NULL")).map((row) => row.id);
  if (!batches.length) return;

  // F6: concessions that the term billing turns into negative lines.
  const schemes = Object.fromEntries((await rows(sequelize, 'SELECT id, code FROM scholarship_schemes')).map((row) => [row.code, row.id]));
  const [employee] = await rows(sequelize, "SELECT id FROM employees WHERE status = 'active' AND employment_type = 'permanent' ORDER BY id LIMIT 1");
  if (students['Muhammad Hamza'] && schemes.HAFIZ) await createAward({ schemeId: schemes.HAFIZ, studentId: students['Muhammad Hamza'], termFromId: term.id, termToId: term.id }, manager);
  if (students['Fatima Zahra'] && schemes.EMP_WARD && employee) await createAward({ schemeId: schemes.EMP_WARD, studentId: students['Fatima Zahra'], termFromId: term.id, termToId: term.id, employeeId: employee.id }, manager);

  // F5: Spring 2027 vouchers, issued in November and due 5 December (paid before the semester, as Pakistani universities do).
  const billed = await generateTermBilling({ termId: term.id, batchIds: batches, issueDate: '2026-11-20', dueDate: '2026-12-05' }, officer);
  const invoiceOf = Object.fromEntries(billed.invoices.map((row) => [row.studentId, row]));
  const voucher = async (studentId) => (await rows(sequelize, "SELECT c.id, c.challan_no, c.amount - c.paid AS open FROM challans c JOIN invoices i ON i.id = c.invoice_id WHERE i.id = :id AND c.status IN ('unpaid','partially_paid') ORDER BY c.sequence LIMIT 1", { id: invoiceOf[studentId].invoiceId }))[0];

  const pay = async (studentId, { paidOn, method, reference, key }, verifier = manager) => {
    const open = await voucher(studentId);
    const payment = await recordPayment({ allocations: [{ challanId: open.id, amount: Number(open.open) }], method, bankReference: reference, paidOn }, `seed-finance-${key}`, officer);
    if (verifier) await verifyPayment(payment.id, 'verified', verifier, 'Bank stamp checked against the student copy');
    return payment;
  };
  // On time.
  if (invoiceOf[students['Ayesha Siddiqui']]) await pay(students['Ayesha Siddiqui'], { paidOn: '2026-12-02', method: 'bank_challan', reference: 'HBL-GUL-778120', key: 'ayesha' });
  // Four days late → late fee PKR 400 added at verification (F11).
  if (invoiceOf[students['Muhammad Hamza']]) await pay(students['Muhammad Hamza'], { paidOn: '2026-12-09', method: 'bank_challan', reference: 'MZN-MT-440917', key: 'hamza' });
  // Two instalments (F9); the first is paid through Kuickpay and arrives in the settlement file (F15).
  const hamna = students['Hamna Rauf'];
  if (invoiceOf[hamna]) {
    const [invoice] = await rows(sequelize, 'SELECT id, version, balance FROM invoices WHERE id = :id', { id: invoiceOf[hamna].invoiceId });
    const first = Math.round(Number(invoice.balance) * 0.6);
    await splitInstallments(invoice.id, { version: Number(invoice.version), installments: [{ amount: first, dueDate: '2026-12-05' }, { amount: Number(invoice.balance) - first, dueDate: '2027-02-28' }] }, officer);
    const open = await voucher(hamna);
    await importStatement({ fileName: 'kuickpay-settlement-2026-12-04.csv', channel: 'online_gateway', lines: [{ date: '2026-12-04', reference: open.challan_no, amount: Number(open.open), description: 'KUICKPAY FEE COLLECTION' }] }, manager);
  }
  // Recorded at the counter today, waiting for a second person (F13).
  if (invoiceOf[students['Fatima Zahra']]) await pay(students['Fatima Zahra'], { paidOn: '2026-12-03', method: 'cheque', reference: 'CHQ-00418273 (MCB)', key: 'fatima' }, null);
  // Zainab Tariq stays unpaid → appears on the defaulters list (F16).

  if (students['Ayesha Siddiqui']) await createFine({ studentId: students['Ayesha Siddiqui'], type: 'library', amount: 500, reason: 'Book "Discrete Mathematics" returned 10 days late' }, officer);
}
