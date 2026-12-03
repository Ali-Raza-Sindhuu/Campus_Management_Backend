import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ZodError } from 'zod';
import { HrError } from '../../../../services/hr/hrErrors.js';

/** HTTP helpers for the HR module: same envelope as the rest of the API ({ success, message, data, errors }). */
export const idSchema = z.coerce.number().int().positive();
export const dateOnly = z.string().date();
export const nullableDate = dateOnly.nullable().optional();
export const nullableUint = (max = 1_000_000) => z.coerce.number().int().min(0).max(max).nullable().optional();
export const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
export const paramId = (request: Request, key = 'id'): number => { const parsed = idSchema.safeParse(request.params[key]); if (!parsed.success) throw new HrError(`Invalid ${key}`, 400); return parsed.data; };
export const optionalQueryId = (value: unknown): number | undefined => { const parsed = idSchema.safeParse(value); return parsed.success ? parsed.data : undefined; };
export const optionalQueryString = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
export const optionalQueryDate = (value: unknown): string | undefined => { const parsed = dateOnly.safeParse(value); return parsed.success ? parsed.data : undefined; };
export const queryBool = (value: unknown): boolean => value === 'true' || value === '1' || value === true;

export const ok = (response: Response, message: string, data: unknown, extra: Record<string, unknown> = {}, status = 200): void => { response.status(status).json({ success: true, message, data, ...extra }); };
export const created = (response: Response, message: string, data: unknown, extra: Record<string, unknown> = {}): void => ok(response, message, data, extra, 201);

export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new HrError('Invalid request', 400, result.error.issues);
  return result.data;
}
export function parseQuery<T extends z.ZodTypeAny>(schema: T, query: unknown): z.infer<T> {
  const result = schema.safeParse(query ?? {});
  if (!result.success) throw new HrError('Invalid query', 400, result.error.issues);
  return result.data;
}

export interface Page { limit: number; offset: number }
export function pageParams(query: Record<string, unknown>, defaultLimit = 25, maxLimit = 200): Page {
  const limit = Math.min(Math.max(Number.parseInt(String(query.limit ?? defaultLimit), 10) || defaultLimit, 1), maxLimit);
  const offset = Math.max(Number.parseInt(String(query.offset ?? 0), 10) || 0, 0); return { limit, offset };
}
export const paged = (response: Response, message: string, rows: unknown[], total: number, page: Page): void => ok(response, message, rows, { meta: { total, limit: page.limit, offset: page.offset } });

/** Router-level error handler: business errors and validation errors become envelopes; everything else goes to the global handler. */
export function hrErrorHandler(error: unknown, _request: Request, response: Response, next: NextFunction): void {
  if (error instanceof HrError) { response.status(error.status).json({ success: false, message: error.message, errors: error.errors, ...(error.code ? { code: error.code } : {}) }); return; }
  if (error instanceof ZodError) { response.status(400).json({ success: false, message: 'Invalid request', errors: error.issues }); return; }
  next(error);
}
