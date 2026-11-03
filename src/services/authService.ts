import { randomBytes } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { Role, StudentProfile, User } from '../models/index.js';

const sessions = new Map<string, number>();
export function createSession(userId: number): string { const token = randomBytes(32).toString('hex'); sessions.set(token, userId); return token; }
export function removeSession(token: string | undefined): void { if (token) sessions.delete(token); }
export function getSessionUserId(token: string | undefined): number | undefined { return token ? sessions.get(token) : undefined; }
export async function seedSuperAdmin(name: string, email: string, password: string): Promise<void> { if (!name || !email || !password || password.length < 12) return; const [role] = await Role.findOrCreate({ where: { name: 'SUPER_ADMIN' } }); await User.findOrCreate({ where: { email }, defaults: { name, email, phone: null, passwordHash: await hash(password, 12), roleId: role.id, isActive: true } }); }
export async function registerStudent(input: { name: string; email: string; phone: string; password: string }): Promise<User> { const [role] = await Role.findOrCreate({ where: { name: 'STUDENT' } }); const user = await User.create({ name: input.name, email: input.email, phone: input.phone, passwordHash: await hash(input.password, 12), roleId: role.id, isActive: true }); await StudentProfile.create({ userId: user.id }); return user; }
export async function authenticate(email: string, password: string, allowedRoles: string[]): Promise<User | null> { const user = await User.findOne({ where: { email }, include: [{ model: Role, as: 'role', required: true }] }); if (!user || !user.isActive) return null; const role = await Role.findByPk(user.roleId); if (!role || !allowedRoles.includes(role.name) || !(await compare(password, user.passwordHash))) return null; await user.update({ lastLoginAt: new Date() }); return user; }
export function publicUser(user: User, role?: Role | null) { return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: role?.name }; }
