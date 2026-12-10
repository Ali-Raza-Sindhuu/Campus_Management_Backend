import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authenticateAdmission, authenticateAdmin, createAdmissionSession, createSession, authenticate, publicUser, registerAdmissionAccount, registerStudent, removeAdmissionSession, removeSession, seedSuperAdmin } from '../services/authService.js';
import { AdministrationUser, Role, StudentProfile, StudentsUser } from '../../../../models/index.js';
import { config } from '../../../../config/env.js';
import { passwordPolicyMessage } from '../../../../lib/passwordPolicy.js';
import { authSessionCookieOptions } from '../../../../lib/authSessionCookieOptions.js';
import { ADMIN_ACCESS_ROLES } from '../../../../constants/accessControl.js';
import { sequelize } from '../../../../db/connection.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { changeUserPassword } from '../services/passwordChangeService.js';
import { HrEmployee } from '../../../hr/people/models/employee.js';

const loginSchema = z.object({ email: z.string().trim().min(1).max(190), password: z.string().min(1) });
const adminLoginSchema = z.object({ username: z.string().trim().min(1).max(190), password: z.string().min(1) }).strict();
const passwordSchema = z.string().min(6, passwordPolicyMessage).regex(/[A-Z]/, passwordPolicyMessage).regex(/[^A-Za-z0-9\s]/, passwordPolicyMessage);
const changePasswordSchema = z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema }).strict();
const adminProfileSchema = z.object({
  version: z.coerce.number().int().nonnegative(),
  name: z.string().trim().min(2).max(150).optional(),
  phone: z.string().trim().min(5).max(30).nullable().optional(),
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/).optional(),
  email: z.string().trim().email().max(190).transform((value) => value.toLowerCase()).optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), { message: 'Provide at least one profile field to update' });
const registerSchema = z.object({ name: z.string().trim().min(2).max(150), email: z.string().email(), phone: z.string().trim().min(5).max(30), password: passwordSchema, passwordConfirmation: passwordSchema }).refine((value) => value.password === value.passwordConfirmation, { path: ['passwordConfirmation'], message: 'Passwords do not match' });
const profileSchema = z.object({ name: z.string().trim().min(2).max(150), phone: z.string().trim().min(5).max(30), dateOfBirth: z.string().date().optional().or(z.literal('')), cnic: z.string().trim().max(30).optional(), nationality: z.string().trim().max(80).optional(), address: z.string().trim().max(2000).optional() });
const cookieOptions = authSessionCookieOptions(config.nodeEnv === 'production');
export const passwordChangeRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many password change attempts. Try again later.', errors: [] } });

