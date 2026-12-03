import type { Request, Response } from 'express';
import { z } from 'zod';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { actorId } from '../../../../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  activateCurriculum,
  addCurriculumItem,
  approveCurriculum,
  bulkSaveItems,
  bulkItemsSchema,
  cloneCurriculum,
  cloneSchema,
  createCurriculum,
  curriculumCreateSchema,
  curriculumUpdateSchema,
  curriculumSummary,
  deleteCurriculum,
  deleteElectiveGroup,
  electiveGroupSchema,
  addElectiveGroup,
  getCurriculum,
  listCurricula,
  removeCurriculumItem,
  retireCurriculum,
  updateCurriculum,
  updateCurriculumItem,
  updateElectiveGroup,
  itemSchema,
} from '../services/curriculumService.js';

type Row = Record<string, unknown>;

const idSchema = z.coerce.number().int().positive();

function fail(response: Response, message: string, errors: unknown = [], status = 422): void {
  response.status(status).json({ success: false, message, errors });
}
function conflict(response: Response, message: string, problems?: unknown[]): void {
  response.status(409).json({ success: false, message, errors: problems ?? [] });
}
function notFound(response: Response, message: string): void {
  response.status(404).json({ success: false, message, errors: [] });
}
function handleError(error: unknown, response: Response): boolean {
  if (error instanceof ConflictError) {
    const status = (error as ConflictError & { status?: number }).status ?? 409;
    if (status === 422) {
      const withProblems = error as ConflictError & { problems?: unknown[] };
      fail(response, error.message, withProblems.problems ?? [], 422);
      return true;
    }
    conflict(response, error.message);
    return true;
  }
  if (error instanceof NotFoundError) {
    notFound(response, error.message);
    return true;
  }
  return false;
}

export async function listCurriculaResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).optional(),
    programId: z.coerce.number().int().positive().optional(),
    specializationId: z.coerce.number().int().positive().optional(),
    status: z.enum(['draft','approved','active','retired','published','pending_review','rejected','superseded','archived']).optional(),
    sort: z.string().trim().optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid curriculum list query', parsed.error.issues);
  const result = await listCurricula(parsed.data);
  response.json({
    success: true,
    message: 'Curricula retrieved',
    data: result.data,
    meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total },
  });
}

export async function getCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  try {
    response.json({ success: true, message: 'Curriculum retrieved', data: await getCurriculum(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function createCurriculumResource(request: Request, response: Response): Promise<void> {
  const parsed = curriculumCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid curriculum details', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Curriculum created', data: await createCurriculum(parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const parsed = curriculumUpdateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid curriculum details', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Curriculum updated', data: await updateCurriculum(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  try {
    await deleteCurriculum(id.data, actorId(request));
    response.json({ success: true, message: 'Curriculum deleted', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function bulkSaveCurriculumItems(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const parsed = bulkItemsSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid curriculum items', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Curriculum items saved', data: await bulkSaveItems(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function addCurriculumItemResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const parsed = itemSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid curriculum item', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Curriculum item added', data: await addCurriculumItem(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateCurriculumItemResource(request: Request, response: Response): Promise<void> {
  const curriculumId = idSchema.safeParse(request.params.id);
  const itemId = idSchema.safeParse(request.params.itemId);
  if (!curriculumId.success || !itemId.success) return notFound(response, 'Curriculum item not found');
  const parsed = itemSchema.partial().safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid curriculum item', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Curriculum item updated', data: await updateCurriculumItem(curriculumId.data, itemId.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteCurriculumItemResource(request: Request, response: Response): Promise<void> {
  const curriculumId = idSchema.safeParse(request.params.id);
  const itemId = idSchema.safeParse(request.params.itemId);
  if (!curriculumId.success || !itemId.success) return notFound(response, 'Curriculum item not found');
  try {
    await removeCurriculumItem(curriculumId.data, itemId.data, actorId(request));
    response.json({ success: true, message: 'Curriculum item removed', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function addCurriculumElectiveGroup(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const parsed = electiveGroupSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid elective group', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Elective group created', data: await addElectiveGroup(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateCurriculumElectiveGroup(request: Request, response: Response): Promise<void> {
  const curriculumId = idSchema.safeParse(request.params.id);
  const groupId = idSchema.safeParse(request.params.groupId);
  if (!curriculumId.success || !groupId.success) return notFound(response, 'Elective group not found');
  const parsed = electiveGroupSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid elective group', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Elective group updated', data: await updateElectiveGroup(curriculumId.data, groupId.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deleteCurriculumElectiveGroup(request: Request, response: Response): Promise<void> {
  const curriculumId = idSchema.safeParse(request.params.id);
  const groupId = idSchema.safeParse(request.params.groupId);
  if (!curriculumId.success || !groupId.success) return notFound(response, 'Elective group not found');
  const detach = z.object({ detachItems: z.boolean().optional() }).strict().safeParse(request.body ?? {});
  if (!detach.success) return fail(response, 'Invalid elective group delete request', detach.error.issues);
  try {
    await deleteElectiveGroup(curriculumId.data, groupId.data, detach.data.detachItems ?? false, actorId(request));
    response.json({ success: true, message: 'Elective group removed', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function getCurriculumSummary(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  try {
    response.json({ success: true, message: 'Curriculum summary retrieved', data: await curriculumSummary(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function approveCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const actor = actorId(request);
  if (actor === null) return fail(response, 'Authenticated actor is required', [], 401);
  try {
    response.json({ success: true, message: 'Curriculum approved', data: await approveCurriculum(id.data, actor) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function activateCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const actor = actorId(request);
  if (actor === null) return fail(response, 'Authenticated actor is required', [], 401);
  try {
    response.json({ success: true, message: 'Curriculum activated', data: await activateCurriculum(id.data, actor) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function retireCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const actor = actorId(request);
  if (actor === null) return fail(response, 'Authenticated actor is required', [], 401);
  try {
    response.json({ success: true, message: 'Curriculum retired', data: await retireCurriculum(id.data, actor) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function cloneCurriculumResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Curriculum not found');
  const parsed = cloneSchema.safeParse(request.body ?? {});
  if (!parsed.success) return fail(response, 'Invalid clone details', parsed.error.issues);
  try {
    response.status(201).json({ success: true, message: 'Curriculum cloned', data: await cloneCurriculum(id.data, parsed.data, actorId(request)) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function lookupCurricula(_request: Request, response: Response): Promise<void> {
  const rows = await sequelize.query<Row>(`
    SELECT cv.id, p.name AS program_name, cv.name AS version_code, cv.status
    FROM curriculum_versions cv
    JOIN curricula cu ON cu.id = cv.curriculum_id
    JOIN programs p ON p.id = cu.program_id
    ORDER BY p.name, cv.name
  `, { type: QueryTypes.SELECT });
  response.json({
    success: true,
    message: 'Curricula retrieved',
    data: rows.map((row) => ({ id: Number(row.id), label: `${row.program_name} - ${row.version_code}`, status: row.status })),
  });
}
