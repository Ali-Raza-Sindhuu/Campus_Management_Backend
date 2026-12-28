import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import * as auth from './auth.service.js';
import { AppError } from '../../shared/errors/AppError.js';
import { accessOf, requirePermission as needs, requireSession } from './guards.js';
import * as access from './access.service.js';
import * as security from './security.service.js';
import * as twoStep from './twoStep.service.js';

export { bootstrapIdentity } from './bootstrap.js';
export { assertInScope, covers, inScope, recordInScope } from './scope.js';
export { accessOf, can, canSomewhere, requirePermission, requirePortal, requireSession } from './guards.js';
export { audit } from './auth.service.js';

/** Audit context of a request (IP, user agent, request id) for `audit({ context })`. */
export const auditContext = (request) => ({ ip: request.ip, userAgent: request.get('user-agent') ?? null, requestId: request.id });

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (_request, response) => response.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Please wait a few minutes.', errors: [] }),
});

const context = (request) => ({ ip: request.ip, userAgent: request.get('user-agent') ?? null, requestId: request.id });

export const cookieOptions = (maxAgeMs) => ({
  httpOnly: true, sameSite: 'lax', secure: config.session.secureCookie, path: '/', ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your username or email').max(190),
  password: z.string().min(1, 'Enter your password').max(200),
  portal: z.enum(['admin', 'teacher', 'student']),
  remember: z.boolean().optional(),
  code: z.string().trim().max(20).optional(),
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

/* Two-step sign-in of the own account — docs/13 §14.0, SE10–SE12. The sign-in limiter also stops guessing here. */
const secret = z.string().min(1, 'Enter your password').max(200);
const code = z.string().trim().min(6, 'Write the 6 digits').max(20).transform((value) => value.replace(/\s/g, ''));
authRouter.get('/two-step', requireSession(), handle(async (request, response) => ok(response, await twoStep.twoStepState(request.auth.userId))));
authRouter.post('/two-step/start', loginLimiter, requireSession(), handle(async (request, response) => ok(response, await twoStep.startTwoStep(request.auth, secret.parse(request.body?.password)))));
authRouter.post('/two-step/confirm', loginLimiter, requireSession(), handle(async (request, response) => {
  const result = await twoStep.confirmTwoStep(request.auth, code.parse(request.body?.code));
  await auth.audit({ userId: request.auth.userId, action: 'two_step_on', entityType: 'user', entityId: request.auth.userId, context: context(request) });
  ok(response, result, 'Two-step sign-in is on');
}));
authRouter.post('/two-step/codes', loginLimiter, requireSession(), handle(async (request, response) => {
  const result = await twoStep.renewCodes(request.auth, secret.parse(request.body?.password));
  await auth.audit({ userId: request.auth.userId, action: 'two_step_codes', entityType: 'user', entityId: request.auth.userId, context: context(request) });
  ok(response, result, 'New spare codes');
}));
authRouter.post('/two-step/stop', loginLimiter, requireSession(), handle(async (request, response) => {
  await twoStep.stopTwoStep(request.auth, z.object({ password: secret, code }).parse(request.body));
  await auth.audit({ userId: request.auth.userId, action: 'two_step_off', entityType: 'user', entityId: request.auth.userId, context: context(request) });
  ok(response, null, 'Two-step sign-in is off');
}));

/* ---------- Security center (A-960) — `/api/v1/admin/security/*`, docs/03 §7 ---------- */

const idParam = (request) => {
  const id = Number(request.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError(422, 'VALIDATION_FAILED', 'Invalid id.');
  return id;
};

/** Who is acting, with the access they hold (rules SE2, SE3). */
const actorOf = async (request) => ({ userId: request.auth.userId, sessionId: request.auth.sessionId, access: await accessOf(request) });

export const securityRouter = Router();
securityRouter.get('/security/overview', needs('access.audit-logs.view'), handle(async (_request, response) => {
  ok(response, await security.getSecurityOverview());
}));
securityRouter.delete('/security/sessions/:id', needs('access.sessions.delete'), handle(async (request, response) => {
  await access.endSession(idParam(request), await actorOf(request), context(request));
  ok(response, null, 'Session ended');
}));
securityRouter.post('/security/users/:id/unlock', needs('access.users.manage'), handle(async (request, response) => {
  await access.assertMayManage(await actorOf(request), idParam(request));
  await security.unlockAccount(idParam(request), request.auth, context(request));
  ok(response, null, 'Account unlocked');
}));

/* ---------- Users, roles, sessions and audit log (A-961 … A-965) — `/api/v1/admin/access/*`, docs/13 §14.0 ---------- */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date');
const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(5).max(100).default(20) };
const search = optional(z.string().trim().max(100));
const usersQuery = z.object({ ...paging, q: search, kind: optional(z.enum(['staff', 'faculty', 'employees', 'students', 'unlinked'])), state: optional(z.enum(['active', 'disabled', 'locked', 'never', 'temporary'])), roleId: optional(z.coerce.number().int().positive()), sort: optional(z.string().regex(/^-?(name|username|lastLogin|created)$/)) });
const person = { fullName: z.string().trim().min(3, 'Enter the full name').max(150), email: z.string().trim().email('Enter a valid email').max(190), phone: optional(z.string().trim().max(40)) };
const roleRows = z.array(z.object({ roleId: z.number().int().positive(), scopeId: optional(z.number().int().positive()), validFrom: optional(day), validTo: optional(day) })).max(10);
const newUser = z.object({ ...person, username: z.string().trim().regex(/^[A-Za-z0-9._-]{3,60}$/, 'Use 3–60 letters, digits, dots, dashes or underscores'), roles: roleRows.default([]) });
const editUser = z.object({ ...person, version: z.number().int() });
const statusInput = z.object({ status: z.enum(['active', 'disabled']), reason: optional(z.string().trim().max(300)) });
const roleInput = z.object({ name: z.string().trim().min(3, 'Enter a name').max(120), description: optional(z.string().trim().max(400)), permissions: z.array(z.string().max(120)).max(1000) });
const roleUpdate = roleInput.extend({ status: z.enum(['active', 'disabled']), version: z.number().int() });
const auditQuery = z.object({ ...paging, q: search, actorId: optional(z.coerce.number().int().positive()), action: optional(z.string().max(40)), entityType: optional(z.string().max(60)), entityId: optional(z.string().max(60)), from: optional(day), to: optional(day) });
/** `handle` with the parsed id and the actor already resolved. */
const act = (work, message) => handle(async (request, response) => ok(response, await work({ id: request.params.id ? idParam(request) : null, body: request.body, actor: await actorOf(request), context: context(request) }), message));

securityRouter.get('/access/users', needs('access.users.view'), handle(async (request, response) => { const query = usersQuery.parse(request.query); paginated(response, await access.listUsers(query), query); }));
securityRouter.get('/access/users/counts', needs('access.users.view'), handle(async (_request, response) => ok(response, await access.userCounts())));
securityRouter.get('/access/users/:id', needs('access.users.view'), handle(async (request, response) => ok(response, await access.userDetail(idParam(request)))));
securityRouter.post('/access/users', needs('access.users.create'), handle(async (request, response) => created(response, await access.createUser(newUser.parse(request.body), await actorOf(request), context(request)), 'Account created')));
securityRouter.put('/access/users/:id', needs('access.users.update'), act(({ id, body, actor, context: at }) => access.updateUser(id, editUser.parse(body), actor, at), 'Account saved'));
securityRouter.put('/access/users/:id/roles', needs('access.users.manage'), act(({ id, body, actor, context: at }) => access.setUserRoles(id, roleRows.parse(body.roles), actor, at), 'Roles saved'));
securityRouter.post('/access/users/:id/status', needs('access.users.manage'), act(({ id, body, actor, context: at }) => access.setUserStatus(id, statusInput.parse(body), actor, at), 'Account updated'));
securityRouter.post('/access/users/:id/reset-password', needs('access.users.manage'), act(({ id, actor, context: at }) => access.resetPassword(id, actor, at), 'Password reset'));
securityRouter.post('/access/users/:id/two-step-off', needs('access.users.manage'), act(({ id, actor, context: at }) => access.removeTwoStep(id, actor, at), 'Two-step sign-in is off'));
securityRouter.post('/access/users/:id/end-sessions', needs('access.sessions.delete'), act(({ id, actor, context: at }) => access.endUserSessions(id, actor, at), 'Sessions ended'));

securityRouter.get('/access/scopes', needs('access.users.view'), handle(async (_request, response) => ok(response, await access.listScopes())));
securityRouter.get('/access/roles', needs('access.roles.view'), handle(async (_request, response) => ok(response, await access.listRoles())));
securityRouter.get('/access/roles/:id', needs('access.roles.view'), handle(async (request, response) => ok(response, await access.roleDetail(idParam(request)))));
securityRouter.post('/access/roles', needs('access.roles.create'), handle(async (request, response) => created(response, await access.createRole(roleInput.parse(request.body), await actorOf(request), context(request)), 'Role created')));
securityRouter.put('/access/roles/:id', needs('access.roles.update'), act(({ id, body, actor, context: at }) => access.updateRole(id, roleUpdate.parse(body), actor, at), 'Role saved'));
securityRouter.delete('/access/roles/:id', needs('access.roles.delete'), act(async ({ id, actor, context: at }) => { await access.deleteRole(id, actor, at); return null; }, 'Role deleted'));
securityRouter.get('/access/permissions', needs('access.permissions.view'), handle(async (_request, response) => ok(response, await access.permissionCatalogue())));

securityRouter.get('/access/sessions', needs('access.sessions.view'), handle(async (request, response) => ok(response, await access.listSessions(z.object({ q: search, portal: optional(z.enum(['admin', 'teacher', 'student'])) }).parse(request.query), await actorOf(request)))));

securityRouter.get('/access/audit-log', needs('access.audit-logs.view'), handle(async (request, response) => { const query = auditQuery.parse(request.query); paginated(response, await access.listAudit(query), query); }));
securityRouter.get('/access/audit-log/filters', needs('access.audit-logs.view'), handle(async (_request, response) => ok(response, await access.auditFilters())));
securityRouter.get('/access/audit-log/export', needs('access.audit-logs.export'), handle(async (request, response) => {
  const csv = await access.exportAudit(auditQuery.parse(request.query), await actorOf(request), context(request));
  response.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="audit-log.csv"' }).send(`\ufeff${csv}`);
}));
securityRouter.get('/access/audit-log/:id', needs('access.audit-logs.view'), handle(async (request, response) => ok(response, await access.auditDetail(idParam(request)))));
