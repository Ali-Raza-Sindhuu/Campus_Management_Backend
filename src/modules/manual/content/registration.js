import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'registration-windows', name: 'Registration windows', path: '/admin/registration/windows', permission: 'registration.windows.view',
    description: 'Sets when students may register, add or drop courses, or register late in a term. A window can be limited to programmes or batches.',
    steps: [
      'Click "New window".',
      'Choose the Term and the Type: Regular, Add / drop or Late (fee).',
      'Set "Opens" and "Closes". Leave Programmes and Batches empty to include everyone, or Ctrl-click to choose some.',
      'Keep Status as "Follow the dates" and click "Save window".',
      'To change a window, use "Edit" on its row. Set Status to "Closed" to stop it early.',
    ],
    note: 'The closing time must be after the opening time. Students can register themselves only while a window is open; the Registrar can register them at any time. A student who registers in a late window is charged the late fee once per term.',
    form: {
      sections: [section('New registration window', [
        field('Term *', 'FA27 · Fall 2027', 'select'), field('Type *', 'Regular', 'select'),
        field('Opens *', '16 Aug 2027, 9:00 AM', 'date'), field('Closes *', '27 Aug 2027, 5:00 PM', 'date'),
        field('Programmes', 'BSCS · BS Computer Science', 'select', 'None selected = all programmes.'), field('Batches', '', 'select', 'Optional: limit to these batches.'),
        field('Status', 'Follow the dates', 'select', 'Closed stops the window early.'),
      ])],
      actions: ['Cancel', 'Save window'],
      data: table(['Term', 'Type', 'Opens', 'Closes', 'Applies to', 'Status'], [
        ['FA27', 'Regular', '16 Aug 2027, 9:00 AM', '27 Aug 2027, 5:00 PM', 'All programmes', 'Scheduled'],
        ['SP27', 'Add / drop', '1 Feb 2027, 9:00 AM', '12 Feb 2027, 5:00 PM', 'BSCS', 'Closed'],
      ]),
    },
    flow: {
      needs: [need('A term', 'years-terms', 'The window belongs to one term'), need('Class sections', 'class-sections', 'Students need sections to choose from')],
      stages: [
        stage('Set the window', 'registration-windows', 'Term, type, opening and closing times'),
        stage('Students register', 'enrollments', 'Every registration passes the same rules', [link('Activate students first', 'term-activation')]),
        stage('Changes after', 'change-requests', 'Add, drop, swap and withdrawal requests'),
      ],
      arrows: ['opens', 'then'],
      returnLabel: 'Edit the window to change dates or close it early',
    },
  }),
  entry({
    id: 'enrollments', name: 'Enrollments', path: '/admin/registration/enrollments', permission: 'registration.enrollments.view',
    description: 'Lists course registrations per term, and lets staff register one student or a whole batch section.',
    steps: [
      'Pick the Term at the top. Use the Batch, Status, Type and Flag filters or the search box to find rows.',
      'Click "Register student", find the student and tick the sections offered.',
      'Click "Check" to see each rule result and the credit load. When all checks pass, click "Register".',
      'For a batch, click "Bulk register", choose the batch section and sections, click "Preview", then "Register".',
      'On a registered row choose "Drop course" or "Withdraw (W)" and give a reason.',
    ],
    note: 'The student must be active, activated for the term and free of registration holds. Prerequisites, seats, timetable clashes and credit limits are checked; one failing course saves nothing for that student. Only holders of the approve permission may waive a prerequisite or credit limit, with a reason of at least 10 characters. Drop applies before classes or in the add/drop period; after that only withdrawal, until the deadline.',
    form: {
      sections: [
        section('Register student', [
          field('Student', 'Ayesha Example · FA25-BSCS-014'), field('CS301 Data Structures · 3 cr · Sec A', 'Yes', 'check', 'Mon, Wed 09:00–10:20 · 12 seats left'),
          field('MT205 Linear Algebra · 3 cr · Sec B', 'Yes', 'check', 'Tue, Thu 11:00–12:20 · 8 seats left'), field('Credit load', '15 / 18', 'readonly'),
        ]),
        section('Registrar override (only if a check fails)', [
          field('Waive missing prerequisites', 'No', 'check'), field('Allow above the credit limit', 'No', 'check'), field('Reason *', '', 'area', 'At least 10 characters.'),
        ]),
      ],
      actions: ['Cancel', 'Check', 'Register 2 courses'],
      data: table(['Student', 'Course', 'Type', 'Status', 'Notes', 'Registered'], [
        ['Ayesha Example', 'CS301 · Sec A', 'Regular', 'Registered', '—', '18 Aug 2027'],
        ['Bilal Sample', 'MT101 · Sec B', 'Repeat (F)', 'Registered', 'Prerequisite in progress', '19 Aug 2027'],
      ]),
    },
    flow: {
      needs: [need('Activated students', 'term-activation', 'Activation numbers the semester'), need('Class sections', 'class-sections', 'Open sections with seats'), need('Registration window', 'registration-windows', 'Needed for students to self-register')],
      stages: [
        stage('Choose sections', 'enrollments', 'One student or a whole batch section', [link('Holds block this', 'holds')]),
        stage('Check and register', 'enrollments', 'All rules run; nothing is saved if one fails'),
        stage('Attend classes', 'attendance-eligibility', 'Attendance decides exam eligibility', [link('Change requests', 'change-requests')]),
      ],
      arrows: ['checked', 'enrolled'],
      returnLabel: 'Use Drop course or Withdraw (W) on the row, with a reason',
    },
  }),
  entry({
    id: 'change-requests', name: 'Change requests', path: '/admin/registration/add-drop', permission: 'registration.add-drop.view',
    description: 'Shows student requests to add, drop or swap a section, or withdraw from a course, for a decision.',
    steps: [
      'Use Pending, Approved, Rejected or All to choose what to show.',
      'Read the reason and the batch advisor\'s recommendation.',
      'Choose "Approve" on the row, add a note if you wish, and click "Approve".',
      'Or choose "Reject" and give the reason for the student.',
    ],
    note: 'Deciding needs the add/drop approve permission. Approving an add or swap runs the registration rules again, so it can be refused for seats, clashes, prerequisites or credit load. The advisor only recommends. A decided request cannot be decided again. Students send requests from their own portal.',
    form: {
      sections: [section('Approve swap section for Ayesha Example?', [field('Note (optional)', 'Seat available in section B.', 'area')])],
      actions: ['Cancel', 'Approve'],
      data: table(['Student', 'Action', 'Course', 'Reason', 'Advisor', 'Submitted', 'Status'], [
        ['Ayesha Example', 'Swap section', 'CS301 · Sec A → Sec B', 'Clash with lab timing', 'Recommended', '3 Sep 2027', 'Pending'],
        ['Bilal Sample', 'Withdraw (W)', 'MT205 · Sec A', 'Medical reasons', 'Not reviewed', '2 Oct 2027', 'Pending'],
      ]),
    },
    flow: {
      needs: [need('Enrollments', 'enrollments', 'The student has registered courses'), need('Add/drop window', 'registration-windows', 'Needed for add, drop and swap')],
      stages: [
        stage('Student asks', 'change-requests', 'Sent from the student portal with a reason'),
        stage('Staff decide', 'change-requests', 'Approve or reject; advisor view shown'),
        stage('Record updated', 'enrollments', 'Course added, dropped, swapped or marked W'),
      ],
      arrows: ['sent', 'approved'],
      returnLabel: 'A rejected student sees your note and may ask again',
    },
  }),
  entry({
    id: 'attendance-eligibility', name: 'Attendance & eligibility', path: '/admin/registration/attendance', permission: 'registration.attendance.view',
    description: 'Shows attendance by student and by section, and who is below the level needed to sit the final exam.',
    steps: [
      'Pick the Term.',
      'On the "Exam eligibility" tab, filter by Condonable, Short attendance, Condoned or Eligible.',
      'On a condonable row choose "Condone", give the reason and click "Condone".',
      'Open the "By section" tab and click a section to see its roster.',
      'Click "Export CSV" to download the eligibility list.',
    ],
    note: 'Attendance is present plus late, out of submitted sessions less leave. By default 75% is needed and 70% up to 75% may be condoned once, with a reason of at least 10 characters. Below that is short attendance (SA) and cannot be condoned. Attendance is marked by instructors, not on this page.',
    form: {
      sections: [section('Condone CS301 for Bilal Sample?', [
        field('Attendance', '72.5%', 'readonly'), field('Reason (e.g. medical certificate verified) *', 'Medical certificate checked by the office.', 'area', 'At least 10 characters.'),
      ])],
      actions: ['Cancel', 'Condone'],
      data: table(['Student', 'Course', 'Sessions', 'Attendance', 'Eligibility'], [
        ['Bilal Sample', 'CS301 · Sec A', '29/40', '72.5%', 'Condonable'],
        ['Ayesha Example', 'CS301 · Sec A', '37/40', '92.5%', 'Eligible'],
      ]),
    },
    flow: {
      needs: [need('Enrollments', 'enrollments', 'Students registered in sections'), need('Attendance rules', 'academic-rules', 'Minimum and condonation percentages')],
      stages: [
        stage('Teachers mark', 'class-sections', 'Submitted sessions count towards the percentage'),
        stage('Review and condone', 'attendance-eligibility', 'Registrar may condone a near miss'),
        stage('Exams use the list', 'exam-eligibility', 'Barred students get no seat in the final'),
      ],
      arrows: ['submitted', 'feeds'],
      returnLabel: 'Attendance itself is corrected by the instructor, not here',
    },
  }),
];
