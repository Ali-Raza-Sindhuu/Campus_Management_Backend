import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId } from '../../../../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  createTerm,
  deleteTerm,
  getTerm,
  listTerms,
  setCurrentTerm,
  termCreateSchema,
  termUpdateSchema,
  transitionTerm,
  updateTerm,
  type TermStatus,
  type TermType,
} from '../services/termService.js';

const idSchema = z.coerce.number().int().positive();

function fail(response: Response, message: string, errors: unknown = [], status = 422): void {
  response.status(status).json({ success: false, message, errors });
}
function conflict(response: Response, message: string, issues: unknown[] = []): void {
  response.status(409).json({ success: false, message, errors: issues });
}
function notFound(response: Response, message: string): void {
  response.status(404).json({ success: false, message, errors: [] });
}
function handleError(error: unknown, response: Response): boolean {
  if (error instanceof ConflictError) {
    if (error.status === 422) {
      fail(response, error.message, error.issues, 422);
    } else {
      conflict(response, error.message, error.issues);
    }
    return true;
  }
  if (error instanceof NotFoundError) {
    notFound(response, error.message);
    return true;
  }
  return false;
}

export async function listTermsResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).optional(),
    academicYearId: z.coerce.number().int().positive().optional(),
    type: z.enum(['fall', 'spring', 'summer', 'other']).optional(),
    status: z.enum(['planned', 'registration_open', 'in_progress', 'exams', 'grading', 'closed']).optional(),
    isCurrent: z.enum(['true', 'false']).optional(),
    sort: z.string().trim().optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid term list query', parsed.error.issues);
  const result = await listTerms({
    ...parsed.data,
    type: parsed.data.type as TermType | undefined,
    status: parsed.data.status as TermStatus | undefined,
    isCurrent: parsed.data.isCurrent === undefined ? undefined : parsed.data.isCurrent === 'true',
  });
  response.json({
    success: true,
    message: 'Terms retrieved',
    data: result.data,
    meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total },
  });
}

export async function getTermResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Term not found');
  try {
    response.json({ success: true, message: 'Term retrieved', data: await getTerm(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function createTermResource(request: Request, response: Response): Promise<void> {
  const parsed = termCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid term details', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Term created', data: await createTerm(parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateTermResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Term not found');
  const parsed = termUpdateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid term details', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Term updated', data: await updateTerm(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteTermResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Term not found');
  try {
    await deleteTerm(id.data, actorId(request));
    response.json({ success: true, message: 'Term deleted', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function setCurrentTermResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Term not found');
  try {
    response.json({ success: true, message: 'Term set current', data: await setCurrentTerm(id.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

async function transition(target: TermStatus, request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Term not found');
  try {
    response.json({ success: true, message: `Term transitioned to ${target}`, data: await transitionTerm(id.data, target, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export const openTermRegistration = (request: Request, response: Response) => transition('registration_open', request, response);
export const startTerm = (request: Request, response: Response) => transition('in_progress', request, response);
export const beginTermExams = (request: Request, response: Response) => transition('exams', request, response);
export const beginTermGrading = (request: Request, response: Response) => transition('grading', request, response);
export const closeTerm = (request: Request, response: Response) => transition('closed', request, response);
