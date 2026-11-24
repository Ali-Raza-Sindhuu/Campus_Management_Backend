import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { canonicalHrRoleName } from '../../constants/hrPermissions.js';

/** Permission lookup per role with a tiny in-process cache; call invalidatePermissionCache() whenever role-permission rows change. */
const cache = new Map<string, { permissions: Set<string>; loadedAt: number }>();
const TTL_MS = 30_000;
export const WILDCARD = '*';
export const invalidatePermissionCache = (): void => cache.clear();

/** Pure: does a permission set allow a code? The wildcard (SUPER_ADMIN) allows everything. */
export const roleHasPermission = (permissions: ReadonlySet<string>, code: string): boolean => permissions.has(WILDCARD) || permissions.has(code);

export async function getPermissionsForRole(roleName: string): Promise<Set<string>> {
  const canonicalRoleName = canonicalHrRoleName(roleName);
  if (canonicalRoleName === 'SUPER_ADMIN') return new Set([WILDCARD]);
  const hit = cache.get(canonicalRoleName); if (hit && Date.now() - hit.loadedAt < TTL_MS) return hit.permissions;
  const rows = await sequelize.query<{ code: string }>('SELECT sp.code FROM system_permissions sp JOIN role_permissions rp ON rp.permission_id = sp.id JOIN roles r ON r.id = rp.role_id WHERE r.name = :name', { replacements: { name: canonicalRoleName }, type: QueryTypes.SELECT });
  const permissions = new Set(rows.map((row) => row.code)); cache.set(canonicalRoleName, { permissions, loadedAt: Date.now() }); return permissions;
}
export async function hasPermission(roleName: string, code: string): Promise<boolean> { return roleHasPermission(await getPermissionsForRole(roleName), code); }
