import type { Request, Response } from 'express';
import { z } from 'zod';
import { fail, ok } from '../../../../lib/apiHelpers.js';
import {
  closeRegistrationWindow,
  createRegistrationWindow,
  deleteRegistrationWindow,
  getRegistrationWindow,
  listRegistrationWindows,
  openRegistrationWindow,
  resolveRegistrationWindowForStudent,
  underLoadedStudents,
  updateRegistrationWindow,
  windowInputSchema,
} from '../services/registrationWindowService.js';

const id = z.coerce.number().int().positive();
const actor = (request: Request): number | null => request.authenticatedUser?.id ?? null;

function handleError(response: Response, error: unknown): void {
  const issue = error as { status?: number; message?: string; issues?: unknown[] };
  const status = issue.status ?? 500;
  if (status === 422) return fail(response, issue.message ?? 'Invalid registration window', issue.issues ?? [], 422);
  if (status === 409) response.status(409).json({ success: false, message: issue.message ?? 'Registration window conflict', errors: issue.issues ?? [] });
  else if (status === 404) response.status(404).json({ success: false, message: issue.message ?? 'Registration window not found', errors: [] });
  else fail(response, issue.message ?? 'Registration window operation failed', issue.issues ?? [], status);
}

export async function listWindows(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    termId: id.optional(),
    programId: id.optional(),
    batchId: id.optional(),
    status: z.enum(['draft', 'scheduled', 'open', 'closed']).optional(),
    computedState: z.enum(['scheduled', 'open', 'closed']).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid registration-window filters', parsed.error.issues);
  try {
    const result = await listRegistrationWindows(parsed.data);
    ok(response, 'Registration windows retrieved', result.data, { meta: result.meta });
  } catch (error) {
    handleError(response, error);
  }
}

export async function getWindow(request: Request, response: Response): Promise<void> {
  const windowId = id.safeParse(request.params.id);
  if (!windowId.success) return fail(response, 'Invalid registration window id', [], 404);
  try {
    const row = await getRegistrationWindow(windowId.data);
    if (!row) return fail(response, 'Registration window not found', [], 404);
    ok(response, 'Registration window retrieved', row);
  } catch (error) {
    handleError(response, error);
  }
}

export async function createWindow(request: Request, response: Response): Promise<void> {
  const parsed = windowInputSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid registration window', parsed.error.issues, 422);
  try {
    ok(response, 'Registration window created', await createRegistrationWindow(parsed.data, actor(request)), {}, 201);
  } catch (error) {
    handleError(response, error);
  }
}

export async function updateWindow(request: Request, response: Response): Promise<void> {
  const windowId = id.safeParse(request.params.id);
  const parsed = windowInputSchema.partial().safeParse(request.body);
  if (!windowId.success || !parsed.success || !Object.keys(parsed.data).length) {
    return fail(response, 'Invalid registration window', parsed.success ? [] : parsed.error.issues, parsed.success ? 422 : 422);
  }
  try {
    ok(response, 'Registration window updated', await updateRegistrationWindow(windowId.data, parsed.data, actor(request)));
  } catch (error) {
    handleError(response, error);
  }
}

export async function openWindow(request: Request, response: Response): Promise<void> {
  const windowId = id.safeParse(request.params.id);
  if (!windowId.success) return fail(response, 'Invalid registration window id', [], 404);
  try {
    ok(response, 'Registration window opened', await openRegistrationWindow(windowId.data, actor(request)));
  } catch (error) {
    handleError(response, error);
  }
}

export async function closeWindow(request: Request, response: Response): Promise<void> {
  const windowId = id.safeParse(request.params.id);
  if (!windowId.success) return fail(response, 'Invalid registration window id', [], 404);
  try {
    ok(response, 'Registration window closed', await closeRegistrationWindow(windowId.data, actor(request)));
  } catch (error) {
    handleError(response, error);
  }
}

export async function deleteWindow(request: Request, response: Response): Promise<void> {
  const windowId = id.safeParse(request.params.id);
  if (!windowId.success) return fail(response, 'Invalid registration window id', [], 404);
  try {
    await deleteRegistrationWindow(windowId.data, actor(request));
    ok(response, 'Registration window deleted', null);
  } catch (error) {
    handleError(response, error);
  }
}

export async function activeWindowForStudent(request: Request, response: Response): Promise<void> {
  const studentId = id.safeParse(request.query.studentId);
  if (!studentId.success) return fail(response, 'studentId is required', [{ code: 'custom', path: ['studentId'], message: 'studentId must be a positive integer' }], 422);
  const termId = id.safeParse(request.query.termId);
  let resolvedTermId: number | null = termId.success ? termId.data : null;
  if (!resolvedTermId) {
    const { sequelize } = await import('../../../../db/connection.js');
    const { QueryTypes } = await import('sequelize');
    const rows = await sequelize.query<{ id: number }>('SELECT id FROM semesters WHERE is_current = 1 LIMIT 1', { type: QueryTypes.SELECT });
    resolvedTermId = rows[0]?.id ?? null;
  }
  if (!resolvedTermId) {
    ok(response, 'Active registration window retrieved', null);
    return;
  }
  ok(response, 'Active registration window retrieved', await resolveRegistrationWindowForStudent(studentId.data, resolvedTermId));
}

export async function underLoaded(request: Request, response: Response): Promise<void> {
  const termId = id.safeParse(request.query.termId);
  if (!termId.success) return fail(response, 'termId is required', [{ code: 'custom', path: ['termId'], message: 'termId must be a positive integer' }], 422);
  const batchId = request.query.batchId === undefined ? undefined : id.safeParse(request.query.batchId);
  if (batchId && !batchId.success) return fail(response, 'Invalid batchId', [{ code: 'custom', path: ['batchId'], message: 'batchId must be a positive integer' }], 422);
  ok(response, 'Under-loaded students retrieved', await underLoadedStudents(termId.data, batchId?.data));
}
