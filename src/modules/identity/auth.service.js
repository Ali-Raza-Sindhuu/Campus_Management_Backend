import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { sequelize } from '../../db/connection.js';
import { AppError } from '../../shared/errors/AppError.js';
import { select, selectOne } from '../../shared/db/query.js';
import { DUMMY_HASH, hashPassword, newToken, passwordProblems, sha256, verifyPassword } from './crypto.js';
import { useSecondStep } from './twoStep.service.js';
import { BUILDING_CODES, SCOPED_CODES, SHARED_CODES } from './permissions.catalog.js';
import { OPTIONAL_SCOPE, ROLE_SCOPE, SUPER_ADMIN } from './roles.catalog.js';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const run = (sql, replacements, type = QueryTypes.UPDATE) => sequelize.query(sql, { replacements, type });

export const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'The username/email or password is incorrect.');

export async function audit({ userId = null, realm = 'member', action, entityType, entityId = null, before = null, after = null, context = {} }) {
  await run(`INSERT INTO audit_logs (actor_user_id, actor_realm, action, entity_type, entity_id, \`before\`, \`after\`, ip, user_agent, request_id)
    VALUES (:userId, :realm, :action, :entityType, :entityId, :before, :after, :ip, :userAgent, :requestId)`,
  { userId, realm, action, entityType, entityId: entityId === null ? null : String(entityId), before: before ? JSON.stringify(before) : null, after: after ? JSON.stringify(after) : null, ip: context.ip ?? null, userAgent: context.userAgent ?? null, requestId: context.requestId ?? null }, QueryTypes.INSERT);
}

/**
 * What a user may do (docs/13 §14.0, RS1–RS4). `permissions` hold for the whole university; `scopes` maps a code to the
 * department ids it holds for. `heads` and `deans` are the departments reached as HOD and as Dean.
 */
export async function loadAccess(userId) {
  const held = await select(`SELECT ur.id, r.code, r.name, ur.scope_type, ur.scope_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id
    WHERE ur.user_id = :userId AND r.status = 'active'
      AND (ur.valid_from IS NULL OR ur.valid_from <= CURDATE()) AND (ur.valid_to IS NULL OR ur.valid_to >= CURDATE())`, { userId });
  // RS1: a scoped role without its scope opens nothing.
  const roles = held.filter((role) => role.scopeType === (ROLE_SCOPE[role.code] ?? 'global') || (OPTIONAL_SCOPE[role.code] && role.scopeType === OPTIONAL_SCOPE[role.code]));
  const access = { roles, permissions: [], scopes: {}, heads: [], deans: [], isSuperAdmin: roles.some((role) => role.code === SUPER_ADMIN) };
  if (!roles.length) return access;
  const [grants, departments, buildings] = await Promise.all([
    select('SELECT ur.id, p.code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE ur.id IN (:ids) ORDER BY p.code', { ids: roles.map((role) => role.id) }),
    roles.some((role) => ['department', 'faculty'].includes(role.scopeType)) ? select('SELECT id, faculty_id FROM departments WHERE deleted_at IS NULL') : [],
    roles.some((role) => role.scopeType === 'building') ? select('SELECT id FROM buildings WHERE deleted_at IS NULL') : [],
  ]);
  const everywhere = new Set();
  const scopes = {};
  for (const role of roles) {
    const codes = grants.filter((row) => Number(row.id) === Number(role.id)).map((row) => row.code);
    if (role.scopeType === 'global') { codes.forEach((code) => everywhere.add(code)); continue; }
    if (role.scopeType === 'building') {
      // RS11: a building role holds building ids. Its codes are never those of a department role, so the two kinds of id cannot mix.
      const here = buildings.some((row) => Number(row.id) === Number(role.scopeId));
      for (const code of codes) {
        if (SHARED_CODES.has(code)) everywhere.add(code);
        else if (here && BUILDING_CODES.has(code)) (scopes[code] ??= new Set()).add(Number(role.scopeId));
      }
      continue;
    }
    const key = role.scopeType === 'faculty' ? 'facultyId' : 'id';
    const ids = departments.filter((row) => Number(row[key]) === Number(role.scopeId)).map((row) => Number(row.id));
    access[role.scopeType === 'faculty' ? 'deans' : 'heads'].push(...ids);
    for (const code of codes) {
      if (SHARED_CODES.has(code)) everywhere.add(code);
      else if (SCOPED_CODES.has(code)) ids.forEach((id) => (scopes[code] ??= new Set()).add(id));
    }
  }
  access.permissions = [...everywhere].sort();
  access.scopes = Object.fromEntries(Object.entries(scopes).filter(([code]) => !everywhere.has(code)).map(([code, ids]) => [code, [...ids]]));
  return access;
}

