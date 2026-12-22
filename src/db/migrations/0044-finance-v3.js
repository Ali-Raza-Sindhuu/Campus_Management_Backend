import { table } from '../sql.js';

/**
 * Finance v3.1 — docs/13 §10.0 (rules F1–F24), docs/02 M10.
 * Keeps the 0007/0035–0037 schema and adds: GL accounts per fee head, batch-specific and versioned fee structures,
 * instalment vouchers (challans with amount, due date and consumer number), payment reversal, Admissions → Finance
 * invoice links, employee-ward awards, refund schedule results, student finance profiles (236I ATL flag),
 * number sequences and the standard chart of accounts.
 */
const accounts = [
  // code, name, type, parent code, postable
  ['1000', 'Assets', 'asset', null, 0],
  ['1110', 'Cash in hand', 'asset', '1000', 1],
  ['1120', 'Bank — fee collection', 'asset', '1000', 1],
  ['1130', 'Student receivables', 'asset', '1000', 1],
  ['1140', 'Staff loans and advances', 'asset', '1000', 1],
  ['2000', 'Liabilities', 'liability', null, 0],
  ['2110', 'Salaries payable', 'liability', '2000', 1],
  ['2120', 'Security deposits (refundable)', 'liability', '2000', 1],
  ['2130', 'Advance tax u/s 236I payable', 'liability', '2000', 1],
  ['2140', 'Final settlements payable', 'liability', '2000', 1],
  ['2150', 'Accounts payable — vendors', 'liability', '2000', 1],
  ['2160', 'Refunds payable', 'liability', '2000', 1],
  ['2170', 'Payroll deductions payable (tax, EOBI, PF)', 'liability', '2000', 1],
  ['3000', 'Equity', 'equity', null, 0],
  ['3100', 'General fund', 'equity', '3000', 1],
  ['4000', 'Revenue', 'revenue', null, 0],
  ['4110', 'Tuition fee', 'revenue', '4000', 1],
  ['4120', 'Admission fee', 'revenue', '4000', 1],
  ['4130', 'Registration and examination fees', 'revenue', '4000', 1],
  ['4140', 'Library, activity and other fees', 'revenue', '4000', 1],
  ['4150', 'Late fee and fines', 'revenue', '4000', 1],
  ['4160', 'Admission processing fee', 'revenue', '4000', 1],
  ['5000', 'Expenses', 'expense', null, 0],
  ['5110', 'Salaries and wages', 'expense', '5000', 1],
  ['5120', 'Scholarships and concessions', 'expense', '5000', 1],
  ['5130', 'Refunds and adjustments', 'expense', '5000', 1],
  ['5140', 'Operating expenses', 'expense', '5000', 1],
];

const headAccounts = { TUITION: '4110', ADMISSION: '4120', SECURITY: '2120', REGISTRATION: '4130', EXAM: '4130', LIBRARY: '4140', STUDENT_ACTIVITY: '4140' };
const extraHeads = [
  ['PROCESSING', 'Admission processing fee', 0, 1, 20, '4160'],
  ['LATE_FEE', 'Late payment fine', 0, 0, 30, '4150'],
  ['FINE', 'Fine', 0, 0, 31, '4150'],
  ['CONCESSION', 'Scholarship / concession', 0, 0, 40, '5120'],
  ['TAX_236I', 'Advance tax u/s 236I', 0, 0, 50, '2130'],
];

