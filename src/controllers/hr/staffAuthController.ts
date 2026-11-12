import type { Request, Response } from 'express';
import { z } from 'zod';
import { hash, compare } from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { STAFF_LOGIN_ROLES } from '../../constants/hrPermissions.js';
import { authenticate, createSession, removeSession, publicUser } from '../../services/authService.js';
import { loadSettings } from '../../services/hr/settingsService.js';
import { getPermissionsForRole } from '../../services/hr/permissionService.js';
import { resolveScope } from '../../services/hr/scope.js';
import { audit } from '../../services/hr/audit.js';
import { ok, parseBody } from '../../lib/hrHttp.js';
import { HrError } from '../../services/hr/hrErrors.js';
import { sequelize } from '../../db/connection.js';
import { QueryTypes } from 'sequelize';

const COOKIE_NAME = 'campus_session';
const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const isProduction = process.env.NODE_ENV === 'production';

function cookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: isProduction, maxAge: SESSION_MAX_AGE_MS };
}

export const staffLoginRateLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many login attempts. Please try again later.', errors: [] } });

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) }).strict();
const changePasswordSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1) }).strict();

export async function staffLogin(request: Request, response: Response): Promise<void> {
  const { email, password } = parseBody(loginSchema, request.body);
  const user = await authenticate(email, password, STAFF_LOGIN_ROLES);
  if (!user) throw new HrError('Invalid email or password', 401);
  const { Role } = await import('../../models/index.js');
  const role = await Role.findByPk(user.roleId);
  if (!role) throw new HrError('Authentication failed', 401);
  const token = await createSession(user.id);
  response.cookie(COOKIE_NAME, token, cookieOptions());
  ok(response, 'Login successful', { ...publicUser(user, role), mustChangePassword: !!(user as typeof user & { mustChangePassword?: boolean }).mustChangePassword });
}

export async function staffMe(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser!;
  const role = request.authenticatedRole!;
  const permissions = await getPermissionsForRole(role.name);
  const scope = await resolveScope(user.id, role.name);
  ok(response, 'OK', {
    ...publicUser(user, role),
    mustChangePassword: !!(user as typeof user & { mustChangePassword?: boolean }).mustChangePassword,
    permissions: permissions.has('*') ? ['*'] : [...permissions],
    scope: { level: scope.level, departmentIds: scope.departmentIds, academicUnitIds: scope.academicUnitIds, officeIds: scope.officeIds },
  });
}

export async function staffChangePassword(request: Request, response: Response): Promise<void> {
  const { currentPassword, newPassword } = parseBody(changePasswordSchema, request.body);
  const user = request.authenticatedUser!;
  const settings = await loadSettings();
  const minLength = Number(settings.staffPasswordMinLength ?? 10);
  if (newPassword.length < minLength) throw new HrError(`New password must be at least ${minLength} characters`, 400);
  if (newPassword === currentPassword) throw new HrError('New password must differ from the current password', 400);
  const { User } = await import('../../models/index.js');
  const dbUser = await User.findByPk(user.id);
  if (!dbUser) throw new HrError('User not found', 404);
  const passwordHash = (dbUser as typeof dbUser & { passwordHash: string }).passwordHash;
  if (!(await compare(currentPassword, passwordHash))) throw new HrError('Current password is incorrect', 400);
  const newHash = await hash(newPassword, 12);
  await sequelize.query('UPDATE users SET password_hash = :hash, must_change_password = 0, password_changed_at = NOW(), updated_at = NOW() WHERE id = :id', { replacements: { hash: newHash, id: user.id }, type: QueryTypes.UPDATE });
  // Rotate session - destroy old, create new
  await removeSession(request.cookies?.[COOKIE_NAME]);
  const newToken = await createSession(user.id);
  response.cookie(COOKIE_NAME, newToken, cookieOptions());
  await audit(user.id, 'HR_PASSWORD_CHANGED', 'User', user.id, {});
  ok(response, 'Password changed successfully', null);
}

export async function staffLogout(request: Request, response: Response): Promise<void> {
  await removeSession(request.cookies?.[COOKIE_NAME]);
  response.clearCookie(COOKIE_NAME);
  ok(response, 'Logged out', null);
}
