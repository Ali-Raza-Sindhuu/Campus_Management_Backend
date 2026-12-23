import { randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { sequelize } from '../../db/connection.js';
import { PERMISSIONS } from './permissions.catalog.js';
import { ROLE_SCOPE, SUPER_ADMIN, SYSTEM_ROLES } from './roles.catalog.js';
import { hashPassword, publicId } from './crypto.js';

const query = (sql, replacements = {}, type = QueryTypes.SELECT, transaction) => sequelize.query(sql, { replacements, type, transaction });

/** Inserts new permission codes and removes codes no longer declared in code. */
async function syncPermissions(transaction) {
  const existing = new Set((await query('SELECT code FROM permissions', {}, QueryTypes.SELECT, transaction)).map((row) => row.code));
  const declared = new Set(PERMISSIONS.map((permission) => permission.code));
  const missing = PERMISSIONS.filter((permission) => !existing.has(permission.code));
  for (const permission of missing) {
    await query('INSERT INTO permissions (code, module, resource, action, description) VALUES (:code, :module, :resource, :action, :description)', permission, QueryTypes.INSERT, transaction);
  }
  const stale = [...existing].filter((code) => !declared.has(code));
  if (stale.length) await query('DELETE FROM permissions WHERE code IN (:stale)', { stale }, QueryTypes.DELETE, transaction);
  return { added: missing.length, removed: stale.length };
}

/** System roles are defined in code: create missing ones and keep their permission sets exactly as declared. */
async function syncSystemRoles(transaction) {
  const permissionIds = Object.fromEntries((await query('SELECT id, code FROM permissions', {}, QueryTypes.SELECT, transaction)).map((row) => [row.code, row.id]));
  for (const role of SYSTEM_ROLES) {
    await query(`INSERT INTO roles (code, name, description, is_system, status) VALUES (:code, :name, :description, 1, 'active')
      ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), is_system = 1`, role, QueryTypes.INSERT, transaction);
    const [{ id }] = await query('SELECT id FROM roles WHERE code = :code', { code: role.code }, QueryTypes.SELECT, transaction);
    await query('DELETE FROM role_permissions WHERE role_id = :id', { id }, QueryTypes.DELETE, transaction);
    const ids = role.permissions.map((code) => permissionIds[code]);
    if (ids.length) {
      await query(`INSERT INTO role_permissions (role_id, permission_id) VALUES ${ids.map(() => '(?, ?)').join(', ')}`, ids.flatMap((permissionId) => [id, permissionId]), QueryTypes.INSERT, transaction);
    }
  }
}

/** Creates the first Super Admin from ADMIN_* settings when no active Super Admin exists (docs/03 §6.1). */
async function ensureSuperAdmin(transaction) {
  const [existing] = await query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
    WHERE r.code = :role AND u.status = 'active' LIMIT 1`, { role: SUPER_ADMIN }, QueryTypes.SELECT, transaction);
  if (existing) return null;

  const { username, email, fullName } = config.admin;
  let { password } = config.admin;
  let generated = false;
  if (!password) {
    if (config.isProduction) throw new Error('ADMIN_PASSWORD must be set to create the first Super Admin in production');
    password = `${randomBytes(9).toString('base64url')}Aa1`;
    generated = true;
  }
  const minimum = config.isProduction ? 12 : 8;
  if (password.length < minimum) throw new Error(`ADMIN_PASSWORD must be at least ${minimum} characters`);

  const [user] = await query('SELECT id FROM users WHERE username = :username OR email = :email LIMIT 1', { username, email }, QueryTypes.SELECT, transaction);
  let userId = user?.id;
  if (!userId) {
    [userId] = await query(`INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status)
      VALUES (:publicId, :username, :email, :fullName, :hash, :mustChange, 'active')`,
    { publicId: publicId(), username, email, fullName, hash: await hashPassword(password), mustChange: config.isProduction || generated ? 1 : 0 }, QueryTypes.INSERT, transaction);
  }
  const [{ id: roleId }] = await query('SELECT id FROM roles WHERE code = :role', { role: SUPER_ADMIN }, QueryTypes.SELECT, transaction);
  await query(`INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:userId, :roleId, 'global', 0)`, { userId, roleId }, QueryTypes.INSERT, transaction);
  await query(`INSERT INTO audit_logs (actor_realm, action, entity_type, entity_id, \`after\`) VALUES ('system', 'create', 'user', :userId, :after)`,
    { userId: String(userId), after: JSON.stringify({ username, email, role: SUPER_ADMIN, source: 'bootstrap' }) }, QueryTypes.INSERT, transaction);
  return { username, email, generatedPassword: generated ? password : null };
}

/** Run by `npm run migrate`: permissions, system roles and the first Super Admin. Idempotent. */
export async function bootstrapIdentity() {
  return sequelize.transaction(async (transaction) => {
    const permissions = await syncPermissions(transaction);
    await syncSystemRoles(transaction);
    const admin = await ensureSuperAdmin(transaction);
    // RS1: these people keep the role, but it opens nothing until an administrator chooses the department or faculty.
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code IN (:codes) AND ur.scope_type = 'global'", { codes: Object.keys(ROLE_SCOPE) }, QueryTypes.SELECT, transaction);
    return { permissions, roles: SYSTEM_ROLES.length, admin, withoutScope: Number(n) };
  });
}