export async function adminLogin(request: Request, response: Response): Promise<void> { const input = adminLoginSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid login details', errors: input.error.issues }); return; } const user = await authenticateAdmin(input.data.username, input.data.password, [...ADMIN_ACCESS_ROLES]); if (!user) { response.status(401).json({ success: false, message: 'Invalid username or password', errors: [] }); return; } response.cookie('campus_session', await createSession(user.id), cookieOptions); response.json({ success: true, message: 'Staff login successful', data: { user: publicUser(user, await Role.findByPk(user.roleId)) } }); }
export async function studentRegister(request: Request, response: Response): Promise<void> { const input = registerSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid registration details', errors: input.error.issues }); return; } try { const user = await registerStudent({ name: input.data.name, email: input.data.email, phone: input.data.phone, password: input.data.password }); response.cookie('campus_session', await createSession(user.id), cookieOptions); response.status(201).json({ success: true, message: 'Student account created and signed in', data: { user: publicUser(user, await Role.findByPk(user.roleId)), verification: { emailVerified: false, phoneVerified: false } } }); } catch (error) { if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') { response.status(409).json({ success: false, message: 'Email or phone is already registered', errors: [] }); return; } throw error; } }
export async function studentLogin(request: Request, response: Response): Promise<void> { const input = loginSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid login details', errors: input.error.issues }); return; } const user = await authenticate(input.data.email, input.data.password, ['STUDENT']); const studentAccount = user ? await StudentsUser.findOne({ where: { userId: user.id, accountStatus: 'ACTIVE' } }) : null; if (!user || !studentAccount) { response.status(401).json({ success: false, message: 'Invalid student credentials or account not activated', errors: [] }); return; } response.cookie('campus_session', await createSession(user.id), cookieOptions); response.json({ success: true, message: 'Student login successful', data: { user: publicUser(user, await Role.findByPk(user.roleId)), mustChangePassword: user.mustChangePassword } }); }
export async function admissionRegister(request: Request, response: Response): Promise<void> { const input = registerSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid registration details', errors: input.error.issues }); return; } try { const account = await registerAdmissionAccount(input.data); response.cookie('admission_session', await createAdmissionSession(account.id), cookieOptions); response.status(201).json({ success: true, message: 'Admission account created and signed in', data: { account: { id: account.id, name: account.name, email: account.email, phone: account.phone } } }); } catch (error) { if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') { response.status(409).json({ success: false, message: 'Email or phone is already registered', errors: [] }); return; } throw error; } }
export async function admissionLogin(request: Request, response: Response): Promise<void> { const input = loginSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid login details', errors: input.error.issues }); return; } const account = await authenticateAdmission(input.data.email, input.data.password); if (!account) { response.status(401).json({ success: false, message: 'Invalid admission email or password', errors: [] }); return; } response.cookie('admission_session', await createAdmissionSession(account.id), cookieOptions); response.json({ success: true, message: 'Admission login successful', data: { account: { id: account.id, name: account.name, email: account.email, phone: account.phone } } }); }
export async function admissionMe(request: Request, response: Response): Promise<void> { const account = request.admissionAccount; if (!account) { response.status(401).json({ success: false, message: 'Admission authentication required', errors: [] }); return; } response.json({ success: true, message: 'Authenticated admission account', data: { account: { id: account.id, name: account.name, email: account.email, phone: account.phone } } }); }
export async function logout(request: Request, response: Response): Promise<void> { await Promise.all([removeSession(request.cookies?.campus_session), removeAdmissionSession(request.cookies?.admission_session)]); response.clearCookie('campus_session'); response.clearCookie('admission_session'); response.json({ success: true, message: 'Logged out successfully', data: null }); }
export async function currentUser(request: Request, response: Response): Promise<void> { const user = request.authenticatedUser; if (!user) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; } const role = await Role.findByPk(user.roleId); const profile = role?.name === 'STUDENT' ? await StudentProfile.findOne({ where: { userId: user.id } }) : null; response.json({ success: true, message: 'Authenticated user', data: { user: publicUser(user, role), profile } }); }
export async function adminMe(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser;
  if (!user) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const [administrationAccount, employee] = await Promise.all([
    AdministrationUser.findOne({ where: { userId: user.id }, attributes: ['id', 'staffNumber', 'username', 'accountStatus'] }),
    HrEmployee.findOne({ where: { userId: user.id }, attributes: ['id', 'employeeNumber', 'fullName', 'officialEmail', 'status'] }),
  ]);
  response.json({
    success: true,
    message: 'Authenticated administrator profile',
    data: {
      user: { ...publicUser(user, request.authenticatedRole), avatarUrl: user.avatarUrl, version: user.version, createdAt: user.createdAt.toISOString() },
      profile: { avatarUrl: user.avatarUrl },
      linkedRecords: { administrationAccount, employee },
    },
  });
}
export async function updateAdminMe(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser;
  if (!user) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const parsed = adminProfileSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid administrator profile details', errors: parsed.error.issues }); return; }
  const { version, username, ...changes } = parsed.data;
  try {
    await sequelize.transaction(async (transaction) => {
      await updateWithVersion(user, version, changes, transaction);
      if (username !== undefined) {
        const administrationAccount = await AdministrationUser.findOne({ where: { userId: user.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (!administrationAccount) throw new Error('Administrator account record is missing.');
        await administrationAccount.update({ username }, { transaction });
      }
      await audit(user.id, 'ADMIN_PROFILE_UPDATED', 'User', user.id, { fields: [...Object.keys(changes), ...(username === undefined ? [] : ['username'])] }, transaction);
    });
  } catch (error) {
    if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      response.status(409).json({ success: false, message: 'That username or email is already in use.', errors: [] });
      return;
    }
    throw error;
  }
  response.json({
    success: true,
    message: 'Administrator profile updated',
    data: { user: { ...publicUser(user, request.authenticatedRole), avatarUrl: user.avatarUrl, version: user.version, createdAt: user.createdAt.toISOString() }, profile: { avatarUrl: user.avatarUrl } },
  });
}
export async function changePassword(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser;
  if (!user) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const parsed = changePasswordSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid password change details', errors: parsed.error.issues }); return; }
  const sessionToken = await changeUserPassword(user.id, parsed.data.currentPassword, parsed.data.newPassword);
  response.cookie('campus_session', sessionToken, cookieOptions);
  response.json({ success: true, message: 'Password changed successfully; other sessions have been revoked', data: null });
}
export async function updateStudentProfile(request: Request, response: Response): Promise<void> { const user = request.authenticatedUser; if (!user) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; } const input = profileSchema.safeParse(request.body); if (!input.success) { response.status(400).json({ success: false, message: 'Invalid profile details', errors: input.error.issues }); return; } await user.update({ name: input.data.name, phone: input.data.phone }); const profile = await StudentProfile.findOne({ where: { userId: user.id } }); if (profile) await profile.update({ dateOfBirth: input.data.dateOfBirth || null, cnic: input.data.cnic || null, nationality: input.data.nationality || null, address: input.data.address || null }); response.json({ success: true, message: 'Profile updated', data: { user: publicUser(user, await Role.findByPk(user.roleId)), profile } }); }
export async function initializeAdmin(name: string, email: string, password: string, username: string): Promise<void> { await seedSuperAdmin(name, email, password, username); }
