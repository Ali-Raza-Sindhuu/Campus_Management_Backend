import type { Request, Response } from 'express';
import { z } from 'zod';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { fail, ok } from '../../../../lib/apiHelpers.js';
import {
  archiveProgramLearningOutcome,
  createCloPloMapping,
  createProgramLearningOutcome,
  deleteCloPloMapping,
  listMappingsByCourse,
  listMappingsByPlo,
  listProgramLearningOutcomes,
  programCloPloCoverage,
  replaceCourseMappings,
  updateCloPloMappingLevel,
  updateProgramLearningOutcome,
  type CloPloMappingInput,
} from '../services/academicOutcomeMappingService.js';

const id = z.coerce.number().int().positive();
const actor = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const ploCreateInput = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9-]+$/, 'Use letters, digits, or hyphens'),
  title: z.string().trim().min(2).max(180),
  description: z.string().trim().max(5000).nullable().optional(),
}).strict();
const ploUpdateInput = z.object({
  expectedVersion: z.coerce.number().int().nonnegative(),
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9-]+$/, 'Use letters, digits, or hyphens').optional(),
  title: z.string().trim().min(2).max(180).optional(),
  description: z.string().trim().max(5000).nullable().optional(),
}).strict().superRefine((value, context) => {
  if (value.code === undefined && value.title === undefined && value.description === undefined) {
    context.addIssue({ code: 'custom', path: [], message: 'Provide at least one PLO field to update' });
  }
});
const archiveInput = z.object({
  expectedVersion: z.coerce.number().int().nonnegative(),
  force: z.boolean().optional(),
}).strict();
const mappingInput = z.object({
  cloId: id,
  ploId: id,
  level: z.coerce.number().int().min(1).max(3),
}).strict();
const mappingLevelInput = z.object({
  level: z.coerce.number().int().min(1).max(3),
}).strict();
const bulkMappingInput = z.object({
  mappings: z.array(mappingInput).max(500),
}).strict().superRefine(({ mappings }, context) => {
  const seen = new Set<string>();
  mappings.forEach((mapping, index) => {
    const pair = `${mapping.cloId}:${mapping.ploId}`;
    if (seen.has(pair)) {
      context.addIssue({ code: 'custom', path: ['mappings', index], message: 'Duplicate CLO/PLO pair' });
    }
    seen.add(pair);
  });
});

function respondError(response: Response, error: unknown): void {
  if (error instanceof ConflictError || error instanceof NotFoundError) {
    fail(response, error.message, error instanceof ConflictError ? error.issues : [], error.status);
    return;
  }
  throw error;
}

async function handle<T>(
  response: Response,
  message: string,
  operation: () => Promise<T>,
  status = 200,
): Promise<void> {
  try {
    ok(response, message, await operation(), {}, status);
  } catch (error) {
    respondError(response, error);
  }
}

function parsePathId(value: unknown, response: Response, label: string): number | null {
  const parsed = id.safeParse(value);
  if (!parsed.success) {
    fail(response, `Invalid ${label}`, parsed.error.issues);
    return null;
  }
  return parsed.data;
}

export async function listProgramLearningOutcomesController(request: Request, response: Response): Promise<void> {
  const programId = parsePathId(request.params.programId, response, 'program id');
  if (programId === null) return;
  const status = request.query.status;
  if (status !== undefined && status !== 'ACTIVE' && status !== 'ARCHIVED') {
    return fail(response, 'Invalid PLO status filter', [{ path: ['status'], message: 'Use ACTIVE or ARCHIVED' }]);
  }
  await handle(response, 'Program learning outcomes retrieved', () =>
    listProgramLearningOutcomes(programId, status as 'ACTIVE' | 'ARCHIVED' | undefined));
}

export async function createProgramLearningOutcomeController(request: Request, response: Response): Promise<void> {
  const programId = parsePathId(request.params.programId, response, 'program id');
  const parsed = ploCreateInput.safeParse(request.body);
  if (programId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid program learning outcome', parsed.error.issues);
    return;
  }
  await handle(response, 'Program learning outcome created', () =>
    createProgramLearningOutcome(programId, parsed.data, actor(request)), 201);
}

