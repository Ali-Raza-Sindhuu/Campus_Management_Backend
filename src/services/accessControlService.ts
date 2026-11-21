import { hash } from 'bcryptjs';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { AdministrationUser, AuthSession, Role, User } from '../models/index.js';
import { ADMIN_ACCESS_ROLES, PAGE_PERMISSION_ACTIONS, pagePermissionCode, type PagePermissionAction } from '../constants/accessControl.js';

const staffPasswordIsValid = (password: string): boolean =>
  password.length >= 10
  && /[A-Z]/.test(password)
  && /[a-z]/.test(password)
  && /[0-9]/.test(password)
  && /[^A-Za-z0-9\s]/.test(password);

function audit(
  transaction: Transaction,
  actorId: number,
  action: string,
  entityType: string,
  entityId: number | string | null,
  metadata: Record<string, unknown>,
): Promise<[unknown, number]> {
  return sequelize.query(
    'INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata, created_at) VALUES (:actorId, :action, :entityType, :entityId, :metadata, NOW())',
    {
      replacements: { actorId, action, entityType, entityId: entityId == null ? null : String(entityId), metadata: JSON.stringify(metadata) },
      type: QueryTypes.INSERT,
      transaction,
    },
  );
}

export interface AccessControlUser {
  id: number;
  name: string;
  email: string;
  role: string;
  groupIds: number[];
  groups: Array<{ id: number; code: string; name: string }>;
  active: boolean;
  createdAt: Date;
}

export interface AccessControlGroup {
  id: number;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  memberCount: number;
  permissionCount: number;
}

export async function listAccessGroups(): Promise<AccessControlGroup[]> {
  const rows = await sequelize.query<AccessControlGroup>(
    `SELECT g.id, g.code, g.name, g.description, g.is_system AS isSystem,
      COUNT(DISTINCT m.user_id) AS memberCount,
      COUNT(DISTINCT gp.permission_id) AS permissionCount
     FROM access_groups g
     LEFT JOIN access_group_members m ON m.group_id = g.id
     LEFT JOIN access_group_permissions gp ON gp.group_id = g.id
     GROUP BY g.id, g.code, g.name, g.description, g.is_system
     ORDER BY g.name`,
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    ...row,
    isSystem: Boolean(row.isSystem),
    memberCount: Number(row.memberCount),
    permissionCount: Number(row.permissionCount),
  }));
}

export async function createAccessGroup(input: {
  name: string;
  description?: string;
  actorId: number;
}): Promise<AccessControlGroup> {
  const name = input.name.trim();
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'group';
  return sequelize.transaction(async (transaction) => {
    let code = stem;
    let suffix = 1;
    while (await sequelize.query('SELECT id FROM access_groups WHERE code = :code LIMIT 1', {
      replacements: { code },
      type: QueryTypes.SELECT,
      transaction,
    }).then((rows) => rows.length > 0)) {
      code = `${stem}-${suffix}`;
      suffix += 1;
    }

    const now = new Date();
    const [insertId] = await sequelize.query(
      'INSERT INTO access_groups (code, name, description, is_system, created_by, created_at, updated_at) VALUES (:code, :name, :description, 0, :actorId, :now, :now)',
      { replacements: { code, name, description: input.description?.trim() || null, actorId: input.actorId, now }, type: QueryTypes.INSERT, transaction },
    );
    const groupId = Number(insertId);
    await audit(transaction, input.actorId, 'ACCESS_GROUP_CREATED', 'AccessGroup', groupId, { group: name, result: 'Success' });
    return { id: groupId, code, name, description: input.description?.trim() || null, isSystem: false, memberCount: 0, permissionCount: 0 };
  });
}

