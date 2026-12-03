import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, ok, paramId } from '../../../../lib/apiHelpers.js';
import {
  archiveGradingScheme,
  cloneGradingScheme,
  convertWithGradingScheme,
  createGradingScheme,
  deleteGradingScheme,
  getGradingScheme,
  listGradingSchemes as listSchemes,
  lookupGradingSchemes,
  replaceGradingSchemeEntries,
  setDefaultGradingScheme,
  updateGradingScheme,
  validateGradingScheme,
} from '../services/gradingSchemeService.js';

const statusSchema = z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
const createSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(2).max(180),
  maxGradePoints: z.coerce.number().positive().max(100),
  notes: z.string().trim().max(5000).nullable().optional(),
  effectiveFrom: z.string().date().optional(),
}).strict();
const updateSchema = z.object({
  code: z.string().trim().min(1).max(50).optional(),
  name: z.string().trim().min(2).max(180).optional(),
  maxGradePoints: z.coerce.number().positive().max(100).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
}).strict();
const entrySchema = z.object({
  letter: z.string().trim().min(1).max(20),
  minMarks: z.coerce.number().min(0).max(100).nullable(),
  maxMarks: z.coerce.number().min(0).max(100).nullable(),
  gradePoints: z.coerce.number().min(0).max(100).nullable(),
  isPass: z.boolean(),
  countsInGpa: z.boolean(),
  isSpecial: z.boolean(),
}).strict();
const entriesSchema = z.array(entrySchema).min(1).max(100);
const cloneSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(2).max(180),
  effectiveFrom: z.string().date().optional(),
}).strict();
const convertSchema = z.object({ percentage: z.coerce.number().min(0).max(100) }).strict();
const pageSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(25),
  search: z.string().trim().max(100).optional(),
  status: statusSchema.optional(),
});

export async function listGradingSchemes(request: Request, response: Response): Promise<void> {
  const parsed = pageSchema.safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid grading scheme filters', parsed.error.issues);
  const result = await listSchemes(parsed.data);
  ok(response, 'Grading schemes retrieved', result.rows, {
    pagination: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.count },
  });
}

export async function lookupGradingSchemesController(request: Request, response: Response): Promise<void> {
  const search = typeof request.query.search === 'string' ? request.query.search.trim() : undefined;
  ok(response, 'Grading scheme lookup retrieved', await lookupGradingSchemes(search));
}

export async function getGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  if (!id) return fail(response, 'Invalid grading scheme id');
  ok(response, 'Grading scheme retrieved', await getGradingScheme(id));
}

export async function createGradingSchemeController(request: Request, response: Response): Promise<void> {
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid grading scheme details', parsed.error.issues);
  ok(response, 'Grading scheme created', await createGradingScheme(parsed.data, actorId(request)), {}, 201);
}

export async function updateGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const parsed = updateSchema.safeParse(request.body);
  if (!id) return fail(response, 'Invalid grading scheme id');
  if (!parsed.success || !Object.keys(parsed.data).length) {
    return fail(response, 'Invalid grading scheme details', parsed.success ? [] : parsed.error.issues);
  }
  ok(response, 'Grading scheme updated', await updateGradingScheme(id, parsed.data, actorId(request)));
}

export async function replaceGradingSchemeEntriesController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const parsed = entriesSchema.safeParse(request.body);
  if (!id) return fail(response, 'Invalid grading scheme id');
  if (!parsed.success) return fail(response, 'Invalid grading scheme entries', parsed.error.issues);
  ok(response, 'Grading scheme entries replaced', await replaceGradingSchemeEntries(id, parsed.data));
}

export async function validateGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  if (!id) return fail(response, 'Invalid grading scheme id');
  ok(response, 'Grading scheme validation completed', await validateGradingScheme(id));
}

export async function cloneGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const parsed = cloneSchema.safeParse(request.body);
  if (!id) return fail(response, 'Invalid grading scheme id');
  if (!parsed.success) return fail(response, 'Invalid grading scheme clone details', parsed.error.issues);
  ok(response, 'Grading scheme cloned', await cloneGradingScheme(id, parsed.data, actorId(request)), {}, 201);
}

export async function setDefaultGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  if (!id) return fail(response, 'Invalid grading scheme id');
  ok(response, 'Default grading scheme updated', await setDefaultGradingScheme(id, actorId(request)));
}

export async function archiveGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  if (!id) return fail(response, 'Invalid grading scheme id');
  ok(response, 'Grading scheme archived', await archiveGradingScheme(id, actorId(request)));
}

export async function deleteGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  if (!id) return fail(response, 'Invalid grading scheme id');
  await deleteGradingScheme(id);
  ok(response, 'Grading scheme deleted', null);
}

export async function convertWithGradingSchemeController(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const parsed = convertSchema.safeParse(request.body);
  if (!id) return fail(response, 'Invalid grading scheme id');
  if (!parsed.success) return fail(response, 'Invalid percentage conversion request', parsed.error.issues);
  ok(response, 'Percentage converted using grading scheme', await convertWithGradingScheme(id, parsed.data.percentage));
}
