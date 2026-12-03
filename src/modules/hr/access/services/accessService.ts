import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HR_ROLES } from '../../../../constants/hrPermissions.js';
import { audit } from '../../../../services/hr/audit.js';
import { forbiddenError, HrError, notFoundError } from '../../../../services/hr/hrErrors.js';
import { invalidatePermissionCache } from '../../../../services/hr/permissionService.js';

interface RoleRow { id: number; name: string }
const PROTECTED_CODE = 'hr.access.manage';

export async function listRoles(): Promise<unknown[]> {
  return sequelize.query('SELECT r.id, r.name, (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id = r.id) AS permission_count, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count FROM roles r ORDER BY r.name', { type: QueryTypes.SELECT });
}
export async function listPermissions(): Promise<unknown[]> { return sequelize.query('SELECT id, code, name, description FROM system_permissions ORDER BY code', { type: QueryTypes.SELECT }); }
export async function getRolePermissions(roleId: number): Promise<{ role: RoleRow; permissionCodes: string[] }> {
  const [role] = await sequelize.query<RoleRow>('SELECT id, name FROM roles WHERE id = :roleId', { replacements: { roleId }, type: QueryTypes.SELECT }); if (!role) throw notFoundError('Role');
  const rows = await sequelize.query<{ code: string }>('SELECT sp.code FROM system_permissions sp JOIN role_permissions rp ON rp.permission_id = sp.id WHERE rp.role_id = :roleId ORDER BY sp.code', { replacements: { roleId }, type: QueryTypes.SELECT });
  return { role, permissionCodes: rows.map((row) => row.code) };
}

export async function setRolePermissions(input: { roleId: number; permissionCodes: string[]; actorUserId: number; actorRole: string }): Promise<{ role: RoleRow; added: string[]; removed: string[] }> {
  return sequelize.transaction(async (transaction: Transaction) => {
    const { role, permissionCodes: current } = await getRolePermissions(input.roleId);
    if (role.name === 'SUPER_ADMIN') throw forbiddenError('SUPER_ADMIN permissions cannot be edited');
    const wanted = [...new Set(input.permissionCodes)];
    const known = await sequelize.query<{ id: number; code: string }>('SELECT id, code FROM system_permissions WHERE code IN (:codes)', { replacements: { codes: wanted.length ? wanted : [''] }, type: QueryTypes.SELECT, transaction });
    const unknown = wanted.filter((code) => !known.some((row) => row.code === code)); if (unknown.length) throw new HrError(`Unknown permission codes: ${unknown.join(', ')}`, 400);
    const added = wanted.filter((code) => !current.includes(code)); const removed = current.filter((code) => !wanted.includes(code));
    if (added.includes(PROTECTED_CODE) && input.actorRole !== 'SUPER_ADMIN') throw forbiddenError('Only a super administrator can grant access management');
    await sequelize.query('DELETE FROM role_permissions WHERE role_id = :roleId', { replacements: { roleId: role.id }, type: QueryTypes.DELETE, transaction });
    for (const row of known) await sequelize.query('INSERT INTO role_permissions (role_id, permission_id, created_at, updated_at) VALUES (:roleId, :permissionId, NOW(), NOW())', { replacements: { roleId: role.id, permissionId: row.id }, type: QueryTypes.INSERT, transaction });
    await audit(input.actorUserId, 'HR_ROLE_PERMISSIONS_CHANGED', 'Role', role.id, { role: role.name, added, removed }, transaction);
    invalidatePermissionCache();
    return { role, added, removed };
  });
}

export async function assignUserRole(input: { userId: number; roleName: string; actorUserId: number; actorRole: string }): Promise<{ userId: number; roleName: string }> {
  return sequelize.transaction(async (transaction: Transaction) => {
    if (input.userId === input.actorUserId) throw forbiddenError('You cannot change your own role');
    const [role] = await sequelize.query<RoleRow>('SELECT id, name FROM roles WHERE name = :name', { replacements: { name: input.roleName }, type: QueryTypes.SELECT, transaction }); if (!role) throw notFoundError('Role');
    if (['SUPER_ADMIN', 'ADMIN'].includes(role.name) && input.actorRole !== 'SUPER_ADMIN') throw forbiddenError('Only a super administrator can assign administrator roles');
    const [user] = await sequelize.query<{ id: number; role_id: number; role_name: string }>('SELECT u.id, u.role_id, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = :id FOR UPDATE', { replacements: { id: input.userId }, type: QueryTypes.SELECT, transaction }); if (!user) throw notFoundError('User');
    if (user.role_name === 'SUPER_ADMIN' && input.actorRole !== 'SUPER_ADMIN') throw forbiddenError('Only a super administrator can change a super administrator');
    if (user.role_name === 'SUPER_ADMIN') { const [count] = await sequelize.query<{ n: number }>("SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'SUPER_ADMIN' AND u.is_active = 1", { type: QueryTypes.SELECT, transaction }); if (Number(count.n) <= 1) throw forbiddenError('The last super administrator cannot be demoted'); }
    await sequelize.query('UPDATE users SET role_id = :roleId, updated_at = NOW() WHERE id = :id', { replacements: { roleId: role.id, id: user.id }, type: QueryTypes.UPDATE, transaction });
    await sequelize.query('DELETE FROM auth_sessions WHERE user_id = :id', { replacements: { id: user.id }, type: QueryTypes.DELETE, transaction });
    await audit(input.actorUserId, 'HR_USER_ROLE_CHANGED', 'User', user.id, { from: user.role_name, to: role.name }, transaction);
    return { userId: user.id, roleName: role.name };
  });
}
export const isHrRole = (name: string): boolean => (HR_ROLES as readonly string[]).includes(name);
