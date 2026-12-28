import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { AppError } from '../../shared/errors/AppError.js';
import { select, selectOne } from '../../shared/db/query.js';
import { decryptField, encryptField, hashField } from '../../shared/lib/secureField.js';
import { verifyPassword } from './crypto.js';
import { keyUri, matchCode, newRecoveryCodes, newSecret, plainCode } from './totp.js';

/** Two-step sign-in of members (docs/13 §14.0, SE10–SE12). */
const run = (sql, replacements, transaction, type = QueryTypes.UPDATE) => sequelize.query(sql, { replacements, type, transaction });
const wrong = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please fix the highlighted fields.', [{ path, message }]);
const codeHash = (userId, code) => hashField(`${userId}:${plainCode(code)}`);

export async function twoStepState(userId) {
  const user = await selectOne('SELECT mfa_enabled FROM users WHERE id = :userId', { userId }, ['mfaEnabled']);
  const left = await selectOne('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = :userId AND used_at IS NULL', { userId }, ['n']);
  return { enabled: Boolean(user?.mfaEnabled), codesLeft: left.n };
}

/** Uses up an app code or a spare code. Both statements are conditional, so the same code cannot pass twice, also not at the same moment. */
export async function useSecondStep(userId, code) {
  const digits = String(code).replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const user = await selectOne('SELECT mfa_secret, mfa_last_step FROM users WHERE id = :userId', { userId }, ['mfaLastStep']);
    const step = user?.mfaSecret ? matchCode(decryptField(user.mfaSecret), digits, user.mfaLastStep ?? 0) : null;
    if (!step) return null;
    const [, changed] = await run('UPDATE users SET mfa_last_step = :step WHERE id = :userId AND (mfa_last_step IS NULL OR mfa_last_step < :step)', { step, userId });
    return changed ? 'app' : null;
  }
  const [, changed] = await run('UPDATE user_recovery_codes SET used_at = NOW(3) WHERE user_id = :userId AND code_hash = :hash AND used_at IS NULL', { userId, hash: codeHash(userId, digits) });
  return changed ? 'spare' : null;
}

async function checkPassword(userId, password) {
  const { passwordHash } = await selectOne('SELECT password_hash FROM users WHERE id = :userId', { userId });
  if (!(await verifyPassword(password, passwordHash))) throw wrong('password', 'The password is incorrect');
}

/** The key waits in `mfa_secret` and does nothing until a code proves that the app has it. */
export async function startTwoStep(auth, password) {
  await checkPassword(auth.userId, password);
  const secret = newSecret();
  const [, changed] = await run('UPDATE users SET mfa_secret = :secret, mfa_last_step = NULL WHERE id = :userId AND mfa_enabled = 0', { secret: encryptField(secret), userId: auth.userId });
  if (!changed) throw new AppError(409, 'INVALID_STATE', 'Two-step sign-in is already on.');
  const site = await selectOne('SELECT name FROM institution_profile ORDER BY id LIMIT 1', {});
  return { secret, uri: keyUri(secret, auth.user.username, site?.name ?? 'Campus') };
}

async function writeCodes(userId, transaction) {
  const codes = newRecoveryCodes();
  await run('DELETE FROM user_recovery_codes WHERE user_id = :userId', { userId }, transaction, QueryTypes.RAW);
  for (const code of codes) await run('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (:userId, :hash)', { userId, hash: codeHash(userId, code) }, transaction, QueryTypes.INSERT);
  return codes;
}

export async function confirmTwoStep(auth, code) {
  const user = await selectOne('SELECT mfa_enabled, mfa_secret FROM users WHERE id = :userId', { userId: auth.userId }, ['mfaEnabled']);
  if (user.mfaEnabled || !user.mfaSecret) throw new AppError(409, 'INVALID_STATE', 'Start again: scan the code first.');
  if (!/^\d{6}$/.test(code) || await useSecondStep(auth.userId, code) !== 'app') throw wrong('code', 'This code is not correct. Check the time of your phone.');
  return sequelize.transaction(async (transaction) => {
    await run('UPDATE users SET mfa_enabled = 1 WHERE id = :userId', { userId: auth.userId }, transaction);
    await run("UPDATE auth_sessions SET revoked_at = NOW(3) WHERE realm = 'member' AND subject_id = :userId AND id <> :sessionId AND revoked_at IS NULL", { userId: auth.userId, sessionId: auth.sessionId }, transaction);
    return { codes: await writeCodes(auth.userId, transaction) };
  });
}

/** New spare codes; the old ones stop working. */
export async function renewCodes(auth, password) {
  await checkPassword(auth.userId, password);
  if (!(await twoStepState(auth.userId)).enabled) throw new AppError(409, 'INVALID_STATE', 'Two-step sign-in is off.');
  return { codes: await sequelize.transaction((transaction) => writeCodes(auth.userId, transaction)) };
}

export async function clearTwoStep(userId, transaction) {
  const [, changed] = await run('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_last_step = NULL WHERE id = :userId AND mfa_enabled = 1', { userId }, transaction);
  await run('DELETE FROM user_recovery_codes WHERE user_id = :userId', { userId }, transaction, QueryTypes.RAW);
  return Boolean(changed);
}
export async function stopTwoStep(auth, { password, code }) {
  await checkPassword(auth.userId, password);
  if (!await useSecondStep(auth.userId, code)) throw wrong('code', 'This code is not correct');
  await sequelize.transaction((transaction) => clearTwoStep(auth.userId, transaction));
}

/** Staff without the second step, for the Security center. */
export const twoStepCounts = async () => (await select(`SELECT COUNT(*) AS staff, COALESCE(SUM(u.mfa_enabled = 1), 0) AS secured FROM users u WHERE u.status = 'active' AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)`, {}, ['staff', 'secured']))[0];
