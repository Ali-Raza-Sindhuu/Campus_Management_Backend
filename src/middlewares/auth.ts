import type { NextFunction, Request, Response } from 'express';
import { getSessionUserId } from '../services/authService.js';
import { Role, User } from '../models/index.js';

declare module 'express-serve-static-core' {
  interface Request {
    authenticatedUser?: User;
    authenticatedRole?: Role;
  }
}

export async function requireAuth(request: Request, response: Response, next: NextFunction): Promise<void> {
  const userId = await getSessionUserId(request.cookies?.campus_session);
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const user = await User.findByPk(userId); const role = user ? await Role.findByPk(user.roleId) : null;
  if (!user || !role || !user.isActive) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  request.authenticatedUser = user; request.authenticatedRole = role; next();
}

export function requireRoles(...roles: string[]) { return (request: Request, response: Response, next: NextFunction): void => { if (!request.authenticatedRole || !roles.includes(request.authenticatedRole.name)) { response.status(403).json({ success: false, message: 'Insufficient permissions', errors: [] }); return; } next(); }; }