export async function updateProgramLearningOutcomeController(request: Request, response: Response): Promise<void> {
  const programId = parsePathId(request.params.programId, response, 'program id');
  const ploId = parsePathId(request.params.ploId, response, 'PLO id');
  const parsed = ploUpdateInput.safeParse(request.body);
  if (programId === null || ploId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid program learning outcome update', parsed.error.issues);
    return;
  }
  const { expectedVersion, ...changes } = parsed.data;
  await handle(response, 'Program learning outcome updated', () =>
    updateProgramLearningOutcome(programId, ploId, expectedVersion, changes, actor(request)));
}

export async function archiveProgramLearningOutcomeController(request: Request, response: Response): Promise<void> {
  const programId = parsePathId(request.params.programId, response, 'program id');
  const ploId = parsePathId(request.params.ploId, response, 'PLO id');
  const parsed = archiveInput.safeParse(request.body);
  if (programId === null || ploId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid PLO archive request', parsed.error.issues);
    return;
  }
  await handle(response, 'Program learning outcome archived', () =>
    archiveProgramLearningOutcome(programId, ploId, parsed.data.expectedVersion, parsed.data.force ?? false, actor(request)));
}

export async function listMappingsByCourseController(request: Request, response: Response): Promise<void> {
  const courseId = parsePathId(request.params.courseId, response, 'course id');
  if (courseId === null) return;
  await handle(response, 'CLO/PLO mappings retrieved', () => listMappingsByCourse(courseId));
}

export async function listMappingsByPloController(request: Request, response: Response): Promise<void> {
  const ploId = parsePathId(request.params.ploId, response, 'PLO id');
  if (ploId === null) return;
  await handle(response, 'PLO mappings retrieved', () => listMappingsByPlo(ploId));
}

export async function createCloPloMappingController(request: Request, response: Response): Promise<void> {
  const courseId = parsePathId(request.params.courseId, response, 'course id');
  const parsed = mappingInput.safeParse(request.body);
  if (courseId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid CLO/PLO mapping', parsed.error.issues);
    return;
  }
  await handle(response, 'CLO/PLO mapping created', () =>
    createCloPloMapping(courseId, parsed.data, actor(request)), 201);
}

export async function updateCloPloMappingController(request: Request, response: Response): Promise<void> {
  const mappingId = parsePathId(request.params.mappingId, response, 'mapping id');
  const parsed = mappingLevelInput.safeParse(request.body);
  if (mappingId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid mapping level', parsed.error.issues);
    return;
  }
  await handle(response, 'CLO/PLO mapping updated', () =>
    updateCloPloMappingLevel(mappingId, parsed.data.level, actor(request)));
}

export async function deleteCloPloMappingController(request: Request, response: Response): Promise<void> {
  const mappingId = parsePathId(request.params.mappingId, response, 'mapping id');
  if (mappingId === null) return;
  await handle(response, 'CLO/PLO mapping deleted', async () => {
    await deleteCloPloMapping(mappingId, actor(request));
    return null;
  });
}

export async function replaceCourseMappingsController(request: Request, response: Response): Promise<void> {
  const courseId = parsePathId(request.params.courseId, response, 'course id');
  const parsed = bulkMappingInput.safeParse(request.body);
  if (courseId === null || !parsed.success) {
    if (!parsed.success) fail(response, 'Invalid course mapping set', parsed.error.issues);
    return;
  }
  const mappings: CloPloMappingInput[] = parsed.data.mappings;
  await handle(response, 'Course mappings replaced', () =>
    replaceCourseMappings(courseId, mappings, actor(request)));
}

export async function programCloPloCoverageController(request: Request, response: Response): Promise<void> {
  const programId = parsePathId(request.params.programId, response, 'program id');
  if (programId === null) return;
  await handle(response, 'CLO/PLO coverage retrieved', () => programCloPloCoverage(programId));
}
