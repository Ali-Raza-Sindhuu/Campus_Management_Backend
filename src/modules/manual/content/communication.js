import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'announcements', name: 'Announcements', path: '/admin/comms/announcements', permission: 'comms.announcements.view',
    description: 'News for students and employees, shown in their portals. You choose who sees each one and see how many have read it.',
    steps: [
      'Press "Write announcement" and fill in Title and Text. Tick "Mark as important" if needed.',
      'Choose Everyone, Students, Teachers or All employees. Narrow by Department, and for students by Programme and Batch.',
      'Press "Save draft", or "Continue to publish".',
      'In the publish box, set a later time or an end date if needed, then press "Publish now" or "Plan".',
      'From the row menu use "Correct the text" or "Withdraw"; a draft can be edited or deleted.',
    ],
    note: 'It cannot be published to a group with nobody in it. After publishing, only the words can change, not the people. Withdrawing needs a reason and cannot be undone. Publishing and withdrawing need the publish permission.',
    form: {
      sections: [
        section('Message', [
          field('Title *', 'Library closed on Friday'),
          field('Text *', 'Please return due books by Thursday afternoon.', 'area'),
          field('Mark as important', 'No', 'check'),
        ]),
        section('People', [field('Group', 'Students', 'select'), field('Department', 'All', 'select'), field('Programme', 'All', 'select'), field('Batch', 'All', 'select', 'Choose a programme first.')]),
      ],
      actions: ['Cancel', 'Save draft', 'Continue to publish'],
      data: table(['Announcement', 'For', 'From', 'Read by', 'State'], [
        ['Library closed on Friday', 'Students', 'Not published', '', 'Draft'],
        ['Mid-term week timings', 'Everyone', '20 Dec 2026, 08:00', '310 of 540', 'Live'],
      ]),
    },
    flow: {
      needs: [need('Accounts for the readers', 'users', 'Only people with a login are counted'), need('Departments', 'departments', 'Needed to narrow the group')],
      stages: [
        stage('Write the draft', 'announcements', 'Title, text and the group of people'),
        stage('Publish or plan', 'announcements', 'Now or later, with an optional end date'),
        stage('People read it', 'announcements', 'Portal shows it; the page counts readers', [link('All students', 'all-students')]),
      ],
      arrows: ['publish', 'reaches'],
      returnLabel: 'Correct the text, or withdraw it and write a new one.',
    },
  }),
  entry({
    id: 'support-tickets', name: 'Support tickets', path: '/admin/comms/tickets', permission: 'comms.tickets.view',
    description: 'Questions of students to your office, answered in one conversation.',
    steps: [
      'Choose a ticket on the left. The conversation opens on the right.',
      'Write the answer, add a file if needed, and press "Send" or "Answer and close".',
      'Tick "Internal note" to write only to colleagues.',
      'Press "Take" to make the ticket yours, or "Move" to give it to another office.',
      'Press "Close" when it is finished. A new message of the student opens it again.',
    ],
    note: 'You see only the tickets of your own office. The student never sees an internal note. A student can have five open tickets.',
    form: {
      sections: [section('Answer', [field('Message *', 'The late fee is taken off. Please print the voucher again.', 'area'), field('File', 'voucher.pdf'), field('Internal note', 'No', 'check')])],
      actions: ['Answer and close', 'Send'],
      data: table(['Subject', 'Student', 'Office', 'Status'], [['Voucher shows a late fee', 'Ayesha Example', 'Fees and payments', 'Answered'], ['Bus leaves before the time', 'Bilal Sample', 'Transport', 'Open']]),
    },
    flow: {
      needs: [need('Student login', 'all-students', 'Students write from their portal'), need('Role of the office', 'roles', 'Decides which tickets you see')],
      stages: [
        stage('Student asks', 'support-tickets', 'Chooses the office and writes'),
        stage('Office answers', 'support-tickets', 'With notes, files, or a move to another office'),
        stage('Closed', 'support-tickets', 'The student gets a notification each time'),
      ],
      arrows: ['reaches the office', 'solved'],
      returnLabel: 'The student writes again and the ticket is open.',
    },
  }),
];
