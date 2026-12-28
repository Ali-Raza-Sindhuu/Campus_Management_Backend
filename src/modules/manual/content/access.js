import { entry, field, link, need, section, stage, table } from '../kit.js';

export default [
  entry({
    id: 'security-center', name: 'Security center', path: '/admin/access/security', permission: 'access.audit-logs.view',
    description: 'One page with the security score, safeguards in force, sign-in activity, live sessions, accounts at risk and recent security events.',
    steps: [
      'Press "Refresh" to load the latest figures; the page also reloads each minute.',
      'Read the score, the "Security controls" list and "Top failing sources".',
      'Under "Active sessions", press "End" and confirm with "End session" to sign a device out.',
      'Under "Accounts at risk", press "Unlock" so a person can sign in again.',
    ],
    note: '5 failed sign-ins lock an account for 15 minutes. Ending a session needs the sessions delete permission, unlocking needs the users manage permission, and you cannot end your own session here.',
    form: {
      sections: [section('Summary', [field('Security score', '88 of 100', 'readonly'), field('Active sessions', '24', 'readonly'), field('Failed sign-ins (24 h)', '6', 'readonly'), field('Locked accounts', '1', 'readonly')])],
      actions: ['Refresh', 'Unlock', 'End'],
      data: table(['Person', 'Portal', 'Device', 'Last seen'], [
        ['Ayesha Example', 'Admin', 'Chrome on Windows', '26 Dec 2026, 09:12'],
        ['Bilal Sample', 'Student', 'Safari on iOS', '26 Dec 2026, 08:55'],
      ]),
    },
    flow: {
      needs: [need('User accounts', 'users', 'Sign-ins are recorded per account')],
      stages: [
        stage('Watch the signals', 'security-center', 'Failed sign-ins, locks and sessions'),
        stage('Act on a risk', 'security-center', 'End a session or unlock an account', [link('Sessions', 'sessions'), link('Users', 'users')]),
        stage('Check the record', 'audit-log', 'Every action is written to the audit log'),
      ],
      arrows: ['spot', 'recorded'],
      returnLabel: 'An ended session can sign in again; disable to keep out.',
    },
  }),
  entry({
    id: 'users', name: 'Users', path: '/admin/access/users', permission: 'access.users.view',
    description: 'Every account that can sign in. Open one to change its roles and details, reset the password or stop its access.',
    steps: [
      'Search or filter by account type, State and Role, then open a person.',
      'For staff without an HR record, press "New user", fill in the fields and press "Create account".',
      'Give the person the temporary password; it is shown only once.',
      'Press "Change roles", add a role (with its Department, Faculty or Hostel if asked), then "Save roles".',
      'If a person lost their phone, press "Switch off" beside Two-step sign-in, after you checked who is asking.',
      'Use "Reset password", "Unlock", "Disable" or "Enable account" as needed.',
    ],
    note: 'A Hostel Warden is given for all hostels or for one; then only that hostel opens. Employees and students get accounts from HR and Admissions. You cannot change your own roles or disable yourself, or manage someone with more access than you. Disabling needs a reason. At least one active Super Admin must remain.',
    form: {
      sections: [section('New user', [
        field('Full name *', 'Ayesha Example'),
        field('Username *', 'ayesha.example', 'text', 'It cannot be changed later.'),
        field('Email *', 'ayesha@example.com'),
        field('Phone', '0300-0000000'),
        field('First role', 'No role yet', 'select', 'Scoped roles are added on the next page.'),
      ])],
      actions: ['Cancel', 'Create account'],
      data: table(['Person', 'Belongs to', 'Roles', 'Last sign-in', 'State'], [
        ['Ayesha Example', 'No record', 'Auditor', 'Never', 'Active'],
        ['Bilal Sample', 'Employee', 'Finance Officer', '2 h ago', 'Active'],
      ]),
    },
    flow: {
      needs: [need('Roles to give', 'roles', 'System or custom roles'), need('Departments', 'departments', 'For head of department roles')],
      stages: [
        stage('Create the account', 'users', 'Or it comes from HR or Admissions', [link('Employees', 'employees')]),
        stage('Give roles', 'users', 'Roles can have start and end dates', [link('Roles', 'roles')]),
        stage('Person signs in', 'sessions', 'They set their own password at first sign-in'),
      ],
      arrows: ['assign', 'sign in'],
      returnLabel: 'Change roles, reset the password or disable the account.',
    },
  }),
  entry({
    id: 'roles', name: 'Roles', path: '/admin/access/roles', permission: 'access.roles.view',
    description: 'A role is a set of permissions given to people. System roles come with the software; you can make custom roles.',
    steps: [
      'Open a role to see its permissions and the people who have it.',
      'Press "New role", or open a role and press "Copy" to start from it.',
      'Enter Name and "What this role is for", tick the permissions module by module, then press "Create role".',
      'For a custom role, press "Edit role", change it and press "Save role".',
      'Press "Delete" to remove a custom role that nobody has.',
    ],
    note: 'System roles cannot be edited or deleted. You can only add or remove permissions you hold, and cannot edit a role you have unless you are Super Admin. Giving an action also gives "See". A role in use cannot be deleted.',
    form: {
      sections: [section('Role', [field('Name *', 'Admissions desk'), field('What this role is for', 'Reads applications and handles enquiries.'), field('State', 'In use', 'select', 'Shown when editing.'), field('See applications', 'Yes', 'check'), field('Delete applications', 'No', 'check')])],
      actions: ['Cancel', 'Create role'],
      data: table(['Role', 'Permissions', 'People'], [['Admissions desk', '14 permissions', '3 people'], ['Audit reader', '9 permissions', '1 person']]),
    },
    flow: {
      needs: [need('Permission list', 'permissions', 'Shows what each permission allows')],
      stages: [
        stage('Make the role', 'roles', 'New, or a copy of a system role'),
        stage('Choose permissions', 'roles', 'Module by module, then save', [link('Permissions', 'permissions')]),
        stage('Give it to people', 'users', 'Added on the user page'),
      ],
      arrows: ['tick', 'assign'],
      returnLabel: 'Edit the custom role; changes apply from the next click.',
    },
  }),
  entry({
    id: 'permissions', name: 'Permissions', path: '/admin/access/permissions', permission: 'access.permissions.view',
    description: 'A read-only list of what each permission allows and which roles hold it. It answers "who can do this?".',
    steps: [
      'Type words in the search box, for example "approve refunds".',
      'Filter by Module or by "Held by" a role.',
      'Open a module to see its permissions, codes and the roles that hold them.',
      'Press a role name to open that role.',
    ],
    note: 'Nothing can be changed here; the list comes from the software. To change who holds a permission, edit the role. "Super Admin only" means no other role has it.',
    form: {
      sections: [section('Filters', [field('Search', 'approve refunds'), field('Module', 'Finance', 'select'), field('Held by', 'Any role', 'select')])],
      actions: [],
      data: table(['Permission', 'Code', 'Held by'], [['Approve refunds', 'finance.refunds.approve', 'Finance Manager'], ['See audit logs', 'access.audit-logs.view', 'Auditor']]),
    },
    flow: {
      needs: [need('Roles', 'roles', 'Permissions are held through roles')],
      stages: [
        stage('Find the permission', 'permissions', 'Search by words or filter by module'),
        stage('See who holds it', 'permissions', 'Roles are listed beside each permission'),
        stage('Edit the role', 'roles', 'Change a custom role if needed', [link('Users', 'users')]),
      ],
      arrows: ['look up', 'open role'],
      returnLabel: 'Clear the search or filters to see the whole list.',
    },
  }),
  entry({
    id: 'sessions', name: 'Sessions', path: '/admin/access/sessions', permission: 'access.sessions.view',
    description: 'Everyone signed in right now, in all portals, with device, IP address and last activity. It refreshes each minute.',
    steps: [
      'Search by name, username or IP, or choose the Admin, Teacher or Student portal.',
      'Check the Device, "Signed in" and "Last active" columns.',
      'Press "End" on a row.',
      'Confirm with "End session".',
    ],
    note: 'Ending needs the sessions delete permission. You cannot end your own session here, or one of a person with more access than you. Unsaved work on that device is lost; disable the account to keep the person out.',
    form: {
      sections: [section('Filters', [field('Search', 'ayesha'), field('Portal', 'All', 'select')])],
      actions: ['End'],
      data: table(['Person', 'Portal', 'Device', 'Signed in', 'Last active'], [
        ['Ayesha Example', 'Admin', 'Chrome on Windows', '1 h ago', 'Just now'],
        ['Bilal Sample', 'Teacher', 'Firefox on Linux', '3 h ago', '20 min ago'],
      ]),
    },
    flow: {
      needs: [need('User accounts', 'users', 'A session starts when a person signs in')],
      stages: [
        stage('Person signs in', 'users', 'A session starts on that device'),
        stage('Review sessions', 'sessions', 'Look for unknown devices or addresses'),
        stage('End if needed', 'sessions', 'The device must sign in again', [link('Audit log', 'audit-log')]),
      ],
      arrows: ['appears', 'act'],
      returnLabel: 'The person signs in again; disable the account to stop it.',
    },
  }),
  entry({
    id: 'audit-log', name: 'Audit log', path: '/admin/access/audit-log', permission: 'access.audit-logs.view',
    description: 'A read-only record of who did what and when, including sign-ins, changes and approvals with old and new values.',
    steps: [
      'Choose a day on the 30-day bars, or set the From and To dates.',
      'Filter by Person, Action and Record, or search a person, IP or record number.',
      'Open an entry to see "What changed", the device and the history of that record.',
      'Press "Save as CSV" to download the filtered entries.',
    ],
    note: 'Entries cannot be edited or deleted. Passwords, identity and account numbers are hidden. Saving needs the export permission, holds at most 10,000 entries and is itself recorded.',
    form: {
      sections: [section('Filters', [field('Search', 'Ayesha'), field('Person', 'All', 'select'), field('Action', 'Update', 'select'), field('Record', 'User', 'select'), field('From', '2026-12-01', 'date'), field('To', '2026-12-26', 'date')])],
      actions: ['Save as CSV'],
      data: table(['Time', 'Entry', 'From'], [['09:14', 'Ayesha Example changed user 42', '192.0.2.10'], ['08:50', 'Bilal Sample signed in', '192.0.2.24']]),
    },
    flow: {
      needs: [need('Activity in the system', 'users', 'Entries appear as people work')],
      stages: [
        stage('Something happens', 'users', 'A sign-in, change or approval'),
        stage('It is recorded', 'audit-log', 'Person, time, IP and old and new values'),
        stage('Review or export', 'audit-log', 'Filter, open an entry or save a CSV', [link('Security center', 'security-center')]),
      ],
      arrows: ['logged', 'search'],
      returnLabel: 'The log cannot change; correct the record on its own page.',
    },
  }),
];
