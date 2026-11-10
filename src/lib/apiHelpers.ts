import type { Request, Response } from 'express';
import { z } from 'zod';

/** Small helpers shared by the academic-structure controllers (same response envelope as the rest of the API). */
export const idSchema = z.coerce.number().int().positive();
export const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
export const paramId = (request: Request, key = 'id'): number | undefined => { const parsed = idSchema.safeParse(request.params[key]); return parsed.success ? parsed.data : undefined; };
export const fail = (response: Response, message: string, errors: unknown = [], status = 400): void => { response.status(status).json({ success: false, message, errors }); };
export const notFound = (response: Response, message: string): void => fail(response, message, [], 404);
export const conflict = (response: Response, message: string): void => fail(response, message, [], 409);
export const ok = (response: Response, message: string, data: unknown, extra: Record<string, unknown> = {}, status = 200): void => { response.status(status).json({ success: true, message, data, ...extra }); };
export const optionalQueryId = (value: unknown): number | undefined => { const parsed = idSchema.safeParse(value); return parsed.success ? parsed.data : undefined; };
export const optionalQueryString = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
export const dateOnly = z.string().date();
export const nullableUint = (max = 100000) => z.coerce.number().int().min(0).max(max).nullable().optional();

/** Keeps only the keys a strict zod object knows, so a stored row can be merged with a patch and re-validated. */
export function pickKnown(schema: z.ZodObject<z.ZodRawShape>, source: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(schema.shape).filter((key) => key in source).map((key) => [key, source[key]]));
}
