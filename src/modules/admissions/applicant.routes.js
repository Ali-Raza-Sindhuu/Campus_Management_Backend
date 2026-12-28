import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/env.js';
import { AppError } from '../../shared/errors/AppError.js';
import { memoryUpload, sendPrivateFile } from '../../shared/files/storage.js';
import { created, handle, ok } from '../../shared/http/response.js';
import { auditContext, cookieOptions, loginLimiter } from '../identity/index.js';
import * as portal from './applicant.service.js';
import { applicationBody, complaint } from './schemas.js';

/** `/api/v1/applicant/*` — docs/03 §5.4, rules docs/13 §7.0 AD16–AD20. */
export const applicantRouter = Router();
const COOKIE = config.session.applicantCookieName;

export async function signIn(accountId, request, response) {
  response.cookie(COOKIE, await portal.openSession(accountId, auditContext(request)), cookieOptions());
}

const session = ({ allowPasswordChange = false } = {}) => async (request, _response, next) => {
  try {
    request.applicant = await portal.resolve(request.cookies?.[COOKIE]);
    if (request.applicant.mustChangePassword && !allowPasswordChange) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Please change your password to continue.');
    next();
  } catch (error) { next(error); }
};
const publicId = z.string().regex(/^[0-9A-Z]{26}$/, 'Unknown application');
const id = z.coerce.number().int().positive();
const text = (min, max, message) => z.string().trim().min(min, message).max(max);

applicantRouter.post('/auth/login', loginLimiter, handle(async (request, response) => {
  const token = await portal.login(z.object({ email: z.string().trim().min(3, 'Enter your email').max(190), password: z.string().min(1, 'Enter your password').max(200) }).parse(request.body), auditContext(request));
  response.cookie(COOKIE, token, cookieOptions());
  ok(response, portal.me(await portal.resolve(token)), 'Signed in');
}));
applicantRouter.post('/auth/logout', session({ allowPasswordChange: true }), handle(async (request, response) => {
  await portal.logout(request.applicant, auditContext(request));
  response.clearCookie(COOKIE, cookieOptions());
  ok(response, null, 'Signed out');
}));
/** A visitor without a session gets `null`: the public form asks this to know whether somebody is signed in. */
applicantRouter.get('/me', handle(async (request, response) => {
  const applicant = await portal.resolve(request.cookies?.[COOKIE]).catch((error) => { if (error.status === 401) return null; throw error; });
  ok(response, applicant && portal.me(applicant));
}));
applicantRouter.post('/auth/change-password', session({ allowPasswordChange: true }), handle(async (request, response) => {
  await portal.changePassword(request.applicant, z.object({ currentPassword: z.string().min(1, 'Enter your current password').max(200), newPassword: z.string().min(1, 'Enter a new password').max(200) }).parse(request.body), auditContext(request));
  ok(response, { ...portal.me(request.applicant), mustChangePassword: false }, 'Password changed');
}));

applicantRouter.use(session());
/** `work(applicant, request, context)` answers with the fresh record. */
const route = (method, path, work, message) => applicantRouter[method](path, handle(async (request, response) => ok(response, await work(request.applicant, request, auditContext(request)), message)));
const app = (request) => publicId.parse(request.params.id);

route('patch', '/profile', (applicant, request, context) => portal.updateProfile(applicant, z.object({ phone: text(10, 40, 'Enter a full phone number') }).parse(request.body), context), 'Mobile number saved');
route('get', '/dashboard', (applicant) => portal.dashboard(applicant));
applicantRouter.post('/applications', handle(async (request, response) => created(response, await portal.submit(request.applicant, applicationBody.parse(request.body), auditContext(request)), 'Your application has been submitted.')));
route('get', '/applications/:id', (applicant, request) => portal.getApplication(applicant, app(request)));
const correction = applicationBody.pick({ guardian: true, qualifications: true, isInternational: true }).extend({ personal: applicationBody.shape.personal.omit({ cnic: true, email: true }) });
route('put', '/applications/:id', (applicant, request, context) => portal.correct(applicant, app(request), correction.parse(request.body), context), 'Details saved');
route('post', '/applications/:id/resubmit', (applicant, request, context) => portal.resubmit(applicant, app(request), z.object({ note: z.string().trim().max(500).optional() }).parse(request.body ?? {}), context), 'Sent back to the admissions office');
route('post', '/applications/:id/withdraw', (applicant, request, context) => portal.withdraw(applicant, app(request), z.object({ reason: text(5, 500, 'Write the reason') }).parse(request.body), context), 'Application withdrawn');
route('post', '/applications/:id/complaints', (applicant, request, context) => portal.complain(applicant, app(request), z.object(complaint).parse(request.body), context), 'Your complaint has been sent.');
applicantRouter.post('/applications/:id/documents/:docId', memoryUpload.single('file'), handle(async (request, response) => ok(response, await portal.uploadDocument(request.applicant, app(request), id.parse(request.params.docId), request.file, auditContext(request)), 'Document uploaded')));
applicantRouter.get('/applications/:id/documents/:docId/file', handle(async (request, response) => sendPrivateFile(response, await portal.documentFile(request.applicant, app(request), id.parse(request.params.docId)))));
for (const action of ['accept', 'decline']) route('post', `/offers/:id/${action}`, (applicant, request, context) => portal.answerOffer(applicant, app(request), action, z.object({ reason: z.string().trim().max(500).optional() }).parse(request.body ?? {}), context), action === 'accept' ? 'Offer accepted' : 'Offer declined');
route('get', '/vouchers/:voucherNo', (applicant, request) => portal.voucher(applicant, z.string().trim().min(6).max(40).parse(request.params.voucherNo)));
