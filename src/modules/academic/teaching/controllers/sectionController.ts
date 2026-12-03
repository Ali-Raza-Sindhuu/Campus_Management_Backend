import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, idSchema, ok } from '../../../../lib/apiHelpers.js';
import { listMeta, listBooleanFilter, parseListQuery } from '../../../../lib/listQuery.js';
import { assignSectionInstructor } from '../../../hr/index.js';
import {
  createSection as createSectionRecord,
  deleteSection as deleteSectionRecord,
  getSection as getSectionRecord,
  listSectionInstructors as listSectionInstructorsRecord,
  listSections as listSectionRecords,
  transitionSection,
  updateSection as updateSectionRecord,
  type SectionStatus,
} from '../services/sectionService.js';

const sectionInput = z.object({
  sectionCode: z.string().trim().min(1).max(20),
  sectionName: z.string().trim().min(2).max(120).optional(),
  capacity: z.coerce.number().int().positive().max(1000),
}).strict();

const sectionUpdateInput = sectionInput.partial().strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: 'Provide at least one section field to update' },
);

function invalid(response: Response, message: string, issues: z.ZodIssue[]): void {
  fail(response, message, issues.map((issue) => ({
    field: issue.path.length ? issue.path.join('.') : 'body',
    message: issue.message,
  })), 422);
}

function parseId(request: Request, response: Response, key = 'id'): number | undefined {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) {
    invalid(response, `Invalid ${key}`, parsed.error.issues);
    return undefined;
  }
  return parsed.data;
}

export async function listSections(request: Request, response: Response): Promise<void> {
  const listRequest = {
    query: {
      ...request.query,
      q: request.query.q ?? request.query.search,
    },
  };
  const query = parseListQuery(listRequest, {
    sortFields: ['semesterStartDate', 'courseCode', 'sectionCode', 'capacity', 'status'],
    defaultSort: [['semesterStartDate', 'DESC'], ['courseCode', 'ASC'], ['sectionCode', 'ASC']],
    filters: z.object({
      offeringId: idSchema.optional(),
      termId: idSchema.optional(),
      semesterId: idSchema.optional(),
      departmentId: idSchema.optional(),
      programId: idSchema.optional(),
      programmeId: idSchema.optional(),
      courseId: idSchema.optional(),
      status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional(),
      hasInstructor: listBooleanFilter.optional(),
    }).strict(),
  });
  const { termId, semesterId, programId, programmeId, ...filters } = query.filters;
  const result = await listSectionRecords({
    page: query.page,
    pageSize: query.pageSize,
    offset: query.offset,
    q: query.q,
    order: query.order,
    filters: {
      ...filters,
      termId: termId ?? semesterId,
      programId: programId ?? programmeId,
    },
  });
  ok(response, 'Course offering sections retrieved', result.rows, {
    meta: listMeta(query, result.total),
  });
}

export async function getSection(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  ok(response, 'Course offering section retrieved', await getSectionRecord(id));
}

export async function createSection(request: Request, response: Response): Promise<void> {
  const offeringId = parseId(request, response, request.params.offeringId === undefined ? 'id' : 'offeringId');
  if (offeringId === undefined) return;
  const parsed = sectionInput.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid section', parsed.error.issues);
  const result = await createSectionRecord({ ...parsed.data, offeringId }, actorId(request));
  ok(response, 'Course offering section created', result, {}, 201);
}

export async function updateSection(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  const parsed = sectionUpdateInput.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid section update', parsed.error.issues);
  ok(response, 'Course offering section updated', await updateSectionRecord(id, parsed.data, actorId(request)));
}

async function setSectionStatus(
  request: Request,
  response: Response,
  status: Exclude<SectionStatus, 'OPEN'>,
): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  ok(response, `Course offering section ${status.toLowerCase()}`, await transitionSection(id, status, actorId(request)));
}

export async function closeSection(request: Request, response: Response): Promise<void> {
  return setSectionStatus(request, response, 'CLOSED');
}

export async function cancelSection(request: Request, response: Response): Promise<void> {
  return setSectionStatus(request, response, 'CANCELLED');
}

export async function deleteSection(request: Request, response: Response): Promise<void> {
  const id = parseId(request, response);
  if (id === undefined) return;
  await deleteSectionRecord(id, actorId(request));
  ok(response, 'Course offering section deleted', null);
}

const assignmentInput = z.object({
  employeeId: idSchema,
  role: z.enum(['LEAD', 'CO_INSTRUCTOR', 'LAB_INSTRUCTOR', 'TEACHING_ASSISTANT']),
  creditShare: z.number().positive(),
  contactHoursPerWeek: z.number().positive().optional(),
  startDate: z.string().date(),
  overrideReason: z.string().trim().max(255).optional(),
}).strict();

export async function listSectionInstructors(request: Request, response: Response): Promise<void> {
  const sectionId = parseId(request, response);
  if (sectionId === undefined) return;
  ok(response, 'Section instructor assignments retrieved', await listSectionInstructorsRecord(sectionId));
}

export async function assignInstructor(request: Request, response: Response): Promise<void> {
  const sectionId = parseId(request, response);
  if (sectionId === undefined) return;
  const parsed = assignmentInput.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid section instructor assignment', parsed.error.issues);
  const result = await assignSectionInstructor({
    ...parsed.data,
    sectionId,
    actorUserId: actorId(request),
  });
  ok(response, 'Instructor assigned to section', result, {}, 201);
}
