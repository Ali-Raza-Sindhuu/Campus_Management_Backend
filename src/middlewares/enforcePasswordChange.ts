import type { NextFunction, Request, Response } from 'express';

/** Restricts first-login sessions to profile, password-change, and logout routes. */
export function enforcePasswordChange(request: Request, response: Response, next: NextFunction): void {
  const user = request.authenticatedUser as (typeof request.authenticatedUser & { mustChangePassword?: boolean }) | undefined;
  if (!user?.mustChangePassword) { next(); return; }
  const allowed = [
    '/staff/change-password', '/staff/me', '/staff/logout',
    '/staff/auth/change-password', '/staff/auth/me', '/staff/auth/logout',
    '/teacher/me/change-password', '/teacher/me', '/teacher/logout',
  ];
  if (allowed.some((path) => request.path.endsWith(path))) { next(); return; }
  response.status(403).json({ success: false, message: 'You must change your password before proceeding', errors: [], code: 'PASSWORD_CHANGE_REQUIRED' });
}
