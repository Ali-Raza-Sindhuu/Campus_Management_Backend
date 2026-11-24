/** Permission codes, roles and the default role mapping for the HR module. SUPER_ADMIN holds every permission implicitly in code. */
export const HR_PERMISSION_CODES = [
  'hr.org.read', 'hr.org.manage', 'hr.config.read', 'hr.config.manage', 'hr.access.manage',
  'hr.employee.read', 'hr.employee.create', 'hr.employee.update', 'hr.employee.status', 'hr.employee.identity.read', 'hr.employee.bank.read', 'hr.employee.bank.update',
  'hr.document.read', 'hr.document.manage', 'hr.document.verify', 'hr.qualification.manage', 'hr.qualification.verify', 'hr.eligibility.evaluate', 'hr.eligibility.override',
  'hr.appointment.read', 'hr.appointment.create', 'hr.appointment.approve', 'hr.contract.manage', 'hr.promotion.request', 'hr.promotion.decide', 'hr.roleassignment.manage',
  'hr.recruitment.requisition.create', 'hr.recruitment.requisition.approve', 'hr.recruitment.candidate.manage', 'hr.recruitment.interview.score', 'hr.recruitment.hire',
  'hr.teaching.read', 'hr.teaching.assign', 'hr.teaching.override', 'hr.workload.read', 'hr.workload.config', 'hr.overload.approve', 'hr.supervision.manage', 'hr.advisor.manage',
  'hr.leave.config', 'hr.leave.approve.manager', 'hr.leave.approve.hr', 'hr.leave.adjust', 'hr.attendance.read', 'hr.attendance.manage', 'hr.attendance.import', 'hr.holiday.manage',
  'hr.appraisal.config', 'hr.appraisal.manage', 'hr.appraisal.review', 'hr.appraisal.calibrate',
  'hr.payroll.config', 'hr.payroll.prepare', 'hr.payroll.approve', 'hr.payroll.lock', 'hr.payroll.view_all', 'hr.salary.read', 'hr.salary.update', 'hr.loan.manage',
  'hr.separation.initiate', 'hr.separation.approve', 'hr.settlement.approve', 'hr.clearance.manage', 'hr.report.read', 'hr.report.export',
  'hr.self.read', 'hr.self.update', 'hr.self.leave', 'hr.self.payslip', 'hr.self.attendance', 'hr.self.appraisal',
] as const;
export type HrPermission = typeof HR_PERMISSION_CODES[number];

export const HR_ROLES = ['HR_MANAGER', 'HR_OFFICER', 'PAYROLL_OFFICER', 'DEPARTMENT_HEAD', 'DEAN', 'FACULTY_DEAN', 'FACULTY', 'STAFF', 'ADMISSION_OFFICER', 'FINANCE_OFFICER', 'SCHOLARSHIP_COMMITTEE'] as const;
/** Roles allowed to sign in through /staff/login. */
export const STAFF_LOGIN_ROLES: string[] = [...HR_ROLES];
/** Roles that see every employee (scope level ALL). */
export const ALL_SCOPE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'HR_MANAGER', 'HR_OFFICER', 'PAYROLL_OFFICER'];
export const canonicalHrRoleName = (roleName: string): string => {
  const normalized = roleName.trim().toUpperCase();
  return normalized === 'FACULTY_DEAN' ? 'DEAN' : normalized;
};

const codes = (...list: string[]): string[] => list;
const prefixed = (...prefixes: string[]): string[] => HR_PERMISSION_CODES.filter((code) => prefixes.some((prefix) => code === prefix || code.startsWith(`${prefix}.`)));
const SELF = codes('hr.self.read', 'hr.self.update', 'hr.self.leave', 'hr.self.payslip', 'hr.self.attendance', 'hr.self.appraisal');
const HEAD = [...codes('hr.org.read', 'hr.employee.read', 'hr.teaching.read', 'hr.teaching.assign', 'hr.workload.read', 'hr.supervision.manage', 'hr.advisor.manage', 'hr.leave.approve.manager', 'hr.attendance.read', 'hr.appraisal.review', 'hr.recruitment.requisition.create', 'hr.recruitment.requisition.approve', 'hr.recruitment.interview.score', 'hr.promotion.request', 'hr.report.read'), ...SELF];
const DEAN = [...HEAD, ...codes('hr.overload.approve', 'hr.recruitment.requisition.approve')];

export const ROLE_PERMISSIONS: Record<string, string[]> = {
  HR_MANAGER: [...new Set([...prefixed('hr.org', 'hr.config', 'hr.employee', 'hr.document', 'hr.qualification', 'hr.eligibility', 'hr.appointment', 'hr.contract', 'hr.promotion', 'hr.roleassignment', 'hr.recruitment', 'hr.workload', 'hr.holiday', 'hr.attendance', 'hr.separation', 'hr.clearance', 'hr.report'),
    ...codes('hr.teaching.read', 'hr.overload.approve', 'hr.leave.config', 'hr.leave.approve.hr', 'hr.leave.adjust', 'hr.appraisal.config', 'hr.appraisal.manage', 'hr.appraisal.calibrate', 'hr.payroll.approve', 'hr.payroll.lock', 'hr.payroll.view_all', 'hr.salary.read', 'hr.salary.update', 'hr.settlement.approve'), ...SELF])],
  HR_OFFICER: codes('hr.org.read', 'hr.employee.read', 'hr.employee.create', 'hr.employee.update', 'hr.document.read', 'hr.document.manage', 'hr.qualification.manage', 'hr.appointment.read', 'hr.appointment.create', 'hr.recruitment.requisition.create', 'hr.recruitment.candidate.manage', 'hr.teaching.read', 'hr.leave.approve.hr', 'hr.attendance.read', 'hr.attendance.manage', 'hr.attendance.import', 'hr.holiday.manage', 'hr.separation.initiate', 'hr.clearance.manage', 'hr.report.read', ...SELF),
  PAYROLL_OFFICER: codes('hr.org.read', 'hr.employee.read', 'hr.payroll.config', 'hr.payroll.prepare', 'hr.payroll.view_all', 'hr.salary.read', 'hr.loan.manage', 'hr.report.read', 'hr.report.export', ...SELF),
  DEPARTMENT_HEAD: HEAD,
  DEAN,
  FACULTY_DEAN: DEAN,
  FACULTY: SELF, STAFF: SELF, ADMISSION_OFFICER: SELF, FINANCE_OFFICER: SELF, SCHOLARSHIP_COMMITTEE: SELF,
};

export const permissionName = (code: string): string => { const parts = code.replace(/^hr\./, '').split('.'); return `${parts[0][0].toUpperCase()}${parts[0].slice(1)}: ${parts.slice(1).join(' ').replaceAll('_', ' ') || 'access'}`; };
