import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'date-sheet', name: 'Date sheet', path: '/admin/exams/schedule', permission: 'exams.schedule.view',
    description: 'Places midterm and final papers into dates and times without student clashes, and publishes them.',
    steps: [
      'Pick the term, then "Final" or "Midterm".',
      'Click "Generate", set the first exam day, number of days, start times and duration, then click "Preview".',
      'Check the preview and click "Save … papers". They are saved as drafts.',
      'Or click "Add paper" to place one section by hand.',
      'Click "Publish date sheet" (or "Publish" on one paper). Use "Cancel" to remove a paper.',
    ],
    note: 'A paper that would give any student two exams at once is refused. More than the allowed papers a day is only flagged. A section has one midterm and one final paper. Students see a paper only after it is published. Publishing and cancelling need the publish permission.',
    form: {
      sections: [section('Generate final date sheet', [
        field('First exam day *', '6 Dec 2027', 'date'), field('Exam days', '6', 'text', 'Sundays are skipped'),
        field('Start times', '09:00, 13:30', 'text', 'Comma separated, 24-hour'), field('Duration (minutes)', '180'), field('Skip Fridays', 'Yes', 'check'),
      ])],
      actions: ['Preview', 'Save 2 papers'],
      data: table(['Time', 'Course', 'Teacher and rooms', 'Status'], [
        ['6 Dec 2027, 9:00 AM', 'CS301 Data Structures · Sec A', 'Dr Sample · No room yet', 'Draft'],
        ['6 Dec 2027, 1:30 PM', 'MT205 Linear Algebra · Sec B', 'Ms Example · Rooms EX-101', 'Published'],
      ]),
    },
    flow: {
      needs: [need('Enrollments', 'enrollments', 'Sections with registered students'), need('Exam rules', 'academic-rules', 'Sets the papers-per-day warning')],
      stages: [
        stage('Schedule papers', 'date-sheet', 'Generate or add, then publish', [link('Term dates', 'years-terms')]),
        stage('Check eligibility', 'exam-eligibility', 'Barred students and roll-number slips'),
        stage('Seat the papers', 'seating-invigilation', 'Rooms, seats and invigilators'),
      ],
      arrows: ['published', 'allowed'],
      returnLabel: 'Cancel a paper, then add it again at a new time',
    },
  }),
  entry({
    id: 'exam-eligibility', name: 'Exam eligibility', path: '/admin/exams/eligibility', permission: 'exams.schedule.view',
    description: 'Shows who may sit the final exams and who is barred, with the reason. Prints roll-number slips for a batch.',
    steps: [
      'Pick the term.',
      'Filter by Batch or Status (Barred: attendance, Barred: hold, Allowed), or search for a student or course.',
      'Read the Reason column for each barred course.',
      'Choose a batch, then click "Print slips".',
    ],
    note: 'This page is read-only. A course is barred for attendance below the minimum unless condoned, or for a hold that blocks exams. Condone attendance under Registration, or lift the hold under Students.',
    form: {
      sections: [section('Filters', [field('Batch', 'BSCS-FA25', 'select'), field('Status', 'Barred: attendance', 'select'), field('Search', 'Student, reg no or course…')])],
      actions: [],
      data: table(['Student', 'Course', 'Attendance', 'Final exam', 'Reason'], [
        ['Bilal Sample', 'CS301 · Sec A', '64%', 'Barred', 'Short attendance (64%)'],
        ['Ayesha Example', 'CS301 · Sec A', '92.5%', 'Allowed', '—'],
      ]),
    },
    flow: {
      needs: [need('Attendance', 'attendance-eligibility', 'Percentages and condonations'), need('Date sheet', 'date-sheet', 'Papers shown on the slips')],
      stages: [
        stage('Attendance and holds', 'attendance-eligibility', 'Source of every barred reason', [link('Holds', 'holds')]),
        stage('Review the list', 'exam-eligibility', 'Allowed or Barred for each course'),
        stage('Seat allowed students', 'seating-invigilation', 'Barred students get no seat in a final'),
      ],
      arrows: ['decides', 'passes to'],
      returnLabel: 'Condone attendance or lift the hold, then check again',
    },
  }),
  entry({
    id: 'seating-invigilation', name: 'Seating & invigilation', path: '/admin/exams/seating', permission: 'exams.seating.view',
    description: 'Books rooms for each paper, seats the students allowed to sit and assigns invigilators.',
    steps: [
      'Pick the term and "Final" or "Midterm". Click "Seat all papers" to do every unseated paper at once.',
      'Or pick a paper, click "Add room", choose the room and seats and click "Book room".',
      'Click "Generate seating" (or "Regenerate seating").',
      'Click "Assign" in a room, choose the person and Invigilator or Chief invigilator, then click "Assign".',
      'Click "Door list" to print the list.',
    ],
    note: 'A room already booked at that time is refused, as is a seat number above the exam capacity. Rooms must hold every allowed student. A midterm checks holds only; a final checks attendance too. Nobody can invigilate two rooms at once. Releasing a room removes its seats and duties.',
    form: {
      sections: [section('Add exam room', [field('Room *', 'EX-101 · Exam Hall · 60 seats', 'select'), field('Seats *', '45')])],
      actions: ['Cancel', 'Book room'],
      data: table(['Seat', 'Student', 'Registration no', 'Room'], [['A-001', 'Ayesha Example', 'FA25-BSCS-014', 'EX-101'], ['A-002', 'Hamza Sample', 'FA25-BSCS-015', 'EX-101']]),
    },
    flow: {
      needs: [need('Date sheet', 'date-sheet', 'Papers to seat'), need('Exam rooms', 'rooms', 'Active rooms with exam capacity')],
      stages: [
        stage('Book rooms', 'seating-invigilation', 'Room is held for the length of the paper', [link('Room bookings', 'room-bookings')]),
        stage('Generate seating', 'seating-invigilation', 'Only allowed students get seats', [link('Who is barred', 'exam-eligibility')]),
        stage('Assign invigilators', 'seating-invigilation', 'One chief or invigilator per duty'),
      ],
      arrows: ['booked', 'seated'],
      returnLabel: 'Release the room, book again and regenerate the seating',
    },
  }),
  entry({
    id: 'results', name: 'Results', path: '/admin/exams/results', permission: 'exams.section-results.view',
    description: 'Tracks each section result from marks to publication, with approval by the Head of Department and then the Controller.',
    steps: [
      'Pick the term and click a section row to open its result sheet.',
      'While it is a draft, set the assessment scheme to 100% and click "Save and lock".',
      'Enter marks, click "Save", then "Publish" for each component, and click "Submit result".',
      'The HOD clicks "Approve for the department"; the Controller clicks "Approve as Controller".',
      'Click "Publish to students". Use "Return" with a note to send it back for correction.',
    ],
    note: 'Nobody approves a result they submitted, or one for a section they teach at the department stage. The Dean decides only when no HOD can. Marks of the final paper can be saved only after the paper is held. Components must all be published before submitting. Returning unpublishes the marks. Short attendance gives F with the remark SA.',
    form: {
      sections: [section('Assessment scheme and marks', [
        field('Component', 'Midterm exam'), field('Type', 'Midterm', 'select'), field('Total marks', '30'), field('Weight %', '25'), field('Ayesha Example, Midterm exam', '24'),
      ])],
      actions: ['Add component', 'Save and lock'],
      data: table(['Course', 'Teacher', 'Students', 'Marks', 'Status'], [
        ['CS301 · Sec A', 'Dr Sample', '42', '5 of 5 components published', 'Awaiting HOD'],
        ['MT205 · Sec B', 'Ms Example', '38', '3 of 4 components published', 'Draft'],
      ]),
    },
    flow: {
      needs: [need('Enrollments', 'enrollments', 'Sections with registered students'), need('Grading scheme', 'grading-policies', 'Turns totals into letter grades')],
      stages: [
        stage('Marks and submit', 'results', 'Lock scheme, publish components, submit'),
        stage('HOD and Controller', 'results', 'Two approvals, neither by the submitter'),
        stage('Publish to students', 'results', 'GPA, CGPA and standing are updated', [link('Grade changes', 'grade-changes'), link('Transcripts', 'transcripts')]),
      ],
      arrows: ['submitted', 'approved'],
      returnLabel: 'Return with a note before publishing; after that, grade change',
    },
  }),
  entry({
    id: 'grade-changes', name: 'Grade changes', path: '/admin/exams/grade-changes', permission: 'exams.grade-changes.view',
    description: 'Handles corrections to a published grade, approved by the Head of Department and then the Controller.',
    steps: [
      'Click "New request" and search for the published result.',
      'Choose the New grade and give a Reason, then click "Send request".',
      'The HOD clicks "Approve" on the row, or "Reject" with a reason.',
      'The Controller clicks "Change grade" to apply it.',
      'Use Open, Changed, Rejected or All to see past requests.',
    ],
    note: 'Only published results can change, within the grade-change window (30 days by default). The reason needs at least 10 characters. A withdrawal (W) cannot be changed, and only one request per result can be open. The person who asked cannot approve.',
    form: {
      sections: [section('Request a grade change', [
        field('Published result *', 'Ayesha Example · CS301 · grade B'), field('New grade *', 'B+ (3.33)', 'select'),
        field('Reason *', 'Totalling error in the final paper.', 'area', 'At least 10 characters'),
      ])],
      actions: ['Cancel', 'Send request'],
      data: table(['Student', 'Course', 'Grade', 'Reason', 'Status', 'Decision'], [
        ['Ayesha Example', 'CS301 · SP27', 'B to B+', 'Totalling error', 'Pending', 'Approve / Reject'],
        ['Bilal Sample', 'MT205 · SP27', 'C to C+', 'Missed question', 'Approved by HOD', 'Change grade / Reject'],
      ]),
    },
    flow: {
      needs: [need('Published results', 'results', 'Only published grades can change'), need('Change window', 'academic-rules', 'Days allowed after publishing')],
      stages: [
        stage('Ask for the change', 'grade-changes', 'Result, new grade and reason'),
        stage('HOD review', 'grade-changes', 'Approve or reject'),
        stage('Controller applies', 'grade-changes', 'Grade, GPA and standing are recomputed'),
      ],
      arrows: ['sent', 'approved'],
      returnLabel: 'A rejected request keeps the old grade; raise a new one',
    },
  }),
  entry({
    id: 'transcripts', name: 'Transcripts', path: '/admin/exams/transcripts', permission: 'exams.transcripts.view',
    description: 'Previews and issues numbered transcripts, and reprints any issued copy.',
    steps: [
      'Click "Issue transcript" (or "Preview transcript" if you cannot issue).',
      'Search for the student and check the preview.',
      'Click "Issue provisional", or "Issue final" once the degree is conferred.',
      'To reprint, find the row and click "Print".',
    ],
    note: 'A transcript hold blocks issuing. A student with no published results cannot get one. A final transcript needs a conferred degree. Each issue keeps a copy, so a reprint matches the original.',
    form: {
      sections: [section('Student and preview', [field('Student *', 'Ayesha Example · FA23-BSCS-007'), field('CGPA', '3.41', 'readonly'), field('Transcript type', 'Provisional', 'readonly')])],
      actions: ['Issue final', 'Issue provisional'],
      data: table(['Number', 'Student', 'Type', 'Issued', 'Reprint'], [['TR-2027-00000012', 'Ayesha Example', 'Provisional', '14 Jul 2027', 'Print'], ['TR-2027-00000009', 'Hamza Sample', 'Final', '2 Jun 2027', 'Print']]),
    },
    flow: {
      needs: [need('Published results', 'results', 'A transcript lists published grades'), need('No transcript hold', 'holds', 'A hold blocks issuing')],
      stages: [
        stage('Preview', 'transcripts', 'All terms with SGPA and CGPA'),
        stage('Issue', 'transcripts', 'Numbered copy is stored', [link('Degree for final', 'convocation')]),
        stage('Reprint', 'transcripts', 'Prints exactly what was issued'),
      ],
      arrows: ['checked', 'stored'],
      returnLabel: 'Issued copies are not edited; correct the grade and issue again',
    },
  }),
  entry({
    id: 'degree-audit', name: 'Degree audit', path: '/admin/exams/degree-audit', permission: 'exams.degree-audits.view',
    description: 'Checks a student or batch against the curriculum: required courses, electives, credits, CGPA and degree holds.',
    steps: [
      'Click "Run audit" at the top of the page.',
      'Choose "One student" or "Whole batch" and pick the student or batch.',
      'Click "Run audit" in the dialog.',
      'Click a row to see what is still missing.',
      'Filter by Batch or Result, or search by name or registration number.',
    ],
    note: 'The student needs a batch with a curriculum. Only the latest audit counts for convocation, so run it again after new results are published or a hold is lifted.',
    form: {
      sections: [section('Run degree audit', [field('Audit', 'Whole batch', 'select'), field('Batch *', 'BSCS-FA23 · 46 active students', 'select')])],
      actions: ['Cancel', 'Run audit'],
      data: table(['Student', 'Required courses', 'Credits', 'CGPA', 'Result', 'Audited'], [
        ['Ayesha Example', '38 of 38', '132 of 132', '3.41', 'Eligible', '10 Jul 2027'],
        ['Bilal Sample', '36 of 38', '126 of 132', '2.38', '3 open', '10 Jul 2027'],
      ]),
    },
    flow: {
      needs: [need('Curriculum', 'curricula', 'The rules the student is checked against'), need('Published results', 'results', 'Passed courses and CGPA')],
      stages: [
        stage('Run the audit', 'degree-audit', 'One student or a whole batch'),
        stage('Clear open items', 'degree-audit', 'Courses, credits, CGPA or holds', [link('Holds', 'holds')]),
        stage('Confer the degree', 'convocation', 'Also needs graduation clearance', [link('Clearance', 'clearance')]),
      ],
      arrows: ['shows', 'eligible'],
      returnLabel: 'Fix the open items and run the audit again',
    },
  }),
  entry({
    id: 'convocation', name: 'Convocation', path: '/admin/exams/convocation', permission: 'exams.convocation.view',
    description: 'Plans convocations and confers degrees on eligible, cleared students.',
    steps: [
      'Click "New convocation", enter the title, date and venue, then click "Plan convocation".',
      'Pick the convocation at the top.',
      'On "Eligible graduates", click "Confer" for a cleared student and confirm with "Confer degree".',
      'Open "Conferred" to see degree numbers.',
      'After the event, click "Mark completed".',
    ],
    note: 'A degree needs a current eligible audit and a completed graduation clearance. Planning books the venue for that day, so a used room is refused. The degree number is generated, the student becomes a graduate, and this cannot be undone here.',
    form: {
      sections: [section('New convocation', [field('Title *', 'Convocation 2027'), field('Date *', '20 Nov 2027', 'date', 'Also the date on the degree'), field('Venue *', 'AUD-1 · Main Auditorium', 'select')])],
      actions: ['Cancel', 'Plan convocation'],
      data: table(['Student', 'CGPA', 'Audited', 'Clearance', 'Degree'], [['Ayesha Example', '3.41', '10 Jul 2027', 'Complete', 'Confer'], ['Hamza Sample', '3.02', '10 Jul 2027', 'Not complete', 'Confer (disabled)']]),
    },
    flow: {
      needs: [need('Eligible audit', 'degree-audit', 'Latest audit must pass'), need('Graduation clearance', 'clearance', 'Must be completed'), need('Venue room', 'rooms', 'Where the convocation is held')],
      stages: [
        stage('Plan convocation', 'convocation', 'Title, date and venue'),
        stage('Confer degrees', 'convocation', 'Degree number is generated'),
        stage('Final transcript', 'transcripts', 'Possible once the degree is conferred'),
      ],
      arrows: ['ready', 'conferred'],
      returnLabel: 'A conferral cannot be undone, so check before confirming',
    },
  }),
];
