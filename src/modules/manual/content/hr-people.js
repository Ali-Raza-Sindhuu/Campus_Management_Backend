import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'hr-dashboard', name: 'HR overview', path: '/admin/hr', permission: 'hr.employees.view',
    description: 'Shows headcount, today’s attendance, vacancies, last payroll and items needing attention. The page is read-only.',
    steps: [
      'Check the Today ring, and use Open register to see attendance.',
      'Click Headcount, On leave today, Open vacancies or Last payroll to open that page.',
      'Switch Headcount by department between All and Faculty.',
      'Open items under Needs attention: leave requests, ending contracts and open onboarding.',
      'Use Leave requests or New employee at the top.',
    ],
    note: 'Figures come from the other HR pages; nothing is edited here.',
    form: {
      sections: [section('Headcount by department', [field('Measure', 'All', 'select')])],
      actions: ['Leave requests', 'New employee'],
      data: table(['Department', 'Employees'], [['Department of Computer Science', '34'], ['Department of Management', '21'], ['Registrar Office', '9']]),
    },
    flow: {
      needs: [need('Employee records', 'employees', 'Headcount comes from these')],
      stages: [
        stage('Keep records', 'employees', 'Personal and job details'),
        stage('Review overview', 'hr-dashboard', 'Spot what needs attention'),
        stage('Act on alerts', 'leave', 'Review leave, contracts and joiners', [link('Contracts', 'contracts'), link('Onboarding', 'onboarding')]),
      ],
      arrows: ['summarise', 'act'],
      returnLabel: 'Open the linked page to correct any figure.',
    },
  }),
  entry({
    id: 'employees', name: 'Employees', path: '/admin/hr/employees', permission: 'hr.employees.view',
    description: 'The directory of faculty and staff; open a row for the service record, teaching load, leave, attendance and pay.',
    steps: [
      'Search by name, employee no. or email, or filter by group, Department, Designation, Type and Status.',
      'Press New employee, fill Personal, Job, Qualifications, Experience and Bank & pay, then Create employee.',
      'Click a row to open the profile and use Edit.',
      'On the profile use Appoint as head, Suspend, Reinstate or Start separation when offered.',
      'Press Export CSV to download the listed employees.',
    ],
    note: 'CNIC must be unique, is shown masked and cannot be edited. Age must be at least 18. New employees start in onboarding until the account is activated.',
    form: {
      sections: [
        section('Personal', [field('Full name *', 'Ayesha Example'), field('Father’s name *', 'Imran Example'), field('CNIC *', '00000-0000000-0'), field('Date of birth *', '1992-04-12', 'date'),
          field('Gender *', 'Female', 'select'), field('Mobile *', '0300-0000000'), field('Email *', 'ayesha@example.com')]),
        section('Job', [field('Department / office *', 'CS · Computer Science', 'select'), field('Designation *', 'Lecturer (BPS-18)', 'select'), field('Employment type *', 'Contract', 'select'),
          field('Joining date *', '2026-09-01', 'date')]),
      ],
      actions: ['Cancel', 'Create employee'],
      data: table(['Employee', 'Department', 'Designation', 'Type', 'Joined', 'Portal', 'Status'], [['Ayesha Example', 'CS', 'Lecturer', 'Contract', '1 Sep 2026', 'No account', 'Onboarding'],
        ['Omar Example', 'MGT', 'Assistant Professor', 'Permanent', '3 Feb 2021', 'Account active', 'Active']]),
    },
    flow: {
      needs: [need('Departments', 'departments', 'Each employee has a department'), need('Designations', 'hr-setup', 'Teaching ones make faculty')],
      stages: [
        stage('Create record', 'employees', 'Directly or by hiring a candidate', [link('Recruitment', 'recruitment')]),
        stage('Onboard', 'onboarding', 'Joining checklist, then portal account'),
        stage('Manage service', 'employees', 'Contracts, leave and pay', [link('Contracts', 'contracts'), link('Separations', 'separations')]),
      ],
      arrows: ['onboard', 'activate'],
      returnLabel: 'Use Edit on the profile to correct details.',
    },
  }),
  entry({
    id: 'recruitment', name: 'Recruitment', path: '/admin/hr/recruitment', permission: 'hr.recruitment.view',
    description: 'Advertises vacancies on the careers page, moves candidates through selection stages and hires them into onboarding.',
    steps: [
      'Press New vacancy, fill Title, Department, Designation, Posts, Closing date and Description, then Save.',
      'Press Publish to show it on the careers page; Close stops it.',
      'Click a vacancy to see its pipeline and open a candidate.',
      'Move to the next stage: interview needs a date, selected needs a board score, offered needs salary and joining date.',
      'For an offered candidate choose Reply by and press Create link, then Copy link, and send it. The candidate accepts or declines on that page.',
      'Use Reject with a reason, or press Hire for an offered candidate and add father’s name, date of birth and gender.',
    ],
    note: 'An offer link is shown only once; New link closes the old one. Stages cannot be skipped or reversed. A closed vacancy cannot be edited or re-published. It closes automatically once all posts are filled.',
    form: {
      sections: [section('Vacancy', [
        field('Title *', 'Lecturer — Software Engineering'), field('Department *', 'CS · Computer Science', 'select'), field('Designation *', 'Lecturer (BPS-18)', 'select'),
        field('Employment type *', 'Permanent', 'select'), field('Posts *', '2'), field('Closing date *', '2026-10-15', 'date'), field('Description *', 'Teach core software courses.', 'area'),
          field('Requirements', 'MS in Computer Science', 'area', 'One per line'),
      ])],
      actions: ['Cancel', 'Save'],
      data: table(['Vacancy', 'Type', 'Posts', 'Applicants', 'Closes', 'Status'], [['Lecturer — Software Engineering', 'Permanent', '0/2', '14', '15 Oct 2026', 'Published'],
        ['Lab Engineer', 'Contract', '0/1', '0', '30 Oct 2026', 'Draft']]),
    },
    flow: {
      needs: [need('Departments', 'departments', 'Vacancy department'), need('Designations', 'hr-setup', 'Post and BPS grade')],
      stages: [
        stage('Publish vacancy', 'recruitment', 'Shown on the careers page'),
        stage('Select candidates', 'recruitment', 'Shortlist, interview, select, offer'),
        stage('Hire', 'onboarding', 'Creates the employee and checklist', [link('Employees', 'employees')]),
      ],
      arrows: ['apply', 'hire'],
      returnLabel: 'Stages only move forward; reject a candidate with a reason.',
    },
  }),
  entry({
    id: 'onboarding', name: 'Onboarding', path: '/admin/hr/onboarding', permission: 'hr.onboarding.view',
    description: 'Tracks joining checklists for new hires and opens their portal account once the required items are done.',
    steps: [
      'Choose In progress or All and click a new hire’s card.',
      'Press Mark done on each checklist item, Skip an optional one, or Undo.',
      'When the required items are done, press Activate account.',
      'Give the sign-in name and temporary password to the employee in person.',
    ],
    note: 'Joining report, signed appointment letter and medical certificate are required and cannot be skipped. The temporary password is shown only once.',
    form: {
      sections: [section('Joining checklist', [
        field('Joining report received', 'Yes', 'check'), field('Signed appointment letter on file', 'Yes', 'check'),
        field('Medical fitness certificate', 'No', 'check'), field('Degrees verified (HEC attested)', 'No', 'check'),
      ])],
      actions: ['Close', 'Activate account'],
      data: table(['Employee', 'Designation', 'Joined', 'Progress', 'Status'], [['Ayesha Example', 'Lecturer', '1 Sep 2026', '2 of 9 done', 'Onboarding'],
        ['Hamza Example', 'Lab Engineer', '15 Aug 2026', '7 of 9 done', 'Onboarding']]),
    },
    flow: {
      needs: [need('New employee', 'employees', 'Created directly or by hiring')],
      stages: [
        stage('Join', 'recruitment', 'A hire or new record opens a checklist', [link('New employee', 'employees')]),
        stage('Complete checklist', 'onboarding', 'Required items unlock activation'),
        stage('Activate account', 'onboarding', 'Employee becomes active', [link('Users', 'users')]),
      ],
      arrows: ['check', 'activate'],
      returnLabel: 'Use Undo to reopen a checklist item.',
    },
  }),
  entry({
    id: 'contracts', name: 'Contracts', path: '/admin/hr/contracts', permission: 'hr.contracts.view',
    description: 'The register of appointment contracts, with warnings for those ending within 60 days.',
    steps: [
      'Choose Active, Ending ≤ 60 days or All.',
      'Press New contract, choose Employee, Contract type, Starts on and Ends on, then Save contract.',
      'From the row menu choose "Renew" on a contract with an end date to start a new one the next day.',
      'Choose "End early", or "Mark as ended" once the end date has passed, and confirm.',
    ],
    note: 'Fixed-term and visiting contracts need an end date; visiting runs at most six months. An employee cannot have overlapping active contracts.',
    form: {
      sections: [section('New contract', [
        field('Employee *', 'Ayesha Example', 'select'), field('Contract type *', 'Fixed term', 'select'),
        field('Starts on *', '2026-09-01', 'date'), field('Ends on *', '2027-08-31', 'date'),
      ])],
      actions: ['Cancel', 'Save contract'],
      data: table(['Employee', 'Department', 'Contract', 'From', 'To', 'Status'], [['Ayesha Example', 'Computer Science', 'Fixed term', '1 Sep 2026', '31 Aug 2027', 'Active'],
        ['Hamza Example', 'Electrical', 'Visiting', '1 Sep 2026', '31 Jan 2027', 'Active']]),
    },
    flow: {
      needs: [need('Employee record', 'employees', 'A contract belongs to an employee')],
      stages: [
        stage('Record contract', 'contracts', 'Type and period of appointment'),
        stage('Watch expiry', 'hr-dashboard', 'Warnings 60 days before the end'),
        stage('Renew or end', 'contracts', 'Renew it, or end it', [link('Separations', 'separations')]),
      ],
      arrows: ['monitor', 'decide'],
      returnLabel: 'End a wrong contract, then record the correct one.',
    },
  }),
];
