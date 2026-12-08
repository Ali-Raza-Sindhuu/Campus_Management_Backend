import type { NextFunction, Request, Response } from 'express';
import { getAdmissionSessionAccountId, getSessionUserId, removeSession } from '../modules/auth/index.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { AdmissionAccount, Role, User } from '../models/index.js';
import { ApplicantAuthProfile } from '../modules/admissions/applications/models/applicantAuth.js';
import { getApplicantSessionAccountId } from '../modules/admissions/applications/services/applicantAuthService.js';

declare module 'express-serve-static-core' {
  interface Request {
    authenticatedUser?: User;
    authenticatedRole?: Role;
    admissionAccount?: AdmissionAccount;
    applicantAuthProfile?: ApplicantAuthProfile;
    guardianId?: number;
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

export async function requireApplicantAuth(request: Request, response: Response, next: NextFunction): Promise<void> {
  const accountId = await getApplicantSessionAccountId(request.cookies?.applicant_session);
  if (!accountId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const [account, profile] = await Promise.all([
    AdmissionAccount.findByPk(accountId),
    ApplicantAuthProfile.findByPk(accountId),
  ]);
  if (!account || account.accountStatus !== 'ACTIVE' || !profile || !profile.emailVerifiedAt || !profile.phoneVerifiedAt) {
    response.status(401).json({ success: false, message: 'Authentication required', errors: [] });
    return;
  }
  request.admissionAccount = account;
  request.applicantAuthProfile = profile;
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

export async function requireActiveEmployee(request: Request, response: Response, next: NextFunction): Promise<void> {
  const userId = request.authenticatedUser?.id;
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const [employee] = await sequelize.query<{ id: number }>(
    `SELECT e.id FROM teachers_user t JOIN hr_employees e ON e.id = t.employee_id
     JOIN hr_appointments a ON a.employee_id = e.id AND a.status IN ('APPROVED','ACTIVE') AND a.start_date <= CURRENT_DATE() AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE())
     LEFT JOIN hr_contracts c ON c.appointment_id = a.id AND c.status = 'ACTIVE' AND c.start_date <= CURRENT_DATE() AND c.end_date >= CURRENT_DATE()
     JOIN hr_designations d ON d.id = a.designation_id AND d.is_teaching = 1
     WHERE t.user_id = :userId AND t.account_status = 'ACTIVE' AND e.status = 'ACTIVE' AND (a.employment_type = 'PERMANENT' OR c.id IS NOT NULL) LIMIT 1`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  if (!employee) {
    await removeSession(request.cookies?.campus_session);
    response.status(403).json({ success: false, message: 'Teacher account is not linked to an active teaching appointment', errors: [] });
    return;
  }
  next();
}
