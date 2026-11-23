import type { NextFunction, Request, Response } from 'express';
import { getPermissionsForRole, roleHasPermission } from '../services/hr/permissionService.js';
import { resolveScope } from '../services/hr/scope.js';
import type { HrScope } from '../services/hr/scope.js';

declare module 'express-serve-static-core' {
  interface Request {
    hrScope?: HrScope;
    hrActorId?: number;
  }
}

async function attachScope(request: Request): Promise<void> {
  if (!request.hrScope && request.authenticatedUser && request.authenticatedRole) {
    request.hrScope = await resolveScope(request.hrActorId ?? request.authenticatedUser.id, request.authenticatedRole.name);
  }
}

export function requirePermission(code: string) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const role = request.authenticatedRole;
    if (!role) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
    const permissions = await getPermissionsForRole(role.name);
    if (!roleHasPermission(permissions, code)) { response.status(403).json({ success: false, message: 'Insufficient permissions', errors: [], code: 'FORBIDDEN' }); return; }
    await attachScope(request);
    next();
  };
}

export function requireAnyPermission(...codes: string[]) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const role = request.authenticatedRole;
    if (!role) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
    const permissions = await getPermissionsForRole(role.name);
    const allowed = codes.some((code) => roleHasPermission(permissions, code));
    if (!allowed) { response.status(403).json({ success: false, message: 'Insufficient permissions', errors: [], code: 'FORBIDDEN' }); return; }
    await attachScope(request);
    next();
  };
}
