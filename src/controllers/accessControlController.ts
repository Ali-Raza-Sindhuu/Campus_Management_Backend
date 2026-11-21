import type { Request, Response } from 'express';
import { z } from 'zod';
import { PAGE_PERMISSION_ACTIONS } from '../constants/accessControl.js';
import {
  createAccessUser,
  createAccessGroup,
  getAccessGroupPagePermissions,
  getRolePagePermissions,
  getUserGroupPagePermissions,
  listAccessGroups,
  listAccessAuditEvents,
  listAccessRoles,
  listAccessUsers,
  replaceRolePagePermissions,
  replaceAccessGroupPagePermissions,
  resetAccessUserPassword,
  setAccessUserGroups,
  setAccessUserActive,
  updateAccessGroup,
} from '../services/accessControlService.js';

const listUsersSchema = z.object({
  search: z.string().trim().max(120).optional(),
  role: z.string().trim().max(30).optional(),
  active: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(150),
  email: z.string().trim().email().max(190),
  password: z.string().min(1).max(128),
  role: z.string().trim().min(1).max(30),
  groupIds: z.array(z.coerce.number().int().positive()).max(50).default([]),
});
const userGroupsSchema = z.object({ groupIds: z.array(z.coerce.number().int().positive()).max(50) }).strict();
const accessGroupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).optional(),
}).strict();

const permissionsSchema = z.record(z.string().trim().min(7).max(160).startsWith('/admin/'), z.object({
  view: z.boolean(),
  create: z.boolean(),
  edit: z.boolean(),
  delete: z.boolean(),
  export: z.boolean(),
}).strict());

const auditQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function badRequest(response: Response, message: string, errors?: unknown): void {
  response.status(400).json({ success: false, message, errors: errors ?? [] });
}

function reportError(response: Response, error: unknown): void {
  const status = error && typeof error === 'object' && 'status' in error ? Number((error as { status: unknown }).status) : 500;
  if (status >= 400 && status < 500) {
    response.status(status).json({ success: false, message: error instanceof Error ? error.message : 'Request rejected', errors: [] });
    return;
  }
  throw error;
}

export async function roles(_request: Request, response: Response): Promise<void> {
  response.json({ success: true, message: 'Access-control roles retrieved', data: await listAccessRoles() });
}

export async function groups(_request: Request, response: Response): Promise<void> {
  response.json({ success: true, message: 'Access groups retrieved', data: await listAccessGroups() });
}

export async function createGroup(request: Request, response: Response): Promise<void> {
  const input = accessGroupSchema.safeParse(request.body);
  if (!input.success) return badRequest(response, 'Invalid access group', input.error.issues);
  try {
    const group = await createAccessGroup({ ...input.data, actorId: request.authenticatedUser!.id });
    response.status(201).json({ success: true, message: 'Access group created', data: group });
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      response.status(409).json({ success: false, message: 'An access group with this name already exists.', errors: [] });
      return;
    }
    reportError(response, error);
  }
}

export async function patchGroup(request: Request, response: Response): Promise<void> {
  const id = Number(request.params.id);
  const input = accessGroupSchema.safeParse(request.body);
  if (!Number.isSafeInteger(id) || id < 1) return badRequest(response, 'Invalid access group ID');
  if (!input.success) return badRequest(response, 'Invalid access group', input.error.issues);
  try {
    const group = await updateAccessGroup({ id, ...input.data, actorId: request.authenticatedUser!.id });
    response.json({ success: true, message: 'Access group updated', data: group });
  } catch (error) {
    reportError(response, error);
  }
}

export async function groupPermissions(request: Request, response: Response): Promise<void> {
  const groupId = Number(request.params.id);
  if (!Number.isSafeInteger(groupId) || groupId < 1) return badRequest(response, 'Invalid access group ID');
  try {
    response.json({ success: true, message: 'Access group permissions retrieved', data: await getAccessGroupPagePermissions(groupId) });
  } catch (error) {
    reportError(response, error);
  }
}

export async function updateGroupPermissions(request: Request, response: Response): Promise<void> {
  const groupId = Number(request.params.id);
  if (!Number.isSafeInteger(groupId) || groupId < 1) return badRequest(response, 'Invalid access group ID');
  const input = permissionsSchema.safeParse(request.body);
  if (!input.success) return badRequest(response, 'Invalid access group permissions', input.error.issues);
  try {
    await replaceAccessGroupPagePermissions(groupId, input.data, request.authenticatedUser!.id);
    response.json({
      success: true,
      message: 'Access group permissions saved',
      data: await getAccessGroupPagePermissions(groupId),
    });
  } catch (error) {
    reportError(response, error);
  }
}

