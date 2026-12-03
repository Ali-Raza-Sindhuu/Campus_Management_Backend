import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, idSchema, ok } from '../../../../lib/apiHelpers.js';
import { listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import {
  createOffering as createOfferingRecord,
  deleteOffering as deleteOfferingRecord,
  generateFromCurriculum as generateFromCurriculumRecord,
  getOffering as getOfferingRecord,
  listOfferings as listOfferingRecords,
  lookupOfferings as lookupOfferingRecords,
  transitionOffering,
  updateOffering as updateOfferingRecord,
  type OfferingStatus,
} from '../services/offeringService.js';

const statusSchema = z.enum(['draft', 'open', 'closed', 'cancelled']);
const offeringCreateSchema = z.object({
  courseId: idSchema,
  termId: idSchema,
  curriculumVersionId: idSchema.nullable().optional(),
  status: statusSchema.optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict().superRefine((value, context) => {
  if (value.status !== undefined && value.status !== 'draft') {
    context.addIssue({
      code: 'custom',
      path: ['status'],
      message: 'New offerings must start as draft; use the open action after sections are ready',
    });
  }
});

const offeringUpdateSchema = z.object({
  notes: z.string().trim().max(5000).nullable().optional(),
  status: statusSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.notes === undefined && value.status === undefined) {
    context.addIssue({ code: 'custom', path: ['body'], message: 'Provide notes or a status change' });
  }
});

const listFilters = z.object({
  termId: idSchema.optional(),
  departmentId: idSchema.optional(),
  courseId: idSchema.optional(),
  status: statusSchema.optional(),
  hasSections: z.preprocess(
    (value) => value === 'true' ? true : value === 'false' ? false : value,
    z.boolean(),
  ).optional(),
}).strict();

const generateSchema = z.object({
  termId: idSchema,
  curriculumId: idSchema,
  semesterNumber: z.coerce.number().int().positive(),
  dryRun: z.boolean().default(false),
}).strict();

function validationIssues(issues: z.ZodIssue[]): Array<{ field: string; message: string }> {
  return issues.map((issue) => ({
    field: issue.path.length ? issue.path.join('.') : 'body',
    message: issue.message,
  }));
}

function invalid(response: Response, message: string, issues: z.ZodIssue[]): void {
  fail(response, message, validationIssues(issues), 422);
}

function parseId(request: Request, response: Response): number | undefined {
  const parsed = idSchema.safeParse(request.params.id);
  if (!parsed.success) {
    invalid(response, 'Invalid offering id', parsed.error.issues);
    return undefined;
  }
  return parsed.data;
}

export async function listOfferings(request: Request, response: Response): Promise<void> {
  const listRequest = {
    query: {
      ...request.query,
      q: request.query.q ?? request.query.search,
    },
  };
  const query = parseListQuery(listRequest, {
    sortFields: ['courseCode', 'status'],
    defaultSort: [['courseCode', 'ASC']],
    filters: listFilters,
  });
  const result = await listOfferingRecords({
    page: query.page,
    pageSize: query.pageSize,
    offset: query.offset,
    q: query.q,
    order: query.order,
    filters: query.filters as {
      termId?: number;
      departmentId?: number;
      courseId?: number;
      status?: OfferingStatus;
      hasSections?: boolean;
    },
  });
  ok(response, 'Course offerings retrieved', result.rows, {
    meta: listMeta(query, result.total),
  });
}

export async function lookupOfferings(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['courseCode', 'status'],
    defaultSort: [['courseCode', 'ASC']],
    filters: z.object({
      termId: idSchema.optional(),
      status: statusSchema.optional(),
    }).strict(),
  });
  const result = await lookupOfferingRecords({
    termId: query.filters.termId,
    status: query.filters.status,
    page: query.page,
    pageSize: query.pageSize,
    offset: query.offset,
  });
  ok(response, 'Course offering lookup retrieved', result.rows, {
    meta: listMeta(query, result.total),
  });
}

export async function getOffering(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  ok(response, 'Course offering retrieved', await getOfferingRecord(id));
}

export async function createOffering(request: Request, response: Response): Promise<void> {
  const parsed = offeringCreateSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid course offering', parsed.error.issues);
  const input = {
    courseId: parsed.data.courseId,
    termId: parsed.data.termId,
    curriculumVersionId: parsed.data.curriculumVersionId,
    notes: parsed.data.notes,
  };
  ok(response, 'Course offering created', await createOfferingRecord(input, actorId(request)), {}, 201);
}

export async function updateOffering(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  const parsed = offeringUpdateSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid course offering update', parsed.error.issues);
  ok(response, 'Course offering updated', await updateOfferingRecord(id, parsed.data, actorId(request)));
}

async function setOfferingStatus(
  request: Request,
  response: Response,
  status: Exclude<OfferingStatus, 'draft'>,
  message: string,
): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  ok(response, message, await transitionOffering(id, status, actorId(request)));
}

export async function openOffering(request: Request, response: Response): Promise<void> {
  return setOfferingStatus(request, response, 'open', 'Course offering opened');
}

export async function closeOffering(request: Request, response: Response): Promise<void> {
  return setOfferingStatus(request, response, 'closed', 'Course offering closed');
}

export async function cancelOffering(request: Request, response: Response): Promise<void> {
  return setOfferingStatus(request, response, 'cancelled', 'Course offering cancelled');
}

export async function deleteOffering(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  await deleteOfferingRecord(id, actorId(request));
  ok(response, 'Course offering deleted', null);
}

export async function generateFromCurriculum(request: Request, response: Response): Promise<void> {
  const parsed = generateSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid curriculum offering generation request', parsed.error.issues);
  const result = await generateFromCurriculumRecord(parsed.data, actorId(request));
  ok(response, 'Curriculum offering generation completed', result);
}
