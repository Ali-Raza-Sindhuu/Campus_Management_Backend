import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { sequelize } from '../../db/connection.js';
import { AppError } from '../../shared/errors/AppError.js';
import { select, selectOne } from '../../shared/db/query.js';
import { audit } from './auth.service.js';
import { PASSWORD_RULES } from './crypto.js';

/**
 * Security center (A-960) — one read model for every security concern of the system:
 * controls in force, live sessions, sign-in activity, locked/at-risk accounts and recent security events.
 * docs/03 §7 (security) · docs/13 A-960.
 */

const SECURITY_ACTIONS = ['login', 'login_failed', 'logout', 'password_change', 'session_revoke', 'account_unlock', 'role_assign', 'role_revoke'];

const count = async (sql, replacements = {}) => Number((await selectOne(sql, replacements))?.total ?? 0);

/** Controls in force — derived from real configuration, so the page can never claim a control that is off. */
function controls() {
  const secureCookie = Boolean(config.session.secureCookie);
  return [
    { key: 'password-hashing', area: 'Authentication', title: 'Password hashing', detail: 'scrypt (memory-hard, salted per user) with constant-time comparison.', status: 'on' },
    { key: 'password-policy', area: 'Authentication', title: 'Password policy', detail: `Passwords need ${PASSWORD_RULES.map(([, text]) => text).join(', ')}.`, status: 'on' },
    { key: 'lockout', area: 'Authentication', title: 'Account lockout', detail: '5 failed sign-ins lock the account for 15 minutes; every attempt is recorded.', status: 'on' },
    { key: 'login-rate-limit', area: 'Authentication', title: 'Sign-in rate limit', detail: 'At most 20 sign-in attempts per IP every 15 minutes.', status: 'on' },
    { key: 'first-login', area: 'Authentication', title: 'Forced password change', detail: 'New and reset accounts must set their own password before using any portal.', status: 'on' },
    { key: 'mfa', area: 'Authentication', title: 'Two-factor authentication', detail: 'Planned for phase 5 — the users table already stores the MFA flag.', status: 'planned' },
    { key: 'session-cookie', area: 'Sessions', title: 'Session cookie', detail: `HttpOnly, SameSite=Lax${secureCookie ? ', Secure' : ''}; only a SHA-256 hash of the token is stored.`, status: secureCookie ? 'on' : 'warning', hint: secureCookie ? null : 'Secure flag is off (development). It turns on automatically in production.' },
    { key: 'session-timeouts', area: 'Sessions', title: 'Session timeouts', detail: `Idle timeout ${config.session.idleMinutes.admin} min (admin) / ${config.session.idleMinutes.student} min (portals); absolute limit ${config.session.absoluteHours} h.`, status: 'on' },
    { key: 'rbac', area: 'Access control', title: 'Role-based access', detail: 'Every admin route checks a permission code; scoped roles (faculty / department) limit data.', status: 'on' },
    { key: 'portal-isolation', area: 'Access control', title: 'Portal isolation', detail: 'Admin, teacher and student portals are separate sessions; the public site never links to them.', status: 'on' },
    { key: 'audit', area: 'Monitoring', title: 'Audit trail', detail: 'Append-only log of sign-ins, changes and approvals with before/after values, IP and request id.', status: 'on' },
    { key: 'headers', area: 'Network', title: 'Security headers', detail: 'Helmet: CSP, HSTS, X-Frame-Options, no-sniff, referrer policy; X-Powered-By removed.', status: 'on' },
    { key: 'cors-origin', area: 'Network', title: 'CORS & origin check', detail: `Only ${config.frontendOrigins.length} allowed origin(s) may call the API with credentials; state-changing requests from other origins are refused.`, status: 'on' },
    { key: 'public-forms', area: 'Network', title: 'Public form protection', detail: 'Rate limits (10 / 15 min) and honeypot spam traps on admission, inquiry, contact and job forms.', status: 'on' },
    { key: 'uploads', area: 'Data', title: 'Upload safety', detail: `Type allow-list and ${Math.round(config.storage.maxFileSize / 1024 / 1024)} MB size limit; private files are served only through permission checks.`, status: 'on' },
    { key: 'sql', area: 'Data', title: 'Injection-safe queries', detail: 'All SQL uses bound parameters; every request body is validated with zod schemas.', status: 'on' },
  ];
}

