import { PERMISSIONS, matches } from './permissions.catalog.js';

/** Default system roles — docs/03 §6.2. `grant` patterns minus `except` patterns, resolved against the catalogue. */
const ROLES = [
  { code: 'SUPER_ADMIN', name: 'Super Admin', description: 'Full access to every module. Always audited.', grant: ['*'] },
  { code: 'IT_ADMIN', name: 'IT Admin', description: 'Users, roles, settings and communication.', grant: ['access.*', 'settings.*', 'comms.*', 'dashboard.*'] },
  { code: 'REGISTRAR', name: 'Registrar', description: 'Student records, registration and transcripts.', grant: ['students.*', 'academic.*.view', 'registration.*', 'exams.transcripts.*', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'ACADEMIC_COORDINATOR', name: 'Academic Coordinator', description: 'Catalogue and academic operations.', grant: ['academic.*', 'registration.windows.*', 'students.projects.*', 'dashboard.*'] },
  { code: 'DEAN', name: 'Dean', description: 'One faculty: view, curricula, and first approval of results when no HOD can.', scope: 'faculty', grant: ['academic.*.view', 'academic.curricula.approve', 'students.students.view', 'exams.section-results.view|approve', 'exams.grade-changes.view|approve', 'hr.leave-requests.view', 'dashboard.*'] },
  { code: 'HOD', name: 'Head of Department', description: 'One department: view, sections, leave, and first approval of results.', scope: 'department', grant: ['academic.*.view', 'academic.class-sections.update', 'students.students.view', 'exams.section-results.view|approve', 'exams.grade-changes.view|approve', 'hr.leave-requests.view|approve', 'dashboard.*'] },
  { code: 'ADMISSIONS_OFFICER', name: 'Admissions Officer', description: 'Runs admission cycles day to day.', grant: ['admissions.*', 'dashboard.*'], except: ['admissions.merit-runs.publish', 'admissions.offers.issue'] },
  { code: 'ADMISSIONS_MANAGER', name: 'Admissions Manager', description: 'Full admissions control.', grant: ['admissions.*', 'dashboard.*'] },
  { code: 'EXAM_CONTROLLER', name: 'Controller of Examinations', description: 'Exams, results and transcripts.', grant: ['exams.*', 'students.clearance.view|approve', 'comms.tickets.*', 'dashboard.*'], except: ['exams.section-results.approve', 'exams.grade-changes.approve'] },
  { code: 'FINANCE_OFFICER', name: 'Finance Officer', description: 'Fee vouchers, payments at the counter, fines and refund requests (cannot verify or approve).', grant: ['finance.invoices.*', 'finance.payments.create|view', 'finance.challans.*', 'finance.fee-setup.view', 'finance.scholarships.view', 'finance.fines.create|view', 'finance.refunds.create|view', 'finance.reconciliation.view|create', 'finance.reports.view', 'finance.accounts.view', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'FINANCE_MANAGER', name: 'Finance Manager', description: 'Full finance control including approvals.', grant: ['finance.*', 'students.holds.create|view', 'students.clearance.view|approve', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'ACCOUNTANT', name: 'Accountant', description: 'Journals, vendor bills, accounts and reports.', grant: ['finance.journals.*', 'finance.accounts.view', 'finance.vendors.*', 'finance.budgets.view', 'finance.reports.*', 'dashboard.*'] },
  { code: 'HR_OFFICER', name: 'HR Officer', description: 'HR operations except payroll approval.', grant: ['hr.*', 'dashboard.*'], except: ['hr.payroll-runs.approve'] },
  { code: 'HR_MANAGER', name: 'HR Manager', description: 'Full HR control including submitting approved payroll to Finance.', grant: ['hr.*', 'dashboard.*'] },
  { code: 'PAYROLL_OFFICER', name: 'Payroll Officer', description: 'Prepares payroll runs and pay setup.', grant: ['hr.payroll-runs.view|create|calculate', 'hr.salary-structures.*', 'hr.setup.view|create', 'hr.loans.view|create', 'dashboard.*'] },
  { code: 'FACILITIES_MANAGER', name: 'Facilities Manager', description: 'Buildings, rooms, bookings and maintenance.', grant: ['campus.*', 'dashboard.*'] },
  { code: 'LIBRARIAN', name: 'Librarian', description: 'Library catalogue and circulation.', grant: ['library.*', 'students.clearance.view|approve', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'HOSTEL_WARDEN', optionalScope: 'building', name: 'Hostel Warden', description: 'Hostel allocations and incidents.', grant: ['hostel.*', 'students.clearance.view|approve', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'TRANSPORT_MANAGER', name: 'Transport Manager', description: 'Routes, vehicles and subscriptions.', grant: ['transport.*', 'students.clearance.view|approve', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'CONTENT_EDITOR', name: 'Content Editor', description: 'Public website content.', grant: ['content.*', 'dashboard.*'] },
  { code: 'STUDENT_AFFAIRS', name: 'Student Affairs', description: 'Discipline, student requests and ID cards.', grant: ['students.discipline-cases.*', 'students.status-requests.view|approve', 'students.id-cards.view|create', 'students.letters.view|create|approve', 'students.students.view', 'comms.tickets.*', 'dashboard.*'] },
  { code: 'AUDITOR', name: 'Auditor', description: 'Read-only access to everything.', grant: ['*.view', '*.export'] },
];

export const SUPER_ADMIN = 'SUPER_ADMIN';

/** RS1 — roles that are always given for one department or faculty: { HOD: 'department', DEAN: 'faculty' }. */
export const ROLE_SCOPE = Object.fromEntries(ROLES.filter((role) => role.scope).map((role) => [role.code, role.scope]));
/** RS11 — roles that are given for the whole university or for one building: { HOSTEL_WARDEN: 'building' }. */
export const OPTIONAL_SCOPE = Object.fromEntries(ROLES.filter((role) => role.optionalScope).map((role) => [role.code, role.optionalScope]));

export const SYSTEM_ROLES = ROLES.map((role) => ({
  ...role,
  permissions: PERMISSIONS.map((permission) => permission.code)
    .filter((code) => role.grant.some((pattern) => matches(pattern, code)) && !(role.except ?? []).some((pattern) => matches(pattern, code))),
}));
