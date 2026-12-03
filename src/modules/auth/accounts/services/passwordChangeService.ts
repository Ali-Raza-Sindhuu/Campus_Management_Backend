import { compare, hash } from 'bcryptjs';
import { sequelize } from '../../../../db/connection.js';
import { AuthSession, User } from '../../../../models/index.js';
import { isValidPassword, passwordPolicyMessage } from '../../../../lib/passwordPolicy.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { createSession } from './authService.js';

export async function changeUserPassword(userId: number, currentPassword: string, newPassword: string, minimumLength = 6): Promise<string> {
  if (newPassword.length < minimumLength || !isValidPassword(newPassword)) {
    throw new HrError(minimumLength > 6 ? `Password must be at least ${minimumLength} characters and follow the password policy` : passwordPolicyMessage, 400);
  }
  if (newPassword === currentPassword) throw new HrError('New password must differ from the current password', 400);
  const newPasswordHash = await hash(newPassword, 12);

  return sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) throw new HrError('User not found', 404);
    if (!(await compare(currentPassword, user.passwordHash))) throw new HrError('Current password is incorrect', 400);

    await user.update({ passwordHash: newPasswordHash, mustChangePassword: false, passwordChangedAt: new Date(), version: user.version + 1 }, { transaction });
    await AuthSession.destroy({ where: { userId }, transaction });
    const newSessionToken = await createSession(userId, transaction);
    await audit(userId, 'PASSWORD_CHANGED', 'User', userId, {}, transaction);
    return newSessionToken;
  });
}