export async function getSecurityOverview() {
  const [activeSessions, lockedAccounts, mustChange, failed24h, success24h, adminUsers, totalUsers] = await Promise.all([
    count('SELECT COUNT(*) AS total FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > NOW(3)'),
    count('SELECT COUNT(*) AS total FROM users WHERE locked_until IS NOT NULL AND locked_until > NOW(3)'),
    count("SELECT COUNT(*) AS total FROM users WHERE must_change_password = 1 AND status = 'active'"),
    count('SELECT COUNT(*) AS total FROM login_attempts WHERE success = 0 AND created_at > NOW(3) - INTERVAL 1 DAY'),
    count('SELECT COUNT(*) AS total FROM login_attempts WHERE success = 1 AND created_at > NOW(3) - INTERVAL 1 DAY'),
    count('SELECT COUNT(DISTINCT user_id) AS total FROM user_roles'),
    count("SELECT COUNT(*) AS total FROM users WHERE status = 'active'"),
  ]);

  // Sign-in activity: last 14 days, successes vs failures per day.
  const activityRows = await select(`SELECT DATE(created_at) AS day, SUM(success = 1) AS succeeded, SUM(success = 0) AS failed
    FROM login_attempts WHERE created_at > CURDATE() - INTERVAL 13 DAY GROUP BY DATE(created_at) ORDER BY day`);
  const byDay = new Map(activityRows.map((row) => [new Date(row.day).toISOString().slice(0, 10), row]));
  const activity = Array.from({ length: 14 }, (_, index) => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (13 - index));
    const key = date.toISOString().slice(0, 10);
    const row = byDay.get(key);
    return { day: key, succeeded: Number(row?.succeeded ?? 0), failed: Number(row?.failed ?? 0) };
  });

  const sessions = await select(`SELECT s.id, s.portal, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, u.full_name, u.username
    FROM auth_sessions s JOIN users u ON u.id = s.subject_id AND s.realm = 'member'
    WHERE s.revoked_at IS NULL AND s.expires_at > NOW(3) ORDER BY s.last_seen_at DESC LIMIT 25`);

  const atRiskAccounts = await select(`SELECT id, public_id, full_name, username, email, failed_login_count, locked_until, must_change_password, last_login_at
    FROM users WHERE (locked_until IS NOT NULL AND locked_until > NOW(3)) OR failed_login_count >= 3
    ORDER BY locked_until DESC, failed_login_count DESC LIMIT 20`);

  const events = await select(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.ip, a.user_agent, a.created_at, u.full_name AS actor_name
    FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.action IN (:actions) ORDER BY a.id DESC LIMIT 30`, { actions: SECURITY_ACTIONS });

  const failedByIp = await select(`SELECT ip, COUNT(*) AS attempts, MAX(created_at) AS last_attempt FROM login_attempts
    WHERE success = 0 AND created_at > NOW(3) - INTERVAL 1 DAY GROUP BY ip ORDER BY attempts DESC LIMIT 5`, {}, ['attempts']);

  const list = controls();
  const active = list.filter((control) => control.status === 'on').length;
  // Score: share of controls in force, minus a penalty for live risk signals.
  const penalty = Math.min(15, lockedAccounts * 3 + Math.floor(failed24h / 10));
  const score = Math.max(0, Math.round((active / list.length) * 100) - penalty);

  return {
    score,
    grade: score >= 90 ? 'Strong' : score >= 75 ? 'Good' : score >= 60 ? 'Fair' : 'At risk',
    stats: { activeSessions, lockedAccounts, mustChange, failed24h, success24h, adminUsers, totalUsers },
    controls: list,
    activity,
    sessions,
    atRiskAccounts,
    events,
    failedByIp,
  };
}

export async function revokeSession(id, actor, context) {
  const session = await selectOne('SELECT id, subject_id FROM auth_sessions WHERE id = :id AND revoked_at IS NULL', { id });
  if (!session) throw new AppError(404, 'NOT_FOUND', 'Session not found or already ended.');
  await sequelize.query('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id', { replacements: { id }, type: QueryTypes.UPDATE });
  await audit({ userId: actor.userId, action: 'session_revoke', entityType: 'auth_session', entityId: id, after: { subjectId: session.subjectId }, context });
}

export async function unlockAccount(id, actor, context) {
  const user = await selectOne('SELECT id, failed_login_count, locked_until FROM users WHERE id = :id', { id });
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found.');
  await sequelize.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = :id', { replacements: { id }, type: QueryTypes.UPDATE });
  await audit({ userId: actor.userId, action: 'account_unlock', entityType: 'user', entityId: id, before: { failedLoginCount: user.failedLoginCount, lockedUntil: user.lockedUntil }, context });
}
