import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId } from '../../../../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  advanceBatchSemester,
  batchCreateSchema,
  batchUpdateSchema,
  closeBatch,
  createBatch,
  deleteBatch,
  getBatch,
  getBatchRegistrationPlan,
  listBatchStudents,
  listBatches,
  lookupBatches,
  updateBatch,
} from '../services/batchService.js';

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
    if (error.status === 422) fail(response, error.message, error.issues, 422);
    else conflict(response, error.message);
    return true;
  }
  if (error instanceof NotFoundError) {
    notFound(response, error.message);
    return true;
  }
  return false;
}

export async function listBatchesResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).optional(),
    programId: z.coerce.number().int().positive().optional(),
    specializationId: z.coerce.number().int().positive().optional(),
    curriculumVersionId: z.coerce.number().int().positive().optional(),
    status: z.enum(['active', 'graduated', 'inactive']).optional(),
    intakeTermId: z.coerce.number().int().positive().optional(),
    sort: z.string().trim().optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid batch list query', parsed.error.issues);
  const result = await listBatches(parsed.data);
  response.json({
    success: true,
    message: 'Batches retrieved',
    data: result.data,
    meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total },
  });
}

export async function getBatchResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  try {
    response.json({ success: true, message: 'Batch retrieved', data: await getBatch(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function createBatchResource(request: Request, response: Response): Promise<void> {
  const parsed = batchCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid batch details', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Batch created', data: await createBatch(parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateBatchResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  const parsed = batchUpdateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid batch details', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Batch updated', data: await updateBatch(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function advanceBatchResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  try {
    response.json({ success: true, message: 'Batch semester advanced', data: await advanceBatchSemester(id.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function closeBatchResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  try {
    response.json({ success: true, message: 'Batch closed', data: await closeBatch(id.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteBatchResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  try {
    await deleteBatch(id.data, actorId(request));
    response.json({ success: true, message: 'Batch deleted', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function lookupBatchesResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    programId: z.coerce.number().int().positive().optional(),
    status: z.enum(['active', 'graduated', 'inactive']).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid batch lookup query', parsed.error.issues);
  response.json({ success: true, message: 'Batches retrieved', data: await lookupBatches(parsed.data) });
}

export async function listBatchStudentsResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Batch not found');
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid batch student query', parsed.error.issues);
  const result = await listBatchStudents(id.data, parsed.data.page, parsed.data.pageSize);
  response.json({
    success: true,
    message: 'Batch students retrieved',
    data: result.data,
    meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total },
  });
}

export async function getBatchRegistrationPlanResource(request: Request, response: Response): Promise<void> {
  const batchId = idSchema.safeParse(request.params.id);
  const termId = z.coerce.number().int().positive().safeParse(request.query.termId);
  if (!batchId.success) return notFound(response, 'Batch not found');
  if (!termId.success) return fail(response, 'Invalid term id', [{ code: 'custom', path: ['termId'], message: 'termId must be a positive integer' }]);
  try {
    response.json({ success: true, message: 'Batch registration plan retrieved', data: await getBatchRegistrationPlan(batchId.data, termId.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}
