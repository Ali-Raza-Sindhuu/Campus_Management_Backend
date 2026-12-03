import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId } from '../../../../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  academicYearCreateSchema,
  academicYearUpdateSchema,
  closeAcademicYear,
  createAcademicYear,
  deleteAcademicYear,
  getAcademicYear,
  listAcademicYears,
  lookupAcademicYears,
  setCurrentAcademicYear,
  updateAcademicYear,
} from '../services/academicYearService.js';

const idSchema = z.coerce.number().int().positive();

function fail(response: Response, message: string, errors: unknown = [], status = 422): void {
  response.status(status).json({ success: false, message, errors });
}
function conflict(response: Response, message: string): void {
  response.status(409).json({ success: false, message, errors: [] });
}
function notFound(response: Response, message: string): void {
  response.status(404).json({ success: false, message, errors: [] });
}
function handleError(error: unknown, response: Response): boolean {
  if (error instanceof ConflictError) {
    conflict(response, error.message);
    return true;
  }
  if (error instanceof NotFoundError) {
    notFound(response, error.message);
    return true;
  }
  return false;
}

export async function listAcademicYearsResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).optional(),
    status: z.enum(['planned', 'active', 'closed']).optional(),
    isCurrent: z.enum(['true', 'false']).optional(),
    sort: z.string().trim().optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid academic year list query', parsed.error.issues);
  const result = await listAcademicYears({
    ...parsed.data,
    isCurrent: parsed.data.isCurrent === undefined ? undefined : parsed.data.isCurrent === 'true',
  });
  response.json({
    success: true,
    message: 'Academic years retrieved',
    data: result.data,
    meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total },
  });
}

export async function getAcademicYearResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Academic year not found');
  try {
    response.json({ success: true, message: 'Academic year retrieved', data: await getAcademicYear(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function createAcademicYearResource(request: Request, response: Response): Promise<void> {
  const parsed = academicYearCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid academic year details', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Academic year created', data: await createAcademicYear(parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateAcademicYearResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Academic year not found');
  const parsed = academicYearUpdateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid academic year details', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Academic year updated', data: await updateAcademicYear(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function setCurrentAcademicYearResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Academic year not found');
  try {
    response.json({ success: true, message: 'Academic year set current', data: await setCurrentAcademicYear(id.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function closeAcademicYearResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Academic year not found');
  try {
    response.json({ success: true, message: 'Academic year closed', data: await closeAcademicYear(id.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteAcademicYearResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Academic year not found');
  try {
    await deleteAcademicYear(id.data, actorId(request));
    response.json({ success: true, message: 'Academic year deleted', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function lookupAcademicYearsResource(_request: Request, response: Response): Promise<void> {
  response.json({ success: true, message: 'Academic years retrieved', data: await lookupAcademicYears() });
}
