import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'leave', name: 'Leave', path: '/admin/hr/leave', permission: 'hr.leave-requests.view',
    description: 'Records and decides staff leave, showing balance, department overlap and affected classes, with a balances grid.',
    steps: [
      'Press Record leave for a paper application: Employee, Leave type, From, To and Reason, then Record request.',
      'On Requests, filter by Status or Department and press Review.',
      'Check the balance, Classes affected and Department overlap.',
      'Press Approve, or write a Note to the employee and press Reject.',
      'Use Cancel leave on an approved request; see the Balances tab for days left.',
    ],
    note: 'Only working days are counted. Casual leave is at most 5 working days per request. No one decides their own leave; started leave cannot be cancelled.',
    form: {
      sections: [section('Record leave', [
        field('Employee *', 'Ayesha Example', 'select'), field('Leave type *', 'Casual leave · 10 days a year', 'select'),
        field('From *', '2026-10-05', 'date'), field('To', '2026-10-06', 'date'), field('Reason *', 'Family event.', 'area'),
      ])],
      actions: ['Cancel', 'Record request'],
      data: table(['Employee', 'Department', 'Leave', 'Dates', 'Working days', 'Status'], [['Ayesha Example', 'Computer Science', 'Casual leave', '5 Oct – 6 Oct 2026', '2', 'Submitted'],
        ['Omar Example', 'Management', 'Earned leave', '12 Oct – 16 Oct 2026', '5', 'Approved']]),
    },
    flow: {
      needs: [need('Leave types', 'hr-setup', 'Days per calendar year'), need('Holidays', 'academic-calendar', 'Excluded from working days')],
      stages: [
        stage('Request', 'leave', 'Recorded by HR or sent from teacher portal'),
        stage('Review and decide', 'leave', 'Balance, overlap and class cover', [link('Class sections', 'class-sections')]),
        stage('Register updated', 'attendance', 'Approved days show as on leave'),
      ],
      arrows: ['submit', 'approve'],
      returnLabel: 'Cancel leave before it starts to restore the balance.',
    },
  }),
  entry({
    id: 'attendance', name: 'Attendance', path: '/admin/hr/attendance', permission: 'hr.attendance.view',
    description: 'A monthly staff attendance register with present, late, absent and on-leave totals.',
    steps: [
      'Move between months with the arrows and filter by Department.',
      'Pick a day at the top and press Mark unmarked present.',
      'Click a day cell to set Status, Check-in, Check-out and Note, then Save.',
      'Read the P, L, A and Lv totals on the right.',
    ],
    note: 'Arrival after 09:15 is late. Future days, weekends and holidays cannot be marked. Approved leave fills in itself; cancel the leave to change it.',
    form: {
      sections: [section('Attendance entry', [
        field('Status *', 'Present', 'select'), field('Check-in', '08:30'), field('Check-out', '16:30'), field('Note', 'Entered from the paper register.', 'area'),
      ])],
      actions: ['Cancel', 'Save'],
      data: table(['Employee', 'P', 'L', 'A', 'Lv'], [['Ayesha Example', '18', '2', '0', '2'], ['Omar Example', '20', '0', '1', '0']]),
    },
    flow: {
      needs: [need('Employees', 'employees', 'Listed from their joining date'), need('Holidays', 'academic-calendar', 'Shaded and not marked')],
      stages: [
        stage('Mark the day', 'attendance', 'Bulk present, then fix exceptions'),
        stage('Add leave', 'leave', 'Approved leave appears as Lv'),
        stage('Run payroll', 'payroll', 'Absent days are deducted'),
      ],
      arrows: ['adjust', 'feed'],
      returnLabel: 'Click the cell again to correct an entry.',
    },
  }),
  entry({
    id: 'payroll', name: 'Payroll', path: '/admin/hr/payroll', permission: 'hr.payroll-runs.view',
    description: 'Runs monthly payroll: calculate payslips, review changes, approve and post to Finance. Pay setup holds scales, salary parts, tax slabs and loans.',
    steps: [
      'Press New run, choose the Month and press Create run.',
      'Press Calculate (or Recalculate) to build payslips.',
      'Check the Changed > 10% list and click a payslip to see earnings and deductions.',
      'Another person presses Approve.',
      'Press Post to Finance to create the draft payroll journal.',
      'For an extra allowance or deduction, open Pay setup, then Salary parts.',
    ],
    note: 'An extra salary part stays when a new pay package is given, until it is ended. Only staff with a salary structure are paid; joiners are prorated and absences deducted. The calculator cannot approve. Approved runs cannot be recalculated.',
    form: {
      sections: [section('New payroll run', [field('Month *', '2026-09')])],
      actions: ['Cancel', 'Create run'],
      data: table(['Month', 'Employees', 'Gross', 'Deductions', 'Income tax', 'Net pay', 'Status'],
        [['September 2026', '64', 'PKR 9,800,000', 'PKR 610,000', 'PKR 720,000', 'PKR 8,470,000', 'Calculated'],
        ['August 2026', '63', 'PKR 9,650,000', 'PKR 600,000', 'PKR 700,000', 'PKR 8,350,000', 'Posted']]),
    },
    flow: {
      needs: [need('Salary structures', 'employees', 'Apply the BPS package per employee'), need('Attendance', 'attendance', 'Absences reduce pay')],
      stages: [
        stage('Calculate', 'payroll', 'Payslips from structures and attendance'),
        stage('Second approval', 'payroll', 'A different user approves'),
        stage('Post to Finance', 'accounting', 'Finance checks and posts the journal'),
      ],
      arrows: ['approve', 'post'],
      returnLabel: 'Recalculate while the run is Draft or Calculated.',
    },
  }),
  entry({
    id: 'appraisals', name: 'Appraisals', path: '/admin/hr/appraisals', permission: 'hr.appraisals.view',
    description: 'Yearly performance reviews with 1–5 ratings for teaching, research, service and conduct.',
    steps: [
      'Press New cycle and enter Code, Year, Name, Opens and Closes.',
      'Choose a Cycle and press New review.',
      'Pick Employee and Reviewer, rate each criterion, add Comments and Outcome.',
      'Press Submit review.',
      'Press Approve on a submitted review.',
      'When every review is approved, press Close cycle.',
    ],
    note: 'Teachers write a self-assessment in their portal while the cycle is open, and you see it in New review. An employee cannot review themselves and has one review per cycle.',
    form: {
      sections: [section('New review', [
        field('Employee *', 'Ayesha Example', 'select'), field('Reviewer *', 'Omar Example', 'select'),
        field('Teaching', '4', 'select'), field('Research', '3', 'select'), field('Service', '4', 'select'), field('Conduct', '5', 'select'),
        field('Comments', 'Strong classroom feedback.', 'area'), field('Outcome', 'Annual increment'),
      ])],
      actions: ['Cancel', 'Submit review'],
      data: table(['Employee', 'Teaching', 'Research', 'Service', 'Conduct', 'Overall', 'Reviewer', 'Status'], [['Ayesha Example', '4', '3', '4', '5', '4.00', 'Omar Example', 'Submitted'],
        ['Hamza Example', '3', '3', '4', '4', '3.50', 'Omar Example', 'Approved']]),
    },
    flow: {
      needs: [need('Employees', 'employees', 'Reviewee and reviewer')],
      stages: [
        stage('Open a cycle', 'appraisals', 'Yearly evaluation window'),
        stage('Submit reviews', 'appraisals', 'Ratings by the reviewer'),
        stage('Approve', 'appraisals', 'Follow up training needs', [link('Training', 'training')]),
      ],
      arrows: ['review', 'approve'],
      returnLabel: 'Check ratings before submitting; there is no edit action.',
    },
  }),
  entry({
    id: 'training', name: 'Training', path: '/admin/hr/training', permission: 'hr.training.view',
    description: 'Manages staff development programmes, seats and nominations.',
    steps: [
      'Press New programme and enter Code, Name, Starts, Ends, Seats and Budget, then Create programme.',
      'Press Nominate, choose Programme and Employee, then press Nominate.',
      'Press Approve or Reject on a nomination.',
      'Press Mark completed when an approved employee finishes.',
    ],
    note: 'Nominations need an open programme with a free seat; nominated, approved and completed all count against capacity.',
    form: {
      sections: [section('New training programme', [
        field('Code *', 'OBE-2027'), field('Provider', 'Example Training Academy'), field('Name *', 'Outcome-based education'),
        field('Starts *', '2027-01-11', 'date'), field('Ends *', '2027-01-15', 'date'), field('Seats *', '20'), field('Budget (PKR)', '150000'),
      ])],
      actions: ['Cancel', 'Create programme'],
      data: table(['Employee', 'Programme', 'Status'], [['Ayesha Example', 'Outcome-based education', 'Nominated'], ['Hamza Example', 'Outcome-based education', 'Approved']]),
    },
    flow: {
      needs: [need('Employees', 'employees', 'Nominees must exist')],
      stages: [
        stage('Add programme', 'training', 'Dates, seats and budget'),
        stage('Nominate', 'training', 'Then approve or reject', [link('Appraisals', 'appraisals')]),
        stage('Complete', 'training', 'Mark approved nominees completed'),
      ],
      arrows: ['nominate', 'attend'],
      returnLabel: 'Reject a nomination before it is completed.',
    },
  }),
  entry({
    id: 'separations', name: 'Separations', path: '/admin/hr/separations', permission: 'hr.separations.view',
    description: 'Handles resignation, retirement or termination: approval, office clearances, settlement estimate and access removal.',
    steps: [
      'Press Start separation, choose Employee, Type, dates and Reason, then Submit request.',
      'Open the request and press Approve or Reject.',
      'Press Clear or Block for each office clearance.',
      'Resolve sections, advising and head posts listed under Impact.',
      'Press Complete separation and type the employee number to confirm.',
    ],
    note: 'Every office must clear. Completion is refused while sections, advisees, head posts or loan balances remain. Access is revoked and ward scholarships end.',
    form: {
      sections: [section('Start separation', [
        field('Employee *', 'Hamza Example', 'select'), field('Type *', 'Resignation', 'select'), field('Request date *', '2026-10-01', 'date'),
        field('Last working day *', '2026-10-31', 'date'), field('Reason *', 'Moving to another city.', 'area'),
      ])],
      actions: ['Cancel', 'Submit request'],
      data: table(['Employee', 'Type', 'Requested', 'Last day', 'Clearance', 'Status'], [['Hamza Example', 'Resigned', '1 Oct 2026', '31 Oct 2026', '2/5', 'Clearing'],
        ['Sana Example', 'Retired', '2 Aug 2026', '30 Sep 2026', '5/5', 'Completed']]),
    },
    flow: {
      needs: [need('Current employee', 'employees', 'Active, on leave or suspended')],
      stages: [
        stage('Request and approve', 'separations', 'Approval starts clearance'),
        stage('Clear offices', 'separations', 'Hand over classes and posts', [link('Class sections', 'class-sections')]),
        stage('Complete', 'accounting', 'Draft settlement journal for Finance', [link('Users', 'users')]),
      ],
      arrows: ['clear', 'settle'],
      returnLabel: 'Reject a request before approval if raised in error.',
    },
  }),
  entry({
    id: 'hr-setup', name: 'HR setup', path: '/admin/hr/setup', permission: 'hr.setup.view',
    description: 'Maintains designations, with BPS grade and teaching load limit, and leave types.',
    steps: [
      'Press Add designation and enter Code, Title, Category, BPS grade and Minimum qualification.',
      'For teaching designations set Max credit hours a term.',
      'Use Edit on a row to change or deactivate a designation.',
      'Press Add leave type and enter Code, Days a year, Name and carry forward.',
      'Open Pay setup for pay scales and tax slabs.',
    ],
    note: 'Teaching designations make holders faculty. The load limit is checked when a section is assigned. Joiners get prorated leave.',
    form: {
      sections: [section('Add designation', [
        field('Code *', 'ASST_PROF'), field('Title *', 'Assistant Professor'), field('Category *', 'Teaching', 'select'),
        field('BPS grade', 'BPS-19'), field('Max credit hours a term', '12'), field('Status', 'Active', 'select'), field('Minimum qualification', 'PhD'),
      ])],
      actions: ['Cancel', 'Save'],
      data: table(['Code', 'Title', 'Category', 'BPS', 'Max credit hours / term', 'Minimum qualification', 'Status'],
        [['ASST_PROF', 'Assistant Professor', 'Teaching', 'BPS-19', '12', 'PhD', 'Active'], ['ACC_OFF', 'Accounts Officer', 'Non-teaching', 'BPS-17', '—', 'Bachelor’s degree', 'Active']]),
    },
    flow: {
      needs: [need('HR setup access', 'roles', 'Permission to add and change')],
      stages: [
        stage('Define setup', 'hr-setup', 'Designations and leave types'),
        stage('Add employees', 'employees', 'Pick a designation', [link('Recruitment', 'recruitment')]),
        stage('Use limits', 'class-sections', 'Teaching load and leave balances', [link('Leave', 'leave')]),
      ],
      arrows: ['assign', 'enforce'],
      returnLabel: 'Edit a designation; set it Inactive to stop new use.',
    },
  }),
];
