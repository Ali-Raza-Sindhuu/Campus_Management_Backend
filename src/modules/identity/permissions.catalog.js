/**
 * Permission catalogue — docs/03 §6. Codes are "<module>.<resource>.<action>".
 * Declared in code and synced to the `permissions` table by `npm run migrate`; the admin UI edits roles, never codes.
 * Each module will move its own list into `modules/<m>/permissions.js` when that module gets admin endpoints.
 */
const CRUD = ['view', 'create', 'update', 'delete', 'export'];

const modules = {
  dashboard: { overview: ['view'] },
  manual: { 'software-features': ['view'], 'system-flow': ['view'], 'production-flow': ['view'], 'modules-flows': ['view'] },
  campus: { buildings: CRUD, rooms: CRUD, 'room-bookings': [...CRUD, 'approve'], maintenance: [...CRUD, 'approve'], assets: CRUD },
  academic: {
    faculties: CRUD, departments: CRUD, programs: CRUD, courses: CRUD, curricula: [...CRUD, 'approve'], policies: CRUD,
    terms: CRUD, calendar: [...CRUD, 'publish'], batches: CRUD, 'course-offerings': CRUD, 'class-sections': CRUD, timetable: [...CRUD, 'publish'],
  },
  registration: { windows: CRUD, enrollments: [...CRUD, 'approve'], 'add-drop': [...CRUD, 'approve'], attendance: ['view', 'create', 'update', 'approve', 'export'] },
  admissions: {
    cycles: CRUD, applications: [...CRUD, 'approve'], scrutiny: ['view', 'update', 'approve'], tests: [...CRUD, 'publish'], interviews: CRUD,
    'merit-runs': [...CRUD, 'publish'], offers: [...CRUD, 'issue'], leads: CRUD, grievances: CRUD, setup: CRUD,
  },
  students: {
    students: CRUD, 'status-requests': [...CRUD, 'approve'], transfers: [...CRUD, 'approve'], holds: CRUD, 'discipline-cases': [...CRUD, 'approve'],
    'id-cards': CRUD, clearance: [...CRUD, 'approve'], requests: [...CRUD, 'approve'], imports: ['view', 'create'], 'term-activation': ['view', 'create'], standing: ['view', 'update'], projects: ['view', 'create', 'update'],
  },
  exams: {
    schedule: [...CRUD, 'publish'], seating: CRUD, 'section-results': ['view', 'update', 'approve', 'controller-approve', 'publish', 'export'],
    'grade-changes': [...CRUD, 'approve', 'controller-approve'], transcripts: ['view', 'create', 'export'], 'degree-audits': ['view', 'create', 'export'], convocation: CRUD,
  },
  finance: {
    'fee-setup': [...CRUD, 'approve'], invoices: [...CRUD, 'approve'], payments: [...CRUD, 'approve'], challans: CRUD, reconciliation: ['view', 'create', 'approve'],
    scholarships: [...CRUD, 'approve'], fines: CRUD, refunds: [...CRUD, 'approve'], journals: [...CRUD, 'approve', 'post'], accounts: CRUD,
    budgets: [...CRUD, 'approve'], vendors: CRUD, reports: ['view', 'export'],
  },
  hr: {
    employees: CRUD, recruitment: [...CRUD, 'approve', 'publish'], onboarding: CRUD, contracts: [...CRUD, 'approve'], 'leave-requests': [...CRUD, 'approve'],
    attendance: CRUD, 'payroll-runs': [...CRUD, 'calculate', 'approve', 'post'], 'salary-structures': CRUD, loans: CRUD, appraisals: [...CRUD, 'approve'],
    training: CRUD, separations: [...CRUD, 'approve'], setup: CRUD,
  },
  library: { catalogue: CRUD, circulation: CRUD, members: CRUD, reservations: CRUD, fines: CRUD },
  hostel: { hostels: CRUD, applications: [...CRUD, 'approve'], allocations: CRUD, 'fee-plans': CRUD, incidents: CRUD },
  transport: { routes: CRUD, vehicles: CRUD, subscriptions: CRUD },
  content: { pages: [...CRUD, 'publish'], posts: [...CRUD, 'publish'], banners: [...CRUD, 'publish'], faqs: CRUD, leadership: CRUD, 'contact-messages': ['view', 'update', 'delete', 'export'], media: CRUD },
  comms: { announcements: [...CRUD, 'publish'], 'email-outbox': ['view', 'update'], tickets: CRUD },
  reports: { catalogue: ['view', 'export'], exports: ['view', 'create', 'delete'] },
  settings: { institution: ['view', 'update'], sequences: ['view', 'update'], 'email-templates': CRUD, 'document-templates': CRUD, system: ['view', 'update'] },
  access: { users: [...CRUD, 'manage'], roles: CRUD, permissions: ['view'], sessions: ['view', 'delete'], 'audit-logs': ['view', 'export'] },
};

const label = (value) => value.replaceAll('-', ' ');

export const PERMISSIONS = Object.entries(modules).flatMap(([module, resources]) =>
  Object.entries(resources).flatMap(([resource, actions]) =>
    actions.map((action) => ({ code: `${module}.${resource}.${action}`, module, resource, action, description: `${action} ${label(resource)}` }))));

/** RS5 — catalogue data that a scoped role reads for the whole university. */
export const SHARED_CODES = new Set(['dashboard.overview.view', ...['faculties', 'departments', 'programs', 'courses', 'curricula', 'policies', 'terms', 'calendar', 'timetable'].map((name) => `academic.${name}.view`)]);

/** RS4 — the only other codes a scoped role can use. Add a code here only when each of its scoped routes filters by `request.scope`. */
export const SCOPED_CODES = new Set([
  'academic.batches.view', 'academic.course-offerings.view', 'academic.class-sections.view', 'academic.class-sections.update', 'academic.curricula.approve', 'students.students.view',
  'exams.section-results.view', 'exams.section-results.approve', 'exams.grade-changes.view', 'exams.grade-changes.approve', 'hr.leave-requests.view', 'hr.leave-requests.approve',
]);

/** Matches a code against a pattern: "*", "finance.*", "*.view", "finance.payments.create|view", "hr.*.view". */
export function matches(pattern, code) {
  const want = pattern.split('.');
  const have = code.split('.');
  if (want.length === 1 && want[0] === '*') return true;
  if (want.length === 2 && want[1] === '*') return have[0] === want[0];
  if (want.length === 2 && want[0] === '*') return have[2] === want[1];
  return want.every((part, index) => part === '*' || part.split('|').includes(have[index]));
}
