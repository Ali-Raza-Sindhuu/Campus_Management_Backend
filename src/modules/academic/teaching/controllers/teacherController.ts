import type { Request, Response } from 'express';
import { compare } from 'bcryptjs';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { Role, TeachersUser, User } from '../../../../models/index.js';
import { createSession, publicUser, removeSession } from '../../../../services/authService.js';
import { authSessionCookieOptions } from '../../../../lib/authSessionCookieOptions.js';
import { config } from '../../../../config/env.js';
import { HrError } from '../../../hr/index.js';

const cookieOptions = authSessionCookieOptions(config.nodeEnv === 'production');
const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).strict();
export const teacherLoginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

export async function teacherLogin(request: Request, response: Response): Promise<void> {
  const input = loginSchema.parse(request.body);
  const user = await User.findOne({ where: { email: input.email.toLowerCase() }, include: [{ model: Role, as: 'role', required: true }] });
  const account = user ? await TeachersUser.findOne({ where: { userId: user.id, accountStatus: 'ACTIVE' } }) : null;
  if (!user || !account || user.role?.name !== 'TEACHER' || !user.isActive || !(await compare(input.password, user.passwordHash))) throw new HrError('Invalid teacher credentials', 401);
  response.cookie('campus_session', await createSession(user.id), cookieOptions);
  response.json({ success: true, message: 'Teacher login successful', data: { user: publicUser(user, user.role), mustChangePassword: user.mustChangePassword } });
}
export async function teacherLogout(request: Request, response: Response): Promise<void> { await removeSession(request.cookies?.campus_session); response.clearCookie('campus_session'); response.json({ success: true, message: 'Logged out', data: null }); }
export async function teacherMe(request: Request, response: Response): Promise<void> { const user = request.authenticatedUser!; response.json({ success: true, message: 'Authenticated teacher', data: { user: publicUser(user, request.authenticatedRole), mustChangePassword: user.mustChangePassword } }); }
