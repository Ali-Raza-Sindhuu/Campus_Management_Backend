import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'finance-overview', name: 'Finance overview', path: '/admin/finance', permission: 'finance.invoices.view',
    description: 'Shows fees billed, collected and outstanding for a term, with receivables ageing and items waiting for action. The page is read-only.',
    steps: [
      'Choose a Term at the top, or keep Current term.',
      'Read the Billed, Collected, Outstanding, Collection rate and Waiting for verification cards.',
      'Check Collections by week, Receivables ageing and Billed and collected by programme.',
      'Click an item under Needs attention to verify a payment, handle a refund or post a journal.',
      'Press Bill a term to start term billing.',
    ],
    note: 'Collected counts verified payments only. Needs attention also lists vouchers that expire this week.',
    form: {
      sections: [section('Filter', [field('Term', 'Current term', 'select')])],
      actions: ['Bill a term'],
      data: table(['Age', 'Invoices', 'Amount'], [['Not yet due', '42', 'PKR 3,150,000'], ['0-30 days', '11', 'PKR 825,000'], ['31-60 days', '4', 'PKR 260,000']]),
    },
    flow: {
      needs: [need('Vouchers issued', 'vouchers-invoices', 'Figures come from billed invoices')],
      stages: [
        stage('Bill the term', 'vouchers-invoices', 'Issue one voucher per active student'),
        stage('Watch collections', 'finance-overview', 'Billed, collected, outstanding and ageing'),
        stage('Follow up arrears', 'finance-reports', 'Defaulters list and Finance holds', [link('Verify payments', 'payments')]),
      ],
      arrows: ['collect', 'chase'],
      returnLabel: 'Change the Term filter to compare; fix figures on the source page.',
    },
  }),
  entry({
    id: 'fee-setup', name: 'Fee setup', path: '/admin/finance/fee-setup', permission: 'finance.fee-setup.view',
    description: 'Sets what each programme pays per term, the fee heads with their ledger accounts, and the policies and banks printed on vouchers.',
    steps: [
      'On Fee structures, press New structure and choose Programme, Academic year and Basis.',
      'Pick a Fee head and Amount for each line (Add line for more), then press Save draft.',
      'Another person opens the row menu and chooses Approve.',
      'Use New version on an approved structure to make an edited draft copy.',
      'On Fee heads, press New fee head to add a charge and its Ledger account.',
      'On Policies, banks & vouchers, set late fee, validity, refunds and 236I, then Save policies; use Add bank for accounts.',
    ],
    note: 'The person who prepared a structure cannot approve it. Approved structures are locked; only drafts can be edited or deleted. Approval retires the older one.',
    form: {
      sections: [
        section('Fee structure', [
          field('Programme *', 'BSCS · BS Computer Science', 'select'), field('Batch', 'All batches', 'select', 'Leave empty to apply to every batch of the programme.'),
          field('Academic year *', '2026-27', 'text', 'Fiscal year runs July to June.'), field('Basis *', 'Per term (fixed semester fee)', 'select'),
          field('Name', 'BSCS fee structure 2026-27', 'text', 'Shown on the public fee page.'),
        ]),
        section('Fee lines', [field('Fee head 1', 'Tuition fee', 'select'), field('Amount (PKR)', '95000'), field('Fee head 2', 'Admission fee', 'select'), field('Amount (PKR)', '25000')]),
      ],
      actions: ['Cancel', 'Save draft'],
      data: table(['Programme', 'Year', 'Basis', 'Each term', 'First term', 'Status'], [
        ['BSCS', '2026-27 v1', 'Per term', 'PKR 95,000', 'PKR 120,000', 'Approved'],
        ['BBA', '2026-27 v2', 'Per term', 'PKR 88,000', 'PKR 110,000', 'Draft'],
      ]),
    },
    flow: {
      needs: [need('Programmes', 'programmes', 'A structure belongs to a programme'), need('Ledger accounts', 'accounting', 'Each fee head posts to an account')],
      stages: [
        stage('Draft structure', 'fee-setup', 'Fee lines per programme and year'),
        stage('Second-person approval', 'fee-setup', 'A different user approves the draft'),
        stage('Bill the term', 'vouchers-invoices', 'Vouchers use the approved structure', [link('Scholarships', 'scholarships')]),
      ],
      arrows: ['approve', 'bill'],
      returnLabel: 'Use New version to copy an approved structure into a new draft.',
    },
  }),
  entry({
    id: 'vouchers-invoices', name: 'Vouchers & invoices', path: '/admin/finance/invoices', permission: 'finance.invoices.view',
    description: 'Lists every fee voucher issued, bills a whole term in one run and creates single invoices for other charges.',
    steps: [
      'Press Bill a term, choose Term, Issue date and Due date, then Next: choose batches.',
      'Tick the batches, press Preview vouchers, check the list and press Issue voucher(s).',
      'For one-off charges press New invoice, pick the student or applicant and add fee lines.',
      'Search or filter by Term, Payer, Programme or Status, and use Print on a row.',
      'Click a row to open the invoice, where you can Record payment or use More invoice actions.',
      'More invoice actions offers Split into instalments, Reissue voucher, Request refund and Cancel invoice.',
    ],
    note: 'Students already billed for the term are skipped, as are those with no approved fee structure. Instalments only before any payment; a paid invoice cannot be cancelled.',
    form: {
      sections: [section('Term billing', [
        field('Term *', 'FA26 · Fall 2026 (2026-27)', 'select'), field('Issue date *', '2026-09-01', 'date'),
        field('Due date *', '2026-09-15', 'date', 'Late fee runs from the day after.'), field('BSCS-F26 · 45 student(s)', 'Yes', 'check'),
      ])],
      actions: ['Back', 'Preview vouchers'],
      data: table(['Consumer no.', 'Payer', 'For', 'Due', 'Amount', 'Status'], [
        ['100126000031', 'Ayesha Example', 'Term fees · FA26', '15 Sep 2026', 'PKR 120,000', 'Unpaid'],
        ['100126000032', 'Bilal Example', 'Term fees · FA26', '15 Sep 2026', 'PKR 95,000', 'Paid'],
      ]),
    },
    flow: {
      needs: [need('Approved structure', 'fee-setup', 'Needed for each programme billed'), need('Active students', 'all-students', 'Only active students are billed')],
      stages: [
        stage('Preview the bill', 'vouchers-invoices', 'Fees, concessions and skipped students'),
        stage('Issue vouchers', 'vouchers-invoices', 'One invoice and voucher per student', [link('Student accounts', 'student-accounts')]),
        stage('Collect payment', 'payments', 'Record and verify receipts', [link('Bank file', 'reconciliation')]),
      ],
      arrows: ['issue', 'collect'],
      returnLabel: 'Reissue for a new due date, or cancel an invoice with no payments.',
    },
  }),
  entry({
    id: 'student-accounts', name: 'Student accounts', path: '/admin/finance/accounts', permission: 'finance.invoices.view',
    description: 'Shows everything one student has been charged and has paid as a statement with a running balance, plus open vouchers, holds and awards.',
    steps: [
      'Type a name or registration number in Find a student and pick the student.',
      'Check Total charged, Total received, Outstanding and Open vouchers.',
      'Press Print statement, or Record payment when a voucher is open.',
      'Print an open voucher, or open an invoice or receipt from the statement.',
      'Under Tax and notes, tick Guardian is on the ATL or add Finance notes, then Save.',
    ],
    note: '236I advance tax is skipped for guardians on the Active Taxpayers List; the change applies to vouchers issued after saving.',
    form: {
      sections: [
        section('Find', [field('Find a student', 'Ayesha Example')]),
        section('Tax and notes', [field('Guardian is on the ATL', 'Yes', 'check'), field('Guardian NTN / CNIC', '00000-0000000-0'),
          field('Finance notes', 'Pays by instalments.', 'area', 'Visible to Finance staff only.')]),
      ],
      actions: ['Print statement', 'Record payment', 'Save'],
      data: table(['Date', 'Reference', 'Description', 'Charged', 'Paid / credit', 'Balance'], [
        ['1 Sep 2026', 'INV-2026-0042', 'Term fees FA26', 'PKR 120,000', '', 'PKR 120,000'],
        ['10 Sep 2026', 'RCP-2026-0017', 'Bank challan', '', 'PKR 120,000', 'PKR 0'],
      ]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'The student must exist')],
      stages: [
        stage('Charges raised', 'vouchers-invoices', 'Term fees, challans and fines', [link('Fines', 'fines')]),
        stage('Review account', 'student-accounts', 'Balance, open vouchers, holds and awards'),
        stage('Record payment', 'payments', 'A second person verifies it', [link('Refunds', 'refunds')]),
      ],
      arrows: ['review', 'collect'],
      returnLabel: 'Correct wrong receipts on Payments with Reverse.',
    },
  }),
  entry({
    id: 'payments', name: 'Payments', path: '/admin/finance/payments', permission: 'finance.payments.view',
    description: 'Records payments against vouchers and lets a second person verify, reject or reverse them.',
    steps: [
      'Press Record payment and enter the consumer number, or a student or applicant name.',
      'Tick the open vouchers and check the amounts.',
      'Fill Paid on, Method, the bank reference and Deposited into, then press the Record button.',
      'Filter with To verify and click a row; a second person presses Verify or Reject (with a reason).',
      'On a verified payment use Print receipt, or Reverse with a reason.',
    ],
    note: 'Whoever records a payment cannot verify it. A reference is required except for cash. Waiving late fee needs fines permission. A refunded payment cannot be reversed.',
    form: {
      sections: [section('Record payment', [
        field('Consumer number, student or applicant *', '100126000031'), field('Paid on *', '2026-09-10', 'date', 'Date on the bank stamp; decides the late fee.'),
        field('Method *', 'Bank challan (stamped copy)', 'select'), field('Bank / transaction reference *', 'EXB-778120'),
        field('Deposited into', 'Fee collection (default)', 'select'), field('Note', 'Stamped copy received.', 'area'),
      ])],
      actions: ['Cancel', 'Record PKR 120,000'],
      data: table(['Receipt', 'Payer', 'Method', 'Amount', 'Recorded → verified', 'Status'], [
        ['RCP-2026-0017', 'Ayesha Example', 'Bank challan', 'PKR 120,000', 'Sana Example → Omar Example', 'Verified'],
        ['RCP-2026-0018', 'Bilal Example', 'Cheque', 'PKR 95,000', 'Sana Example → waiting', 'To verify'],
      ]),
    },
    flow: {
      needs: [need('Open voucher', 'vouchers-invoices', 'Payments settle vouchers')],
      stages: [
        stage('Record receipt', 'payments', 'Saved as waiting for verification'),
        stage('Verify', 'payments', 'Another user checks and verifies', [link('Bank file', 'reconciliation')]),
        stage('Ledger updated', 'accounting', 'Vouchers settle and Finance holds lift', [link('Holds', 'holds')]),
      ],
      arrows: ['check', 'post'],
      returnLabel: 'Reject a pending payment, or Reverse a verified one with a reason.',
    },
  }),
  entry({
    id: 'reconciliation', name: 'Reconciliation', path: '/admin/finance/reconciliation', permission: 'finance.reconciliation.view',
    description: 'Imports the bank or 1Bill / Kuickpay settlement file, matches lines to payments and vouchers, and lets you match the rest by hand.',
    steps: [
      'Press Import settlement file and choose the Channel and Credited to account.',
      'Upload a CSV or paste lines with date, reference, amount and description, then Import.',
      'Filter by Unmatched or Suggested.',
      'Press Match on a line and pick An open voucher (enter the consumer number) or A payment waiting for verification.',
      'Press Match to confirm.',
    ],
    note: 'A known consumer number with the right amount is paid automatically. Repeat references are marked duplicate. You cannot confirm a payment you recorded yourself.',
    form: {
      sections: [section('Import settlement file', [
        field('Channel *', '1Bill / Kuickpay settlement', 'select'), field('Credited to', 'Fee collection (default)', 'select'),
        field('File', 'settlement-2026-09-11.csv', 'text', 'CSV or tab-separated text'), field('…or paste the lines', 'date,reference,amount,description', 'area'),
      ])],
      actions: ['Cancel', 'Import 12 line(s)'],
      data: table(['Date', 'Reference', 'Amount', 'Result', 'File'], [
        ['10 Sep 2026', '100126000031', 'PKR 120,000', 'Matched', 'settlement-2026-09-11.csv'],
        ['10 Sep 2026', '100126000099', 'PKR 50,000', 'Unmatched', 'settlement-2026-09-11.csv'],
      ]),
    },
    flow: {
      needs: [need('Issued vouchers', 'vouchers-invoices', 'Matched by consumer number'), need('Collection bank', 'fee-setup', 'Set under Policies, banks & vouchers')],
      stages: [
        stage('Import file', 'reconciliation', 'Lines are matched automatically'),
        stage('Match the rest', 'reconciliation', 'Link to a voucher or pending payment'),
        stage('Check receipts', 'payments', 'Verified receipts are posted', [link('Accounting', 'accounting')]),
      ],
      arrows: ['match', 'confirm'],
      returnLabel: 'A wrong verified receipt is corrected with Reverse on Payments.',
    },
  }),
];