export async function myPermissions(request: Request, response: Response): Promise<void> {
  response.json({
    success: true,
    message: 'Current user group permissions retrieved',
    data: await getUserGroupPagePermissions(request.authenticatedUser!.id),
  });
}

export async function users(request: Request, response: Response): Promise<void> {
  const input = listUsersSchema.safeParse(request.query);
  if (!input.success) return badRequest(response, 'Invalid user filters', input.error.issues);
  response.json({ success: true, message: 'Staff accounts retrieved', data: await listAccessUsers(input.data) });
}

export async function createUser(request: Request, response: Response): Promise<void> {
  const input = createUserSchema.safeParse(request.body);
  if (!input.success) return badRequest(response, 'Invalid staff account', input.error.issues);
  try {
    const user = await createAccessUser({
      ...input.data,
      actorId: request.authenticatedUser!.id,
      actorRole: request.authenticatedRole!.name,
    });
    response.status(201).json({ success: true, message: 'Staff account created', data: user });
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      response.status(409).json({ success: false, message: 'An account with this email already exists.', errors: [] });
      return;
    }
    reportError(response, error);
  }
}

export async function updateUserGroups(request: Request, response: Response): Promise<void> {
  const id = Number(request.params.id);
  const input = userGroupsSchema.safeParse(request.body);
  if (!Number.isSafeInteger(id) || id < 1) return badRequest(response, 'Invalid user ID');
  if (!input.success) return badRequest(response, 'Invalid user groups', input.error.issues);
  try {
    const groupIds = await setAccessUserGroups(id, input.data.groupIds, request.authenticatedUser!.id);
    response.json({ success: true, message: 'User access groups updated', data: { groupIds } });
  } catch (error) {
    reportError(response, error);
  }
}

export async function updateUserStatus(request: Request, response: Response): Promise<void> {
  const id = Number(request.params.id);
  const input = z.object({ active: z.boolean() }).safeParse(request.body);
  if (!Number.isSafeInteger(id) || id < 1) return badRequest(response, 'Invalid user ID');
  if (!input.success) return badRequest(response, 'Invalid account status', input.error.issues);
  try {
    await setAccessUserActive(id, input.data.active, request.authenticatedUser!.id);
    response.json({ success: true, message: input.data.active ? 'Staff account activated' : 'Staff account suspended', data: null });
  } catch (error) {
    reportError(response, error);
  }
}

export async function resetUserPassword(request: Request, response: Response): Promise<void> {
  const id = Number(request.params.id);
  const input = z.object({ password: z.string().min(1).max(128) }).safeParse(request.body);
  if (!Number.isSafeInteger(id) || id < 1) return badRequest(response, 'Invalid user ID');
  if (!input.success) return badRequest(response, 'Invalid password reset', input.error.issues);
  try {
    await resetAccessUserPassword(id, input.data.password, request.authenticatedUser!.id);
    response.json({ success: true, message: 'Staff password reset; active sessions were revoked', data: null });
  } catch (error) {
    reportError(response, error);
  }
}

export async function rolePermissions(request: Request, response: Response): Promise<void> {
  const role = request.params.role;
  if (typeof role !== 'string') return badRequest(response, 'Invalid role');
  response.json({
    success: true,
    message: 'Role page permissions retrieved',
    data: await getRolePagePermissions(role),
  });
}

export async function updateRolePermissions(request: Request, response: Response): Promise<void> {
  const role = request.params.role;
  if (typeof role !== 'string') return badRequest(response, 'Invalid role');
  const input = permissionsSchema.safeParse(request.body);
  if (!input.success) return badRequest(response, 'Invalid role permissions', input.error.issues);
  if (Object.values(input.data).some((entry) => Object.keys(entry).some((action) => !PAGE_PERMISSION_ACTIONS.includes(action as typeof PAGE_PERMISSION_ACTIONS[number])))) {
    return badRequest(response, 'Unknown permission action');
  }
  try {
    await replaceRolePagePermissions(role, input.data, request.authenticatedUser!.id);
    response.json({ success: true, message: 'Role permissions saved', data: await getRolePagePermissions(role) });
  } catch (error) {
    reportError(response, error);
  }
}

export async function auditLog(request: Request, response: Response): Promise<void> {
  const input = auditQuerySchema.safeParse(request.query);
  if (!input.success) return badRequest(response, 'Invalid audit-log filters', input.error.issues);
  response.json({ success: true, message: 'Access audit log retrieved', data: await listAccessAuditEvents(input.data) });
}
