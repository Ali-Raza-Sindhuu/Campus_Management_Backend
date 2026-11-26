import type { Request, Response } from 'express';
import { compare, hash } from 'bcryptjs';
import { QueryTypes } from 'sequelize';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { sequelize } from '../db/connection.js';
import { Role, TeachersUser, User } from '../models/index.js';
import { createSession, publicUser, removeSession } from '../services/authService.js';
import { authSessionCookieOptions } from '../lib/authSessionCookieOptions.js';
import { config } from '../config/env.js';
import { HrError } from '../services/hr/hrErrors.js';

const cookieOptions = authSessionCookieOptions(config.nodeEnv === 'production');
const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1) }).strict();
const accountSchema = z.object({ email: z.string().trim().email(), password: z.string().min(8) }).strict();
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

export async function createTeacherAccount(request: Request, response: Response): Promise<void> {
  const employeeId = Number(request.params.employeeId); const input = accountSchema.parse(request.body);
  const result = await sequelize.transaction(async (transaction) => {
    const [employee] = await sequelize.query<{ id: number; full_name: string; official_email: string | null; status: string }>(
      `SELECT e.id, e.full_name, e.official_email, e.status FROM hr_employees e JOIN hr_appointments a ON a.employee_id=e.id AND a.status IN ('APPROVED','ACTIVE') AND a.start_date <= CURRENT_DATE() AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE()) JOIN hr_designations d ON d.id=a.designation_id AND d.is_teaching=1 WHERE e.id=:employeeId AND e.status='ACTIVE' LIMIT 1`, { replacements: { employeeId }, type: QueryTypes.SELECT, transaction });
    if (!employee) throw new HrError('Employee is not an active teaching employee with a valid appointment', 409);
    const role = await Role.findOne({ where: { name: 'TEACHER' }, transaction, lock: transaction.LOCK.UPDATE }); if (!role) throw new HrError('Teacher role is not configured', 500);
    const existing = await TeachersUser.findOne({ where: { employeeId }, transaction, lock: transaction.LOCK.UPDATE }); if (existing) throw new HrError('Teacher account already exists', 409);
    const user = await User.create({ name: employee.full_name, email: input.email.toLowerCase(), phone: null, passwordHash: await hash(input.password, 12), roleId: role.id, isActive: true, mustChangePassword: true }, { transaction });
    await TeachersUser.create({ userId: user.id, employeeId, accountStatus: 'ACTIVE' }, { transaction });
    await sequelize.query('UPDATE hr_employees SET user_id = :userId, updated_at = NOW() WHERE id = :employeeId', { replacements: { userId: user.id, employeeId }, type: QueryTypes.UPDATE, transaction });
    return user;
  });
  response.status(201).json({ success: true, message: 'Teacher account created', data: { user: publicUser(result, await Role.findByPk(result.roleId)), mustChangePassword: true } });
}
export async function setTeacherAccountStatus(request: Request, response: Response): Promise<void> {
  const employeeId = Number(request.params.employeeId); const input = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).strict().parse(request.body);
  await sequelize.transaction(async (transaction) => { const account = await TeachersUser.findOne({ where: { employeeId }, transaction, lock: transaction.LOCK.UPDATE }); if (!account) throw new HrError('Teacher account not found', 404); await account.update({ accountStatus: input.status }, { transaction }); await User.update({ isActive: input.status === 'ACTIVE' }, { where: { id: account.userId }, transaction }); if (input.status === 'INACTIVE') await sequelize.query('DELETE FROM auth_sessions WHERE user_id=:userId', { replacements: { userId: account.userId }, type: QueryTypes.DELETE, transaction }); });
  response.json({ success: true, message: `Teacher account ${input.status.toLowerCase()}`, data: null });
}
