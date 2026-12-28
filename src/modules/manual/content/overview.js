import { entry, field, section, table, need, link, stage } from '../kit.js';

export default [
  entry({
    id: 'dashboard',
    name: 'Dashboard',
    path: '/admin',
    permission: 'dashboard.overview.view',
    description: 'The first screen after sign-in: headline numbers, items that need attention, the newest website enquiries, events and recent activity. It is read-only.',
    steps: [
      'Read the number cards, such as Active programmes and Inquiries this week. Click a card to open its page.',
      'Check Needs attention for waiting work, for example unread contact messages.',
      'In Inbox, switch between the Inquiries, Jobs and Messages tabs.',
      'Look at Upcoming events and Activity for what is coming and what was recently done.',
      'Click Refresh to load the latest figures.',
    ],
    note: 'Nothing is edited here. A card, chart or panel appears only when the dashboard data for it is available to you.',
    form: {
      sections: [section('Headline numbers', [
        field('Active programmes', '24', 'readonly', '6 faculties'),
        field('Teaching seats', '3,200', 'readonly', '85 rooms'),
        field('Inquiries this week', '42', 'readonly', '+5 vs last week'),
        field('Job applications', '17', 'readonly', '3 open vacancies'),
      ])],
      actions: ['Refresh'],
      data: table(['Needs attention', 'Count'], [
        ['New admission inquiries to follow up', '8'],
        ['Unread contact messages', '3'],
        ['Job applications waiting for screening', '5'],
      ]),
    },
    flow: {
      needs: [need('Website enquiries', 'leads', 'Feed the inquiry chart and Inbox'), need('Programmes', 'programmes', 'Counted in the cards')],
      stages: [
        stage('Read the figures', 'dashboard', 'Cards, chart and Needs attention', [link('Programmes by faculty', 'programmes')]),
        stage('Open the queue', 'leads', 'Follow up new inquiries', [link('Contact messages', 'contact-messages'), link('Recruitment', 'recruitment')]),
        stage('Check the trail', 'audit-log', 'See who did what'),
      ],
      arrows: ['pick', 'verify'],
      returnLabel: 'Come back to the Dashboard and click Refresh',
    },
  }),
  entry({
    id: 'profile',
    name: 'My profile',
    path: '/admin/profile',
    permission: null,
    description: 'Your own account details, password, signed-in devices, roles and permission counts.',
    steps: [
      'On the Profile tab, check your name, username, official email, phone and last sign-in.',
      'Open the Security tab and fill Current password, New password and Confirm new password.',
      'Click Update password.',
      'Under Two-step sign-in press Switch on, scan the picture with an authenticator app, type the 6 digits and keep the 8 spare codes in a safe place.',
      'Under Active sessions, click Sign out beside a device you do not recognise.',
      'Open Roles & access to see your roles and the permissions per module.',
    ],
    note: 'With two-step sign-in on, every sign-in asks a code from your phone; a spare code works once. A new password needs at least 10 characters with an uppercase letter, a lowercase letter and a number. Changing it signs out your other sessions. Profile details are read-only here.',
    form: {
      sections: [section('Change password', [
        field('Current password', '••••••••••', 'text'),
        field('New password', '••••••••••••', 'text', 'At least 10 characters, upper, lower and a number'),
        field('Confirm new password', '••••••••••••', 'text'),
      ])],
      actions: ['Update password'],
      data: table(['Device', 'Signed in', 'Action'], [
        ['Chrome · Admin portal (This device)', '14 Sep 2026 09:10', ''],
        ['Safari · Admin portal', '12 Sep 2026 17:45', 'Sign out'],
      ]),
    },
    flow: {
      needs: [need('A staff account', 'users', 'Created by an access administrator'), need('A role', 'roles', 'Decides what you can open')],
      stages: [
        stage('Review details', 'profile', 'Name, email and last sign-in'),
        stage('Secure the account', 'profile', 'Change password, sign out old devices', [link('All sessions', 'sessions')]),
        stage('Check access', 'profile', 'Roles and permissions by module', [link('Roles', 'roles')]),
      ],
      arrows: ['secure', 'confirm'],
      returnLabel: 'Ask an access administrator to correct details or roles',
    },
  }),
];
