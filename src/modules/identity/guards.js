import { config } from '../../config/env.js';
import { AppError } from '../../shared/errors/AppError.js';
import { loadAccess, resolveSession } from './auth.service.js';

/** docs/03 §6.3 middleware chain: requireSession → requirePortal → requirePermission → validate → controller. */
export function requireSession({ allowPasswordChange = false } = {}) {
  return async (request, _response, next) => {
    try {
      request.auth = await resolveSession(request.cookies?.[config.session.cookieName]);
      if (request.auth.user.mustChangePassword && !allowPasswordChange) {
        throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Please change your password to continue.');
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const requirePortal = (portal) => (request, _response, next) => {
  next(request.auth?.portal === portal ? undefined : new AppError(403, 'PORTAL_NOT_ALLOWED', 'Your account does not have access to this portal.'));
};

/** Loads the user's permissions once per request; Super Admin passes every check (still audited). */
export async function accessOf(request) {
  request.access ??= await loadAccess(request.auth.userId);
  return request.access;
}

/** Holds the permission for the whole university. */
export const can = (access, code) => access.isSuperAdmin || access.permissions.includes(code);
/** Holds the permission for the whole university or for some departments. */
export const canSomewhere = (access, code) => can(access, code) || Boolean(access.scopes[code]);

/**
 * One permission code, or a list of which any one is enough. RS4: a scoped role passes only where the route says `{ scoped: true }`,
 * and that route must then use `request.scope` (scope.js) in its query.
 */
export const requirePermission = (code, { scoped = false } = {}) => async (request, _response, next) => {
  try {
    const codes = [code].flat();
    const access = await accessOf(request);
    request.scope = null;
    if (codes.some((item) => can(access, item))) return next();
    const departments = scoped ? codes.flatMap((item) => access.scopes[item] ?? []) : [];
    if (!departments.length) return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.'));
    request.scope = [...new Set(departments)];
    return next();
  } catch (error) {
    return next(error);
  }
};
