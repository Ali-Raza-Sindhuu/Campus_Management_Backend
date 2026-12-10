import { createHash, randomBytes } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { col, fn, Op, where, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionAccount, AdmissionAuthSession, AdministrationUser, AuthSession, Role, StudentProfile, StudentsUser, User } from '../../../../models/index.js';
import { isValidPassword, passwordPolicyMessage } from '../../../../lib/passwordPolicy.js';

const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const sessionId = (token: string) => createHash('sha256').update(token).digest('hex');
function normalizeAdminUsername(value: string, userId: number): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  return cleaned.length >= 3 ? cleaned : `admin-${userId}`;
}

export async function createSession(userId: number, transaction?: Transaction): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await AuthSession.destroy({ where: { expiresAt: { [Op.lte]: new Date() } }, transaction });
  await AuthSession.create({ id: sessionId(token), userId, expiresAt: new Date(Date.now() + sessionLifetimeMs) }, { transaction });
  return token;
}
export async function removeSession(token: string | undefined): Promise<void> {
  if (token) await AuthSession.destroy({ where: { id: sessionId(token) } });
}
export async function createAdmissionSession(admissionAccountId: number): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await AdmissionAuthSession.destroy({ where: { expiresAt: { [Op.lte]: new Date() } } });
  await AdmissionAuthSession.create({ id: sessionId(token), admissionAccountId, expiresAt: new Date(Date.now() + sessionLifetimeMs) });
  return token;
}
export async function removeAdmissionSession(token: string | undefined): Promise<void> {
  if (token) await AdmissionAuthSession.destroy({ where: { id: sessionId(token) } });
}
export async function getAdmissionSessionAccountId(token: string | undefined): Promise<number | undefined> {
  if (!token) return undefined;
  const session = await AdmissionAuthSession.findOne({ where: { id: sessionId(token) } });
  if (!session) return undefined;
  if (session.expiresAt <= new Date()) { await session.destroy(); return undefined; }
  return session.admissionAccountId;
}
export async function getSessionUserId(token: string | undefined): Promise<number | undefined> {
  if (!token) return undefined;
  const session = await AuthSession.findOne({ where: { id: sessionId(token) } });
  if (!session) return undefined;
  if (session.expiresAt <= new Date()) {
    await session.destroy();
    return undefined;
  }
  return session.userId;
}
export async function seedSuperAdmin(name: string, email: string, password: string, username: string): Promise<void> {
  const configuredUsername = username.trim();
  if (!name.trim() || !email.trim() || !/^[A-Za-z0-9._-]{3,64}$/.test(configuredUsername) || !isValidPassword(password)) {
    throw new Error(`ADMIN_NAME, ADMIN_EMAIL, ADMIN_USERNAME, and a valid ADMIN_PASSWORD are required to seed the administrator. ${passwordPolicyMessage}`);
  }
  const [role] = await Role.findOrCreate({ where: { name: 'SUPER_ADMIN' } });
  const [user] = await User.findOrCreate({
    where: { email: email.trim().toLowerCase() },
    defaults: { name: name.trim(), email: email.trim().toLowerCase(), phone: null, passwordHash: await hash(password, 12), roleId: role.id, isActive: true },
  });
  let administrationAccount = await AdministrationUser.findOne({ where: { userId: user.id } });
  if (!administrationAccount) {
    const usernameOwner = await AdministrationUser.findOne({ where: { username: configuredUsername } });
    if (usernameOwner) throw new Error('ADMIN_USERNAME is already assigned to another administrator.');
    administrationAccount = await AdministrationUser.create({ userId: user.id, username: configuredUsername, accountStatus: 'ACTIVE' });
  } else {
    const previousBootstrapUsername = normalizeAdminUsername(
      administrationAccount.staffNumber || user.email?.split('@')[0] || '',
      user.id,
    ).toLowerCase();
    if (administrationAccount.username.toLowerCase() === previousBootstrapUsername
      && administrationAccount.username !== configuredUsername) {
      const usernameOwner = await AdministrationUser.findOne({ where: { username: configuredUsername } });
      if (usernameOwner && usernameOwner.userId !== user.id) {
        throw new Error('ADMIN_USERNAME is already assigned to another administrator.');
      }
      await administrationAccount.update({ username: configuredUsername });
    }
  }
}
export async function registerStudent(input: { name: string; email: string; phone: string; password: string }): Promise<User> {
  const transaction = await sequelize.transaction();
  try {
    const [role] = await Role.findOrCreate({ where: { name: 'STUDENT' }, transaction });
    const user = await User.create({
      name: input.name,
      email: input.email,
      phone: input.phone,
      passwordHash: await hash(input.password, 12),
      roleId: role.id,
      isActive: true,
    }, { transaction });
    await StudentsUser.create({ userId: user.id, accountStatus: 'ACTIVE' }, { transaction });
    await transaction.commit();
    return user;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
export async function registerAdmissionAccount(input: { name: string; email: string; phone: string; password: string }): Promise<AdmissionAccount> {
  const transaction = await sequelize.transaction();
  try {
    const [role] = await Role.findOrCreate({ where: { name: 'STUDENT' }, transaction });
    const shadowPassword = randomBytes(48).toString('hex');
    const user = await User.create({ name: input.name, email: input.email, phone: input.phone, passwordHash: await hash(shadowPassword, 12), roleId: role.id, isActive: true }, { transaction });
    await StudentProfile.create({ userId: user.id }, { transaction });
    const account = await AdmissionAccount.create({ userId: user.id, name: input.name, email: input.email.toLowerCase(), phone: input.phone, passwordHash: await hash(input.password, 12), accountStatus: 'ACTIVE' }, { transaction });
    await transaction.commit();
    return account;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
export async function authenticateAdmission(email: string, password: string): Promise<AdmissionAccount | null> {
  const account = await AdmissionAccount.findOne({ where: { email: email.trim().toLowerCase(), accountStatus: 'ACTIVE' } });
  if (!account || !(await compare(password, account.passwordHash))) return null;
  return account;
}
export async function authenticate(emailOrPhone: string, password: string, allowedRoles: string[]): Promise<User | null> {
  const identifierCondition = allowedRoles.length === 1 && allowedRoles[0] === 'STUDENT'
    ? { [Op.or]: [{ email: emailOrPhone }, { phone: emailOrPhone }] }
    : { email: emailOrPhone };
  const user = await User.findOne({
    where: identifierCondition,
    include: [{ model: Role, as: 'role', required: true }],
  });
  if (!user || !user.isActive) return null;
  const role = await Role.findByPk(user.roleId);
  if (!role || !allowedRoles.includes(role.name) || !(await compare(password, user.passwordHash))) return null;
  await user.update({ lastLoginAt: new Date() });
  return user;
}
export async function authenticateAdmin(username: string, password: string, allowedRoles: string[]): Promise<User | null> {
  const normalizedUsername = username.trim().toLowerCase();
  const users = await User.findAll({
    where: {
      isActive: true,
      [Op.and]: [where(fn('LOWER', col('administrationAccount.username')), normalizedUsername)],
    },
    include: [
      { model: Role, as: 'role', required: true, where: { name: { [Op.in]: allowedRoles } } },
      { model: AdministrationUser, as: 'administrationAccount', required: true },
    ],
  });
  if (users.length !== 1) return null;
  const user = users[0];
  if (!(await compare(password, user.passwordHash))) return null;
  await user.update({ lastLoginAt: new Date() });
  return user;
}
export function publicUser(user: User, role?: Role | null) { return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: role?.name }; }