export const up = [
  // Existing payroll accounts get numeric codes (HR posts to 5110 / 2110 from now on).
  "UPDATE chart_of_accounts SET code='5110', name='Salaries and wages' WHERE code='PAYROLL_EXPENSE'",
  "UPDATE chart_of_accounts SET code='2110', name='Salaries payable' WHERE code='PAYROLL_PAYABLE'",
  ...accounts.filter(([, , , parent]) => !parent).map(([code, name, type, , postable]) =>
    `INSERT IGNORE INTO chart_of_accounts (code,name,account_type,parent_id,is_postable,status) VALUES ('${code}','${name}','${type}',NULL,${postable},'active')`),
  ...accounts.filter(([, , , parent]) => parent).map(([code, name, type, parent, postable]) =>
    `INSERT IGNORE INTO chart_of_accounts (code,name,account_type,parent_id,is_postable,status) SELECT '${code}','${name.replace(/'/g, "''")}','${type}',id,${postable},'active' FROM chart_of_accounts WHERE code='${parent}'`),
  "UPDATE chart_of_accounts c JOIN chart_of_accounts p ON p.code=(CASE c.code WHEN '5110' THEN '5000' WHEN '2110' THEN '2000' END) SET c.parent_id=p.id WHERE c.code IN ('5110','2110') AND c.parent_id IS NULL",

  // System postings (online applicant vouchers, offer-expiry sweep) have no user.
  'ALTER TABLE journal_entries MODIFY COLUMN created_by BIGINT UNSIGNED NULL',

  // F1 fee heads → GL account
  'ALTER TABLE fee_heads ADD COLUMN gl_account_id BIGINT UNSIGNED NULL AFTER name, ADD CONSTRAINT fk_fee_head_account FOREIGN KEY (gl_account_id) REFERENCES chart_of_accounts(id)',
  ...extraHeads.map(([code, name, refundable, oneTime, sort]) =>
    `INSERT IGNORE INTO fee_heads (code,name,is_refundable,is_one_time,sort_order) VALUES ('${code}','${name}',${refundable},${oneTime},${sort})`),
  ...[...Object.entries(headAccounts), ...extraHeads.map(([code, , , , , account]) => [code, account])].map(([code, account]) =>
    `UPDATE fee_heads h JOIN chart_of_accounts a ON a.code='${account}' SET h.gl_account_id=a.id WHERE h.code='${code}' AND h.gl_account_id IS NULL`),
  "UPDATE fee_heads h JOIN chart_of_accounts a ON a.code='4140' SET h.gl_account_id=a.id WHERE h.gl_account_id IS NULL",

  // F2/F3 structures: batch, versions, approver
  `ALTER TABLE fee_structures
    ADD COLUMN batch_id BIGINT UNSIGNED NULL AFTER program_id,
    ADD COLUMN supersedes_id BIGINT UNSIGNED NULL AFTER version,
    ADD COLUMN approved_by BIGINT UNSIGNED NULL AFTER created_by,
    ADD COLUMN approved_at DATETIME(3) NULL AFTER approved_by,
    ADD CONSTRAINT fk_fs_batch FOREIGN KEY (batch_id) REFERENCES batches(id),
    ADD CONSTRAINT fk_fs_supersedes FOREIGN KEY (supersedes_id) REFERENCES fee_structures(id),
    ADD CONSTRAINT fk_fs_approver FOREIGN KEY (approved_by) REFERENCES users(id)`,

  // Invoices: origin, cancellation, author
  `ALTER TABLE invoices
    ADD COLUMN source_type VARCHAR(30) NOT NULL DEFAULT 'adhoc' AFTER term_id,
    ADD COLUMN fee_structure_id BIGINT UNSIGNED NULL AFTER source_type,
    ADD COLUMN notes VARCHAR(500) NULL AFTER status,
    ADD COLUMN cancel_reason VARCHAR(500) NULL AFTER notes,
    ADD COLUMN created_by BIGINT UNSIGNED NULL AFTER cancel_reason,
    ADD INDEX idx_invoice_term (term_id, payer_type),
    ADD CONSTRAINT fk_invoice_structure FOREIGN KEY (fee_structure_id) REFERENCES fee_structures(id),
    ADD CONSTRAINT fk_invoice_creator FOREIGN KEY (created_by) REFERENCES users(id)`,

  // F8–F10 vouchers (challans): instalment sequence, amount, due date, paid, bank account
  `ALTER TABLE challans
    ADD COLUMN sequence TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER challan_no,
    ADD COLUMN installments TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER sequence,
    ADD COLUMN amount DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER installments,
    ADD COLUMN paid DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER amount,
    ADD COLUMN issue_date DATE NULL AFTER paid,
    ADD COLUMN due_date DATE NULL AFTER issue_date,
    ADD COLUMN bank_account_id BIGINT UNSIGNED NULL AFTER valid_until,
    ADD COLUMN replaced_by_id BIGINT UNSIGNED NULL AFTER bank_account_id,
    MODIFY COLUMN status VARCHAR(20) NOT NULL DEFAULT 'unpaid',
    ADD INDEX idx_challan_status (status, due_date),
    ADD CONSTRAINT fk_challan_bank FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id),
    ADD CONSTRAINT fk_challan_replaced FOREIGN KEY (replaced_by_id) REFERENCES challans(id)`,
  "UPDATE challans c JOIN invoices i ON i.id=c.invoice_id SET c.amount=i.total, c.paid=i.paid, c.issue_date=i.issue_date, c.due_date=i.due_date, c.status=IF(c.status='active','unpaid',c.status) WHERE c.amount=0",

  // F12/F13 payments: voucher allocation, late fee, reversal
  'ALTER TABLE payment_allocations ADD COLUMN challan_id BIGINT UNSIGNED NULL AFTER invoice_id, ADD CONSTRAINT fk_alloc_challan FOREIGN KEY (challan_id) REFERENCES challans(id)',
  `ALTER TABLE payments
    ADD COLUMN late_fee DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER amount,
    ADD COLUMN bank_account_id BIGINT UNSIGNED NULL AFTER bank_reference,
    ADD COLUMN notes VARCHAR(500) NULL AFTER status,
    ADD COLUMN reversed_by BIGINT UNSIGNED NULL AFTER verified_at,
    ADD COLUMN reversed_at DATETIME(3) NULL AFTER reversed_by,
    ADD COLUMN reversal_reason VARCHAR(500) NULL AFTER reversed_at,
    ADD CONSTRAINT fk_payment_bank FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id),
    ADD CONSTRAINT fk_payment_reverser FOREIGN KEY (reversed_by) REFERENCES users(id)`,

  // F19 Admissions challans backed by Finance invoices
  'ALTER TABLE admission_fee_challans ADD COLUMN invoice_id BIGINT UNSIGNED NULL AFTER offer_id, ADD CONSTRAINT fk_afc_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id)',

  // F21 employee ward awards
  `ALTER TABLE scholarship_awards
    ADD COLUMN employee_id BIGINT UNSIGNED NULL AFTER student_id,
    ADD COLUMN application_id BIGINT UNSIGNED NULL AFTER employee_id,
    ADD COLUMN value_type VARCHAR(10) NOT NULL DEFAULT 'percent' AFTER value,
    ADD COLUMN ended_reason VARCHAR(300) NULL AFTER status,
    ADD CONSTRAINT fk_saward_employee FOREIGN KEY (employee_id) REFERENCES employees(id),
    ADD CONSTRAINT fk_saward_application FOREIGN KEY (application_id) REFERENCES scholarship_applications(id)`,

  // F17 refunds: schedule result
  `ALTER TABLE refunds
    ADD COLUMN refund_percent DECIMAL(5,2) NULL AFTER amount,
    ADD COLUMN schedule_note VARCHAR(200) NULL AFTER refund_percent,
    ADD COLUMN paid_on DATE NULL AFTER paid_by,
    ADD COLUMN payment_reference VARCHAR(120) NULL AFTER paid_on`,

  // Bank accounts printed on vouchers
  `ALTER TABLE bank_accounts
    ADD COLUMN branch_name VARCHAR(120) NULL AFTER bank_name,
    ADD COLUMN branch_code VARCHAR(20) NULL AFTER branch_name,
    ADD COLUMN show_on_voucher TINYINT(1) NOT NULL DEFAULT 1 AFTER is_collection,
    ADD COLUMN sort_order INT NOT NULL DEFAULT 0 AFTER show_on_voucher`,

  // F7 236I flag and notes per student account
  table('student_finance_profiles', `student_id BIGINT UNSIGNED NOT NULL UNIQUE,
    guardian_atl TINYINT(1) NOT NULL DEFAULT 0,
    guardian_ntn VARCHAR(20) NULL,
    notes VARCHAR(500) NULL,
    updated_by BIGINT UNSIGNED NULL,
    CONSTRAINT fk_sfp_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
    CONSTRAINT fk_sfp_user FOREIGN KEY (updated_by) REFERENCES users(id)`),

  // Gap-free number sequences (vouchers, invoices, receipts, refunds, journals)
  `CREATE TABLE finance_sequences (
    name VARCHAR(40) NOT NULL PRIMARY KEY,
    next_value BIGINT UNSIGNED NOT NULL DEFAULT 1,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // Policies (F10, F17, F7, voucher templates) — one JSON setting, editable on Fee setup → Policies.
  `INSERT IGNORE INTO settings (\`key\`, value, module, description) VALUES ('finance.policies', JSON_OBJECT(
    'voucherTemplate','bank3','billerPrefix','1001','validityDays',15,
    'lateFee',JSON_OBJECT('graceDays',0,'perDay',100,'cap',3000),
    'refundSchedule',JSON_ARRAY(JSON_OBJECT('uptoDay',10,'percent',100),JSON_OBJECT('uptoDay',15,'percent',80),JSON_OBJECT('uptoDay',20,'percent',60),JSON_OBJECT('uptoDay',30,'percent',50)),
    'tax236i',JSON_OBJECT('enabled',false,'rate',5,'threshold',200000),
    'holdGraceDays',15,
    'voucherNotes','Fee once paid is not refundable except under the HEC refund policy. Keep the student copy as proof of payment.'
  ), 'finance', 'Voucher template, late fee, refund schedule and advance tax policy')`,
];

export const down = [
  "DELETE FROM settings WHERE `key`='finance.policies'",
  'DROP TABLE finance_sequences',
  'DROP TABLE student_finance_profiles',
  'ALTER TABLE bank_accounts DROP COLUMN sort_order, DROP COLUMN show_on_voucher, DROP COLUMN branch_code, DROP COLUMN branch_name',
  'ALTER TABLE refunds DROP COLUMN payment_reference, DROP COLUMN paid_on, DROP COLUMN schedule_note, DROP COLUMN refund_percent',
  'ALTER TABLE scholarship_awards DROP FOREIGN KEY fk_saward_application, DROP FOREIGN KEY fk_saward_employee, DROP COLUMN ended_reason, DROP COLUMN value_type, DROP COLUMN application_id, DROP COLUMN employee_id',
  'ALTER TABLE admission_fee_challans DROP FOREIGN KEY fk_afc_invoice, DROP COLUMN invoice_id',
  'ALTER TABLE payments DROP FOREIGN KEY fk_payment_reverser, DROP FOREIGN KEY fk_payment_bank, DROP COLUMN reversal_reason, DROP COLUMN reversed_at, DROP COLUMN reversed_by, DROP COLUMN notes, DROP COLUMN bank_account_id, DROP COLUMN late_fee',
  'ALTER TABLE payment_allocations DROP FOREIGN KEY fk_alloc_challan, DROP COLUMN challan_id',
  'ALTER TABLE challans DROP FOREIGN KEY fk_challan_replaced, DROP FOREIGN KEY fk_challan_bank, DROP INDEX idx_challan_status, DROP COLUMN replaced_by_id, DROP COLUMN bank_account_id, DROP COLUMN due_date, DROP COLUMN issue_date, DROP COLUMN paid, DROP COLUMN amount, DROP COLUMN installments, DROP COLUMN sequence',
  'ALTER TABLE invoices DROP FOREIGN KEY fk_invoice_creator, DROP FOREIGN KEY fk_invoice_structure, DROP INDEX idx_invoice_term, DROP COLUMN created_by, DROP COLUMN cancel_reason, DROP COLUMN notes, DROP COLUMN fee_structure_id, DROP COLUMN source_type',
  'ALTER TABLE fee_structures DROP FOREIGN KEY fk_fs_approver, DROP FOREIGN KEY fk_fs_supersedes, DROP FOREIGN KEY fk_fs_batch, DROP COLUMN approved_at, DROP COLUMN approved_by, DROP COLUMN supersedes_id, DROP COLUMN batch_id',
  'ALTER TABLE fee_heads DROP FOREIGN KEY fk_fee_head_account, DROP COLUMN gl_account_id',
];
