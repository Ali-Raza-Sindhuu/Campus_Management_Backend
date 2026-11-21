import type { NextFunction, Request, Response } from 'express';
import { getAdmissionSessionAccountId, getSessionUserId } from '../services/authService.js';
import { AdmissionAccount, Role, User } from '../models/index.js';

declare module 'express-serve-static-core' {
  interface Request {
    authenticatedUser?: User;
    authenticatedRole?: Role;
    admissionAccount?: AdmissionAccount;
  }
}

export async function requireAdmissionAuth(request: Request, response: Response, next: NextFunction): Promise<void> {
  const accountId = await getAdmissionSessionAccountId(request.cookies?.admission_session);
  if (!accountId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const account = await AdmissionAccount.findByPk(accountId);
  const user = account ? await User.findByPk(account.userId) : null;
  const role = user ? await Role.findByPk(user.roleId) : null;
  if (!account || !user || !role || !user.isActive || account.accountStatus !== 'ACTIVE') { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  request.admissionAccount = account;
  request.authenticatedUser = user;
  request.authenticatedRole = role;
  next();
}

export async function requireAuth(request: Request, response: Response, next: NextFunction): Promise<void> {
  const userId = await getSessionUserId(request.cookies?.campus_session);
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const user = await User.findByPk(userId); const role = user ? await Role.findByPk(user.roleId) : null;
  if (!user || !role || !user.isActive) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  request.authenticatedUser = user; request.authenticatedRole = role; next();
}

export function requireRoles(...roles: string[]) { return (request: Request, response: Response, next: NextFunction): void => {
  const roleName = request.authenticatedRole?.name;
  const admissionAliasAllowed = request.path.startsWith('/admin/admissions') && roles.includes('ADMIN') && ['ADMISSION_MANAGER', 'ADMISSION_OFFICER', 'FINANCE_MANAGER'].includes(roleName ?? '');
  const academicAliasAllowed = (request.path.startsWith('/admin/academic') || request.path.startsWith('/admin/institution') || request.path.startsWith('/admin/program') || request.path.startsWith('/admin/department') || request.path.startsWith('/admin/degree') || request.path.startsWith('/admin/semester') || request.path.startsWith('/admin/course') || request.path.startsWith('/admin/curricul') || request.path.startsWith('/admin/grading') || request.path.startsWith('/admin/admission-sessions')) && roles.includes('ADMIN') && ['ACADEMIC_MANAGER', 'FACULTY_DEAN', 'DEPARTMENT_HEAD', 'ACADEMIC_OFFICER'].includes(roleName ?? '');
  if (!roleName || (!roles.includes(roleName) && !admissionAliasAllowed && !academicAliasAllowed)) { response.status(403).json({ success: false, message: 'Insufficient permissions', errors: [] }); return; }
  next();
}; }
