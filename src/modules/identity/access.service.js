import { plural } from '../../shared/lib/plural.js';
import { randomInt } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { sequelize } from '../../db/connection.js';
import { AppError } from '../../shared/errors/AppError.js';
import { insertRow, json, toApi } from '../../shared/db/query.js';
import { audit, loadAccess } from './auth.service.js';
import { hashPassword, publicId } from './crypto.js';
import { clearTwoStep } from './twoStep.service.js';
import { OPTIONAL_SCOPE, ROLE_SCOPE, SUPER_ADMIN } from './roles.catalog.js';

/**
 * Accounts, roles, sessions and the audit log (A-961 … A-965) — docs/13 §14.0, rules SE1–SE10 and RS1–RS10.
 * The one idea behind the rules: nobody can give away, or take over, more access than they hold themselves.
 */

const rows = async (sql, replacements = {}, transaction, numeric = []) => (await sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction })).map((row) => toApi(row, numeric));
const one = async (...args) => (await rows(...args))[0] ?? null;
const exec = (sql, replacements = {}, transaction) => sequelize.query(sql, { replacements, transaction });
const fail = (status, code, message, errors) => new AppError(status, code, message, errors);
const invalid = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
const VALID_NOW = '(ur.valid_from IS NULL OR ur.valid_from <= CURDATE()) AND (ur.valid_to IS NULL OR ur.valid_to >= CURDATE())';

/** A readable one-time password: no 0/O/1/l, always passes the password policy. */
function temporaryPassword() {
  const pick = (set, length) => Array.from({ length }, () => set[randomInt(set.length)]).join('');
  return `${pick('ABCDEFGHJKMNPQRSTUVWXYZ', 1)}${pick('abcdefghjkmnpqrstuvwxyz', 4)}-${pick('23456789', 4)}-${pick('abcdefghjkmnpqrstuvwxyz', 4)}`;
}

const permissionCodes = async (roleIds, transaction) => (roleIds.length ? (await rows('SELECT DISTINCT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id IN (:roleIds)', { roleIds }, transaction)).map((row) => row.code) : []);

/** SE2 — an actor hands out only access they hold; Super Admin only by a Super Admin. */
async function assertMayGrant(actor, roleIds, transaction) {
  if (actor.access.isSuperAdmin || !roleIds.length) return;
  if (await one('SELECT id FROM roles WHERE id IN (:roleIds) AND code = :code', { roleIds, code: SUPER_ADMIN }, transaction)) throw fail(403, 'ROLE_ABOVE_YOU', 'Only a Super Admin can give the Super Admin role.');
  const held = new Set(actor.access.permissions);
  const beyond = (await permissionCodes(roleIds, transaction)).filter((code) => !held.has(code));
  if (beyond.length) throw fail(403, 'ROLE_ABOVE_YOU', `This role has ${plural(beyond.length, 'permission')} you do not have yourself, for example ${beyond[0]}. Ask a Super Admin.`);
}

/** SE2 — an account with more access than the actor cannot be edited, reset or disabled by them. */
async function mustManage(actor, id, transaction) {
  const user = await one('SELECT id, username, full_name, email, phone, status, version, locked_until, failed_login_count FROM users WHERE id = :id FOR UPDATE', { id }, transaction);
  if (!user) throw fail(404, 'NOT_FOUND', 'User not found.');
  if (Number(id) !== Number(actor.userId)) await assertMayGrant(actor, (await rows('SELECT role_id FROM user_roles WHERE user_id = :id', { id }, transaction)).map((row) => row.roleId), transaction);
  return user;
}

const isSelf = (actor, id) => Number(actor.userId) === Number(id);
const endSessions = async (id, transaction) => {
  const [, meta] = await exec("UPDATE auth_sessions SET revoked_at = NOW(3) WHERE realm = 'member' AND subject_id = :id AND revoked_at IS NULL AND expires_at > NOW(3)", { id }, transaction);
  return typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
};

