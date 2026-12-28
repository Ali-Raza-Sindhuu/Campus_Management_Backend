import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'scholarships', name: 'Scholarships', path: '/admin/finance/scholarships', permission: 'finance.scholarships.view',
    description: 'Manages scholarship schemes, student applications and awards, which appear as tuition concessions on term vouchers.',
    steps: [
      'On Schemes, press New scheme and set Code, Name, Type, Value type and Value.',
      'On Applications, use the row menu: Approve and award, or Reject.',
      'On Awards, press Award scholarship and choose Student, Scheme, From term and To term.',
      'For an employee ward scheme, also choose the Employee (parent).',
      'Use End award on an active award and give a reason.',
    ],
    note: 'Concessions are capped at tuition and apply to vouchers issued afterwards. The same scheme cannot overlap for a student. Ward awards end when the parent leaves.',
    form: {
      sections: [section('Award scholarship', [
        field('Student *', 'Ayesha Example'), field('Scheme *', 'Merit scholarship · 50% of tuition', 'select'),
        field('From term *', 'FA26', 'select'), field('To term *', 'SP27', 'select'), field('Value override (%)', '50', 'text', 'Scheme default: 50% of tuition'),
      ])],
      actions: ['Cancel', 'Award'],
      data: table(['Student', 'Scheme', 'Value', 'Terms', 'Linked employee', 'Status'], [
        ['Ayesha Example', 'Merit scholarship', '50% of tuition', 'FA26 – SP27', '—', 'Active'],
        ['Bilal Example', 'Employee ward', '75% of tuition', 'FA26', 'Sana Example', 'Active'],
      ]),
    },
    flow: {
      needs: [need('Active student', 'all-students', 'Awards need an active student'), need('Academic terms', 'years-terms', 'An award covers a term range')],
      stages: [
        stage('Set up scheme', 'scholarships', 'Public schemes show on the website'),
        stage('Award', 'scholarships', 'From an application or directly', [link('Employees', 'employees')]),
        stage('Bill concession', 'vouchers-invoices', 'Deducted on the next term voucher'),
      ],
      arrows: ['award', 'apply'],
      returnLabel: 'End award stops it; vouchers already issued keep the concession.',
    },
  }),
  entry({
    id: 'refunds', name: 'Refunds', path: '/admin/finance/refunds', permission: 'finance.refunds.view',
    description: 'Requests, approves and pays refunds on paid student invoices using the refund schedule in Fee setup.',
    steps: [
      'Press Request refund and pick a Paid invoice.',
      'Read the quote, enter Amount (or press Max) and Reason, then press Request.',
      'A second person chooses Approve or Reject from the row menu.',
      'A third person chooses Mark paid and enters Paid on and the Cheque / transfer reference.',
    ],
    note: 'Requester, approver and payer must be three different people. The amount cannot exceed the refundable figure; security deposit is refunded in full.',
    form: {
      sections: [section('Request refund', [
        field('Paid invoice *', 'Ayesha Example · INV-2026-0042', 'select'), field('Refundable now', 'PKR 58,000', 'readonly'),
        field('Amount *', '58000'), field('Reason *', 'Withdrew before classes began.', 'area'),
      ])],
      actions: ['Cancel', 'Request PKR 58,000'],
      data: table(['Refund', 'Student', 'Amount', 'Reason', 'Requested → approved → paid', 'Status'], [
        ['REF-2026-0003', 'Ayesha Example', 'PKR 58,000', 'Withdrew', 'Sana Example', 'To approve'],
        ['REF-2026-0002', 'Bilal Example', 'PKR 10,000', 'Security deposit', 'Sana Example → Omar Example', 'To pay'],
      ]),
    },
    flow: {
      needs: [need('Paid invoice', 'vouchers-invoices', 'Only paid money can be refunded'), need('Refund schedule', 'fee-setup', 'Percentage by day of classes')],
      stages: [
        stage('Request', 'refunds', 'Quote follows the refund schedule'),
        stage('Approve', 'refunds', 'A different person approves or rejects'),
        stage('Pay and post', 'accounting', 'A third person marks it paid', [link('Student accounts', 'student-accounts')]),
      ],
      arrows: ['approve', 'pay'],
      returnLabel: 'Reject a request before approval, then raise it again.',
    },
  }),
  entry({
    id: 'fines', name: 'Fines', path: '/admin/finance/fines', permission: 'finance.fines.view',
    description: 'Records library, discipline, hostel and other fines, then issues a voucher to collect them or waives them.',
    steps: [
      'Press Record fine and choose the Student, Type, Amount (PKR) and Reason, then Save.',
      'For a pending fine, choose Issue voucher from the row menu, set the Due date and optional Term.',
      'Or choose Waive and give a reason.',
      'Click the invoice number on an invoiced fine to open it.',
    ],
    note: 'Only pending fines can be invoiced or waived. The person who recorded a fine cannot waive it.',
    form: {
      sections: [section('Record fine', [
        field('Student *', 'Bilal Example'), field('Type *', 'Library', 'select'), field('Amount (PKR) *', '1500'), field('Reason *', 'Book returned three weeks late.', 'area'),
      ])],
      actions: ['Cancel', 'Save'],
      data: table(['Student', 'Type', 'Reason', 'Amount', 'Recorded', 'Status'], [
        ['Bilal Example', 'Library', 'Book returned late', 'PKR 1,500', '12 Oct 2026', 'Pending'],
        ['Ayesha Example', 'Discipline', 'Damage to lab chair', 'PKR 3,000', '2 Oct 2026', 'Invoiced'],
      ]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'A fine belongs to a student')],
      stages: [
        stage('Record fine', 'fines', 'Also raised by discipline and ID cards', [link('Discipline cases', 'discipline-cases')]),
        stage('Voucher or waive', 'fines', 'A different user must waive'),
        stage('Collect payment', 'payments', 'Paid against the fine voucher', [link('Vouchers', 'vouchers-invoices')]),
      ],
      arrows: ['decide', 'collect'],
      returnLabel: 'Check the details first; only pending fines can be waived.',
    },
  }),
  entry({
    id: 'budgets', name: 'Budgets', path: '/admin/finance/budgets', permission: 'finance.budgets.view',
    description: 'Keeps the yearly limit of each expense account and shows how much is already spent.',
    steps: [
      'Press New budget.',
      'Choose the Fiscal year and Expense account, then enter Name and Amount (PKR).',
      'Press Save draft.',
      'Another person chooses Approve from the row menu.',
    ],
    note: 'Spent comes from the posted journals of the account, so approved bills and payroll count by themselves. You cannot approve a budget you prepared.',
    form: {
      sections: [section('New budget', [field('Fiscal year *', 'FY2026-27', 'select'), field('Expense account *', '5140 · Operating expenses', 'select'), field('Name *', 'Utilities'), field('Amount (PKR) *', '2500000')])],
      actions: ['Cancel', 'Save draft'],
      data: table(['Budget', 'Amount', 'Spent', 'Status'], [['Operating · FY2026-27', 'PKR 2,500,000', 'PKR 910,000 (36%)', 'Approved'], ['Salaries · FY2026-27', 'PKR 60,000,000', 'PKR 21,400,000 (36%)', 'Draft']]),
    },
    flow: {
      needs: [need('Fiscal year', 'accounting', 'Opened under Fiscal years')],
      stages: [
        stage('Draft budget', 'budgets', 'Name and amount for the year'),
        stage('Approve', 'budgets', 'A different user approves'),
        stage('Compare spending', 'finance-reports', 'Review expenses in the statements', [link('Vendor bills', 'vendor-bills')]),
      ],
      arrows: ['approve', 'monitor'],
      returnLabel: 'Check the amount before approval; drafts cannot be edited here.',
    },
  }),
  entry({
    id: 'vendors', name: 'Vendors', path: '/admin/finance/vendors', permission: 'finance.vendors.view',
    description: 'Keeps the list of suppliers the university pays and shows the number of bills and amount payable for each.',
    steps: [
      'Press New vendor.',
      'Enter Code and Name, and if known NTN / STRN, Phone, Email and Address.',
      'Press Save.',
      'Read Bills and Payable in the list.',
    ],
    note: 'The vendor code must be unique. Payable counts approved bills that are not yet paid.',
    form: {
      sections: [section('New vendor', [
        field('Code *', 'EXAMPLEPOWER'), field('Name *', 'Example Power Company'), field('NTN / STRN', '0000000-0'),
        field('Phone', '042-0000000'), field('Email', 'accounts@example.com'), field('Address', '1 Example Road, Lahore'),
      ])],
      actions: ['Cancel', 'Save'],
      data: table(['Vendor', 'NTN / STRN', 'Contact', 'Bills', 'Payable'], [['Example Power Company', '0000000-0', '042-0000000', '3', 'PKR 125,000'],
        ['Example Printers', '—', '042-1111111', '1', 'PKR 0']]),
    },
    flow: {
      needs: [need('Chart of accounts', 'accounting', 'Bills post to expense accounts')],
      stages: [
        stage('Add vendor', 'vendors', 'Unique code and contact details'),
        stage('Enter bill', 'vendor-bills', 'Supplier invoice saved as draft'),
        stage('Approve and pay', 'vendor-bills', 'Books the expense, then the payment', [link('Accounting', 'accounting')]),
      ],
      arrows: ['bill', 'approve'],
      returnLabel: 'Vendor details have no edit action here; check before saving.',
    },
  }),
  entry({
    id: 'purchase-orders', name: 'Purchase orders', path: '/admin/finance/purchase-orders', permission: 'finance.vendors.view',
    description: 'What the university ordered from a vendor, who approved it, what has arrived and what is billed.',
    steps: [
      'Press New order, choose the Vendor and Cost centre, enter Order date, What for and the items with quantity and price, then Save.',
      'Another person opens the order and presses Approve.',
      'Press Print for the order sheet that goes to the vendor.',
      'When goods come, press Receive goods and enter what arrived; it can come in parts.',
      'Press Enter bill when the invoice comes. The bill is filled in from the goods that arrived.',
    ],
    note: 'You cannot approve an order you wrote. A bill can never be higher than the goods that arrived. Only a draft can be edited, and an order with received goods cannot be cancelled.',
    form: {
      sections: [
        section('New purchase order', [field('Vendor *', 'Example Printers', 'select'), field('Cost centre', 'Library', 'select'), field('Order date *', '2026-09-05', 'date'), field('Needed by', '2026-09-20', 'date'), field('What for *', 'Barcode labels for the library', 'area')]),
        section('Goods and services', [field('What *', 'Label sheets, pack of 100'), field('Quantity', '10'), field('Price', '950'), field('Tax (PKR)', '0')]),
      ],
      actions: ['Cancel', 'Save'],
      data: table(['Order', 'Vendor', 'For', 'Total', 'Status'], [['PO-26-000012', 'Example Printers', 'Barcode labels for the library', 'PKR 9,500', 'Approved'],
        ['PO-26-000011', 'Example Cooling', 'Service of the server room unit', 'PKR 42,000', 'Partly received']]),
    },
    flow: {
      needs: [need('Vendor', 'vendors', 'The supplier must exist and be active'), need('Cost centre', 'accounting', 'Optional: shows which unit spends')],
      stages: [
        stage('Write and approve', 'purchase-orders', 'One person writes, another approves'),
        stage('Receive goods', 'purchase-orders', 'Count what arrived, in parts if needed'),
        stage('Enter the bill', 'vendor-bills', 'Up to the value of the received goods', [link('Accounting', 'accounting')]),
      ],
      arrows: ['send', 'invoice'],
      returnLabel: 'Cancel order works until the first goods arrive.',
    },
  }),
  entry({
    id: 'vendor-bills', name: 'Vendor bills', path: '/admin/finance/bills', permission: 'finance.vendors.view',
    description: 'Records supplier invoices from entry to payment. A second person approves, and someone other than the approver pays.',
    steps: [
      'Press New bill.',
      'Choose the Vendor and enter Bill no., Bill date, Description and optional Due date.',
      'Add lines with a description, expense account and amount, plus Tax (PKR) if any.',
      'Press Save to keep it as a draft.',
      'Another person opens the bill and presses Approve and book.',
      'Open the bill again, press Pay, choose the bank account and record the payment in full or in part.',
    ],
    note: 'You cannot approve a bill you entered, or pay a bill you approved. A wrong draft can be cancelled. Lines with no account post to 5140 Operating.',
    form: {
      sections: [section('New vendor bill', [
        field('Vendor *', 'Example Power Company', 'select'), field('Bill no. *', 'EPC-0912'), field('Bill date *', '2026-09-05', 'date'),
        field('Description *', 'Electricity for August', 'area'), field('Due date', '2026-09-25', 'date'),
        field('Line description', 'Main campus meter'), field('Amount (PKR)', '120000'), field('Tax (PKR)', '5000'),
      ])],
      actions: ['Cancel', 'Save · PKR 125,000'],
      data: table(['Bill', 'Vendor', 'For', 'Total', 'Status'], [['EPC-0912', 'Example Power Company', 'Electricity for August', 'PKR 125,000', 'Draft'],
        ['EP-044', 'Example Printers', 'Prospectus printing', 'PKR 60,000', 'Approved']]),
    },
    flow: {
      needs: [need('Vendor', 'vendors', 'The supplier must exist and be active'), need('Expense accounts', 'accounting', 'Chosen per bill line')],
      stages: [
        stage('Enter bill', 'vendor-bills', 'Saved as draft'),
        stage('Second approval', 'vendor-bills', 'A different user approves; expense and payable are posted', [link('Budgets', 'budgets')]),
        stage('Payment', 'vendor-bills', 'Paid from a bank account by someone other than the approver', [link('Accounting', 'accounting')]),
      ],
      arrows: ['approve', 'pay'],
      returnLabel: 'Something wrong in a draft? Cancel it and enter the bill again.',
    },
  }),
  entry({
    id: 'accounting', name: 'Accounting', path: '/admin/finance/accounting', permission: 'finance.journals.view',
    description: 'The double-entry ledger: journals, the chart of accounts, cost centres and fiscal years with monthly periods.',
    steps: [
      'On Journals, press Manual journal, enter Date, Narration and balanced debit and credit lines, then Save draft.',
      'Open a draft; a different person presses Post (manual drafts can also be deleted).',
      'Open a posted journal and press Reverse with a reason.',
      'On Chart of accounts, press New account to add a 4–6 digit code.',
      'On Cost centres, press New cost centre; choose it on a journal line, a bill or an order to see what each unit spends.',
      'On Fiscal years, use Open fiscal year, and Close or Reopen a month.',
    ],
    note: 'Debits must equal credits. The creator cannot post. Nothing posts into a closed period, and a month with drafts cannot close. HR payroll arrives as a draft.',
    form: {
      sections: [section('Manual journal', [
        field('Date *', '2026-09-30', 'date'), field('Narration *', 'Accrue September cleaning charges'),
        field('Account 1', '5140 · Operating expenses', 'select'), field('Debit 1', '40000'), field('Account 2', '2150 · Accounts payable', 'select'), field('Credit 2', '40000'),
      ])],
      actions: ['Cancel', 'Save draft'],
      data: table(['Entry', 'Narration', 'Source', 'Amount', 'Status'], [['JV-2026-0101', 'Payroll 2026-09 (from HR)', 'HR payroll', 'PKR 4,850,000', 'Draft'],
        ['JV-2026-0100', 'Receipt posted', 'Receipt', 'PKR 120,000', 'Posted']]),
    },
    flow: {
      needs: [need('Open fiscal year', 'accounting', 'Periods must be open for posting')],
      stages: [
        stage('Journals arrive', 'payments', 'From receipts, bills, refunds and payroll', [link('Payroll', 'payroll')]),
        stage('Check and post', 'accounting', 'A second person posts drafts'),
        stage('Report', 'finance-reports', 'Trial balance and statements'),
      ],
      arrows: ['post', 'report'],
      returnLabel: 'Reverse a posted journal; delete only manual drafts.',
    },
  }),
  entry({
    id: 'finance-reports', name: 'Finance reports', path: '/admin/finance/reports', permission: 'finance.reports.view',
    description: 'Shows live financial statements and fee reports, and lets you place Finance holds on defaulters.',
    steps: [
      'Pick a report from the list on the left.',
      'For Trial balance, Income statement or Collections, set From date and To date.',
      'Press CSV to download or Print.',
      'On Defaulters & holds, tick students or press the Select button for those past the grace days.',
      'Press Place hold on … and confirm with Place holds.',
    ],
    note: 'Statements use posted journals. A Finance hold blocks registration, results and transcripts and lifts when the overdue balance is paid. Placing holds needs the holds permission.',
    form: {
      sections: [section('Report', [field('Report', 'Trial balance', 'select'), field('From date', '2026-07-01', 'date'), field('To date', '2026-09-30', 'date')])],
      actions: ['Print', 'CSV'],
      data: table(['Account', 'Debit', 'Credit'], [['1120 Bank — fee collection', 'PKR 2,400,000', ''], ['4110 Tuition revenue', '', 'PKR 2,400,000']]),
    },
    flow: {
      needs: [need('Posted journals', 'accounting', 'Statements read the ledger'), need('Fee policies', 'fee-setup', 'Grace days for holds')],
      stages: [
        stage('Run report', 'finance-reports', 'Statements, ageing and collections'),
        stage('Place holds', 'finance-reports', 'For students past the grace days', [link('Holds', 'holds')]),
        stage('Collect arrears', 'payments', 'Payment lifts the hold automatically'),
      ],
      arrows: ['act', 'collect'],
      returnLabel: 'Change the report or dates; holds are managed on the Holds page.',
    },
  }),
];
