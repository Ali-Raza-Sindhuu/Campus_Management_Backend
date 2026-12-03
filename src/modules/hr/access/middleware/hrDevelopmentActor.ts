import type { NextFunction, Request, Response } from 'express';

export function ensureHrDevelopmentActor(request: Request, response: Response, next: NextFunction): void {
  const user = request.authenticatedUser;
  const roleName = request.authenticatedRole?.name;
  if (!user || !roleName) {
    response.status(401).json({ success: false, message: 'Authentication required', errors: [] });
    return;
  }
  request.hrActorId = user.id;
  next();
}