/** Portal entitlement — staff access follows the active HR employee record. */
const portalsFor = async (access,userId) => {
  const portals=[];
  if(access.isSuperAdmin||access.roles.length>0)portals.push('admin');
  const student=await selectOne("SELECT id FROM students WHERE user_id=:userId AND status IN ('active','on_leave','probation','graduated')",{userId});
  if(student)portals.push('student');
  const employee=await selectOne("SELECT id FROM employees WHERE user_id=:userId AND is_faculty=1 AND status IN ('active','on_leave')",{userId});
  if(employee)portals.push('teacher');
  return portals;
};

export async function login({ identifier, password, portal, remember, code }, context) {
  const lookup = identifier.trim().toLowerCase();
  const user = await selectOne(`SELECT u.id, u.password_hash, u.status, u.locked_until, u.failed_login_count, u.mfa_enabled FROM users u
    LEFT JOIN students s ON s.user_id=u.id LEFT JOIN employees e ON e.user_id=u.id WHERE LOWER(u.username)=:lookup OR LOWER(u.email)=:lookup OR LOWER(s.registration_no)=:lookup OR LOWER(e.employee_no)=:lookup LIMIT 1`, { lookup });
  const valid = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  const record = (success) => run('INSERT INTO login_attempts (identifier, realm, ip, success) VALUES (:lookup, \'member\', :ip, :success)', { lookup, ip: context.ip, success: success ? 1 : 0 }, QueryTypes.INSERT);

  if (!user || user.status !== 'active') {
    await record(false);
    throw invalidCredentials();
  }
  if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
    await record(false);
    throw new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again after ${new Date(user.lockedUntil).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`);
  }
  // SE10: a wrong second code counts like a wrong password, so five of them lock the account too.
  const refuse = async (error) => {
    await record(false);
    const failures = user.failedLoginCount + 1;
    await run(`UPDATE users SET failed_login_count = :failures, locked_until = ${failures >= MAX_FAILURES ? `DATE_ADD(NOW(3), INTERVAL ${LOCK_MINUTES} MINUTE)` : 'locked_until'} WHERE id = :id`, { failures: failures >= MAX_FAILURES ? 0 : failures, id: user.id });
    await audit({ userId: user.id, action: 'login_failed', entityType: 'user', entityId: user.id, context });
    throw error;
  };
  if (!valid) await refuse(invalidCredentials());

  const access = await loadAccess(user.id);
  if (!(await portalsFor(access,user.id)).includes(portal)) {
    await record(false);
    throw new AppError(403, 'PORTAL_NOT_ALLOWED', 'Your account does not have access to this portal.');
  }

  let step = null;
  if (Number(user.mfaEnabled) === 1) {
    if (!code) throw new AppError(401, 'TWO_STEP_REQUIRED', 'Write the code from your authenticator app.');
    step = await useSecondStep(user.id, code);
    if (!step) await refuse(new AppError(401, 'TWO_STEP_WRONG', 'This code is not correct or was used already.'));
  }

  const token = newToken();
  await run(`INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, ip, user_agent, expires_at)
    VALUES ('member', :userId, :tokenHash, :portal, :ip, :userAgent, DATE_ADD(NOW(3), INTERVAL ${config.session.absoluteHours} HOUR))`,
  { userId: user.id, tokenHash: sha256(token), portal, ip: context.ip, userAgent: context.userAgent?.slice(0, 255) ?? null }, QueryTypes.INSERT);
  await run('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW(3) WHERE id = :id', { id: user.id });
  await record(true);
  await audit({ userId: user.id, action: 'login', entityType: 'user', entityId: user.id, after: { portal, ...(step ? { secondStep: step } : {}) }, context });
  return { token, remember: Boolean(remember) };
}

/** Resolves a session cookie into the signed-in user, enforcing revoke, absolute expiry and idle timeout. */
export async function resolveSession(token) {
  if (!token) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Please sign in to continue.');
  const session = await selectOne(`SELECT s.id, s.portal, s.subject_id, s.expires_at, s.revoked_at,
      TIMESTAMPDIFF(SECOND, s.last_seen_at, NOW(3)) AS idle_seconds,
      u.public_id, u.username, u.email, u.full_name, u.phone, u.status, u.must_change_password, u.last_login_at
    FROM auth_sessions s JOIN users u ON u.id = s.subject_id
    WHERE s.token_hash = :hash AND s.realm = 'member'`, { hash: sha256(token) });
  if (!session || session.revokedAt || session.status !== 'active') throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Please sign in to continue.');
  const idleLimit = (config.session.idleMinutes[session.portal] ?? 30) * 60;
  if (new Date(session.expiresAt) <= new Date() || session.idleSeconds > idleLimit) {
    await run('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id', { id: session.id });
    throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
  }
  if (session.idleSeconds > 30) await run('UPDATE auth_sessions SET last_seen_at = NOW(3) WHERE id = :id', { id: session.id });
  return {
    sessionId: session.id,
    portal: session.portal,
    userId: session.subjectId,
    user: {
      publicId: session.publicId, username: session.username, email: session.email, fullName: session.fullName,
      phone: session.phone, mustChangePassword: session.mustChangePassword === 1 || session.mustChangePassword === true, lastLoginAt: session.lastLoginAt,
    },
  };
}

export async function me(auth) {
  const access = await loadAccess(auth.userId);
  return {
    user: auth.user,
    portal: auth.portal,
    portals: await portalsFor(access,auth.userId),
    roles: access.roles.map(({ code, name, scopeType, scopeId }) => ({ code, name, scopeType, scopeId: scopeId || null })),
    // The menu and buttons need every usable code; `scopes` says which ones are limited, and to which departments.
    permissions: [...access.permissions, ...Object.keys(access.scopes)].sort(),
    scopes: access.scopes,
    isSuperAdmin: access.isSuperAdmin,
    session: { idleMinutes: config.session.idleMinutes[auth.portal] ?? 30 },
  };
}

export async function logout(auth, context) {
  await run('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id AND revoked_at IS NULL', { id: auth.sessionId });
  await audit({ userId: auth.userId, action: 'logout', entityType: 'user', entityId: auth.userId, context });
}

export async function changePassword(auth, { currentPassword, newPassword }, context) {
  const { passwordHash } = await selectOne('SELECT password_hash FROM users WHERE id = :id', { id: auth.userId });
  if (!(await verifyPassword(currentPassword, passwordHash))) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Please fix the highlighted fields.', [{ path: 'currentPassword', message: 'Current password is incorrect' }]);
  }
  const problems = passwordProblems(newPassword);
  if (problems.length) throw new AppError(422, 'VALIDATION_FAILED', 'Please fix the highlighted fields.', [{ path: 'newPassword', message: `Use ${problems.join(', ')}` }]);
  if (await verifyPassword(newPassword, passwordHash)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Please fix the highlighted fields.', [{ path: 'newPassword', message: 'Choose a password different from the current one' }]);
  }
  await run('UPDATE users SET password_hash = :hash, must_change_password = 0, version = version + 1 WHERE id = :id', { hash: await hashPassword(newPassword), id: auth.userId });
  await run('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE realm = \'member\' AND subject_id = :id AND id <> :sessionId AND revoked_at IS NULL', { id: auth.userId, sessionId: auth.sessionId });
  await audit({ userId: auth.userId, action: 'password_change', entityType: 'user', entityId: auth.userId, context });
}

export async function listSessions(auth) {
  const rows = await select(`SELECT id, portal, ip, user_agent, created_at, last_seen_at, expires_at FROM auth_sessions
    WHERE realm = 'member' AND subject_id = :userId AND revoked_at IS NULL AND expires_at > NOW(3) ORDER BY last_seen_at DESC`, { userId: auth.userId });
  return rows.map((row) => ({ ...row, isCurrent: row.id === auth.sessionId }));
}

export async function revokeSession(auth, id, context) {
  const [, affected] = await run(`UPDATE auth_sessions SET revoked_at = NOW(3)
    WHERE id = :id AND realm = 'member' AND subject_id = :userId AND revoked_at IS NULL`, { id, userId: auth.userId });
  if (!affected) throw new AppError(404, 'NOT_FOUND', 'Session not found');
  await audit({ userId: auth.userId, action: 'session_revoke', entityType: 'auth_session', entityId: id, context });
}