export async function updateAccessGroup(input: {
  id: number;
  name: string;
  description?: string;
  actorId: number;
}): Promise<AccessControlGroup> {
  return sequelize.transaction(async (transaction) => {
    const [group] = await sequelize.query<{ id: number; code: string; isSystem: boolean }>(
      'SELECT id, code, is_system AS isSystem FROM access_groups WHERE id = :id LIMIT 1 FOR UPDATE',
      { replacements: { id: input.id }, type: QueryTypes.SELECT, transaction },
    );
    if (!group) throw Object.assign(new Error('Access group not found.'), { status: 404 });
    const name = input.name.trim();
    await sequelize.query(
      'UPDATE access_groups SET name = :name, description = :description, updated_at = NOW() WHERE id = :id',
      { replacements: { id: input.id, name, description: input.description?.trim() || null }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(transaction, input.actorId, 'ACCESS_GROUP_UPDATED', 'AccessGroup', input.id, { group: name, result: 'Success' });
    const [counts] = await sequelize.query<{ memberCount: number; permissionCount: number }>(
      `SELECT (SELECT COUNT(*) FROM access_group_members WHERE group_id = :id) AS memberCount,
       (SELECT COUNT(*) FROM access_group_permissions WHERE group_id = :id) AS permissionCount`,
      { replacements: { id: input.id }, type: QueryTypes.SELECT, transaction },
    );
    return {
      id: input.id,
      code: group.code,
      name,
      description: input.description?.trim() || null,
      isSystem: Boolean(group.isSystem),
      memberCount: Number(counts?.memberCount ?? 0),
      permissionCount: Number(counts?.permissionCount ?? 0),
    };
  });
}

export async function listAccessRoles(): Promise<Array<{ name: string; userCount: number }>> {
  const rows = await sequelize.query<{ name: string; userCount: number }>(
    `SELECT r.name, COUNT(u.id) AS userCount
     FROM roles r
     LEFT JOIN users u ON u.role_id = r.id
     WHERE r.name IN (:roles)
     GROUP BY r.id, r.name
     ORDER BY r.name`,
    { replacements: { roles: [...ADMIN_ACCESS_ROLES] }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({ ...row, userCount: Number(row.userCount) }));
}

export async function listAccessUsers(input: {
  search?: string;
  role?: string;
  active?: boolean;
  page: number;
  pageSize: number;
}): Promise<{ items: AccessControlUser[]; total: number; page: number; pageSize: number }> {
  const query = `SELECT u.id, u.name, u.email, r.name AS role, u.is_active AS active, u.created_at AS createdAt
    FROM users u JOIN roles r ON r.id = u.role_id
    WHERE r.name IN (:roles)
    ${input.role ? 'AND r.name = :role' : ''}
    ${input.active !== undefined ? 'AND u.is_active = :active' : ''}
    ${input.search ? 'AND (u.name LIKE :search OR u.email LIKE :search)' : ''}
    ORDER BY u.created_at DESC
    LIMIT :limit OFFSET :offset`;
  const replacements = {
    roles: [...ADMIN_ACCESS_ROLES],
    ...(input.role ? { role: input.role } : {}),
    ...(input.active !== undefined ? { active: input.active ? 1 : 0 } : {}),
    ...(input.search ? { search: `%${input.search}%` } : {}),
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  };
  const [items, count] = await Promise.all([
    sequelize.query<Omit<AccessControlUser, 'groupIds' | 'groups'>>(query, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.name IN (:roles)
       ${input.role ? 'AND r.name = :role' : ''}
       ${input.active !== undefined ? 'AND u.is_active = :active' : ''}
       ${input.search ? 'AND (u.name LIKE :search OR u.email LIKE :search)' : ''}`,
      {
        replacements: {
          roles: [...ADMIN_ACCESS_ROLES],
          ...(input.role ? { role: input.role } : {}),
          ...(input.active !== undefined ? { active: input.active ? 1 : 0 } : {}),
          ...(input.search ? { search: `%${input.search}%` } : {}),
        },
        type: QueryTypes.SELECT,
      },
    ),
  ]);
  const groupRows = items.length
    ? await sequelize.query<{ userId: number; groupId: number; code: string; name: string }>(
      `SELECT m.user_id AS userId, g.id AS groupId, g.code, g.name
       FROM access_group_members m JOIN access_groups g ON g.id = m.group_id
       WHERE m.user_id IN (:userIds) ORDER BY g.name`,
      { replacements: { userIds: items.map((item) => item.id) }, type: QueryTypes.SELECT },
    )
    : [];
  const groupsByUser = new Map<number, Array<{ id: number; code: string; name: string }>>();
  groupRows.forEach((row) => {
    const groups = groupsByUser.get(Number(row.userId)) ?? [];
    groups.push({ id: Number(row.groupId), code: row.code, name: row.name });
    groupsByUser.set(Number(row.userId), groups);
  });
  return {
    items: items.map((item) => {
      const groups = groupsByUser.get(Number(item.id)) ?? [];
      return { ...item, id: Number(item.id), active: Boolean(item.active), groups, groupIds: groups.map((group) => group.id) };
    }),
    total: Number(count[0]?.total ?? 0),
    page: input.page,
    pageSize: input.pageSize,
  };
}

export async function createAccessUser(input: {
  name: string;
  email: string;
  password: string;
  role: string;
  groupIds: number[];
  actorId: number;
  actorRole: string;
}): Promise<AccessControlUser> {
  const email = input.email.trim().toLowerCase();
  if (!ADMIN_ACCESS_ROLES.includes(input.role as typeof ADMIN_ACCESS_ROLES[number]) || input.role === 'SUPER_ADMIN' || input.role === 'STUDENT') {
    throw Object.assign(new Error('Select an assignable staff role.'), { status: 400 });
  }
  if (input.actorRole === 'ADMIN' && input.role === 'ADMIN') {
    throw Object.assign(new Error('Only a Super Administrator can create an Administrator account.'), { status: 403 });
  }
  if (!staffPasswordIsValid(input.password)) {
    throw Object.assign(new Error('Password must be at least 10 characters and include uppercase, lowercase, a number, and a special character.'), { status: 400 });
  }

  return sequelize.transaction(async (transaction) => {
    const role = await Role.findOne({ where: { name: input.role }, transaction });
    if (!role) throw Object.assign(new Error('Selected role does not exist.'), { status: 400 });
    const groupRows = input.groupIds.length
      ? await sequelize.query<{ id: number; code: string; name: string }>(
        'SELECT id, code, name FROM access_groups WHERE id IN (:groupIds)',
        { replacements: { groupIds: input.groupIds }, type: QueryTypes.SELECT, transaction },
      )
      : [];
    if (groupRows.length !== new Set(input.groupIds).size) {
      throw Object.assign(new Error('One or more selected groups no longer exist.'), { status: 400 });
    }
    const user = await User.create({
      name: input.name.trim(),
      email,
      phone: null,
      passwordHash: await hash(input.password, 12),
      roleId: role.id,
      isActive: true,
    }, { transaction });
    await AdministrationUser.create({ userId: user.id, accountStatus: 'ACTIVE' }, { transaction });
    await sequelize.query(
      'INSERT INTO user_role_assignments (user_id, role_id, assigned_by, assigned_at, created_at, updated_at) VALUES (:userId, :roleId, :actorId, NOW(), NOW(), NOW())',
      { replacements: { userId: user.id, roleId: role.id, actorId: input.actorId }, type: QueryTypes.INSERT, transaction },
    );
    for (const group of groupRows) {
      await sequelize.query(
        'INSERT INTO access_group_members (group_id, user_id, assigned_by, assigned_at, created_at, updated_at) VALUES (:groupId, :userId, :actorId, NOW(), NOW(), NOW())',
        { replacements: { groupId: group.id, userId: user.id, actorId: input.actorId }, type: QueryTypes.INSERT, transaction },
      );
    }
    await audit(transaction, input.actorId, 'ACCESS_USER_CREATED', 'User', user.id, { targetEmail: email, role: input.role, groups: groupRows.map((group) => group.name), result: 'Success' });
    return {
      id: user.id, name: user.name, email, role: input.role, active: true, createdAt: user.createdAt,
      groups: groupRows.map((group) => ({ id: Number(group.id), code: group.code, name: group.name })),
      groupIds: groupRows.map((group) => Number(group.id)),
    };
  });
}

export async function setAccessUserGroups(userId: number, groupIds: number[], actorId: number): Promise<number[]> {
  return sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(userId, { include: [{ model: Role, as: 'role' }], transaction, lock: transaction.LOCK.UPDATE });
    if (!user || !ADMIN_ACCESS_ROLES.includes(user.role?.name as typeof ADMIN_ACCESS_ROLES[number])) {
      throw Object.assign(new Error('Staff account not found.'), { status: 404 });
    }
    if (user.role?.name === 'SUPER_ADMIN') {
      throw Object.assign(new Error('The Super Administrator group membership cannot be changed here.'), { status: 409 });
    }
    const uniqueGroupIds = [...new Set(groupIds)];
    const validGroups = uniqueGroupIds.length
      ? await sequelize.query<{ id: number; name: string }>(
        'SELECT id, name FROM access_groups WHERE id IN (:groupIds)',
        { replacements: { groupIds: uniqueGroupIds }, type: QueryTypes.SELECT, transaction },
      )
      : [];
    if (validGroups.length !== uniqueGroupIds.length) {
      throw Object.assign(new Error('One or more selected groups no longer exist.'), { status: 400 });
    }
    await sequelize.query('DELETE FROM access_group_members WHERE user_id = :userId', {
      replacements: { userId }, type: QueryTypes.DELETE, transaction,
    });
    for (const group of validGroups) {
      await sequelize.query(
        'INSERT INTO access_group_members (group_id, user_id, assigned_by, assigned_at, created_at, updated_at) VALUES (:groupId, :userId, :actorId, NOW(), NOW(), NOW())',
        { replacements: { groupId: group.id, userId, actorId }, type: QueryTypes.INSERT, transaction },
      );
    }
    await audit(transaction, actorId, 'ACCESS_USER_GROUPS_UPDATED', 'User', userId, { targetEmail: user.email, groups: validGroups.map((group) => group.name), result: 'Success' });
    return validGroups.map((group) => Number(group.id));
  });
}

export async function setAccessUserActive(userId: number, active: boolean, actorId: number): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(userId, { include: [{ model: Role, as: 'role' }], transaction, lock: transaction.LOCK.UPDATE });
    if (!user || !ADMIN_ACCESS_ROLES.includes(user.role?.name as typeof ADMIN_ACCESS_ROLES[number])) {
      throw Object.assign(new Error('Staff account not found.'), { status: 404 });
    }
    if (user.role?.name === 'SUPER_ADMIN') {
      throw Object.assign(new Error('The Super Administrator account cannot be changed here.'), { status: 409 });
    }
    await user.update({ isActive: active }, { transaction });
    await AdministrationUser.update({ accountStatus: active ? 'ACTIVE' : 'INACTIVE' }, { where: { userId }, transaction });
    if (!active) await AuthSession.destroy({ where: { userId }, transaction });
    await audit(transaction, actorId, active ? 'ACCESS_USER_ACTIVATED' : 'ACCESS_USER_SUSPENDED', 'User', userId, {
      targetEmail: user.email,
      role: user.role?.name,
      result: 'Success',
    });
  });
}

export async function resetAccessUserPassword(userId: number, password: string, actorId: number): Promise<void> {
  if (!staffPasswordIsValid(password)) {
    throw Object.assign(new Error('Password must be at least 10 characters and include uppercase, lowercase, a number, and a special character.'), { status: 400 });
  }
  await sequelize.transaction(async (transaction) => {
    const user = await User.findByPk(userId, { include: [{ model: Role, as: 'role' }], transaction, lock: transaction.LOCK.UPDATE });
    if (!user || !ADMIN_ACCESS_ROLES.includes(user.role?.name as typeof ADMIN_ACCESS_ROLES[number])) {
      throw Object.assign(new Error('Staff account not found.'), { status: 404 });
    }
    if (user.role?.name === 'SUPER_ADMIN') {
      throw Object.assign(new Error('The Super Administrator account cannot be changed here.'), { status: 409 });
    }
    await user.update({ passwordHash: await hash(password, 12) }, { transaction });
    await AuthSession.destroy({ where: { userId }, transaction });
    await audit(transaction, actorId, 'ACCESS_USER_PASSWORD_RESET', 'User', userId, {
      targetEmail: user.email,
      role: user.role?.name,
      result: 'Success',
    });
  });
}

export async function getRolePagePermissions(roleName: string): Promise<Record<string, Record<PagePermissionAction, boolean>>> {
  const rows = await sequelize.query<{ code: string }>(
    `SELECT sp.code FROM system_permissions sp
     JOIN role_permissions rp ON rp.permission_id = sp.id
     JOIN roles r ON r.id = rp.role_id
     WHERE r.name = :roleName AND sp.code LIKE 'admin.page:%'`,
    { replacements: { roleName }, type: QueryTypes.SELECT },
  );
  const result: Record<string, Record<PagePermissionAction, boolean>> = {};
  for (const { code } of rows) {
    const content = code.slice('admin.page:'.length);
    const separator = content.lastIndexOf(':');
    if (separator < 1) continue;
    const path = content.slice(0, separator);
    const action = content.slice(separator + 1) as PagePermissionAction;
    if (!['view', 'create', 'edit', 'delete', 'export'].includes(action)) continue;
    result[path] ??= { view: false, create: false, edit: false, delete: false, export: false };
    result[path][action] = true;
  }
  return result;
}

function permissionMatrixFromCodes(codes: string[]): Record<string, Record<PagePermissionAction, boolean>> {
  const result: Record<string, Record<PagePermissionAction, boolean>> = {};
  for (const code of codes) {
    const content = code.slice('admin.page:'.length);
    const separator = content.lastIndexOf(':');
    if (separator < 1) continue;
    const path = content.slice(0, separator);
    const action = content.slice(separator + 1) as PagePermissionAction;
    if (!PAGE_PERMISSION_ACTIONS.includes(action)) continue;
    result[path] ??= { view: false, create: false, edit: false, delete: false, export: false };
    result[path][action] = true;
  }
  return result;
}

export async function getAccessGroupPagePermissions(groupId: number): Promise<Record<string, Record<PagePermissionAction, boolean>>> {
  const [group] = await sequelize.query<{ id: number }>(
    'SELECT id FROM access_groups WHERE id = :groupId LIMIT 1',
    { replacements: { groupId }, type: QueryTypes.SELECT },
  );
  if (!group) throw Object.assign(new Error('Access group not found.'), { status: 404 });
  const rows = await sequelize.query<{ code: string }>(
    `SELECT sp.code FROM system_permissions sp
     JOIN access_group_permissions gp ON gp.permission_id = sp.id
     WHERE gp.group_id = :groupId AND sp.code LIKE 'admin.page:%'`,
    { replacements: { groupId }, type: QueryTypes.SELECT },
  );
  return permissionMatrixFromCodes(rows.map((row) => row.code));
}

export async function replaceAccessGroupPagePermissions(
  groupId: number,
  matrix: Record<string, Record<PagePermissionAction, boolean>>,
  actorId: number,
): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const [group] = await sequelize.query<{ id: number; name: string; isSystem: boolean }>(
      'SELECT id, name, is_system AS isSystem FROM access_groups WHERE id = :groupId LIMIT 1 FOR UPDATE',
      { replacements: { groupId }, type: QueryTypes.SELECT, transaction },
    );
    if (!group) throw Object.assign(new Error('Access group not found.'), { status: 404 });
    await sequelize.query('DELETE FROM access_group_permissions WHERE group_id = :groupId', {
      replacements: { groupId }, type: QueryTypes.DELETE, transaction,
    });

    for (const [path, permissions] of Object.entries(matrix)) {
      for (const [action, allowed] of Object.entries(permissions)) {
        if (!allowed) continue;
        const code = pagePermissionCode(path, action as PagePermissionAction);
        const [existing] = await sequelize.query<{ id: number }>(
          'SELECT id FROM system_permissions WHERE code = :code LIMIT 1',
          { replacements: { code }, type: QueryTypes.SELECT, transaction },
        );
        let permissionId = existing?.id;
        if (!permissionId) {
          const [insertId] = await sequelize.query(
            'INSERT INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
            { replacements: { code, name: `${path} — ${action}` }, type: QueryTypes.INSERT, transaction },
          );
          permissionId = Number(insertId);
        }
        await sequelize.query(
          'INSERT IGNORE INTO access_group_permissions (group_id, permission_id, created_at, updated_at) VALUES (:groupId, :permissionId, NOW(), NOW())',
          { replacements: { groupId, permissionId }, type: QueryTypes.INSERT, transaction },
        );
      }
    }
    await audit(transaction, actorId, 'ACCESS_GROUP_PERMISSIONS_UPDATED', 'AccessGroup', groupId, { group: group.name, result: 'Success' });
  });
}

export async function getUserGroupPagePermissions(userId: number): Promise<Record<string, Record<PagePermissionAction, boolean>>> {
  const rows = await sequelize.query<{ code: string }>(
    `SELECT DISTINCT sp.code FROM system_permissions sp
     JOIN access_group_permissions gp ON gp.permission_id = sp.id
     JOIN access_group_members gm ON gm.group_id = gp.group_id
     WHERE gm.user_id = :userId AND sp.code LIKE 'admin.page:%'`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  return permissionMatrixFromCodes(rows.map((row) => row.code));
}

export async function replaceRolePagePermissions(
  roleName: string,
  matrix: Record<string, Record<PagePermissionAction, boolean>>,
  actorId: number,
): Promise<void> {
  if (!ADMIN_ACCESS_ROLES.includes(roleName as typeof ADMIN_ACCESS_ROLES[number]) || roleName === 'SUPER_ADMIN') {
    throw Object.assign(new Error('Permissions for this role cannot be changed.'), { status: 400 });
  }
  await sequelize.transaction(async (transaction) => {
    const role = await Role.findOne({ where: { name: roleName }, transaction });
    if (!role) throw Object.assign(new Error('Role not found.'), { status: 404 });
    await sequelize.query(
      `DELETE rp FROM role_permissions rp
       JOIN system_permissions sp ON sp.id = rp.permission_id
       WHERE rp.role_id = :roleId AND sp.code LIKE 'admin.page:%'`,
      { replacements: { roleId: role.id }, type: QueryTypes.DELETE, transaction },
    );

    for (const [path, permissions] of Object.entries(matrix)) {
      for (const [action, allowed] of Object.entries(permissions)) {
        if (!allowed) continue;
        const code = pagePermissionCode(path, action as PagePermissionAction);
        const [existing] = await sequelize.query<{ id: number }>(
          'SELECT id FROM system_permissions WHERE code = :code LIMIT 1',
          { replacements: { code }, type: QueryTypes.SELECT, transaction },
        );
        let permissionId = existing?.id;
        if (!permissionId) {
          const [insertId] = await sequelize.query(
            'INSERT INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
            { replacements: { code, name: `${path} — ${action}` }, type: QueryTypes.INSERT, transaction },
          );
          permissionId = Number(insertId);
        }
        await sequelize.query(
          'INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) VALUES (:roleId, :permissionId, NOW(), NOW())',
          { replacements: { roleId: role.id, permissionId }, type: QueryTypes.INSERT, transaction },
        );
      }
    }
    await audit(transaction, actorId, 'ACCESS_ROLE_PERMISSIONS_UPDATED', 'Role', role.id, { role: roleName, result: 'Success' });
  });
}

export async function listAccessAuditEvents(input: { search?: string; page: number; pageSize: number }): Promise<{
  items: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
}> {
  const search = input.search ? `%${input.search}%` : undefined;
  const items = await sequelize.query<{
    id: number; actorId: number | null; actor: string | null; role: string | null;
    action: string; entityType: string; entityId: string | null; metadata: unknown; timestamp: Date;
  }>(
    `SELECT a.id, a.actor_user_id AS actorId, u.name AS actor, r.name AS role,
      a.action, a.entity_type AS entityType, a.entity_id AS entityId, a.metadata, a.created_at AS timestamp
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     LEFT JOIN roles r ON r.id = u.role_id
     WHERE a.entity_type IN ('User', 'Role', 'AccessGroup')
       AND a.action LIKE 'ACCESS_%'
       ${search ? 'AND (a.action LIKE :search OR a.entity_type LIKE :search OR a.entity_id LIKE :search OR u.name LIKE :search OR u.email LIKE :search OR a.metadata LIKE :search)' : ''}
     ORDER BY a.id DESC LIMIT :limit OFFSET :offset`,
    {
      replacements: { ...(search ? { search } : {}), limit: input.pageSize, offset: (input.page - 1) * input.pageSize },
      type: QueryTypes.SELECT,
    },
  );
  const countRows = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.entity_type IN ('User', 'Role', 'AccessGroup') AND a.action LIKE 'ACCESS_%'
       ${search ? 'AND (a.action LIKE :search OR a.entity_type LIKE :search OR a.entity_id LIKE :search OR u.name LIKE :search OR u.email LIKE :search OR a.metadata LIKE :search)' : ''}`,
    { replacements: search ? { search } : {}, type: QueryTypes.SELECT },
  );
  const mapped = items.map((item) => {
    let metadata = item.metadata;
    if (typeof metadata === 'string') {
      try { metadata = JSON.parse(metadata) as Record<string, unknown>; } catch { metadata = {}; }
    }
    const details = metadata && typeof metadata === 'object' ? metadata as Record<string, unknown> : {};
    return {
      id: `ACL-${item.id}`,
      actor: item.actor ?? 'Deleted user',
      role: item.role ?? 'Unknown',
      action: item.action.replace(/^ACCESS_/, '').replaceAll('_', ' ').toLowerCase().replace(/^\w/, (letter) => letter.toUpperCase()),
      module: 'Access Control',
      target: details.targetEmail ?? details.role ?? details.group ?? `${item.entityType} ${item.entityId ?? ''}`.trim(),
      timestamp: item.timestamp,
      result: details.result ?? 'Success',
      details: details.role
        ? `Assigned role: ${details.role}`
        : details.group
          ? `Access group: ${details.group}`
          : Array.isArray(details.groups)
            ? `Groups: ${details.groups.join(', ') || 'none'}`
            : undefined,
    };
  });
  return { items: mapped, total: Number(countRows[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