/** SE3 — at least one active Super Admin always remains. Rows are locked so two requests cannot both remove "the other one". */
async function assertSuperAdminRemains(transaction) {
  const left = await rows(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.code = :code AND u.status = 'active' AND ur.valid_to IS NULL AND (ur.valid_from IS NULL OR ur.valid_from <= CURDATE()) FOR UPDATE`, { code: SUPER_ADMIN }, transaction);
  if (!left.length) throw fail(409, 'LAST_SUPER_ADMIN', 'At least one active Super Admin without an end date must remain.');
}

/* ── A-961 Users ─────────────────────────────────────────────────────────── */

const ACCOUNT_FILTER = {
  staff: 'EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)',
  faculty: 'e.is_faculty = 1',
  employees: 'e.id IS NOT NULL',
  students: 's.id IS NOT NULL',
  unlinked: 'e.id IS NULL AND s.id IS NULL AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)',
};
const STATE_FILTER = {
  active: "u.status = 'active'", disabled: "u.status = 'disabled'",
  locked: 'u.locked_until > NOW(3)', never: "u.last_login_at IS NULL AND u.status = 'active'", temporary: "u.must_change_password = 1 AND u.status = 'active'",
};
const USER_SORT = { name: 'u.full_name', username: 'u.username', lastLogin: 'u.last_login_at', created: 'u.created_at' };
const USER_FROM = 'FROM users u LEFT JOIN employees e ON e.user_id = u.id LEFT JOIN students s ON s.user_id = u.id';

/** RS1 — the department or faculty of a `user_roles ur` row. */
const SCOPE_COLUMNS = "ur.scope_type, NULLIF(ur.scope_id, 0) AS scope_id, COALESCE(sd.code, sf.code, sb.code) AS scope_code, COALESCE(sd.name, sf.name, sb.name) AS scope_name";
const SCOPE_JOIN = "LEFT JOIN departments sd ON ur.scope_type = 'department' AND sd.id = ur.scope_id LEFT JOIN faculties sf ON ur.scope_type = 'faculty' AND sf.id = ur.scope_id LEFT JOIN buildings sb ON ur.scope_type = 'building' AND sb.id = ur.scope_id";
const needsScope = (code, scopeType) => Boolean(ROLE_SCOPE[code]) && scopeType !== ROLE_SCOPE[code];

/** Departments, faculties and hostels a role can be given for. */
export async function listScopes() {
  const [departments, faculties] = await Promise.all(['departments', 'faculties'].map((table) => rows(`SELECT id, code, name FROM ${table} WHERE deleted_at IS NULL ORDER BY code`)));
  return { departments, faculties, hostels: await rows("SELECT id, code, name FROM buildings WHERE building_type = 'hostel' AND deleted_at IS NULL ORDER BY name") };
}

async function rolesOf(userIds, transaction) {
  if (!userIds.length) return new Map();
  const list = await rows(`SELECT ur.id, ur.user_id, ur.role_id, r.code, r.name, r.status, ur.valid_from, ur.valid_to, ${SCOPE_COLUMNS}, (${VALID_NOW}) AS in_force FROM user_roles ur JOIN roles r ON r.id = ur.role_id ${SCOPE_JOIN} WHERE ur.user_id IN (:userIds) ORDER BY r.name, scope_code`, { userIds }, transaction);
  const map = new Map();
  for (const { userId, inForce, ...role } of list) map.set(Number(userId), [...(map.get(Number(userId)) ?? []), { ...role, needsScope: needsScope(role.code, role.scopeType), inForce: Boolean(inForce) && role.status === 'active' && !needsScope(role.code, role.scopeType) }]);
  return map;
}

export async function listUsers({ q, kind, state, roleId, sort = 'name', page, pageSize }) {
  const where = ['1 = 1'];
  if (q) where.push('(u.full_name LIKE :q OR u.username LIKE :q OR u.email LIKE :q OR e.employee_no LIKE :q OR s.registration_no LIKE :q)');
  if (kind) where.push(ACCOUNT_FILTER[kind]);
  if (state) where.push(STATE_FILTER[state]);
  if (roleId) where.push('EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = :roleId)');
  const replacements = { q: q ? like(q) : null, roleId, limit: pageSize, offset: (page - 1) * pageSize };
  const column = USER_SORT[sort.replace(/^-/, '')];
  const [list, total] = await Promise.all([
    rows(`SELECT u.id, u.username, u.email, u.full_name, u.status, u.must_change_password, u.last_login_at, u.locked_until > NOW(3) AS is_locked, e.id AS employee_id, e.employee_no, s.id AS student_id, s.registration_no
      ${USER_FROM} WHERE ${where.join(' AND ')} ORDER BY ${column} IS NULL, ${column} ${sort.startsWith('-') ? 'DESC' : 'ASC'}, u.id LIMIT :limit OFFSET :offset`, replacements),
    one(`SELECT COUNT(*) AS n ${USER_FROM} WHERE ${where.join(' AND ')}`, replacements, undefined, ['n']),
  ]);
  const roles = await rolesOf(list.map((row) => row.id));
  return { rows: list.map((row) => ({ ...row, isLocked: Boolean(row.isLocked), mustChangePassword: Boolean(row.mustChangePassword), roles: roles.get(Number(row.id)) ?? [] })), count: total.n };
}

export const userCounts = () => one(`SELECT COUNT(*) AS total, SUM(EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)) AS staff, SUM(e.id IS NOT NULL) AS employees, SUM(s.id IS NOT NULL) AS students,
    SUM(u.locked_until > NOW(3)) AS locked, SUM(u.status = 'disabled') AS disabled, SUM(u.last_login_at IS NULL AND u.status = 'active') AS never_signed_in, SUM(u.must_change_password = 1 AND u.status = 'active') AS temporary ${USER_FROM}`,
{}, undefined, ['total', 'staff', 'employees', 'students', 'locked', 'disabled', 'neverSignedIn', 'temporary']);

export async function userDetail(id) {
  const user = await one(`SELECT u.id, u.username, u.email, u.phone, u.full_name, u.status, u.must_change_password, u.mfa_enabled = 1 AS has_two_step, u.last_login_at, u.failed_login_count, u.locked_until, u.locked_until > NOW(3) AS is_locked, u.version, u.created_at, c.full_name AS created_by_name,
      e.id AS employee_id, e.employee_no, e.status AS employee_status, e.is_faculty, g.title AS designation, d.name AS department_name, s.id AS student_id, s.registration_no, s.status AS student_status
    ${USER_FROM} LEFT JOIN users c ON c.id = u.created_by LEFT JOIN designations g ON g.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id WHERE u.id = :id`, { id });
  if (!user) throw fail(404, 'NOT_FOUND', 'User not found.');
  const [roles, sessions, attempts, activity, access, headOf, deanOf] = await Promise.all([
    rolesOf([id]),
    rows("SELECT id, portal, ip, user_agent, created_at, last_seen_at, expires_at FROM auth_sessions WHERE realm = 'member' AND subject_id = :id AND revoked_at IS NULL AND expires_at > NOW(3) ORDER BY last_seen_at DESC", { id }),
    rows('SELECT id, ip, success, created_at FROM login_attempts WHERE identifier IN (:names) ORDER BY id DESC LIMIT 10', { names: [user.username.toLowerCase(), user.email.toLowerCase(), (user.employeeNo ?? '').toLowerCase(), (user.registrationNo ?? '').toLowerCase()].filter(Boolean) }),
    rows('SELECT id, action, entity_type, entity_id, ip, created_at FROM audit_logs WHERE actor_user_id = :id ORDER BY id DESC LIMIT 12', { id }),
    loadAccess(id),
    rows('SELECT id, code, name FROM departments WHERE hod_employee_id = :employeeId AND deleted_at IS NULL ORDER BY code', { employeeId: user.employeeId }),
    rows('SELECT id, code, name FROM faculties WHERE dean_employee_id = :employeeId AND deleted_at IS NULL ORDER BY code', { employeeId: user.employeeId }),
  ]);
  const held = roles.get(Number(id)) ?? [];
  const inForce = held.filter((role) => role.inForce);
  const portals = [];
  if (inForce.length) portals.push('admin');
  if (user.employeeId && user.isFaculty && ['active', 'on_leave'].includes(user.employeeStatus)) portals.push('teacher');
  if (user.studentId && ['active', 'on_leave', 'probation', 'graduated'].includes(user.studentStatus)) portals.push('student');
  return { ...user, isLocked: Boolean(user.isLocked), mustChangePassword: Boolean(user.mustChangePassword), roles: held, portals, isSuperAdmin: inForce.some((role) => role.code === SUPER_ADMIN),
    permissionCount: access.permissions.length + Object.keys(access.scopes).length, headOf, deanOf, sessions, attempts: attempts.map((row) => ({ ...row, success: Boolean(row.success) })), activity };
}

async function assertUnique({ username, email }, id, transaction) {
  const taken = await one('SELECT username, email FROM users WHERE (username = :username OR email = :email) AND id <> :id LIMIT 1', { username: username ?? '', email, id: id ?? 0 }, transaction);
  if (!taken) return;
  if (username && taken.username.toLowerCase() === username.toLowerCase()) throw invalid('username', 'This username is already used.');
  throw invalid('email', 'This email is already used.');
}

async function assignRoles(actor, userId, list, transaction) {
  const before = await rows(`SELECT ur.role_id, ur.valid_from, ur.valid_to, ${SCOPE_COLUMNS} FROM user_roles ur ${SCOPE_JOIN} WHERE ur.user_id = :userId`, { userId }, transaction);
  const key = (row) => `${row.roleId}|${Number(row.scopeId) || 0}|${row.validFrom ? String(row.validFrom).slice(0, 10) : ''}|${row.validTo ? String(row.validTo).slice(0, 10) : ''}`;
  const known = new Set(before.map(key)); const wanted = new Set(list.map(key));
  const changed = [...before.filter((row) => !wanted.has(key(row))), ...list.filter((row) => !known.has(key(row)))];
  if (!changed.length) return null;
  if (new Set(list.map((row) => `${row.roleId}|${row.scopeId ?? 0}`)).size !== list.length) throw invalid('roles', 'Each role can be given once, or once for each department, faculty or hostel.');
  if (list.some((row) => row.validTo && row.validFrom && row.validTo < row.validFrom)) throw invalid('roles', 'A role must end after it starts.');
  const names = await rows('SELECT id, code, name, status FROM roles WHERE id IN (:ids)', { ids: [...before, ...list].map((row) => row.roleId) }, transaction);
  const byId = new Map(names.map((row) => [Number(row.id), row]));
  if (list.some((row) => !byId.has(row.roleId))) throw invalid('roles', 'Choose an existing role.');
  if (list.some((row) => byId.get(row.roleId).status !== 'active' && !before.some((old) => Number(old.roleId) === row.roleId))) throw invalid('roles', 'A disabled role cannot be given.');
  const scopes = await listScopes();
  const scopeOf = (row) => {
    const { code } = byId.get(Number(row.roleId)); const type = ROLE_SCOPE[code] ?? (Number(row.scopeId) ? OPTIONAL_SCOPE[code] : null);
    return type ? { type, item: scopes[{ faculty: 'faculties', department: 'departments', building: 'hostels' }[type]].find((item) => Number(item.id) === Number(row.scopeId)) } : null;
  };
  for (const row of list) {
    const { name } = byId.get(row.roleId); const scope = scopeOf(row);
    if (scope && !scope.item) throw invalid('roles', `Choose the ${scope.type === 'building' ? 'hostel' : scope.type} for ${name}.`);
    if (!scope && row.scopeId) throw invalid('roles', `${name} is given for the whole university.`);
  }
  // RS11: all hostels already includes each one.
  for (const row of list) if (OPTIONAL_SCOPE[byId.get(row.roleId).code] && !row.scopeId && list.some((other) => other.roleId === row.roleId && other.scopeId)) throw invalid('roles', `${byId.get(row.roleId).name} is given for all hostels already. Remove the single hostel or choose one here.`);
  await assertMayGrant(actor, changed.map((row) => row.roleId), transaction);
  await exec('DELETE FROM user_roles WHERE user_id = :userId', { userId }, transaction);
  for (const row of list) await insertRow('user_roles', { userId, roleId: row.roleId, scopeType: scopeOf(row)?.type ?? 'global', scopeId: row.scopeId ?? 0, validFrom: row.validFrom ?? null, validTo: row.validTo ?? null }, transaction);
  await assertSuperAdminRemains(transaction);
  const label = (row) => byId.get(Number(row.roleId))?.name + (scopeOf(row)?.item ? ` of ${scopeOf(row).item.code}` : '') + (row.validTo ? ` (until ${String(row.validTo).slice(0, 10)})` : '');
  return { before: before.map(label), after: list.map(label) };
}

/** SE1 — the server makes a one-time password; it is returned once and never stored or logged in readable form. */
export async function createUser(input, actor, context) {
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  const id = await sequelize.transaction(async (t) => {
    await assertUnique(input, null, t);
    const userId = await insertRow('users', { publicId: publicId(), username: input.username.toLowerCase(), email: input.email.toLowerCase(), phone: input.phone || null, fullName: input.fullName, passwordHash: hash, mustChangePassword: 1, status: 'active', createdBy: actor.userId }, t);
    if (input.roles.length) await assignRoles(actor, userId, input.roles, t);
    return userId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'user', entityId: id, after: { username: input.username, email: input.email, fullName: input.fullName, roles: (await userDetail(id)).roles.map((role) => role.name) }, context });
  return { id, username: input.username.toLowerCase(), temporaryPassword: password };
}

export async function updateUser(id, input, actor, context) {
  const change = await sequelize.transaction(async (t) => {
    const user = await mustManage(actor, id, t);
    if (user.version !== input.version) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this account. Reload and try again.');
    await assertUnique({ email: input.email }, id, t);
    await exec('UPDATE users SET full_name = :fullName, email = :email, phone = :phone, updated_by = :actorId, version = version + 1 WHERE id = :id', { fullName: input.fullName, email: input.email.toLowerCase(), phone: input.phone || null, actorId: actor.userId, id }, t);
    return { before: { fullName: user.fullName, email: user.email, phone: user.phone }, after: { fullName: input.fullName, email: input.email.toLowerCase(), phone: input.phone || null } };
  });
  await audit({ userId: actor.userId, action: 'update', entityType: 'user', entityId: id, ...change, context });
  return userDetail(id);
}

/** SE3 — nobody changes their own roles. The new access applies on the user's next request. */
export async function setUserRoles(id, list, actor, context) {
  if (isSelf(actor, id)) throw fail(409, 'OWN_ACCOUNT', 'You cannot change your own roles. Ask another administrator.');
  const change = await sequelize.transaction(async (t) => { await mustManage(actor, id, t); return assignRoles(actor, id, list, t); });
  if (change) await audit({ userId: actor.userId, action: 'role_assign', entityType: 'user', entityId: id, before: { roles: change.before }, after: { roles: change.after }, context });
  return userDetail(id);
}

/** SE5 — disabling an account needs a reason and ends its sessions at once. */
export async function setUserStatus(id, { status, reason }, actor, context) {
  if (isSelf(actor, id)) throw fail(409, 'OWN_ACCOUNT', 'You cannot disable your own account.');
  const change = await sequelize.transaction(async (t) => {
    const user = await mustManage(actor, id, t);
    if (user.status === status) throw fail(409, 'INVALID_STATE', `This account is already ${status}.`);
    if (status === 'disabled' && !reason) throw invalid('reason', 'Write why the account is disabled.');
    await exec('UPDATE users SET status = :status, failed_login_count = 0, locked_until = NULL, updated_by = :actorId, version = version + 1 WHERE id = :id', { status, actorId: actor.userId, id }, t);
    const ended = status === 'disabled' ? await endSessions(id, t) : 0;
    await assertSuperAdminRemains(t);
    return { before: { status: user.status }, after: { status, ...(reason ? { reason } : {}), ...(ended ? { sessionsEnded: ended } : {}) } };
  });
  await audit({ userId: actor.userId, action: status === 'disabled' ? 'account_disable' : 'account_enable', entityType: 'user', entityId: id, ...change, context });
  return userDetail(id);
}

/** SE2 guard for account actions that live outside this file (unlock). */
export const assertMayManage = (actor, id) => sequelize.transaction((t) => mustManage(actor, id, t));

/** SE4 — a reset gives a new one-time password, forces a change at sign-in and ends every session. */
export async function resetPassword(id, actor, context) {
  if (isSelf(actor, id)) throw fail(409, 'OWN_ACCOUNT', 'Change your own password from your profile.');
  const password = temporaryPassword();
  const hash = await hashPassword(password);
  const result = await sequelize.transaction(async (t) => {
    const user = await mustManage(actor, id, t);
    if (user.status !== 'active') throw fail(409, 'INVALID_STATE', 'Enable the account before resetting its password.');
    await exec('UPDATE users SET password_hash = :hash, must_change_password = 1, failed_login_count = 0, locked_until = NULL, updated_by = :actorId, version = version + 1 WHERE id = :id', { hash, actorId: actor.userId, id }, t);
    return { username: user.username, ended: await endSessions(id, t) };
  });
  await audit({ userId: actor.userId, action: 'password_reset', entityType: 'user', entityId: id, after: { sessionsEnded: result.ended }, context });
  return { username: result.username, temporaryPassword: password };
}

/** SE12 — for a lost phone: the second step is taken away and every session ends. The own account uses the profile. */
export async function removeTwoStep(id, actor, context) {
  if (isSelf(actor, id)) throw fail(409, 'OWN_ACCOUNT', 'Switch off your own two-step sign-in from your profile.');
  await sequelize.transaction(async (t) => {
    await mustManage(actor, id, t);
    if (!await clearTwoStep(id, t)) throw fail(409, 'INVALID_STATE', 'Two-step sign-in is already off.');
    await endSessions(id, t);
  });
  await audit({ userId: actor.userId, action: 'two_step_off', entityType: 'user', entityId: id, context });
  return userDetail(id);
}

export async function endUserSessions(id, actor, context) {
  const ended = await sequelize.transaction(async (t) => { await mustManage(actor, id, t); return endSessions(id, t); });
  if (ended) await audit({ userId: actor.userId, action: 'session_revoke', entityType: 'user', entityId: id, after: { sessionsEnded: ended }, context });
  return { ended };
}

/* ── A-962 Roles, A-963 Permissions ──────────────────────────────────────── */

const ROLE_SELECT = `SELECT r.id, r.code, r.name, r.description, r.is_system, r.status, r.version, r.updated_at,
  (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id = r.id) AS permission_count, (SELECT COUNT(DISTINCT ur.user_id) FROM user_roles ur WHERE ur.role_id = r.id) AS user_count FROM roles r`;
const ROLE_NUMERIC = ['permissionCount', 'userCount', 'version'];

export async function listRoles() {
  const [list, modules] = await Promise.all([
    rows(`${ROLE_SELECT} ORDER BY r.is_system, r.code <> :code, r.name`, { code: SUPER_ADMIN }, undefined, ROLE_NUMERIC),
    rows('SELECT rp.role_id, p.module, COUNT(*) AS granted FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id GROUP BY rp.role_id, p.module', {}, undefined, ['granted']),
  ]);
  return list.map((role) => ({ ...role, scope: ROLE_SCOPE[role.code] ?? null, optionalScope: OPTIONAL_SCOPE[role.code] ?? null, modules: Object.fromEntries(modules.filter((row) => Number(row.roleId) === Number(role.id)).map((row) => [row.module, row.granted])) }));
}

export async function roleDetail(id) {
  const role = await one(`${ROLE_SELECT} WHERE r.id = :id`, { id }, undefined, ROLE_NUMERIC);
  if (!role) throw fail(404, 'NOT_FOUND', 'Role not found.');
  const [permissions, users] = await Promise.all([
    permissionCodes([id]),
    rows(`SELECT u.id, u.full_name, u.username, u.status, ur.valid_from, ur.valid_to, ${SCOPE_COLUMNS}, (${VALID_NOW}) AS in_force FROM user_roles ur JOIN users u ON u.id = ur.user_id ${SCOPE_JOIN} WHERE ur.role_id = :id ORDER BY u.full_name, scope_code`, { id }),
  ]);
  return { ...role, scope: ROLE_SCOPE[role.code] ?? null, optionalScope: OPTIONAL_SCOPE[role.code] ?? null, permissions, users: users.map((row) => ({ ...row, inForce: Boolean(row.inForce) && !needsScope(role.code, row.scopeType) })) };
}

export async function permissionCatalogue() {
  const [list, grants] = await Promise.all([
    rows('SELECT id, code, module, resource, action, description FROM permissions ORDER BY id'),
    rows('SELECT rp.permission_id, r.id, r.name, r.is_system FROM role_permissions rp JOIN roles r ON r.id = rp.role_id ORDER BY r.name'),
  ]);
  const map = new Map();
  for (const { permissionId, ...role } of grants) map.set(Number(permissionId), [...(map.get(Number(permissionId)) ?? []), role]);
  return list.map((row) => ({ ...row, roles: map.get(Number(row.id)) ?? [] }));
}

/** SE7 — an action on a resource always includes seeing it: the matching `.view` is added when it exists. */
async function permissionIds(codes, transaction) {
  const catalogue = new Map((await rows('SELECT id, code FROM permissions', {}, transaction)).map((row) => [row.code, row.id]));
  const wanted = new Set(codes);
  for (const code of codes) {
    if (!catalogue.has(code)) throw invalid('permissions', `Unknown permission ${code}.`);
    const view = `${code.slice(0, code.lastIndexOf('.'))}.view`;
    if (catalogue.has(view)) wanted.add(view);
  }
  if (!wanted.size) throw invalid('permissions', 'Choose at least one permission.');
  return [...wanted].sort().map((code) => ({ code, id: catalogue.get(code) }));
}

async function writePermissions(roleId, list, transaction) {
  await exec('DELETE FROM role_permissions WHERE role_id = :roleId', { roleId }, transaction);
  await sequelize.query(`INSERT INTO role_permissions (role_id, permission_id) VALUES ${list.map(() => '(?, ?)').join(', ')}`, { replacements: list.flatMap((row) => [roleId, row.id]), type: QueryTypes.INSERT, transaction });
}
function assertHolds(actor, codes) {
  if (actor.access.isSuperAdmin) return;
  const held = new Set(actor.access.permissions);
  const beyond = codes.filter((code) => !held.has(code));
  if (beyond.length) throw fail(403, 'ROLE_ABOVE_YOU', `You cannot add or remove ${beyond[0]}: you do not have it yourself.`);
}
const mustCustom = async (id, transaction) => {
  const role = await one('SELECT id, code, name, description, is_system, status, version FROM roles WHERE id = :id FOR UPDATE', { id }, transaction);
  if (!role) throw fail(404, 'NOT_FOUND', 'Role not found.');
  if (role.isSystem) throw fail(409, 'SYSTEM_ROLE', 'System roles are defined by the software. Copy it to make a custom role you can change.');
  return role;
};
const assertRoleName = async (name, id, transaction) => { if (await one('SELECT id FROM roles WHERE name = :name AND id <> :id', { name, id: id ?? 0 }, transaction)) throw invalid('name', 'A role with this name already exists.'); };

export async function createRole(input, actor, context) {
  const result = await sequelize.transaction(async (t) => {
    await assertRoleName(input.name, null, t);
    const list = await permissionIds(input.permissions, t);
    assertHolds(actor, list.map((row) => row.code));
    const base = `CUSTOM_${input.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '')}`.slice(0, 44);
    const code = await one('SELECT id FROM roles WHERE code = :base', { base }, t) ? `${base}_${randomInt(1000, 9999)}` : base;
    const id = await insertRow('roles', { code, name: input.name, description: input.description || null, isSystem: 0, status: 'active' }, t);
    await writePermissions(id, list, t);
    return { id, permissions: list.map((row) => row.code) };
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'role', entityId: result.id, after: { name: input.name, permissions: result.permissions }, context });
  return roleDetail(result.id);
}

export async function updateRole(id, input, actor, context) {
  const change = await sequelize.transaction(async (t) => {
    const role = await mustCustom(id, t);
    if (role.version !== input.version) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this role. Reload and try again.');
    // Otherwise a user could widen their own access through a role they hold.
    if (!actor.access.isSuperAdmin && await one('SELECT id FROM user_roles WHERE role_id = :id AND user_id = :userId', { id, userId: actor.userId }, t)) throw fail(409, 'OWN_ACCOUNT', 'You hold this role yourself. Ask a Super Admin to change it.');
    await assertRoleName(input.name, id, t);
    const before = await permissionCodes([id], t);
    const list = await permissionIds(input.permissions, t);
    const after = list.map((row) => row.code);
    const added = after.filter((code) => !before.includes(code)); const removed = before.filter((code) => !after.includes(code));
    assertHolds(actor, [...added, ...removed]);
    if (added.length || removed.length) await writePermissions(id, list, t);
    await exec('UPDATE roles SET name = :name, description = :description, status = :status, version = version + 1 WHERE id = :id', { name: input.name, description: input.description || null, status: input.status, id }, t);
    return { before: { name: role.name, description: role.description, status: role.status, ...(removed.length ? { removed } : {}) }, after: { name: input.name, description: input.description || null, status: input.status, ...(added.length ? { added } : {}) } };
  });
  await audit({ userId: actor.userId, action: 'update', entityType: 'role', entityId: id, ...change, context });
  return roleDetail(id);
}

/** SE8 — a role in use is never deleted: its users would silently lose access. */
export async function deleteRole(id, actor, context) {
  const role = await sequelize.transaction(async (t) => {
    const found = await mustCustom(id, t);
    const [{ n }] = await rows('SELECT COUNT(DISTINCT user_id) AS n FROM user_roles WHERE role_id = :id', { id }, t, ['n']);
    if (n) throw fail(409, 'IN_USE', `${plural(n, 'user')} have this role. Give them another role first.`);
    await exec('DELETE FROM role_permissions WHERE role_id = :id', { id }, t);
    await exec('DELETE FROM roles WHERE id = :id', { id }, t);
    return found;
  });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'role', entityId: id, before: { name: role.name, code: role.code }, context });
}

/* ── A-964 Sessions ──────────────────────────────────────────────────────── */

/** SE9 — sessions past their idle limit are already unusable, so they are not listed as live. */
export async function listSessions({ q, portal }, actor) {
  const idle = config.session.idleMinutes;
  const list = await rows(`SELECT s.id, s.portal, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, TIMESTAMPDIFF(SECOND, s.last_seen_at, NOW(3)) AS idle_seconds, u.id AS user_id, u.full_name, u.username
    FROM auth_sessions s JOIN users u ON u.id = s.subject_id WHERE s.realm = 'member' AND s.revoked_at IS NULL AND s.expires_at > NOW(3)
      AND TIMESTAMPDIFF(MINUTE, s.last_seen_at, NOW(3)) < CASE s.portal WHEN 'admin' THEN :admin WHEN 'teacher' THEN :teacher ELSE :student END
      ${portal ? 'AND s.portal = :portal' : ''} ${q ? 'AND (u.full_name LIKE :q OR u.username LIKE :q OR s.ip LIKE :q)' : ''} ORDER BY s.last_seen_at DESC LIMIT 500`, { ...idle, portal, q: q ? like(q) : null }, undefined, ['idleSeconds']);
  return { idleMinutes: idle, absoluteHours: config.session.absoluteHours, sessions: list.map((row) => ({ ...row, isCurrent: Number(row.id) === Number(actor.sessionId) })) };
}

export async function endSession(id, actor, context) {
  if (Number(id) === Number(actor.sessionId)) throw fail(409, 'OWN_ACCOUNT', 'This is your own session. Use Sign out.');
  const session = await one("SELECT id, subject_id, portal FROM auth_sessions WHERE id = :id AND realm = 'member' AND revoked_at IS NULL", { id });
  if (!session) throw fail(404, 'NOT_FOUND', 'Session not found or already ended.');
  if (!isSelf(actor, session.subjectId)) await assertMayGrant(actor, (await rows('SELECT role_id FROM user_roles WHERE user_id = :id', { id: session.subjectId })).map((row) => row.roleId));
  await exec('UPDATE auth_sessions SET revoked_at = NOW(3) WHERE id = :id', { id });
  await audit({ userId: actor.userId, action: 'session_revoke', entityType: 'auth_session', entityId: id, after: { subjectId: session.subjectId, portal: session.portal }, context });
}

/* ── A-965 Audit log ─────────────────────────────────────────────────────── */

const SECRET_KEY = /pass(word)?|token|secret|hash|cnic|iban|account_?no|accountnumber/i;
/** SE10 — secrets and identity numbers never leave the log, whatever a module wrote into it. */
function mask(value) {
  if (Array.isArray(value)) return value.map(mask);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) && item !== null && typeof item !== 'object' ? '••••••' : mask(item)]));
  return value;
}
function auditWhere({ q, actorId, action, entityType, entityId, from, to }) {
  const where = ['1 = 1'];
  if (q) where.push('(u.full_name LIKE :q OR u.username LIKE :q OR a.ip LIKE :q OR a.entity_id = :exact)');
  if (actorId) where.push('a.actor_user_id = :actorId');
  if (action) where.push('a.action = :action');
  if (entityType) where.push('a.entity_type = :entityType');
  if (entityId) where.push('a.entity_id = :entityId');
  // Days are Pakistan days; the column is UTC.
  if (from) where.push('a.created_at >= DATE_SUB(:from, INTERVAL 5 HOUR)');
  if (to) where.push('a.created_at < DATE_SUB(DATE_ADD(:to, INTERVAL 1 DAY), INTERVAL 5 HOUR)');
  return { sql: where.join(' AND '), replacements: { q: q ? like(q) : null, exact: q ?? null, actorId, action, entityType, entityId, from, to } };
}
const AUDIT_FROM = 'FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id';

export async function listAudit(filters) {
  const { sql, replacements } = auditWhere(filters);
  const { page, pageSize } = filters;
  const [list, total] = await Promise.all([
    rows(`SELECT a.id, a.actor_user_id, a.actor_realm, u.full_name AS actor_name, u.username AS actor_username, a.action, a.entity_type, a.entity_id, a.before IS NOT NULL OR a.after IS NOT NULL AS has_values, a.ip, a.created_at
      ${AUDIT_FROM} WHERE ${sql} ORDER BY a.id DESC LIMIT :limit OFFSET :offset`, { ...replacements, limit: pageSize, offset: (page - 1) * pageSize }),
    one(`SELECT COUNT(*) AS n ${AUDIT_FROM} WHERE ${sql}`, replacements, undefined, ['n']),
  ]);
  return { rows: list, count: total.n };
}

export async function auditFilters() {
  const [actions, entityTypes, actors, days] = await Promise.all([
    rows('SELECT action AS value, COUNT(*) AS n FROM audit_logs GROUP BY action ORDER BY action', {}, undefined, ['n']),
    rows('SELECT entity_type AS value, COUNT(*) AS n FROM audit_logs GROUP BY entity_type ORDER BY entity_type', {}, undefined, ['n']),
    rows('SELECT u.id, u.full_name, COUNT(*) AS n FROM audit_logs a JOIN users u ON u.id = a.actor_user_id GROUP BY u.id, u.full_name ORDER BY u.full_name', {}, undefined, ['n']),
    rows("SELECT DATE_FORMAT(DATE_ADD(created_at, INTERVAL 5 HOUR), '%Y-%m-%d') AS day, COUNT(*) AS n FROM audit_logs WHERE created_at > UTC_TIMESTAMP() - INTERVAL 30 DAY GROUP BY day ORDER BY day", {}, undefined, ['n']),
  ]);
  return { actions, entityTypes, actors, days };
}

export async function auditDetail(id) {
  const row = await one(`SELECT a.*, u.full_name AS actor_name, u.username AS actor_username ${AUDIT_FROM} WHERE a.id = :id`, { id });
  if (!row) throw fail(404, 'NOT_FOUND', 'Entry not found.');
  const related = row.requestId ? await rows('SELECT id, action, entity_type, entity_id FROM audit_logs WHERE request_id = :requestId AND id <> :id ORDER BY id LIMIT 20', { requestId: row.requestId, id }) : [];
  const history = row.entityId ? await rows(`SELECT a.id, a.action, a.created_at, u.full_name AS actor_name ${AUDIT_FROM} WHERE a.entity_type = :entityType AND a.entity_id = :entityId ORDER BY a.id DESC LIMIT 15`, { entityType: row.entityType, entityId: row.entityId }) : [];
  return { ...row, before: mask(json(row.before)), after: mask(json(row.after)), related, history };
}

const EXPORT_LIMIT = 10_000;
/** A cell that starts with = + - @ is a formula to a spreadsheet: it is written as text. */
const cell = (value) => { const text = String(value ?? ''); return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`; };
export async function exportAudit(filters, actor, context) {
  const { sql, replacements } = auditWhere(filters);
  const list = await rows(`SELECT a.id, DATE_FORMAT(DATE_ADD(a.created_at, INTERVAL 5 HOUR), '%Y-%m-%d %H:%i:%s') AS at, u.full_name AS actor_name, u.username, a.action, a.entity_type, a.entity_id, a.ip, a.before, a.after ${AUDIT_FROM} WHERE ${sql} ORDER BY a.id DESC LIMIT ${EXPORT_LIMIT}`, replacements);
  await audit({ userId: actor.userId, action: 'export', entityType: 'audit_log', after: { rows: list.length, filters: Object.fromEntries(Object.entries(filters).filter(([key, value]) => value && !['page', 'pageSize'].includes(key))) }, context });
  const head = ['No', 'Time (Pakistan)', 'Person', 'Username', 'Action', 'Record type', 'Record', 'IP', 'Before', 'After'];
  const text = (value) => { const parsed = mask(json(value)); return parsed ? JSON.stringify(parsed) : ''; };
  return [head, ...list.map((row) => [row.id, row.at, row.actorName ?? 'System', row.username, row.action, row.entityType, row.entityId, row.ip, text(row.before), text(row.after)])].map((line) => line.map(cell).join(',')).join('\r\n');
}
