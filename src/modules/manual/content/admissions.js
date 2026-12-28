import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'admissions-overview', name: 'Admissions overview', path: '/admin/admissions', permission: 'admissions.cycles.view',
    description: 'Shows how an admission cycle is doing: applications by stage, seats filled, applications per programme and the scrutiny queue.',
    steps: [
      'Choose a cycle, or keep "Latest cycle".',
      'Read the counts and click a card to open applications, scrutiny or offers.',
      'Switch Days, Weeks or Months to change the period of the charts.',
      'Click an application in the scrutiny queue to open it, or "Manage cycles" to change cycles.',
    ],
    note: 'This page is read-only.',
    form: {
      sections: [section('Filters', [field('Admission cycle', 'FA27 · Fall 2027 Admissions', 'select'), field('Period', 'Days', 'select')])],
      actions: [],
      data: table(['Programme', 'Applications'], [['BS Computer Science', '214'], ['BBA', '126']]),
    },
    flow: {
      needs: [need('An admission cycle', 'cycles-seats', 'The figures belong to a cycle')],
      stages: [
        stage('Watch the funnel', 'admissions-overview', 'See where applicants are waiting'),
        stage('Work the queue', 'scrutiny-queue', 'Check documents and eligibility', [link('All applications', 'applications')]),
        stage('Fill the seats', 'offers-enrollment', 'Offers and confirmed enrolments', [link('Merit lists', 'merit-lists')]),
      ],
      arrows: ['review', 'offer'],
      returnLabel: 'Change the cycle or period to compare',
    },
  }),
  entry({
    id: 'applications', name: 'Applications', path: '/admin/admissions/applications', permission: 'admissions.applications.view',
    description: 'Lists every application, online or walk-in, and opens each one for review, fee payment and decisions.',
    steps: [
      'Search by application number or applicant, or use "Filters" and the date range.',
      'Switch between "Table" and "Board", or click "Export CSV".',
      'Click "Walk-in application" to record a person at the counter, then click "Record application".',
      'Click the applicant to review. Use "Start scrutiny", "Verify" or "Reject" on documents, and "Mark paid" on a challan.',
      'Decide with "Mark eligible", "Mark ineligible", "Request correction" or "Withdraw".',
    ],
    note: 'One application per CNIC in a cycle, and the cycle must be open. Eligibility needs every required document verified, the processing fee paid and at least one programme preference meeting its rules. A fee payment cannot be undone. Withdrawing revokes any live offer and cannot be undone.',
    form: {
      sections: [
        section('Walk-in application: applicant', [field('Full name *', 'Ayesha Example'), field('CNIC / B-form *', '00000-0000000-0'), field('Date of birth *', '4 May 2009', 'date'), field('Mobile *', '0300 0000000')]),
        section('Programmes and counter', [field('Programme preference 1 *', 'BSCS · BS Computer Science', 'select'), field('Quota *', 'Open merit', 'select'),
          field('Processing fee', 'Fee received at the counter', 'select'), field('Counter receipt no. *', 'RCPT-000123'), field('Original CNIC seen', 'Yes', 'check')]),
      ],
      actions: ['Cancel', 'Record application'],
      data: table(['Applicant', 'First choice', 'Quota', 'Submitted', 'Fee', 'Documents', 'Status'], [
        ['Ayesha Example', 'BS Computer Science', 'Open merit', '4 Jun 2027', 'Paid', '3 of 4', 'Under scrutiny'],
        ['Bilal Sample', 'BBA', 'Open merit', '5 Jun 2027', 'Unpaid', '0 of 4', 'Submitted'],
      ]),
    },
    flow: {
      needs: [need('Open cycle', 'cycles-seats', 'With programmes and seats'), need('Admissions setup', 'admissions-setup', 'Quotas and required documents')],
      stages: [
        stage('Application arrives', 'applications', 'Online or recorded at the counter', [link('From leads', 'leads')]),
        stage('Scrutiny', 'scrutiny-queue', 'Documents, fee and eligibility rules'),
        stage('Test and merit', 'merit-lists', 'Eligible applicants compete for seats', [link('Admission tests', 'admission-tests'), link('Interviews', 'interviews')]),
      ],
      arrows: ['submitted', 'eligible'],
      returnLabel: 'Request correction, then record the resubmission',
    },
  }),
  entry({
    id: 'scrutiny-queue', name: 'Scrutiny queue', path: '/admin/admissions/scrutiny', permission: 'admissions.scrutiny.view',
    description: 'Steps through applications that are under scrutiny, one at a time, so you can pass them or ask for a correction.',
    steps: [
      'Pick an application on the left, or move with J and K (or "Previous" and "Next").',
      'Click "Open full review" to verify documents and record the fee.',
      'Click "Mark eligible" (V) when everything is in order.',
      'Or click "Request correction" (R).',
    ],
    note: 'Only applications under scrutiny appear; start scrutiny from the application first. Marking eligible is refused until required documents are verified, the fee is paid and a preference meets its rules. "Request correction" here sends a general note; use the full review to write your own.',
    form: {
      sections: [section('Application under review', [field('Applicant', 'Ayesha Example', 'readonly'), field('Fee status', 'Paid', 'readonly'), field('Documents verified', '4 of 4', 'readonly'), field('Quota', 'Open merit', 'readonly')])],
      actions: ['Open full review', 'Request correction (R)', 'Mark eligible (V)'],
      data: table(['Application no.', 'Applicant', 'Programme', 'Documents pending'], [['APP-FA27-00012', 'Ayesha Example', 'BSCS', '0'], ['APP-FA27-00018', 'Hamza Sample', 'BBA', '2']]),
    },
    flow: {
      needs: [need('Started scrutiny', 'applications', 'Use "Start scrutiny" on the application')],
      stages: [
        stage('Check documents', 'scrutiny-queue', 'Originals and fee payment', [link('Full review', 'applications')]),
        stage('Decide', 'scrutiny-queue', 'Eligible or send for correction'),
        stage('Join test or merit', 'admission-tests', 'Eligible applicants move on', [link('Merit lists', 'merit-lists')]),
      ],
      arrows: ['verified', 'eligible'],
      returnLabel: 'Send for correction; it returns when resubmitted',
    },
  }),
  entry({
    id: 'admission-tests', name: 'Admission tests', path: '/admin/admissions/tests', permission: 'admissions.tests.view',
    description: 'Schedules test sessions, seats eligible applicants, records marks and publishes results.',
    steps: [
      'Click "Create session", choose the cycle, name, date, duration and rooms, then click "Create session".',
      'Click "Manage" on the session, then "Allocate candidates".',
      'Click "Publish roll slips".',
      'Enter attendance and marks (or "Import CSV" with a rollNo column) and click "Save marks".',
      'Click "Verify marks", then "Publish results".',
    ],
    note: 'Rooms must be free and within exam capacity. Only eligible applicants of programmes that require a test are seated, and they must all fit. Marks are 0 to 100. Every candidate needs attendance, and present candidates need marks, before verification. Results must be verified before publishing.',
    form: {
      sections: [section('Create test session', [
        field('Admission cycle *', 'FA27 · Fall 2027 Admissions', 'select'), field('Session name *', 'Entry Test A'), field('Date & time *', '18 Jul 2027, 10:00 AM', 'date'),
        field('Duration (minutes) *', '120'), field('Venue room', 'Main Block · EX-101 · 60 exam seats', 'select'), field('Seat capacity', '60'),
      ])],
      actions: ['Cancel', 'Create session'],
      data: table(['Session', 'Cycle', 'Date & time', 'Candidates', 'Capacity', 'Status'], [['Entry Test A', 'FA27', '18 Jul 2027 · 10:00 AM', '54', '60', 'Allocated'], ['Entry Test B', 'FA27', '19 Jul 2027 · 10:00 AM', '0', '60', 'Scheduled']]),
    },
    flow: {
      needs: [need('Eligible applicants', 'scrutiny-queue', 'Passed scrutiny'), need('Exam rooms', 'rooms', 'Rooms with exam capacity')],
      stages: [
        stage('Schedule', 'admission-tests', 'Session, rooms and candidates'),
        stage('Mark and verify', 'admission-tests', 'Attendance and marks for every candidate'),
        stage('Rank on merit', 'merit-lists', 'Published test marks count', [link('Interviews', 'interviews')]),
      ],
      arrows: ['sat', 'published'],
      returnLabel: 'Save corrected marks before you verify them',
    },
  }),
  entry({
    id: 'interviews', name: 'Interviews', path: '/admin/admissions/interviews', permission: 'admissions.interviews.view',
    description: 'Schedules interview slots for eligible applicants with a panel, and records scores.',
    steps: [
      'Click "Schedule interview" and choose the cycle and programme.',
      'Tick the applicants, set date and time, slot length, room (or online link) and panel members, then click "Schedule".',
      'Use "Calendar" or "List" and filter by Cycle.',
      'In "List", enter a score from 0 to 100 for each criterion and click "Save scores".',
    ],
    note: 'Only eligible applicants can be scheduled. Panel members must be active employees with a portal account. Several applicants get back-to-back slots. A booked room is refused. The interview score is the average of the criteria; fill every one, because a blank is saved as 0.',
    form: {
      sections: [section('Schedule interviews', [
        field('Admission cycle *', 'FA27 · Fall 2027 Admissions', 'select'), field('Programme *', 'BSCS · BS Computer Science', 'select'), field('Eligible applications *', 'APP-FA27-00012 Ayesha Example', 'select'),
        field('Date & time *', '24 Jul 2027, 9:00 AM', 'date'), field('Slot length (minutes) *', '20'), field('Room', 'Main Block · R-204', 'select'), field('Panel members *', 'Dr Sample', 'select'),
      ])],
      actions: ['Cancel', 'Schedule'],
      data: table(['Time', 'Applicant', 'Programme', 'Room', 'Status'], [['24 Jul 2027, 9:00 AM', 'Ayesha Example', 'BSCS', 'R-204', 'scheduled'], ['24 Jul 2027, 9:20 AM', 'Bilal Sample', 'BSCS', 'R-204', 'scored']]),
    },
    flow: {
      needs: [need('Eligible applicants', 'scrutiny-queue', 'Passed scrutiny'), need('Panel staff', 'employees', 'Active, with a portal account')],
      stages: [
        stage('Schedule slots', 'interviews', 'Panel, time and room', [link('Rooms', 'rooms')]),
        stage('Score', 'interviews', 'Four criteria, averaged'),
        stage('Rank on merit', 'merit-lists', 'Scored interviews count'),
      ],
      arrows: ['held', 'scored'],
      returnLabel: 'Save the scores again to correct them',
    },
  }),
  entry({
    id: 'merit-lists', name: 'Merit lists', path: '/admin/admissions/merit-lists', permission: 'admissions.merit-runs.view',
    description: 'Ranks eligible applicants per programme and quota, shows the score parts, and publishes the list.',
    steps: [
      'Choose the cycle, programme and quota.',
      'Click "Calculate & save draft".',
      'Click "Review" to check positions, aggregates, components and the cut-off.',
      'Click "Publish" when correct.',
    ],
    note: 'The programme needs a merit formula. A test or interview programme ranks only applicants with published marks or a score. Offers go down to the number of free quota seats and about as many again are waitlisted. One draft per programme and quota at a time. A published list is shown to applicants.',
    form: {
      sections: [section('Run merit', [field('Admission cycle', 'FA27', 'select'), field('Programme', 'BSCS · BS Computer Science', 'select'), field('Quota type', 'Open merit', 'select'), field('Formula', 'matric: 10% · intermediate: 40% · test: 50%', 'readonly')])],
      actions: ['Calculate & save draft'],
      data: table(['Pos', 'Application', 'Applicant', 'Aggregate', 'Components', 'Decision'], [
        ['1', 'APP-FA27-00012', 'Ayesha Example', '86.400', 'matric: 90, intermediate: 85, test: 86', 'Offer'],
        ['2', 'APP-FA27-00021', 'Hamza Sample', '79.150', 'matric: 80, intermediate: 79, test: 78', 'Waitlist'],
      ]),
    },
    flow: {
      needs: [need('Cycle seats', 'cycles-seats', 'Quota seats and merit formula'), need('Test results', 'admission-tests', 'If the programme requires a test'), need('Interview scores', 'interviews', 'If an interview is required')],
      stages: [
        stage('Calculate draft', 'merit-lists', 'Weighted score with tie breakers', [link('Formulas', 'admissions-setup')]),
        stage('Publish list', 'merit-lists', 'Applicants can see it'),
        stage('Issue offers', 'offers-enrollment', 'To those above the cut-off'),
      ],
      arrows: ['reviewed', 'published'],
      returnLabel: 'After declines or expiries, run the next list',
    },
  }),
  entry({
    id: 'offers-enrollment', name: 'Offers & enrollment', path: '/admin/admissions/offers', permission: 'admissions.offers.view',
    description: 'Issues offers from published merit lists, records responses and fees, and turns confirmed applicants into students.',
    steps: [
      'Choose the cycle, a published merit list and the offer expiry, then click "Issue offers".',
      'For a person at the counter, use the "Record acceptance at the counter" icon.',
      'Click "Mark paid" for the admission fee.',
      'Use the "Confirm enrollment" tick icon to create the student record.',
      'Use the other icons to "Extend expiry" or "Revoke offer". Pick a programme under seat ledger to see seats.',
    ],
    note: 'Offers go only to those above the cut-off, each with an admission-fee challan. Enrolment needs acceptance, a paid fee, all required documents verified and an intake batch for the programme and term. Unanswered offers expire and free the seat. Only issued or accepted offers can be extended.',
    form: {
      sections: [section('Issue offers', [field('Admission cycle', 'FA27 · Fall 2027 Admissions', 'select'), field('Published merit list', 'BSCS · Open merit · merit list 1', 'select'), field('Offer expiry', '10 Aug 2027, 5:00 PM', 'date')])],
      actions: ['Issue offers'],
      data: table(['Offer', 'Applicant', 'Admission fee', 'Intake batch', 'Status'], [['O-FA27-000021', 'Ayesha Example', 'PKR 125,000 paid', 'BSCS-FA27', 'fee paid'], ['O-FA27-000022', 'Hamza Sample', 'PKR 125,000 unpaid', 'BSCS-FA27', 'issued']]),
    },
    flow: {
      needs: [need('Published merit list', 'merit-lists', 'Offers come from it'), need('Intake batch', 'batches', 'Needed to confirm enrolment')],
      stages: [
        stage('Issue offers', 'offers-enrollment', 'Seat held and fee challan made'),
        stage('Accept and pay', 'offers-enrollment', 'Online or at the counter'),
        stage('Become a student', 'all-students', 'Confirm enrolment creates record and login', [link('Term activation', 'term-activation')]),
      ],
      arrows: ['issued', 'confirmed'],
      returnLabel: 'Revoke an offer to free its seat',
    },
  }),
  entry({
    id: 'grievances', name: 'Grievances', path: '/admin/admissions/grievances', permission: 'admissions.grievances.view',
    description: 'Complaints that applicants send from the tracking page or tell at the counter, with your answers.',
    steps: [
      'Choose Open, In review, Resolved or All statuses.',
      'Read the complaint and write the "Applicant response".',
      'Add an "Internal note" if needed.',
      'Click "Save response" to keep it in review, or "Resolve grievance" to close it.',
      'For a complaint at the counter, click "New grievance" and enter the application number.',
    ],
    note: 'The applicant reads the response on the public tracking page; the internal note is for staff only.',
    form: {
      sections: [section('APP-FA27-00012 · Ayesha Example', [
        field('Complaint', 'My test marks look lower than expected.', 'readonly'), field('Applicant response', 'We rechecked your paper and the marks are correct.', 'area'), field('Internal note', 'Paper rechecked by test office.', 'area'),
      ])],
      actions: ['Save response', 'Resolve grievance'],
      data: table(['Applicant', 'Category', 'Submitted', 'Status'], [['Ayesha Example', 'Test result', '22 Jul 2027', 'open'], ['Bilal Sample', 'Fee', '20 Jul 2027', 'in review']]),
    },
    flow: {
      needs: [need('An application', 'applications', 'Grievances belong to applications')],
      stages: [
        stage('Applicant raises', 'grievances', 'From the tracking page, or recorded at the counter'),
        stage('Review', 'grievances', 'Check records and draft a reply', [link('Open applications', 'applications')]),
        stage('Resolve', 'grievances', 'Reply is visible to the applicant'),
      ],
      arrows: ['received', 'answered'],
      returnLabel: 'Keep it in review with Save response until settled',
    },
  }),
  entry({
    id: 'leads', name: 'Leads', path: '/admin/admissions/leads', permission: 'admissions.leads.view',
    description: 'Follows up website and walk-in inquiries on a pipeline board or list.',
    steps: [
      'Click "Add lead", fill in name, email, phone and source, then click "Create lead".',
      'Switch between "Board" and "List", search or filter by Status.',
      'Change the status dropdown on a card or row to move the lead.',
    ],
    note: 'A lead moves forward only: new to contacted or lost; contacted to interested, applied or lost; interested to applied or lost; applied to lost; lost back to new. Other moves are refused. Changing a lead to applied does not create an application.',
    form: {
      sections: [section('Add admissions lead', [
        field('Applicant name *', 'Sara Sample'), field('Email *', 'sara.sample@example.com'), field('Phone *', '0300 0000000'), field('City', 'Lahore'),
        field('Programme of interest', 'BSCS · BS Computer Science', 'select'), field('Source', 'walk in', 'select'), field('Assigned to', 'Unassigned', 'select'), field('Notes', 'Asked about scholarships.', 'area'),
      ])],
      actions: ['Cancel', 'Create lead'],
      data: table(['Applicant', 'Email', 'Programme', 'Source', 'Pipeline status'], [['Sara Sample', 'sara.sample@example.com', 'BSCS', 'walk in', 'new'], ['Umar Example', 'umar.example@example.com', 'BBA', 'website', 'contacted']]),
    },
    flow: {
      needs: [need('Programmes', 'programmes', 'To record the programme of interest')],
      stages: [
        stage('Inquiry arrives', 'leads', 'Website form or added by staff'),
        stage('Follow up', 'leads', 'Contacted, then interested'),
        stage('Applies', 'applications', 'The application is recorded separately'),
      ],
      arrows: ['contact', 'apply'],
      returnLabel: 'A lost lead can be moved back to new',
    },
  }),
  entry({
    id: 'cycles-seats', name: 'Cycles & seats', path: '/admin/admissions/cycles', permission: 'admissions.cycles.view',
    description: 'Creates admission cycles and sets the programmes, seats, quotas, rules and merit formulas for each.',
    steps: [
      'Click "Create cycle", enter code, name, intake term, dates and fees, then click "Create cycle".',
      'Click the cycle, then "Add programme".',
      'Set total seats, eligibility rules, merit formula, test or interview and quota seats. Click "Save programme seats".',
      'Back on the list, choose "Open for applications" from the row menu. Later close it, then archive it.',
    ],
    note: 'The cycle code must be unique and the closing time after the opening time. Seats can change only while the cycle is a draft, and quota seats cannot exceed the total. Opening needs at least one programme and a future closing date.',
    form: {
      sections: [section('Create admission cycle', [
        field('Cycle code *', 'FA27'), field('Cycle name *', 'Fall 2027 Admissions'), field('Intake term *', 'FA27 · Fall 2027', 'select'),
        field('Opens *', '1 Jun 2027, 9:00 AM', 'date'), field('Closes *', '10 Jul 2027, 5:00 PM', 'date'), field('Processing fee (PKR) *', '2000'), field('Admission fee (PKR) *', '125000'),
      ])],
      actions: ['Cancel', 'Create cycle'],
      data: table(['Cycle', 'Applications', 'Programmes', 'Seats', 'Status'], [['Fall 2027 Admissions', '1 Jun – 10 Jul 2027', '6', '420', 'draft'], ['Spring 2027 Admissions', '1 Dec – 10 Jan 2027', '3', '120', 'closed']]),
    },
    flow: {
      needs: [need('Intake term', 'years-terms', 'The cycle admits into a term'), need('Active programmes', 'programmes', 'Only active ones can be offered'), need('Admissions setup', 'admissions-setup', 'Quotas, rules and formulas')],
      stages: [
        stage('Create cycle', 'cycles-seats', 'Dates and fees, saved as draft'),
        stage('Add seats and open', 'cycles-seats', 'Programmes, quotas and rules'),
        stage('Take applications', 'applications', 'Online and walk-in while open'),
      ],
      arrows: ['draft', 'opened'],
      returnLabel: 'Seats are locked once opened, so check before opening',
    },
  }),
  entry({
    id: 'admissions-setup', name: 'Admissions setup', path: '/admin/admissions/setup', permission: 'admissions.setup.view',
    description: 'Maintains quota types, eligibility rules, merit formulas and required documents used by admission cycles.',
    steps: [
      'Open the tab: Quota types, Eligibility rules, Merit formulas or Document types.',
      'Fill in the form on the right and click "Save".',
      'Click "Edit" on a record, change it and click "Update".',
      'Only quota types can be removed, with "Delete". Untick "Active" to retire a quota type or merit formula.',
    ],
    note: 'A quota already used in seats or applications cannot be deleted. A rule set needs at least one rule. Aim for merit weights that total 100%: the page shows the total. "Mandatory for submission" documents must be verified before an applicant can be marked eligible.',
    form: {
      sections: [section('Add merit formula', [
        field('Formula name *', 'Standard undergraduate merit'), field('Matric %', '10'), field('Intermediate %', '40'), field('Entry test %', '50'), field('Interview %', '0'),
        field('Tie breakers', 'intermediate, test', 'text', 'Comma-separated priority order'), field('Active', 'Yes', 'check'),
      ])],
      actions: ['Clear', 'Save'],
      data: table(['Name', 'Weights', 'Tie-break', 'Status'], [['Standard undergraduate merit', 'matric 10, intermediate 40, test 50', 'intermediate, test', 'active'], ['Management merit', 'intermediate 50, test 30, interview 20', 'test', 'active']]),
    },
    flow: {
      needs: [need('Programmes', 'programmes', 'What the rules will apply to')],
      stages: [
        stage('Define records', 'admissions-setup', 'Quotas, rules, formulas, documents'),
        stage('Attach to a cycle', 'cycles-seats', 'Chosen per programme'),
        stage('Used in review', 'applications', 'Documents and eligibility checks', [link('Merit lists', 'merit-lists')]),
      ],
      arrows: ['chosen', 'applied'],
      returnLabel: 'Edit a record to correct it',
    },
  }),
];
