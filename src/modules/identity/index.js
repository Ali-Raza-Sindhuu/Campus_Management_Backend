import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { handle, ok } from '../../shared/http/response.js';
import * as auth from './auth.service.js';
import { AppError } from '../../shared/errors/AppError.js';
import { requirePermission as needs, requireSession } from './guards.js';
import * as security from './security.service.js';

export { bootstrapIdentity } from './bootstrap.js';
export { accessOf, can, requirePermission, requirePortal, requireSession } from './guards.js';
export { audit } from './auth.service.js';

/** Audit context of a request (IP, user agent, request id) for `audit({ context })`. */
export const auditContext = (request) => ({ ip: request.ip, userAgent: request.get('user-agent') ?? null, requestId: request.id });

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Please wait a few minutes.', errors: [] }),
});

const context = (request) => ({ ip: request.ip, userAgent: request.get('user-agent') ?? null, requestId: request.id });

const cookieOptions = (maxAgeMs) => ({
  httpOnly: true, sameSite: 'lax', secure: config.session.secureCookie, path: '/', ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your username or email').max(190),
  password: z.string().min(1, 'Enter your password').max(200),
  portal: z.enum(['admin', 'teacher', 'student']),
  remember: z.boolean().optional(),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(200),
  newPassword: z.string().min(1, 'Enter a new password').max(200),
});

/** `/api/v1/auth/*` — docs/03 §1. */
export const authRouter = Router();

authRouter.post('/login', loginLimiter, handle(async (request, response) => {
  const { token, remember } = await auth.login(loginSchema.parse(request.body), context(request));
  response.cookie(config.session.cookieName, token, cookieOptions(remember ? config.session.absoluteHours * 3600 * 1000 : undefined));
  const session = await auth.resolveSession(token);
  ok(response, await auth.me(session), 'Signed in');
}));

authRouter.post('/logout', requireSession({ allowPasswordChange: true }), handle(async (request, response) => {
  await auth.logout(request.auth, context(request));
  response.clearCookie(config.session.cookieName, cookieOptions());
  ok(response, null, 'Signed out');
}));

authRouter.get('/me', requireSession({ allowPasswordChange: true }), handle(async (request, response) => {
  ok(response, await auth.me(request.auth));
}));

authRouter.post('/change-password', requireSession({ allowPasswordChange: true }), handle(async (request, response) => {
  await auth.changePassword(request.auth, changePasswordSchema.parse(request.body), context(request));
  ok(response, await auth.me(await auth.resolveSession(request.cookies[config.session.cookieName])), 'Password changed');
}));

authRouter.get('/sessions', requireSession(), handle(async (request, response) => {
  ok(response, await auth.listSessions(request.auth));
}));

authRouter.delete('/sessions/:id', requireSession(), handle(async (request, response) => {
  await auth.revokeSession(request.auth, z.coerce.number().int().positive().parse(request.params.id), context(request));
  ok(response, null, 'Session signed out');
}));

/* ---------- Security center (A-960) — `/api/v1/admin/security/*`, docs/03 §7 ---------- */

const idParam = (request) => {
  const id = Number(request.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError(422, 'VALIDATION_FAILED', 'Invalid id.');
  return id;
};

export const securityRouter = Router();
securityRouter.get('/security/overview', needs('access.audit-logs.view'), handle(async (_request, response) => {
  ok(response, await security.getSecurityOverview());
}));
securityRouter.delete('/security/sessions/:id', needs('access.sessions.delete'), handle(async (request, response) => {
  await security.revokeSession(idParam(request), request.auth, context(request));
  ok(response, null, 'Session ended');
}));
securityRouter.post('/security/users/:id/unlock', needs('access.users.manage'), handle(async (request, response) => {
  await security.unlockAccount(idParam(request), request.auth, context(request));
  ok(response, null, 'Account unlocked');
}));
