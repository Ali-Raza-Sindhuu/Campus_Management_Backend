import rateLimit from 'express-rate-limit';

const limitHandler = (_request, response) => {
  response.status(429).json({ success: false, code: 'RATE_LIMITED', message: 'Too many requests. Please try again shortly.', errors: [] });
};

/** For public form submissions (contact, inquiry, career applications). */
export const publicFormLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, handler: limitHandler });

/** For public read endpoints. */
export const publicReadLimiter = rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false, handler: limitHandler });

/** Spam trap: forms include an invisible "website" field. Bots fill it; we pretend success and store nothing. */
export function honeypot(request, response, next) {
  if (typeof request.body?.website === 'string' && request.body.website.length > 0) {
    response.status(201).json({ success: true, message: 'Thank you.', data: null });
    return;
  }
  next();
}
