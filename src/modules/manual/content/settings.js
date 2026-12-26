import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'institution', name: 'Institution', path: '/admin/settings', permission: 'settings.institution.view',
    description: 'The name, contacts and facts of the university, shown on the website, vouchers, ID cards and other documents.',
    steps: [
      'Change the fields under Name, Contact, About or Social pages, then press "Save".',
      'Update "Numbers on the website": Students, Graduates, Teachers and Partner universities.',
      'Edit up to four "Reasons to choose us" with "Add one" or the remove button.',
      'Set the "Library hours" for Monday to Friday, Saturday and Sunday.',
      'Each card saves on its own. Use "Undo changes" to drop what you have not saved.',
    ],
    note: 'Full name and Short name are required. Social links must start with http:// or https://; an empty one is not shown. If someone else saved the same card first, reload and try again.',
    form: {
      sections: [
        section('Name', [field('Full name *', 'Example University'), field('Short name *', 'EXU'), field('Motto', 'Learn and serve'), field('Founded in', '1998')]),
        section('Contact', [field('Address', '12 Example Road'), field('City', 'Lahore'), field('Phone', '+92 42 0000000'), field('Email', 'info@example.edu'), field('Admissions email', 'admissions@example.edu')]),
      ],
      actions: ['Undo changes', 'Save'],
      data: table(['Card', 'What it changes'], [
        ['Numbers on the website', 'Students, graduates, teachers, partners'],
        ['Reasons to choose us', 'Short facts on the home page'],
        ['Library hours', 'Times on the library page'],
      ]),
    },
    flow: {
      needs: [need('Settings access', 'roles', 'A role with the institution permission')],
      stages: [
        stage('Edit a card', 'institution', 'Profile, numbers, reasons or library hours'),
        stage('Save the card', 'institution', 'Each card has its own Save button'),
        stage('Shown everywhere', 'institution', 'Website and documents use the new values', [link('Document texts', 'documents'), link('Website pages', 'pages')]),
      ],
      arrows: ['save', 'updates'],
      returnLabel: 'Edit the card again and save the correct values.',
    },
  }),
  entry({
    id: 'numbers', name: 'Numbers', path: '/admin/settings/sequences', permission: 'settings.sequences.view',
    description: 'Shows how each reference number is built and the last one given, such as registration, invoice and employee numbers. The page is read-only.',
    steps: [
      'Find the module group, for example Students, Finance or Human resources.',
      'Read the name and the note to see when that number is given.',
      'Check the value on the right: the last number given and how many exist.',
      'Where none has been given yet, an example or "None yet" is shown.',
    ],
    note: 'Formats are fixed in the software because banks, printed documents and labels already carry them. Nothing can be edited here.',
    form: {
      sections: [section('Example entry', [field('Name', 'Fee invoice', 'readonly'), field('When it is given', 'Starts again every year. No number is skipped or used twice.', 'readonly'), field('Last number', 'INV-26-000042', 'readonly')])],
      actions: [],
      data: table(['Number', 'Module', 'Last or example'], [
        ['Registration number', 'Students', 'NBU-SP27-000123'],
        ['Fee invoice', 'Finance', 'INV-26-000042'],
        ['Employee number', 'Human resources', 'EMP-2026-0017'],
      ]),
    },
    flow: {
      needs: [need('Records that get numbers', 'all-students', 'Numbers appear as records are made')],
      stages: [
        stage('A record is made', 'vouchers-invoices', 'An invoice, student or employee is created'),
        stage('A number is given', 'numbers', 'The system builds it in a fixed format'),
        stage('Look it up', 'numbers', 'See the last number of each series', [link('Audit log', 'audit-log')]),
      ],
      arrows: ['gets', 'listed in'],
      returnLabel: 'Numbers cannot be changed; correct the record on its own page.',
    },
  }),
  entry({
    id: 'documents', name: 'Documents', path: '/admin/settings/templates', permission: 'settings.document-templates.view',
    description: 'The notes and signatures printed on transcripts, exam slips and ID cards, with a preview using a sample student.',
    steps: [
      'Choose "Transcript", "Exam slip" or "ID card".',
      'Edit the note (grades, instructions or text on the back) and "Signed by".',
      'Check the preview on the right.',
      'Press "Save", or "Undo changes" to drop the edit.',
    ],
    note: 'Transcripts and exam slips share one signature. "Signed by" is required. Copies already printed do not change. Saving needs the update permission.',
    form: {
      sections: [section('Transcript', [field('Note about grades', 'Grades follow the grading policy of the term.', 'area'), field('Signed by', 'Controller of Examinations', 'text', 'Also used on exam slips.')])],
      actions: ['Undo changes', 'Save'],
      data: table(['Document', 'Texts you can change'], [['Transcript', 'Note about grades, Signed by'], ['Exam slip', 'Instructions, Signed by'], ['ID card', 'Text on the back, Signed by']]),
    },
    flow: {
      needs: [need('University details', 'institution', 'Name and address printed on documents')],
      stages: [
        stage('Set the texts', 'documents', 'Notes and signature for each document'),
        stage('Check the preview', 'documents', 'Sample student shows the real layout'),
        stage('Print documents', 'transcripts', 'New copies carry the saved texts', [link('ID cards', 'id-cards'), link('Exam eligibility', 'exam-eligibility')]),
      ],
      arrows: ['preview', 'save and use'],
      returnLabel: 'Change the text and save again; print a new copy.',
    },
  }),
  entry({
    id: 'academic-rules', name: 'Academic rules', path: '/admin/settings/system', permission: 'settings.system.view',
    description: 'The limits used in registration, exams and student records, such as credit limits, attendance and probation. Sign-in time limits are shown but not editable.',
    steps: [
      'Change limits under Credits in a term, Repeating a course, Attendance and exams, or Standing and graduation.',
      'Press "Review and save" and compare the old and new values.',
      'Fill in "Who decided this, and when".',
      'Press "Save rules", or "Go back" to keep editing.',
      'Read past changes and their reasons under "Changes so far".',
    ],
    note: 'A reason of at least 5 letters is required. Limits that contradict each other are refused (for example maximum below minimum). The new rules apply from now on; published results stay as they are.',
    form: {
      sections: [
        section('Credits in a term', [field('Usual minimum', '12'), field('Normal maximum', '18'), field('Overload maximum', '21'), field('Late registration fee', '2000', 'text', 'PKR. 0 means no fee.')]),
        section('Attendance and exams', [field('Attendance needed', '75', 'text', 'Percent.'), field('Probation below CGPA', '2.00')]),
        section('Confirm', [field('Who decided this, and when *', 'Academic Council, meeting 42, 15 December 2026', 'area')]),
      ],
      actions: ['Go back', 'Save rules'],
      data: table(['Limit', 'Now', 'New'], [['Attendance needed', '75', '80'], ['Normal maximum credits', '18', '19']]),
    },
    flow: {
      needs: [need('Approved decision', 'academic-rules', 'Note the meeting that decided the change')],
      stages: [
        stage('Change the limits', 'academic-rules', 'Edit values on the page'),
        stage('Review and save', 'academic-rules', 'Give the reason; it is kept in the history'),
        stage('Rules apply', 'enrollments', 'Used in registration, exams and records', [link('Exam eligibility', 'exam-eligibility'), link('Degree audit', 'degree-audit')]),
      ],
      arrows: ['review', 'applies to'],
      returnLabel: 'Change the value back and save with a new reason.',
    },
  }),
];
