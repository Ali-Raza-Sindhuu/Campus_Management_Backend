import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'all-students', name: 'All students', path: '/admin/students', permission: 'students.students.view',
    description: 'The list of every student record, with counts and filters. Opening a row shows the full student record.',
    steps: [
      'Search by name, registration number, father name or email, or filter by Programme, Batch, Status, Standing and Holds.',
      'Click a row to open the record and its tabs: Overview, Academic, Attendance, Finance, Requests & discipline, History.',
      'To add a transfer-in or special case, click "Add student", fill the form and click "Add student" again.',
      'Note the username and one-time password shown on the new record; the password is not shown again.',
      'On a record use "Edit", "Change status", "Place hold", "Issue ID card" or, on probation, "Decide standing".',
    ],
    note: 'Students from Admissions are created automatically at enrolment. A CNIC and email cannot be shared. Programme and batch change only by transfer. A HOD or Dean sees only their own departments. Each action needs its own permission.',
    form: {
      sections: [
        section('Identity', [field('Full name *', 'Ayesha Example'), field('Father’s name *', 'Imran Example'), field('CNIC / B-form', '35202-1234567-1', 'text', 'Stored encrypted; must be unique'), field('Date of birth', '2005-04-12', 'date'), field('Gender', 'Female', 'select')]),
        section('Contact', [field('Personal email *', 'ayesha@example.com'), field('Mobile', '0300-1234567'), field('Address', 'House 1, Example Road, Lahore', 'area')]),
        section('Programme', [field('Programme *', 'BSCS · Computer Science', 'select'), field('Intake term *', 'FA26 · Fall 2026', 'select'), field('Batch', 'BSCS-FA26', 'select'), field('Section', 'A', 'select')]),
        section('Guardian', [field('Name', 'Imran Example'), field('Relation', 'Father', 'select'), field('Mobile', '0301-7654321'), field('Reason for manual entry', 'Transfer from another university')]),
      ],
      actions: ['Cancel', 'Add student'],
      data: table(['Reg no', 'Student', 'Programme', 'Batch / section', 'Sem', 'CGPA', 'Standing', 'Holds', 'Status'], [
        ['NBU-FA26-500001', 'Ayesha Example', 'BSCS', 'BSCS-FA26 · A', '1', '0.00', 'Good', '0', 'Active'],
        ['NBU-FA24-000114', 'Bilal Sample', 'BBA', 'BBA-FA24 · B', '5', '1.86', 'Probation', '1', 'Active'],
      ]),
    },
    flow: {
      needs: [need('Programme', 'programmes', 'Every student belongs to one'), need('Intake term', 'years-terms', 'Required when adding a student'), need('Batch and sections', 'batches', 'Optional when adding')],
      stages: [
        stage('Record created', 'offers-enrollment', 'At enrolment, by import or by "Add student"', [link('Import many', 'import-students')]),
        stage('Term activated', 'term-activation', 'Sets the semester number before registration', [link('Registration', 'enrollments')]),
        stage('Student served', 'all-students', 'Holds, cards, requests and status on one record', [link('Holds', 'holds'), link('ID cards', 'id-cards'), link('Requests', 'requests')]),
      ],
      arrows: ['activate', 'manage'],
      returnLabel: 'Correct details with "Edit"; change status only with a recorded reason',
    },
  }),
  entry({
    id: 'term-activation', name: 'Term activation', path: '/admin/students/term-activation', permission: 'students.term-activation.view',
    description: 'Activates continuing students for a term before registration opens, and shows who is skipped and why.',
    steps: [
      'Choose the Term, then narrow by Programme or Batch if you wish.',
      'Check the "Will be activated" list and the semester number each student will be in.',
      'Read the reason beside each name in the "Skipped" list and fix it where possible.',
      'Click "Activate N students" to activate everyone in the eligible list.',
    ],
    note: 'Skipped: already activated, term frozen, not active (on leave, suspended), dismissal recommended, later intake, or past the maximum duration. Activating needs the create permission. Frozen terms do not count as semesters.',
    form: {
      sections: [section('Choose who to preview', [field('Term', 'SP27 · Spring 2027', 'select'), field('Programme', 'BSCS', 'select'), field('Batch', 'BSCS-FA26', 'select')])],
      actions: ['Activate 2 students'],
      data: table(['Student', 'Programme', 'Semester'], [['Ayesha Example', 'BSCS', '2'], ['Hamza Sample', 'BSCS', '2']]),
    },
    flow: {
      needs: [need('Term', 'years-terms', 'The term to activate for'), need('Student records', 'all-students', 'Active students to activate')],
      stages: [
        stage('Preview', 'term-activation', 'See eligible and skipped students with reasons'),
        stage('Activate', 'term-activation', 'Semester number is set for each student'),
        stage('Register courses', 'enrollments', 'Registration requires an activated term', [link('Registration windows', 'registration-windows')]),
      ],
      arrows: ['confirm', 'open'],
      returnLabel: 'Fix a skipped reason, then preview again',
    },
  }),
  entry({
    id: 'import-students', name: 'Import students', path: '/admin/students/import', permission: 'students.imports.create',
    description: 'Brings existing students from a previous records system from a CSV file. Every row is checked and nothing is saved unless all pass.',
    steps: [
      'Click "Download template", or "I have a file" if your CSV is ready.',
      'Upload the file or paste the CSV text, then click "Check rows".',
      'If there are problems, read the Line, Column and Problem list, click "Edit the CSV" and check again.',
      'When all rows pass, click "Import N students".',
      'Click "Download passwords" at once; one-time passwords are not shown again.',
    ],
    note: 'At most 1,000 rows. Required: fullName, fatherName, email, programCode, batchCode, currentTermCode, currentSemester; cgpa too after semester 1. Leave registrationNo empty to number automatically. The import is all or nothing.',
    form: {
      sections: [section('2 · Paste or upload the CSV', [
        field('CSV text', 'fullName,fatherName,email,programCode,batchCode,currentTermCode,currentSemester,cgpa\nBilal Sample,Tariq Sample,bilal@example.com,BBA,BBA-FA24,FA26,5,3.12', 'area'),
      ])],
      actions: ['Check rows'],
      data: table(['Line', 'Student', 'Email', 'Programme', 'Batch', 'Sem', 'CGPA'], [['2', 'Bilal Sample', 'bilal@example.com', 'BBA', 'BBA-FA24', '5', '3.12'], ['3', 'Sana Example', 'sana@example.com', 'BSCS', 'BSCS-FA25', '3', '3.40']]),
    },
    flow: {
      needs: [need('Programmes', 'programmes', 'Codes used in the file'), need('Batches', 'batches', 'Batch must belong to the programme'), need('Terms', 'years-terms', 'Current term code per row')],
      stages: [
        stage('Prepare file', 'import-students', 'Fill the template with one row per student'),
        stage('Check rows', 'import-students', 'Every problem is listed; nothing is saved'),
        stage('Import', 'all-students', 'Accounts, records, guardians and activation', [link('Student list', 'all-students')]),
      ],
      arrows: ['upload', 'all pass'],
      returnLabel: 'Use "Edit the CSV" and check again',
    },
  }),
  entry({
    id: 'requests', name: 'Requests', path: '/admin/students/status-requests', permission: 'students.status-requests.view',
    description: 'Reviews semester freeze, withdrawal and readmission requests, and programme transfers, sent from the student portal.',
    steps: [
      'Choose the "Status requests" or "Transfers" tab, and show "Pending" or "All".',
      'Open the row menu and choose "Approve" or "Reject".',
      'For a rejection, write the reason; for an approval a note is optional.',
      'For a transfer approval, choose the "Batch in the new programme" and the credits carried, then click "Approve transfer".',
    ],
    note: 'A student cannot decide their own request. A freeze drops that term’s courses and sets "On leave" (limit 2 terms by default). Withdrawal marks courses W and opens clearance. Readmission is refused past the maximum duration.',
    form: {
      sections: [section('Approve freeze semester', [field('Student’s reason', 'Medical treatment this term', 'readonly'), field('Note (optional)', 'Medical papers checked', 'area')])],
      actions: ['Cancel', 'Approve'],
      data: table(['Student', 'Request', 'Reason', 'Now', 'Submitted', 'Decision'], [
        ['Hamza Sample', 'Freeze semester · Term SP27', 'Medical treatment this term', 'Active', '2026-12-10', 'Pending'],
        ['Sana Example', 'Readmit', 'Ready to return to studies', 'Withdrawn', '2026-12-02', 'Approved'],
      ]),
    },
    flow: {
      needs: [need('Student records', 'all-students', 'The student sends it from their portal'), need('Batches', 'batches', 'Needed to approve a transfer')],
      stages: [
        stage('Student applies', 'requests', 'Sent with a reason from the student portal'),
        stage('Review', 'requests', 'Approve or reject; rejection needs a reason'),
        stage('Record updated', 'all-students', 'Status, courses or programme change at once', [link('Clearance', 'clearance')]),
      ],
      arrows: ['submit', 'approve'],
      returnLabel: 'A decision is final here; the student can send a new request',
    },
  }),
  entry({
    id: 'holds', name: 'Holds', path: '/admin/students/holds', permission: 'students.holds.view',
    description: 'Lists holds that block a student’s registration, results, transcript or degree, and lets you place or release them.',
    steps: [
      'Show "Active" holds or "All" holds.',
      'Click "Place hold" and find the student by name or registration number.',
      'Choose the Type, pick what it Blocks, write the Reason and click "Place hold".',
      'To lift a hold, open its row menu and choose "Release".',
    ],
    note: 'One active hold of each type per student. Finance places and lifts fee holds automatically; a finance hold cannot be released while money is overdue. Placing and releasing need separate permissions.',
    form: {
      sections: [section('Place hold', [
        field('Student *', 'Bilal Sample · NBU-FA24-000114'), field('Type *', 'Documents', 'select'), field('Blocks', 'Registration, Transcript', 'select'), field('Reason *', 'Original certificate not yet submitted', 'area'),
      ])],
      actions: ['Cancel', 'Place hold'],
      data: table(['Student', 'Type', 'Blocks', 'Reason', 'Placed', 'Status'], [
        ['Bilal Sample', 'Documents', 'Registration, Transcript', 'Original certificate not yet submitted', '2026-12-01', 'Active'],
        ['Sana Example', 'Library', 'Degree', 'Book not returned', '2026-09-15', 'Released'],
      ]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'The student the hold is on')],
      stages: [
        stage('Place', 'holds', 'By an office, a discipline case or Finance', [link('Discipline', 'discipline-cases'), link('Fee accounts', 'student-accounts')]),
        stage('Blocks', 'enrollments', 'Registration, results, transcript or degree is stopped', [link('Transcripts', 'transcripts')]),
        stage('Release', 'holds', 'Once the matter is settled', [link('Payments', 'payments')]),
      ],
      arrows: ['takes effect', 'settle'],
      returnLabel: 'Released holds stay in "All"; place a new hold if needed',
    },
  }),
  entry({
    id: 'discipline-cases', name: 'Discipline cases', path: '/admin/students/discipline', permission: 'students.discipline-cases.view',
    description: 'Records incidents, the committee’s decision and the penalty.',
    steps: [
      'Click "Open case", choose the student, set the Incident date and write what happened.',
      'Another person opens the row menu and chooses "Record decision".',
      'Enter the Finding, choose the Penalty (Warning, Fine, Suspension or Expulsion) and the penalty wording, then "Record decision".',
      'For a suspension choose "Reinstate student" when it ends; for other decided cases choose "Close case".',
    ],
    note: 'The opener cannot decide the case. A fine goes to Finance. A suspension sets the status to suspended and blocks registration until reinstated. Expulsion dismisses the student and is final. The incident needs at least 10 characters.',
    form: {
      sections: [section('Open discipline case', [
        field('Student *', 'Hamza Sample · NBU-FA25-000207'), field('Incident date *', '2026-12-08', 'date'), field('What happened *', 'Mobile phone used during a class test.', 'area', 'At least 10 characters; facts only'),
      ])],
      actions: ['Cancel', 'Open case'],
      data: table(['Case', 'Student', 'Incident', 'Penalty', 'Status'], [
        ['DC-2026-0004', 'Hamza Sample', 'Mobile phone used during a class test', 'Pending hearing', 'Open'],
        ['DC-2026-0003', 'Bilal Sample', 'Damage to laboratory equipment', 'Fine · PKR 5,000', 'Decided'],
      ]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'The student involved')],
      stages: [
        stage('Open case', 'discipline-cases', 'Incident recorded with date and facts'),
        stage('Decide', 'discipline-cases', 'A different person records finding and penalty', [link('Fines', 'fines'), link('Holds', 'holds')]),
        stage('Reinstate or close', 'discipline-cases', 'Ends a suspension or closes the case'),
      ],
      arrows: ['hear', 'finish'],
      returnLabel: 'A recorded decision cannot be edited on this page',
    },
  }),
  entry({
    id: 'id-cards', name: 'ID cards', path: '/admin/students/id-cards', permission: 'students.id-cards.view',
    description: 'Issues, prints and reissues student ID cards.',
    steps: [
      'Click "Issue card", find the student and click "Issue and print".',
      'To print an existing card, open the row menu and choose "Print card".',
      'For a lost or damaged card choose "Reissue (lost / damaged)", pick the Reason and click "Reissue and print".',
    ],
    note: 'Only active students get cards, with one valid card each. A reissue gets a new number, marks the old card and sends the duplicate-card fee to Finance (PKR 500 by default). Issuing needs the create permission.',
    form: {
      sections: [section('Issue ID card', [field('Student *', 'Ayesha Example · NBU-FA26-500001', 'text', 'Only active students without a valid card.')])],
      actions: ['Cancel', 'Issue and print'],
      data: table(['Card no', 'Student', 'Issued', 'Valid until', 'Note', 'Status'], [
        ['NBU-FA26-500001-1', 'Ayesha Example', '2026-09-05', '2030-06-30', '—', 'Issued'],
        ['NBU-FA24-000114-1', 'Bilal Sample', '2024-09-10', '2028-06-30', 'Reported lost', 'Lost'],
      ]),
    },
    flow: {
      needs: [need('Active student', 'all-students', 'Cards are only for active students')],
      stages: [
        stage('Issue', 'id-cards', 'Card number and expiry are set by the system'),
        stage('Print', 'id-cards', 'Printable card opens in a new tab'),
        stage('Reissue', 'id-cards', 'Lost or damaged: new card and a fee', [link('Fines', 'fines')]),
      ],
      arrows: ['print', 'if lost'],
      returnLabel: 'Use "Reissue (lost / damaged)" to replace a card',
    },
  }),
  entry({
    id: 'letters', name: 'Letters', path: '/admin/students/letters', permission: 'students.letters.view',
    description: 'Bonafide, character and other letters: students ask, pay the fee, and the office issues them.',
    steps: [
      'Open a request in the list. The finished letter is shown on paper.',
      'Read it. If it cannot be given, the reason stands beside it, for example an unpaid fee.',
      'Press "Issue letter", or "Reject" with a reason.',
      'Press "Print". The student can print the same letter in the portal.',
      'For a student at the counter, press "New letter". In "Letter types" you change the words and the fee.',
    ],
    note: 'An issued letter never changes, even if the student record changes later. A paid request can only be issued. Every letter has a number and a code that anyone can check on the website. Changing letter types needs its own permission.',
    form: {
      sections: [section('New letter', [field('Student *', 'Ayesha Example · NBU-FA24-000101', 'select'), field('Letter *', 'Bonafide letter, PKR 300', 'select'), field('Purpose *', 'Bank account'), field('Addressed to', 'To whom it may concern')])],
      actions: ['Cancel', 'Save request'],
      data: table(['Letter', 'Student', 'Purpose', 'Fee', 'Status'], [['Bonafide letter', 'Ayesha Example', 'Bank account', 'Paid', 'Issued'], ['Character certificate', 'Bilal Sample', 'Scholarship', 'Not paid', 'Requested']]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'Name, programme and CGPA fill the letter'), need('No open hold or case', 'holds', 'Some letters are stopped by them')],
      stages: [
        stage('Student asks', 'letters', 'In the portal or at the counter'),
        stage('Fee is paid', 'payments', 'The voucher is made with the request', [link('Vouchers', 'vouchers-invoices')]),
        stage('Issue and print', 'letters', 'The words are fixed, with number and code'),
      ],
      arrows: ['voucher', 'paid'],
      returnLabel: 'Rejected? The student reads the reason and asks again.',
    },
  }),
  entry({
    id: 'final-projects', name: 'Final projects', path: '/admin/students/projects', permission: 'students.projects.view',
    description: 'Records each student’s final project or thesis with its supervisors.',
    steps: [
      'Press New project and search the student.',
      'Enter the Title and choose the Supervisor, and a Second supervisor if there is one.',
      'Press Save. The project starts as Proposed.',
      'Choose Approve from the row menu when the topic is accepted.',
      'Choose Mark completed when the work is finished.',
    ],
    note: 'A student has one running project at a time. The supervisor sees it under Advisees in the teacher portal, the student under My courses.',
    form: {
      sections: [section('New project', [field('Student *', 'Ayesha Example · NBU-FA23-000101', 'select'), field('Title *', 'Crop disease detection from phone photos'), field('Supervisor *', 'Dr. Omar Example · CS · 2 running', 'select'), field('Second supervisor', 'None', 'select')])],
      actions: ['Cancel', 'Save'],
      data: table(['Project', 'Student', 'Supervisor', 'Status'], [['Crop disease detection from phone photos', 'Ayesha Example', 'Dr. Omar Example', 'Active'], ['Bus arrival times', 'Bilal Sample', 'Sara Example', 'Proposed']]),
    },
    flow: {
      needs: [need('Active student', 'all-students', 'One running project each'), need('Active teachers', 'employees', 'Supervisors come from Human resources')],
      stages: [
        stage('Propose', 'final-projects', 'Title and supervisors'),
        stage('Approve and supervise', 'final-projects', 'Teacher and student see it in their portals'),
        stage('Complete', 'degree-audit', 'The project course result counts for the degree', [link('Results', 'results')]),
      ],
      arrows: ['accept', 'finish'],
      returnLabel: 'Topic changed? Edit it while the project runs.',
    },
  }),
  entry({
    id: 'clearance', name: 'Clearance', path: '/admin/students/clearance', permission: 'students.clearance.view',
    description: 'Tracks graduation and withdrawal clearance, where each office marks its own item.',
    steps: [
      'Click a row to open the student’s checklist.',
      'Add remarks if needed for an office.',
      'Click "Clear", "Not applicable" or "Block" for that office.',
      'The request completes on its own when every item is cleared or not applicable.',
    ],
    note: 'Each office sees buttons only on its own item; the Registrar can mark any and marks the department item. Finance cannot clear while money is outstanding; library, hostel and transport cannot while books, a bed or a seat are held. A completed request is locked.',
    form: {
      sections: [section('Ayesha Example · Graduation clearance', [field('Office', 'Library', 'readonly'), field('Remarks (optional)', 'All books returned')])],
      actions: ['Block', 'Not applicable', 'Clear'],
      data: table(['Student', 'Purpose', 'Progress', 'Started', 'Status'], [['Ayesha Example', 'Graduation', '4/6', '2026-12-01', 'In progress'], ['Bilal Sample', 'Withdrawal', '6/6', '2026-10-12', 'Completed']]),
    },
    flow: {
      needs: [need('Student record', 'all-students', 'Starts when a student graduates or withdraws')],
      stages: [
        stage('Request starts', 'clearance', 'From the student portal, or on withdrawal', [link('Requests', 'requests')]),
        stage('Offices clear', 'clearance', 'Each office marks its item', [link('Library desk', 'library-desk'), link('Residents', 'residents'), link('Accounts', 'student-accounts')]),
        stage('Completed', 'degree-audit', 'Needed for final transcript and degree', [link('Convocation', 'convocation')]),
      ],
      arrows: ['review', 'all cleared'],
      returnLabel: 'Change an item before the whole request completes',
    },
  }),
];
