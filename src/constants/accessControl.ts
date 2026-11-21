export const ADMIN_ACCESS_ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'ADMISSIONS_OFFICER',
  'ACADEMIC_OFFICER',
  'FINANCE_OFFICER',
  'FINANCE_MANAGER',
  'TREASURER',
  'ACCOUNTS_OFFICER',
  'PROCUREMENT_OFFICER',
  'DEPARTMENT_HEAD',
  'HR_MANAGER',
  'FACULTY',
  'LIBRARIAN',
  'STUDENT_SERVICES',
  'FACILITIES_MANAGER',
  'HOSTEL_WARDEN',
  'TRANSPORT_MANAGER',
  'AUDITOR',
] as const;

export const ACCESS_CONTROL_PERMISSIONS = [
  { code: 'access.users.manage', name: 'Manage user accounts' },
  { code: 'access.roles.manage', name: 'Manage role permissions' },
  { code: 'access.audit.read', name: 'View access audit log' },
  { code: 'access.pages.read', name: 'View registered pages' },
] as const;

export const PAGE_PERMISSION_ACTIONS = ['view', 'create', 'edit', 'delete', 'export'] as const;
export type PagePermissionAction = typeof PAGE_PERMISSION_ACTIONS[number];

export function pagePermissionCode(path: string, action: PagePermissionAction): string {
  return `admin.page:${path}:${action}`;
}
