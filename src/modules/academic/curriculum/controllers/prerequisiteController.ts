import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId } from '../../../../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  createPrerequisite,
  deletePrerequisite,
  dependents,
  getPrerequisitesForCourse,
  listPrerequisites,
  prerequisiteChain,
  prerequisiteInputSchema,
  prerequisiteUpdateSchema,
  updatePrerequisite,
  type RelationType,
} from '../services/prerequisiteService.js';

const idSchema = z.coerce.number().int().positive();

function validation(response: Response, message: string, issues: unknown = []): void {
  response.status(422).json({ success: false, message, errors: issues });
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

export async function listPrerequisiteRelationships(request: Request, response: Response): Promise<void> {
  const page = z.coerce.number().int().min(1).safeParse(request.query.page);
  const pageSize = z.coerce.number().int().min(1).max(100).safeParse(request.query.pageSize);
  const courseId = z.coerce.number().int().positive().safeParse(request.query.courseId);
  const requiredCourseId = z.coerce.number().int().positive().safeParse(request.query.requiredCourseId);
  const type = z.enum(['prerequisite', 'corequisite', 'antirequisite']).safeParse(request.query.type);
  const isActive = z.enum(['true', 'false']).safeParse(request.query.isActive);
  if (!page.success || !pageSize.success) {
    return validation(response, 'Invalid pagination', [
      ...(page.success ? [] : [{ path: ['page'], message: 'Page must be a positive integer' }]),
      ...(pageSize.success ? [] : [{ path: ['pageSize'], message: 'Page size must be between 1 and 100' }]),
    ]);
  }
  if (request.query.courseId !== undefined && !courseId.success) return validation(response, 'Invalid course filter', [{ path: ['courseId'], message: 'Course id must be positive' }]);
  if (request.query.requiredCourseId !== undefined && !requiredCourseId.success) return validation(response, 'Invalid required course filter', [{ path: ['requiredCourseId'], message: 'Required course id must be positive' }]);
  if (request.query.type !== undefined && !type.success) return validation(response, 'Invalid relationship type', [{ path: ['type'], message: 'Type must be prerequisite, corequisite, or antirequisite' }]);
  const result = await listPrerequisites(
    courseId.success ? courseId.data : undefined,
    requiredCourseId.success ? requiredCourseId.data : undefined,
    type.success ? type.data as RelationType : undefined,
    isActive.success ? isActive.data === 'true' : undefined,
    page.data,
    pageSize.data,
  );
  response.json({
    success: true,
    message: 'Prerequisite relationships retrieved',
    data: result.data,
    meta: { page: page.data, pageSize: pageSize.data, total: result.total },
  });
}

export async function addPrerequisiteRelationship(request: Request, response: Response): Promise<void> {
  const parsed = prerequisiteInputSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid prerequisite relationship', parsed.error.issues);
  try {
    const data = await createPrerequisite(parsed.data, actorId(request));
    response.status(201).json({ success: true, message: 'Prerequisite relationship created', data });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updatePrerequisiteRelationship(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Prerequisite relationship not found');
  const parsed = prerequisiteUpdateSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid prerequisite relationship', parsed.error.issues);
  try {
    const data = await updatePrerequisite(id.data, parsed.data, actorId(request));
    response.json({ success: true, message: 'Prerequisite relationship updated', data });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function removePrerequisiteRelationship(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Prerequisite relationship not found');
  try {
    const data = await deletePrerequisite(id.data, actorId(request));
    response.json({ success: true, message: 'Prerequisite relationship removed', data });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function getCoursePrerequisites(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.courseId ?? request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  response.json({
    success: true,
    message: 'Course prerequisites retrieved',
    data: await getPrerequisitesForCourse(id.data),
  });
}

export async function getCourseDependents(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.courseId ?? request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  response.json({
    success: true,
    message: 'Course dependents retrieved',
    data: await dependents(id.data),
  });
}

export async function getCoursePrerequisiteChain(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.courseId ?? request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  const depth = z.coerce.number().int().min(1).max(20).safeParse(request.query.depth);
  if (!depth.success) return validation(response, 'Invalid dependency depth', [{ path: ['depth'], message: 'Depth must be between 1 and 20' }]);
  response.json({
    success: true,
    message: 'Prerequisite chain retrieved',
    data: await prerequisiteChain(id.data, depth.data),
  });
}
