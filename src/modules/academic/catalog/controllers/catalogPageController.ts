import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, ok, paramId } from '../../../../lib/apiHelpers.js';
import { CatalogPageError, archiveCatalogPage, createCatalogPage, deleteCatalogPage, deleteCatalogPageBanner, getCatalogPage, listCatalogPages, listMissingCatalogPages, pagePreview, publishCatalogPage, publicBanner, previewBanner, slugAvailable, unpublishCatalogPage, updateCatalogPage, uploadCatalogPageBanner } from '../services/catalogPageService.js';

const id = z.coerce.number().int().positive();
const highlights = z.array(z.object({ title: z.string().trim().min(1).max(160), text: z.string().trim().min(1).max(1000) }).strict()).max(50).nullable().optional();
const careerOutcomes = z.array(z.string().trim().min(1).max(500)).max(50).nullable().optional();
const faqs = z.array(z.object({
  question: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(3000),
  position: z.coerce.number().int().min(0).max(1000),
}).strict()).max(50).nullable().optional();

const contentFields = {
  slug: z.string().min(1).max(190).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  title: z.string().trim().max(255).nullable().optional(),
  summary: z.string().trim().max(5000).nullable().optional(),
  description: z.string().max(20000).nullable().optional(),
  highlights,
  careerOutcomes,
  faqs,
  seoTitle: z.string().trim().max(190).nullable().optional(),
  seoDescription: z.string().trim().max(5000).nullable().optional(),
  isShortCourse: z.boolean().optional(),
};

const createSchema = z.object({
  targetType: z.enum(['PROGRAM', 'COURSE']),
  targetId: id,
  ...contentFields,
}).strict();
const updateSchema = z.object(contentFields).strict().refine((value) => Object.keys(value).length > 0, 'At least one catalog page field is required');
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(120).optional(),
  targetType: z.enum(['PROGRAM', 'COURSE']).optional(),
  program: id.optional(),
  course: id.optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  sort: z.enum(['updatedAt', 'title', 'slug', 'status']).default('updatedAt'),
  direction: z.enum(['ASC', 'DESC']).default('DESC'),
}).strict();
const actionSchema = z.object({ note: z.string().trim().max(1000).optional() }).strict();
const slugSchema = z.object({ slug: z.string().min(1).max(190), excludeId: id.optional() }).strict();

function formatIssues(issues: Array<{ path: PropertyKey[]; message: string }>): Array<{ field: string; message: string }> {
  return issues.map((issue) => ({ field: issue.path.map(String).join('.'), message: issue.message }));
}

function parse<T>(schema: z.ZodType<T>, value: unknown, response: Response, label: string): T | null {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    fail(response, `Invalid ${label}`, formatIssues(parsed.error.issues), 422);
    return null;
  }
  return parsed.data;
}

async function run(response: Response, message: string, operation: () => Promise<unknown>, status = 200): Promise<void> {
  try {
    ok(response, message, await operation(), {}, status);
  } catch (error) {
    if (error instanceof CatalogPageError) {
      fail(response, error.message, error.errors, error.status);
      return;
    }
    throw error;
  }
}

export async function listCatalogPagesController(request: Request, response: Response): Promise<void> {
  const query = parse(listSchema, request.query, response, 'catalog page query');
  if (!query) return;
  try {
    const result = await listCatalogPages({
      page: query.page,
      pageSize: query.pageSize,
      search: query.search,
      targetType: query.targetType,
      programId: query.program,
      courseId: query.course,
      status: query.status,
      sort: query.sort,
      direction: query.direction,
    });
    ok(response, 'Catalog pages retrieved', result.rows, { meta: { page: query.page, pageSize: query.pageSize, total: result.count, totalPages: Math.ceil(result.count / query.pageSize) } });
  } catch (error) {
    if (error instanceof CatalogPageError) {
      fail(response, error.message, error.errors, error.status);
      return;
    }
    throw error;
  }
}

export async function getCatalogPageController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  await run(response, 'Catalog page retrieved', () => getCatalogPage(idValue));
}

export async function createCatalogPageController(request: Request, response: Response): Promise<void> {
  const body = parse(createSchema, request.body, response, 'catalog page');
  if (!body) return;
  await run(response, 'Catalog page created', () => createCatalogPage(body, actorId(request)), 201);
}

export async function updateCatalogPageController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  const body = parse(updateSchema, request.body, response, 'catalog page');
  if (!body) return;
  await run(response, 'Catalog page updated', () => updateCatalogPage(idValue, body, actorId(request)));
}

async function action(request: Request, response: Response, message: string, operation: (id: number, actor: number | null, note?: string) => Promise<Record<string, unknown>>): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  const body = parse(actionSchema, request.body ?? {}, response, 'catalog page action');
  if (!body) return;
  await run(response, message, () => operation(idValue, actorId(request), body.note));
}

export const publishCatalogPageController = (request: Request, response: Response): Promise<void> => action(request, response, 'Catalog page published', publishCatalogPage);
export const unpublishCatalogPageController = (request: Request, response: Response): Promise<void> => action(request, response, 'Catalog page unpublished', unpublishCatalogPage);
export const archiveCatalogPageController = (request: Request, response: Response): Promise<void> => action(request, response, 'Catalog page archived', archiveCatalogPage);

export async function deleteCatalogPageController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  await run(response, 'Catalog page deleted', async () => {
    await deleteCatalogPage(idValue, actorId(request));
    return null;
  });
}

export async function catalogPageSlugAvailableController(request: Request, response: Response): Promise<void> {
  const query = parse(slugSchema, request.query, response, 'slug availability query');
  if (!query) return;
  await run(response, 'Catalog page slug availability retrieved', () => slugAvailable(query.slug, query.excludeId));
}

export async function missingCatalogPagesController(_request: Request, response: Response): Promise<void> {
  await run(response, 'Missing catalog pages retrieved', listMissingCatalogPages);
}

export async function catalogPagePreviewController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  await run(response, 'Catalog page preview retrieved', () => pagePreview(idValue));
}

export async function uploadCatalogPageBannerController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  await run(response, 'Catalog page banner uploaded', () => uploadCatalogPageBanner(idValue, request.file, actorId(request)), 201);
}

export async function deleteCatalogPageBannerController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  await run(response, 'Catalog page banner deleted', async () => {
    await deleteCatalogPageBanner(idValue, actorId(request));
    return null;
  });
}

async function sendBanner(response: Response, file: { storagePath: string; mimeType: string }, isPublic: boolean): Promise<void> {
  response.setHeader('Content-Type', file.mimeType);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', isPublic ? 'public, max-age=300' : 'private, no-store');
  response.sendFile(file.storagePath, { root: resolve(process.cwd(), 'storage', 'public', 'academic-catalog'), dotfiles: 'deny' });
}

export async function publicCatalogBannerController(request: Request, response: Response): Promise<void> {
  try {
    await sendBanner(response, await publicBanner(String(request.params.publicRef)), true);
  } catch (error) {
    if (error instanceof CatalogPageError) {
      fail(response, error.message, error.errors, error.status);
      return;
    }
    throw error;
  }
}

export async function previewCatalogPageBannerController(request: Request, response: Response): Promise<void> {
  const idValue = paramId(request);
  if (!idValue) return fail(response, 'Invalid catalog page id', [{ field: 'id', message: 'A positive catalog page id is required' }], 422);
  try {
    await sendBanner(response, await previewBanner(idValue), false);
  } catch (error) {
    if (error instanceof CatalogPageError) {
      fail(response, error.message, error.errors, error.status);
      return;
    }
    throw error;
  }
}
