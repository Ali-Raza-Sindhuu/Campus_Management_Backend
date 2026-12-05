import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../../../config/env.js';
import { authSessionCookieOptions } from '../../../../lib/authSessionCookieOptions.js';
import { isValidPassword } from '../../../../lib/passwordPolicy.js';
import { requireApplicantAuth } from '../../../../middlewares/auth.js';
import {
  ApplicantAuthError,
  applicantAuthProfile,
  authenticateApplicant,
  changeApplicantPassword,
  createApplicantSession,
  refreshApplicantSession,
  registerApplicant,
  removeApplicantSession,
  requestApplicantDeletion,
  requestApplicantOtp,
  resetApplicantPassword,
  updateApplicantProfile,
  verifyApplicantOtp,
} from '../services/applicantAuthService.js';

const router = Router();
const cookieOptions = authSessionCookieOptions(config.nodeEnv === 'production');
const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.', errors: [] },
});
const registerSchema = z.object({
  email: z.string().trim().email().max(190),
  phone: z.string().trim().min(5).max(30),
  password: z.string().min(1).max(128),
  consent: z.literal(true),
  name: z.string().trim().min(2).max(150).optional(),
  nationalIdNumber: z.string().trim().min(5).max(30).optional(),
}).strict();
const emailSchema = z.string().trim().email().max(190);
const otpSchema = z.object({
  email: emailSchema,
  channel: z.enum(['EMAIL', 'PHONE']),
  purpose: z.literal('VERIFY'),
  code: z.string().regex(/^\d{6}$/),
}).strict();
const passwordSchema = z.string().min(1).max(128).refine(isValidPassword, 'Password does not meet the password policy.');
const profileSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  phone: z.string().trim().min(5).max(30).optional(),
  nationalIdNumber: z.string().trim().min(5).max(30).optional(),
  dateOfBirth: z.string().date().nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  nationality: z.string().trim().max(80).nullable().optional(),
  address: z.string().trim().max(5000).nullable().optional(),
  guardianName: z.string().trim().max(150).nullable().optional(),
  guardianPhone: z.string().trim().max(30).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required.');

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof ApplicantAuthError) {
    response.status(error.status).json({ success: false, code: error.status === 429 ? 'RATE_LIMITED' : 'APPLICANT_AUTH_ERROR', message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(422).json({
      success: false,
      code: 'VALIDATION_FAILED',
      message: 'Invalid request.',
      errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
    return;
  }
  if (error && typeof error === 'object' && 'name' in error && error.name === 'SequelizeUniqueConstraintError') {
    response.status(409).json({ success: false, code: 'ACCOUNT_CONFLICT', message: 'An account with those details cannot be created.', errors: [] });
    return;
  }
  next(error);
}

function applicantId(request: Request): number | null {
  return request.admissionAccount?.id ?? null;
}

function issueApplicantCookie(response: Response, token: string): void {
  response.cookie('applicant_session', token, cookieOptions);
}

router.post('/applicant/register', authRateLimit, async (request, response, next) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    const result = await registerApplicant(parsed.data);
    response.status(202).json({
      success: true,
      message: 'If the details can be registered, verification instructions have been queued.',
      data: { verificationRequired: result.verificationRequired },
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'SequelizeUniqueConstraintError') {
      response.status(202).json({
        success: true,
        message: 'If the details can be registered, verification instructions have been queued.',
        data: { verificationRequired: true },
      });
      return;
    }
    sendError(response, next, error);
  }
});

router.post('/applicant/otp/verify', authRateLimit, async (request, response, next) => {
  const parsed = otpSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    const verified = await verifyApplicantOtp(parsed.data);
    if (!verified) {
      response.status(422).json({ success: false, code: 'OTP_INVALID', message: 'The verification code is invalid or expired.', errors: [] });
      return;
    }
    response.json({ success: true, message: 'Verification completed.', data: { channel: parsed.data.channel, purpose: parsed.data.purpose } });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/otp/resend', authRateLimit, async (request, response, next) => {
  const parsed = z.object({
    email: emailSchema,
    channel: z.enum(['EMAIL', 'PHONE']),
    purpose: z.enum(['VERIFY', 'RESET_PASSWORD']).default('VERIFY'),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    await requestApplicantOtp(parsed.data.email, parsed.data.channel, parsed.data.purpose);
    response.status(202).json({ success: true, message: 'If the account can receive a code, verification instructions have been queued.', data: null });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/login', authRateLimit, async (request, response, next) => {
  const parsed = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    const account = await authenticateApplicant(parsed.data.email, parsed.data.password);
    if (!account) {
      response.status(401).json({ success: false, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password, or account verification is incomplete.', errors: [] });
      return;
    }
    issueApplicantCookie(response, await createApplicantSession(account.id));
    response.json({ success: true, message: 'Applicant login successful.', data: { account: { id: account.id, name: account.name, email: account.email } } });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/refresh', authRateLimit, async (request, response) => {
  const refreshed = await refreshApplicantSession(request.cookies?.applicant_session);
  if (!refreshed) {
    response.clearCookie('applicant_session');
    response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.', errors: [] });
    return;
  }
  issueApplicantCookie(response, refreshed.token);
  response.json({ success: true, message: 'Session refreshed.', data: null });
});

router.post('/applicant/logout', authRateLimit, async (request, response) => {
  await removeApplicantSession(request.cookies?.applicant_session);
  response.clearCookie('applicant_session');
  response.json({ success: true, message: 'Logged out.', data: null });
});

router.post('/applicant/forgot-password', authRateLimit, async (request, response, next) => {
  const parsed = z.object({ email: emailSchema }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    await requestApplicantOtp(parsed.data.email, 'EMAIL', 'RESET_PASSWORD');
    response.status(202).json({ success: true, message: 'If an account exists, password reset instructions have been queued.', data: null });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/reset-password', authRateLimit, async (request, response, next) => {
  const parsed = z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/), newPassword: passwordSchema }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try {
    const reset = await resetApplicantPassword(parsed.data.email, parsed.data.code, parsed.data.newPassword);
    if (!reset) {
      response.status(422).json({ success: false, code: 'OTP_INVALID', message: 'The verification code is invalid or expired.', errors: [] });
      return;
    }
    response.json({ success: true, message: 'Password reset. Sign in with the new password.', data: null });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/change-password', authRateLimit, requireApplicantAuth, async (request, response, next) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  const id = applicantId(request);
  if (id == null) { response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.', errors: [] }); return; }
  try {
    const token = await changeApplicantPassword(id, parsed.data.currentPassword, parsed.data.newPassword);
    issueApplicantCookie(response, token);
    response.json({ success: true, message: 'Password changed; other sessions were revoked.', data: null });
  } catch (error) { sendError(response, next, error); }
});

router.get('/applicant/profile', requireApplicantAuth, async (request, response, next) => {
  const id = applicantId(request);
  if (id == null) { response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.', errors: [] }); return; }
  try { response.json({ success: true, message: 'Applicant profile retrieved.', data: await applicantAuthProfile(id) }); }
  catch (error) { sendError(response, next, error); }
});

router.patch('/applicant/profile', requireApplicantAuth, async (request, response, next) => {
  const parsed = profileSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  const id = applicantId(request);
  if (id == null) { response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.', errors: [] }); return; }
  try {
    const result = await updateApplicantProfile(id, parsed.data);
    response.json({ success: true, message: 'Applicant profile updated.', data: { ...result.profile, phoneVerificationRequired: result.phoneVerificationRequired } });
  } catch (error) { sendError(response, next, error); }
});

router.post('/applicant/delete-account-request', requireApplicantAuth, async (request, response, next) => {
  const id = applicantId(request);
  if (id == null) { response.status(401).json({ success: false, code: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.', errors: [] }); return; }
  try {
    await requestApplicantDeletion(id);
    response.status(202).json({ success: true, message: 'Account deletion request submitted.', data: null });
  } catch (error) { sendError(response, next, error); }
});

export default router;
