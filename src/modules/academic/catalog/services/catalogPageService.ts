import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import sanitizeHtml from 'sanitize-html';
import { Op, QueryTypes, type Order, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';
import { publicAdmissionApplyTarget } from './publicAdmissionApplyTarget.js';
import {
  AcademicCatalogPage,
  AcademicCatalogPageBanner,
  AcademicCatalogPageSlugHistory,
  AcademicUnit,
  Course,
  DegreeLevel,
  Department,
  Program,
} from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';

const bannerDirectory = resolve(process.cwd(), 'storage', 'public', 'academic-catalog');
const descriptionSanitizer: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'blockquote', 'code', 'pre', 'a'],
  allowedAttributes: { a: ['href', 'target', 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }, true),
  },
};

export class CatalogPageError extends Error {
  constructor(message: string, public readonly status: number, public readonly errors: unknown[] = []) {
    super(message);
    this.name = 'CatalogPageError';
  }
}

export type CatalogPageContentInput = {
  slug?: string;
  title?: string | null;
  summary?: string | null;
  description?: string | null;
  highlights?: Array<{ title: string; text: string }> | null;
  careerOutcomes?: string[] | null;
  faqs?: Array<{ question: string; answer: string; position: number }> | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  isShortCourse?: boolean;
};

type NormalizedCatalogContent = Partial<Pick<
  AcademicCatalogPage,
  'title' | 'summary' | 'description' | 'highlights' | 'careerOutcomes' | 'faqs' | 'seoTitle' | 'seoDescription'
>>;

export type CatalogPageCreateInput = CatalogPageContentInput & {
  targetType: 'PROGRAM' | 'COURSE';
  targetId: number;
};

export type CatalogPageListInput = {
  page: number;
  pageSize: number;
  search?: string;
  targetType?: 'PROGRAM' | 'COURSE';
  programId?: number;
  courseId?: number;
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  sort?: 'updatedAt' | 'title' | 'slug' | 'status';
  direction?: 'ASC' | 'DESC';
};

type CatalogTarget = Program | Course;
type QueryRow = Record<string, unknown>;

const pageIncludes = [
  { model: Program, as: 'program', attributes: ['id', 'code', 'name', 'shortName'], required: false },
  { model: Course, as: 'course', attributes: ['id', 'code', 'name', 'creditHours', 'isShortCourse'], required: false },
  { model: AcademicCatalogPageBanner, as: 'bannerFile', attributes: ['id', 'publicRef', 'originalName', 'mimeType', 'sizeBytes'], required: false },
];

function fieldError(field: string, message: string, code?: string): Record<string, string> {
  return { field, message, ...(code ? { code } : {}) };
}

function cleanText(value: string | null | undefined): string | null {
  if (value == null) return null;
  return sanitizeHtml(value, { allowedTags: [], allowedAttributes: {} }).trim();
}

function cleanDescription(value: string | null | undefined): string | null {
  if (value == null) return null;
  return sanitizeHtml(value, descriptionSanitizer).trim();
}

function cleanHighlights(value: AcademicCatalogPage['highlights']): AcademicCatalogPage['highlights'] {
  return value?.map((item) => ({
    title: cleanText(item.title) ?? '',
    text: cleanText(item.text) ?? '',
  })) ?? null;
}

function cleanCareerOutcomes(value: AcademicCatalogPage['careerOutcomes']): AcademicCatalogPage['careerOutcomes'] {
  return value?.map((item) => cleanText(item) ?? '') ?? null;
}

function cleanFaqs(value: AcademicCatalogPage['faqs']): AcademicCatalogPage['faqs'] {
  return value?.map((item) => ({
    question: cleanText(item.question) ?? '',
    answer: cleanText(item.answer) ?? '',
    position: item.position,
  })) ?? null;
}

function databaseBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 190)
    .replace(/-+$/g, '');
}

function assertSlug(slug: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 190) {
    throw new CatalogPageError('Invalid catalog page slug', 422, [fieldError('slug', 'Use a URL-safe slug containing lowercase letters, numbers, and hyphens only')]);
  }
}

export function pageCompleteness(page: Pick<AcademicCatalogPage, 'title' | 'slug' | 'summary' | 'description'>): string[] {
  return (['title', 'slug', 'summary', 'description'] as const).filter((field) => {
    const value = page[field];
    return typeof value !== 'string' || value.trim().length === 0;
  });
}

function targetName(target: CatalogTarget): string {
  return String(target.get('name') ?? '');
}

async function findTarget(targetType: 'PROGRAM' | 'COURSE', targetId: number, transaction: Transaction, lock = false): Promise<CatalogTarget> {
  const target = targetType === 'PROGRAM'
    ? await Program.findByPk(targetId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) })
    : await Course.findByPk(targetId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!target) throw new CatalogPageError(`${targetType === 'PROGRAM' ? 'Program' : 'Course'} not found`, 404);
  return target;
}

function validateTarget(targetType: 'PROGRAM' | 'COURSE', target: CatalogTarget, isShortCourse: boolean): void {
  if (targetType === 'PROGRAM' && !target.get('isActive')) {
    throw new CatalogPageError('Program catalog pages require an active program', 422, [fieldError('targetId', 'Select an active program')]);
  }
  if (targetType === 'COURSE' && !isShortCourse) {
    throw new CatalogPageError('Course catalog pages are only available for short courses', 422, [fieldError('isShortCourse', 'Mark the course as a short course before creating its catalog page')]);
  }
}

async function ensureSlugAvailable(slug: string, excludePageId?: number, transaction?: Transaction): Promise<void> {
  assertSlug(slug);
  const [history, current] = await Promise.all([
    AcademicCatalogPageSlugHistory.findOne({ where: { slug }, transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) }),
    AcademicCatalogPage.findOne({ where: { slug }, attributes: ['id'], transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) }),
  ]);
  const historyOwner = history ? Number(history.catalogPageId) : null;
  const currentOwner = current ? Number(current.id) : null;
  if ((historyOwner != null && historyOwner !== excludePageId) || (currentOwner != null && currentOwner !== excludePageId)) {
    throw new CatalogPageError('Catalog page slug is already in use', 409, [fieldError('slug', 'Choose a slug that is not used by a current or previous catalog page', 'SLUG_TAKEN')]);
  }
}

async function chooseSlug(target: CatalogTarget, targetType: 'PROGRAM' | 'COURSE', targetId: number, supplied: string | undefined, transaction: Transaction, excludePageId?: number): Promise<string> {
  if (supplied) {
    assertSlug(supplied);
    await ensureSlugAvailable(supplied, excludePageId, transaction);
    return supplied;
  }
  const base = slugify(targetName(target)) || `${targetType.toLowerCase()}-${targetId}`;
  let candidate = base;
  let suffix = 1;
  while (!(await isSlugAvailable(candidate, excludePageId, transaction))) {
    const tail = `-${targetId}${suffix === 1 ? '' : `-${suffix}`}`;
    candidate = `${base.slice(0, 190 - tail.length).replace(/-+$/g, '')}${tail}`;
    suffix += 1;
  }
  return candidate;
}

async function isSlugAvailable(slug: string, excludePageId?: number, transaction?: Transaction): Promise<boolean> {
  const [history, current] = await Promise.all([
    AcademicCatalogPageSlugHistory.findOne({ where: { slug }, attributes: ['catalogPageId'], transaction }),
    AcademicCatalogPage.findOne({ where: { slug }, attributes: ['id'], transaction }),
  ]);
  return (!history || Number(history.catalogPageId) === excludePageId) && (!current || Number(current.id) === excludePageId);
}

async function recordSlug(page: AcademicCatalogPage, nextSlug: string, actorId: number | null, transaction: Transaction): Promise<void> {
  const oldSlug = String(page.slug);
  if (oldSlug === nextSlug) return;
  await ensureSlugAvailable(nextSlug, Number(page.id), transaction);
  const old = await AcademicCatalogPageSlugHistory.findOne({ where: { slug: oldSlug, catalogPageId: page.id }, transaction, lock: transaction.LOCK.UPDATE });
  if (old) await old.update({ isCurrent: false, actorId }, { transaction });
  else await AcademicCatalogPageSlugHistory.create({ catalogPageId: page.id, slug: oldSlug, isCurrent: false, actorId }, { transaction });
  const next = await AcademicCatalogPageSlugHistory.findOne({ where: { slug: nextSlug }, transaction, lock: transaction.LOCK.UPDATE });
  if (next) await next.update({ isCurrent: true, actorId }, { transaction });
  else await AcademicCatalogPageSlugHistory.create({ catalogPageId: page.id, slug: nextSlug, isCurrent: true, actorId }, { transaction });
}

function eventType(page: AcademicCatalogPage): string {
  return page.targetType === 'PROGRAM' ? 'PROGRAM_PAGE' : 'COURSE_PAGE';
}

async function writePublishingEvent(page: AcademicCatalogPage, fromStatus: string | null, toStatus: string, actorId: number | null, note: string | null, transaction: Transaction): Promise<void> {
  await sequelize.query(
    `INSERT INTO academic_publishing_events (entity_type, entity_id, from_status, to_status, actor_id, note, created_at)
     VALUES (:entityType, :entityId, :fromStatus, :toStatus, :actorId, :note, NOW())`,
    { replacements: { entityType: eventType(page), entityId: page.id, fromStatus, toStatus, actorId, note }, type: QueryTypes.INSERT, transaction },
  );
}

async function loadPage(id: number, transaction?: Transaction): Promise<AcademicCatalogPage> {
  const page = await AcademicCatalogPage.findByPk(id, { include: pageIncludes, transaction });
  if (!page) throw new CatalogPageError('Catalog page not found', 404);
  return page;
}

function bannerUrl(page: AcademicCatalogPage, publicRef: string | null): string | null {
  if (!publicRef) return null;
  return page.status === 'PUBLISHED'
    ? `/api/v1/public/catalog/banners/${publicRef}`
    : `/api/v1/admin/academic/catalog-pages/${page.id}/preview/banner`;
}

function pageDto(page: AcademicCatalogPage): Record<string, unknown> {
  const program = page.get('program') as Program | null;
  const course = page.get('course') as Course | null;
  const banner = page.get('bannerFile') as AcademicCatalogPageBanner | null;
  const target = page.targetType === 'PROGRAM' ? program : course;
  const targetDto = target ? {
    id: Number(target.get('id')),
    code: target.get('code'),
    name: target.get('name'),
    ...(page.targetType === 'PROGRAM' ? { shortName: target.get('shortName') } : { creditHours: target.get('creditHours'), isShortCourse: target.get('isShortCourse') }),
  } : null;
  const publicRef = banner ? String(banner.publicRef) : null;
  return {
    id: Number(page.id),
    targetType: page.targetType,
    targetId: Number(page.targetId),
    target: targetDto,
    slug: page.slug,
    title: page.title,
    summary: cleanText(page.summary),
    description: cleanDescription(page.description),
    highlights: cleanHighlights(page.highlights),
    careerOutcomes: cleanCareerOutcomes(page.careerOutcomes),
    faqs: cleanFaqs(page.faqs),
    bannerFile: banner ? {
      id: Number(banner.id),
      publicRef,
      originalName: banner.originalName,
      mimeType: banner.mimeType,
      sizeBytes: Number(banner.sizeBytes),
      url: bannerUrl(page, publicRef),
    } : null,
    seoTitle: page.seoTitle,
    seoDescription: cleanText(page.seoDescription),
    isShortCourse: page.isShortCourse,
    status: page.status,
    publishedAt: page.publishedAt,
    createdBy: page.createdBy,
    updatedBy: page.updatedBy,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

function normalizedContent(input: CatalogPageContentInput, page?: AcademicCatalogPage): NormalizedCatalogContent {
  const title = input.title === undefined ? page?.title ?? null : cleanText(input.title);
  const summary = input.summary === undefined ? page?.summary ?? null : cleanText(input.summary);
  const description = input.description === undefined ? page?.description ?? null : cleanDescription(input.description);
  const seoTitleInput = input.seoTitle === undefined ? page?.seoTitle ?? null : cleanText(input.seoTitle);
  const seoDescriptionInput = input.seoDescription === undefined ? page?.seoDescription ?? null : cleanText(input.seoDescription);
  const seoTitle = seoTitleInput || title;
  const seoDescription = seoDescriptionInput || summary;
  const result: Record<string, unknown> = {
    ...(input.title !== undefined ? { title } : {}),
    ...(input.summary !== undefined ? { summary } : {}),
    ...(input.description !== undefined ? { description } : {}),
    ...(input.highlights !== undefined ? { highlights: cleanHighlights(input.highlights) } : {}),
    ...(input.careerOutcomes !== undefined ? { careerOutcomes: cleanCareerOutcomes(input.careerOutcomes) } : {}),
    ...(input.faqs !== undefined ? { faqs: cleanFaqs(input.faqs) } : {}),
    ...(input.seoTitle !== undefined || (input.title !== undefined && !page?.seoTitle) ? { seoTitle } : {}),
    ...(input.seoDescription !== undefined || (input.summary !== undefined && !page?.seoDescription) ? { seoDescription } : {}),
  };
  if (typeof description === 'string' && description.length > 20000) {
    throw new CatalogPageError('Catalog page description is too long after sanitization', 422, [fieldError('description', 'Use no more than 20,000 characters of sanitized content')]);
  }
  return result;
}

function completenessErrors(page: Pick<AcademicCatalogPage, 'title' | 'slug' | 'summary' | 'description'>): Record<string, string>[] {
  return pageCompleteness(page).map((field) => fieldError(field, `${field} is required before publishing`, 'REQUIRED'));
}

async function targetForPage(page: AcademicCatalogPage, transaction: Transaction): Promise<CatalogTarget> {
  const target = await findTarget(page.targetType, Number(page.targetId), transaction);
  validateTarget(page.targetType, target, page.isShortCourse && Boolean(target.get('isShortCourse')));
  return target;
}

async function dependents(page: AcademicCatalogPage, transaction: Transaction): Promise<Record<string, unknown>[]> {
  if (page.targetType !== 'PROGRAM') return [];
  return sequelize.query<QueryRow>(
    `SELECT apo.id, p.name AS programName, s.name AS intakeLabel, apo.application_close_date AS applicationCloseDate
     FROM academic_program_offerings apo
     JOIN programs p ON p.id = apo.program_id
     JOIN semesters s ON s.id = apo.intake_semester_id
     WHERE apo.program_id = :programId AND apo.status = 'PUBLISHED'
     ORDER BY s.start_date DESC`,
    { replacements: { programId: page.targetId }, type: QueryTypes.SELECT, transaction },
  );
}

function conflictWithDependents(rows: Record<string, unknown>[]): CatalogPageError {
  return new CatalogPageError('Published program offerings depend on this catalog page', 409, [{
    code: 'PUBLISHED_OFFERINGS_DEPEND',
    message: 'Unpublish or close these offerings before changing this page state',
    offerings: rows,
  }]);
}

export async function listCatalogPages(input: CatalogPageListInput): Promise<{ rows: Record<string, unknown>[]; count: number }> {
  const where: Record<PropertyKey, unknown> = {};
  if (input.status) where.status = input.status;
  if (input.targetType) where.targetType = input.targetType;
  if (input.programId != null) {
    where.targetType = 'PROGRAM';
    where.targetId = input.programId;
  }
  if (input.courseId != null) {
    where.targetType = 'COURSE';
    where.targetId = input.courseId;
  }
  if (input.programId != null && input.courseId != null) where.id = -1;
  if (input.search) {
    const pattern = `%${input.search.trim()}%`;
    where[Op.or] = [
      { title: { [Op.like]: pattern } },
      { slug: { [Op.like]: pattern } },
      { '$program.name$': { [Op.like]: pattern } },
      { '$program.code$': { [Op.like]: pattern } },
      { '$course.name$': { [Op.like]: pattern } },
      { '$course.code$': { [Op.like]: pattern } },
    ];
  }
  const sortFields: Record<NonNullable<CatalogPageListInput['sort']>, string> = {
    updatedAt: 'updatedAt',
    title: 'title',
    slug: 'slug',
    status: 'status',
  };
  const order: Order = [[sortFields[input.sort ?? 'updatedAt'], input.direction ?? 'DESC']];
  const result = await AcademicCatalogPage.findAndCountAll({
    where,
    include: pageIncludes,
    distinct: true,
    order,
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { rows: result.rows.map(pageDto), count: result.count };
}

export async function getCatalogPage(id: number): Promise<Record<string, unknown>> {
  return pageDto(await loadPage(id));
}

export async function createCatalogPage(input: CatalogPageCreateInput, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const target = await findTarget(input.targetType, input.targetId, transaction, true);
    const isShortCourse = input.targetType === 'COURSE'
      ? input.isShortCourse ?? Boolean(target.get('isShortCourse'))
      : false;
    validateTarget(input.targetType, target, isShortCourse);
    if (input.targetType === 'COURSE' && isShortCourse && !target.get('isShortCourse')) {
      await target.update({ isShortCourse: true, updatedBy: actorId }, { transaction });
    }
    const slug = await chooseSlug(target, input.targetType, input.targetId, input.slug, transaction);
    const content = normalizedContent(input);
    const page = await AcademicCatalogPage.create({
      targetType: input.targetType,
      targetId: input.targetId,
      slug,
      title: content.title ?? null,
      summary: content.summary ?? null,
      description: content.description ?? null,
      highlights: input.highlights ?? null,
      careerOutcomes: input.careerOutcomes ?? null,
      faqs: input.faqs ?? null,
      seoTitle: content.seoTitle ?? null,
      seoDescription: content.seoDescription ?? null,
      isShortCourse,
      status: 'DRAFT',
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    await AcademicCatalogPageSlugHistory.create({ catalogPageId: page.id, slug, isCurrent: true, actorId }, { transaction });
    await writePublishingEvent(page, null, 'DRAFT', actorId, null, transaction);
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_CREATED', 'AcademicCatalogPage', Number(page.id), { targetType: page.targetType, targetId: page.targetId }, transaction);
    return pageDto(await loadPage(Number(page.id), transaction));
  });
}

export async function updateCatalogPage(id: number, input: CatalogPageContentInput, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status === 'ARCHIVED') throw new CatalogPageError('Archived catalog pages cannot be edited', 409);
    if (input.isShortCourse === false) throw new CatalogPageError('Course catalog pages must remain marked as short courses', 422, [fieldError('isShortCourse', 'A course catalog page must have isShortCourse set to true')]);
    if (page.targetType === 'PROGRAM' && input.isShortCourse !== undefined) throw new CatalogPageError('isShortCourse is only valid for course pages', 422, [fieldError('isShortCourse', 'Remove isShortCourse from program page changes')]);
    if (page.targetType === 'COURSE' && input.isShortCourse === true) {
      await Course.update({ isShortCourse: true, updatedBy: actorId }, { where: { id: page.targetId }, transaction });
      await page.update({ isShortCourse: true }, { transaction });
    }
    const nextSlug = input.slug === undefined ? page.slug : await chooseSlug(
      await findTarget(page.targetType, Number(page.targetId), transaction, true),
      page.targetType,
      Number(page.targetId),
      input.slug,
      transaction,
      Number(page.id),
    );
    const content = normalizedContent(input, page);
    const next: Pick<AcademicCatalogPage, 'title' | 'slug' | 'summary' | 'description'> = {
      title: content.title === undefined ? page.title : content.title,
      slug: nextSlug,
      summary: content.summary === undefined ? page.summary : content.summary,
      description: content.description === undefined ? page.description : content.description,
    };
    if (page.status === 'PUBLISHED') {
      const missing = completenessErrors(next);
      if (missing.length) throw new CatalogPageError('A published catalog page must remain complete', 422, missing);
    }
    if (input.slug !== undefined) await recordSlug(page, nextSlug, actorId, transaction);
    await page.update({ ...content, ...(input.slug !== undefined ? { slug: nextSlug } : {}), updatedBy: actorId }, { transaction });
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_UPDATED', 'AcademicCatalogPage', id, { changedFields: Object.keys(input) }, transaction);
    return pageDto(await loadPage(id, transaction));
  });
}

export async function publishCatalogPage(id: number, actorId: number | null, note?: string): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status !== 'DRAFT') throw new CatalogPageError('Only draft catalog pages can be published', 409);
    const errors = completenessErrors(page);
    if (errors.length) throw new CatalogPageError('Catalog page is incomplete', 422, errors);
    await targetForPage(page, transaction);
    const previousStatus = page.status;
    await page.update({ status: 'PUBLISHED', publishedAt: new Date(), updatedBy: actorId }, { transaction });
    await writePublishingEvent(page, previousStatus, 'PUBLISHED', actorId, note?.trim() || null, transaction);
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_PUBLISHED', 'AcademicCatalogPage', id, { slug: page.slug }, transaction);
    return pageDto(await loadPage(id, transaction));
  });
}

export async function unpublishCatalogPage(id: number, actorId: number | null, note?: string): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status !== 'PUBLISHED') throw new CatalogPageError('Only published catalog pages can be unpublished', 409);
    const blockingOfferings = await dependents(page, transaction);
    if (blockingOfferings.length) throw conflictWithDependents(blockingOfferings);
    await page.update({ status: 'DRAFT', publishedAt: null, updatedBy: actorId }, { transaction });
    await writePublishingEvent(page, 'PUBLISHED', 'DRAFT', actorId, note?.trim() || null, transaction);
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_UNPUBLISHED', 'AcademicCatalogPage', id, { slug: page.slug }, transaction);
    return pageDto(await loadPage(id, transaction));
  });
}

export async function archiveCatalogPage(id: number, actorId: number | null, note?: string): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status === 'ARCHIVED') throw new CatalogPageError('Catalog page is already archived', 409);
    if (page.status === 'PUBLISHED') {
      const blockingOfferings = await dependents(page, transaction);
      if (blockingOfferings.length) throw conflictWithDependents(blockingOfferings);
    }
    const previousStatus = page.status;
    await page.update({ status: 'ARCHIVED', publishedAt: null, updatedBy: actorId }, { transaction });
    await writePublishingEvent(page, previousStatus, 'ARCHIVED', actorId, note?.trim() || null, transaction);
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_ARCHIVED', 'AcademicCatalogPage', id, { slug: page.slug }, transaction);
    return pageDto(await loadPage(id, transaction));
  });
}

export async function deleteCatalogPage(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status !== 'DRAFT') throw new CatalogPageError('Only draft catalog pages can be deleted', 409);
    const banner = page.bannerFileId ? await AcademicCatalogPageBanner.findByPk(page.bannerFileId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    await audit(actorId, 'ACADEMIC_CATALOG_PAGE_DELETED', 'AcademicCatalogPage', id, { slug: page.slug }, transaction);
    await page.destroy({ transaction });
    if (banner) {
      await AcademicCatalogPageBanner.destroy({ where: { id: banner.id }, transaction });
      transaction.afterCommit(async () => removeStoredBanner(String(banner.storagePath)));
    }
  });
}

export async function slugAvailable(slug: string, excludeId?: number): Promise<{ available: boolean }> {
  assertSlug(slug);
  return { available: await isSlugAvailable(slug, excludeId) };
}

export async function listMissingCatalogPages(): Promise<Record<string, unknown>> {
  const [programs, shortCourses, offeringsInReviewWithoutPublishedPage] = await Promise.all([
    sequelize.query<QueryRow>(
      `SELECT p.id, p.code, p.name, p.short_name AS shortName
       FROM programs p
       WHERE p.is_active = 1 AND NOT EXISTS (
         SELECT 1 FROM academic_catalog_pages cp WHERE cp.target_type = 'PROGRAM' AND cp.target_id = p.id
       )
       ORDER BY p.name`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<QueryRow>(
      `SELECT c.id, c.code, c.name, c.credit_hours AS creditHours
       FROM courses c
       WHERE c.is_active = 1 AND c.is_short_course = 1 AND NOT EXISTS (
         SELECT 1 FROM academic_catalog_pages cp WHERE cp.target_type = 'COURSE' AND cp.target_id = c.id
       )
       ORDER BY c.name`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<QueryRow>(
      `SELECT DISTINCT p.id AS programId, p.code, p.name, apo.status
       FROM academic_program_offerings apo
       JOIN programs p ON p.id = apo.program_id
       WHERE apo.status IN ('ACADEMIC_REVIEW', 'MARKETING_REVIEW') AND NOT EXISTS (
         SELECT 1 FROM academic_catalog_pages cp
         WHERE cp.target_type = 'PROGRAM' AND cp.target_id = p.id AND cp.status = 'PUBLISHED'
       )
       ORDER BY p.name`,
      { type: QueryTypes.SELECT },
    ),
  ]);
  return { programs, shortCourses, offeringsInReviewWithoutPublishedPage };
}

export async function pagePreview(id: number): Promise<Record<string, unknown>> {
  const page = await loadPage(id);
  const common = {
    slug: page.slug,
    title: cleanText(page.title),
    summary: cleanText(page.summary),
    description: cleanDescription(page.description),
    highlights: cleanHighlights(page.highlights),
    careerOutcomes: cleanCareerOutcomes(page.careerOutcomes),
    faqs: cleanFaqs(page.faqs),
    bannerUrl: bannerUrl(page, (page.get('bannerFile') as AcademicCatalogPageBanner | null)?.publicRef ?? null),
    seoTitle: page.seoTitle,
    seoDescription: cleanText(page.seoDescription),
  };
  if (page.targetType === 'COURSE') {
    const course = await Course.findByPk(page.targetId);
    if (!course) throw new CatalogPageError('Course not found', 404);
    return {
      targetType: 'COURSE',
      ...common,
      course: { code: course.code, name: course.name, creditHours: course.creditHours, courseType: course.courseType },
    };
  }

  const program = await Program.findByPk(page.targetId);
  if (!program) throw new CatalogPageError('Program not found', 404);
  const department = await Department.findByPk(program.departmentId);
  const faculty = department?.academicUnitId ? await AcademicUnit.findByPk(department.academicUnitId) : null;
  const degreeLevel = program.degreeLevelId ? await DegreeLevel.findByPk(program.degreeLevelId) : null;
  const intakes = await sequelize.query<QueryRow>(
    `SELECT s.name AS intakeLabel, apo.mode, apo.application_close_date AS applicationCloseDate,
            apo.fee_amount AS feeAmount, apo.eligibility_text AS eligibilityText,
            (COALESCE((SELECT SUM(pas.available_seats)
              FROM program_admission_sessions pas
              WHERE pas.program_id = apo.program_id
                AND pas.admission_session_id = COALESCE(
                  apo.admission_session_id,
                  (SELECT MIN(cycle.id) FROM admission_sessions cycle
                   WHERE cycle.intake_semester_id = apo.intake_semester_id
                   HAVING COUNT(*) = 1)
                )), 0) > 0 AND apo.application_close_date >= CURRENT_DATE()) AS hasSeats
     FROM academic_program_offerings apo
     JOIN semesters s ON s.id = apo.intake_semester_id
     WHERE apo.program_id = :programId AND apo.status = 'PUBLISHED'
     ORDER BY s.start_date DESC`,
    { replacements: { programId: program.id }, type: QueryTypes.SELECT },
  );
  const curriculumOverview = await buildPublicCurriculumOverview(Number(program.id));
  const apply = await publicAdmissionApplyTarget(Number(program.id));
  const feeAmounts = intakes.map((intake) => Number(intake.feeAmount)).filter(Number.isFinite);
  return {
    targetType: 'PROGRAM',
    ...common,
    keyFacts: {
      duration: program.duration,
      creditHours: program.totalCreditHours ?? program.creditHours,
      feeSummary: feeAmounts.length ? { minimum: Math.min(...feeAmounts), maximum: Math.max(...feeAmounts) } : null,
      deadline: intakes.map((intake) => intake.applicationCloseDate).filter(Boolean).sort().at(-1) ?? null,
      hasSeats: intakes.some((intake) => databaseBoolean(intake.hasSeats)),
    },
    intakes: intakes.map((intake) => ({
      intakeLabel: intake.intakeLabel,
      mode: intake.mode,
      applicationCloseDate: intake.applicationCloseDate,
      feeAmount: intake.feeAmount,
      eligibility: cleanText(String(intake.eligibilityText ?? '')) || null,
      requiredDocuments: null,
      scholarshipNotes: null,
      hasSeats: databaseBoolean(intake.hasSeats),
      publicRef: null,
    })),
    curriculumOverview,
    faculty: faculty?.name ?? null,
    department: department?.name ?? null,
    degreeLevel: degreeLevel?.name ?? null,
    ...apply,
  };
}

export async function buildPublicCurriculumOverview(programId: number): Promise<Record<string, unknown> | null> {
  const rows = await sequelize.query<QueryRow>(
    `SELECT cs.semester_number AS semesterNumber, cs.name AS semesterName,
            c.code, c.name AS title, COALESCE(cc.credits_override, c.credit_hours) AS creditHours,
            CASE WHEN cc.is_mandatory = 0 OR cc.elective_group_id IS NOT NULL
                       OR cc.classification IN ('ELECTIVE', 'DOMAIN_ELECTIVE')
                 THEN 'ELECTIVE' ELSE 'REQUIRED' END AS requirementType,
            cs.minimum_credits AS minimumCredits, cs.maximum_credits AS maximumCredits
     FROM curricula cu
     JOIN curriculum_versions cv ON cv.curriculum_id = cu.id
     JOIN curriculum_semesters cs ON cs.curriculum_version_id = cv.id
     JOIN curriculum_courses cc ON cc.curriculum_semester_id = cs.id
     JOIN courses c ON c.id = cc.course_id
     WHERE cu.program_id = :programId AND cu.is_active = 1
       AND cv.status IN ('APPROVED', 'PUBLISHED')
       AND (cv.effective_until IS NULL OR cv.effective_until >= CURRENT_DATE())
       AND cv.id = (
         SELECT latest_cv.id FROM curriculum_versions latest_cv
         WHERE latest_cv.curriculum_id = cu.id AND latest_cv.status IN ('APPROVED', 'PUBLISHED')
           AND (latest_cv.effective_until IS NULL OR latest_cv.effective_until >= CURRENT_DATE())
         ORDER BY latest_cv.effective_from DESC, latest_cv.version_number DESC
         LIMIT 1
       )
     ORDER BY cs.semester_number, cc.display_order, c.code`,
    { replacements: { programId }, type: QueryTypes.SELECT },
  );
  if (!rows.length) return null;
  const semesters = new Map<number, {
    semesterNumber: number;
    name: string;
    minimumCredits: number;
    maximumCredits: number;
    courses: Array<Record<string, unknown>>;
    totalCreditHours: number;
  }>();
  for (const row of rows) {
    const semesterNumber = Number(row.semesterNumber);
    let semester = semesters.get(semesterNumber);
    if (!semester) {
      semester = {
        semesterNumber,
        name: String(row.semesterName),
        minimumCredits: Number(row.minimumCredits),
        maximumCredits: Number(row.maximumCredits),
        courses: [],
        totalCreditHours: 0,
      };
      semesters.set(semesterNumber, semester);
    }
    const creditHours = Number(row.creditHours);
    semester.courses.push({
      code: String(row.code),
      title: String(row.title),
      creditHours,
      requirementType: String(row.requirementType),
    });
    if (String(row.requirementType) === 'REQUIRED') semester.totalCreditHours += creditHours;
  }
  const values = [...semesters.values()];
  return {
    semesters: values,
    totals: {
      creditHours: values.reduce((total, semester) => total + semester.totalCreditHours, 0),
      courseCount: values.reduce((total, semester) => total + semester.courses.length, 0),
    },
  };
}

export async function publishedProgramSlugRedirect(slug: string): Promise<{ redirectTo: string } | null> {
  const historicalSlug = await AcademicCatalogPageSlugHistory.findOne({
    where: { slug, isCurrent: false },
    include: [{ model: AcademicCatalogPage, as: 'catalogPage', attributes: ['slug', 'status', 'targetType'] }],
  });
  if (!historicalSlug) return null;
  const page = historicalSlug.get('catalogPage') as AcademicCatalogPage | null;
  if (!page || page.status !== 'PUBLISHED' || page.targetType !== 'PROGRAM') return null;
  return { redirectTo: page.slug };
}

export async function publishedShortCourseSlugRedirect(slug: string): Promise<{ redirectTo: string } | null> {
  const historicalSlug = await AcademicCatalogPageSlugHistory.findOne({
    where: { slug, isCurrent: false },
    include: [{
      model: AcademicCatalogPage,
      as: 'catalogPage',
      attributes: ['slug', 'status', 'targetType', 'isShortCourse'],
      include: [{ model: Course, as: 'course', attributes: ['status', 'isActive', 'isShortCourse'] }],
    }],
  });
  if (!historicalSlug) return null;
  const page = historicalSlug.get('catalogPage') as AcademicCatalogPage | null;
  const course = page?.get('course') as Course | null;
  if (!page || page.status !== 'PUBLISHED' || page.targetType !== 'COURSE' || !page.isShortCourse
    || !course || course.status !== 'ACTIVE' || !course.isActive || !course.isShortCourse) {
    return null;
  }
  return { redirectTo: page.slug };
}

export type PublicShortCourseListInput = {
  page: number;
  pageSize: number;
  search?: string;
  categoryId?: number;
  departmentId?: number;
};

function publicShortCourseDto(row: QueryRow): Record<string, unknown> {
  const publicRef = row.bannerPublicRef ? String(row.bannerPublicRef) : null;
  return {
    slug: String(row.slug),
    title: cleanText(String(row.title ?? '')),
    summary: cleanText(row.summary == null ? null : String(row.summary)),
    description: cleanDescription(row.description == null ? null : String(row.description)),
    highlights: cleanHighlights(parseJsonAttribute(row.highlights as AcademicCatalogPage['highlights'] | string | null) ?? null),
    careerOutcomes: cleanCareerOutcomes(parseJsonAttribute(row.careerOutcomes as AcademicCatalogPage['careerOutcomes'] | string | null) ?? null),
    faqs: cleanFaqs(parseJsonAttribute(row.faqs as AcademicCatalogPage['faqs'] | string | null) ?? null),
    bannerUrl: publicRef ? `/api/v1/public/catalog/banners/${publicRef}` : null,
    seoTitle: cleanText(row.seoTitle == null ? null : String(row.seoTitle)),
    seoDescription: cleanText(row.seoDescription == null ? null : String(row.seoDescription)),
    course: {
      code: String(row.courseCode),
      name: String(row.courseName),
      creditHours: Number(row.creditHours),
      courseType: String(row.courseType),
      category: row.categoryName == null ? null : String(row.categoryName),
      department: row.departmentName == null ? null : String(row.departmentName),
    },
  };
}

const publicShortCourseJoins = `
  FROM academic_catalog_pages cp
  JOIN courses c ON c.id = cp.target_id
  LEFT JOIN course_categories category ON category.id = c.category_id
  LEFT JOIN departments department ON department.id = c.department_id`;
const publicShortCourseFilters = `
  WHERE cp.target_type = 'COURSE' AND cp.status = 'PUBLISHED' AND cp.is_short_course = 1
    AND c.is_short_course = 1 AND c.is_active = 1 AND c.status = 'ACTIVE'
    AND (:search IS NULL OR cp.title LIKE :search OR cp.summary LIKE :search OR cp.description LIKE :search
      OR c.name LIKE :search OR c.code LIKE :search)
    AND (:categoryId IS NULL OR c.category_id = :categoryId)
    AND (:departmentId IS NULL OR c.department_id = :departmentId)`;

export async function publicShortCourses(input: PublicShortCourseListInput): Promise<{
  rows: Array<Record<string, unknown>>;
  total: number;
}> {
  const replacements = {
    search: input.search ? `%${input.search}%` : null,
    categoryId: input.categoryId ?? null,
    departmentId: input.departmentId ?? null,
  };
  const [countRows, rows] = await Promise.all([
    sequelize.query<QueryRow>(
      `SELECT COUNT(*) AS total ${publicShortCourseJoins} ${publicShortCourseFilters}`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<QueryRow>(
      `SELECT cp.slug, cp.title, cp.summary, cp.description, cp.highlights,
              cp.career_outcomes AS careerOutcomes, cp.faqs, cp.seo_title AS seoTitle,
              cp.seo_description AS seoDescription, banner.public_ref AS bannerPublicRef,
              c.code AS courseCode, c.name AS courseName, c.credit_hours AS creditHours,
              c.course_type AS courseType, category.name AS categoryName, department.name AS departmentName
       ${publicShortCourseJoins}
       LEFT JOIN academic_catalog_page_banners banner ON banner.id = cp.banner_file_id
       ${publicShortCourseFilters}
       ORDER BY cp.title, cp.slug
       LIMIT :limit OFFSET :offset`,
      {
        replacements: { ...replacements, limit: input.pageSize, offset: (input.page - 1) * input.pageSize },
        type: QueryTypes.SELECT,
      },
    ),
  ]);
  return {
    rows: rows.map(publicShortCourseDto),
    total: Number(countRows[0]?.total ?? 0),
  };
}

export async function publicShortCourse(slug: string): Promise<Record<string, unknown>> {
  const rows = await sequelize.query<QueryRow>(
    `SELECT cp.slug, cp.title, cp.summary, cp.description, cp.highlights,
            cp.career_outcomes AS careerOutcomes, cp.faqs, cp.seo_title AS seoTitle,
            cp.seo_description AS seoDescription, banner.public_ref AS bannerPublicRef,
            c.code AS courseCode, c.name AS courseName, c.credit_hours AS creditHours,
            c.course_type AS courseType, category.name AS categoryName, department.name AS departmentName
     ${publicShortCourseJoins}
     LEFT JOIN academic_catalog_page_banners banner ON banner.id = cp.banner_file_id
     ${publicShortCourseFilters}
     AND cp.slug = :slug`,
    {
      replacements: { search: null, categoryId: null, departmentId: null, slug },
      type: QueryTypes.SELECT,
    },
  );
  if (!rows[0]) throw new CatalogPageError('Published short course not found', 404);
  return publicShortCourseDto(rows[0]);
}

export async function publicBanner(publicRef: string): Promise<{ storagePath: string; mimeType: string }> {
  const banner = await AcademicCatalogPageBanner.findOne({ where: { publicRef }, attributes: ['id', 'storagePath', 'mimeType'] });
  if (!banner) throw new CatalogPageError('Catalog banner not found', 404);
  const page = await AcademicCatalogPage.findOne({ where: { bannerFileId: banner.id, status: 'PUBLISHED' }, attributes: ['id'] });
  if (!page) throw new CatalogPageError('Catalog banner not found', 404);
  return { storagePath: String(banner.storagePath), mimeType: String(banner.mimeType) };
}

export async function previewBanner(pageId: number): Promise<{ storagePath: string; mimeType: string }> {
  const page = await AcademicCatalogPage.findByPk(pageId, { attributes: ['id', 'bannerFileId'] });
  if (!page) throw new CatalogPageError('Catalog page not found', 404);
  if (!page.bannerFileId) throw new CatalogPageError('Catalog page has no banner', 404);
  const banner = await AcademicCatalogPageBanner.findByPk(page.bannerFileId, { attributes: ['storagePath', 'mimeType'] });
  if (!banner) throw new CatalogPageError('Catalog page has no banner', 404);
  return { storagePath: String(banner.storagePath), mimeType: String(banner.mimeType) };
}

function validImageSignature(mimeType: string, buffer: Buffer): boolean {
  if (mimeType === 'image/jpeg') return buffer.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (mimeType === 'image/png') return buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (mimeType === 'image/webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function safeStoredPath(fileName: string): string {
  const path = resolve(bannerDirectory, fileName);
  if (!path.startsWith(`${bannerDirectory}${sep}`)) throw new CatalogPageError('Invalid banner storage path', 500);
  return path;
}

async function removeStoredBanner(fileName: string): Promise<void> {
  try {
    await unlink(safeStoredPath(fileName));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
}

export async function uploadCatalogPageBanner(pageId: number, file: Express.Multer.File | undefined, actorId: number | null): Promise<Record<string, unknown>> {
  if (!file) throw new CatalogPageError('Select a JPEG, PNG, or WebP banner file', 400);
  if (!validImageSignature(file.mimetype, file.buffer)) {
    throw new CatalogPageError('The uploaded banner does not match its declared image type', 422, [fieldError('file', 'Upload a valid JPEG, PNG, or WebP image')]);
  }
  const extension = file.mimetype === 'image/jpeg' ? '.jpg' : file.mimetype === 'image/png' ? '.png' : '.webp';
  const storagePath = `${randomUUID()}${extension}`;
  await mkdir(bannerDirectory, { recursive: true });
  await writeFile(safeStoredPath(storagePath), file.buffer, { flag: 'wx' });
  try {
    const result = await sequelize.transaction(async (transaction) => {
      const page = await AcademicCatalogPage.findByPk(pageId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!page) throw new CatalogPageError('Catalog page not found', 404);
      if (page.status === 'ARCHIVED') throw new CatalogPageError('Archived catalog pages cannot receive a banner', 409);
      const previousBanner = page.bannerFileId
        ? await AcademicCatalogPageBanner.findByPk(page.bannerFileId, { transaction, lock: transaction.LOCK.UPDATE })
        : null;
      const banner = await AcademicCatalogPageBanner.create({
        publicRef: randomUUID(),
        originalName: file.originalname.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || `banner${extension}`,
        storagePath,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        uploadedBy: actorId,
      }, { transaction });
      await page.update({ bannerFileId: banner.id, updatedBy: actorId }, { transaction });
      if (previousBanner) await AcademicCatalogPageBanner.destroy({ where: { id: previousBanner.id }, transaction });
      await audit(actorId, 'ACADEMIC_CATALOG_BANNER_UPLOADED', 'AcademicCatalogPage', pageId, { mimeType: file.mimetype, sizeBytes: file.size }, transaction);
      return { result: pageDto(await loadPage(pageId, transaction)), previousStoragePath: previousBanner ? String(previousBanner.storagePath) : null };
    });
    if (result.previousStoragePath) await removeStoredBanner(result.previousStoragePath);
    return result.result;
  } catch (error) {
    try {
      await removeStoredBanner(storagePath);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Catalog banner upload failed and the new file could not be removed');
    }
    throw error;
  }
}

export async function deleteCatalogPageBanner(pageId: number, actorId: number | null): Promise<void> {
  let storagePath: string | null = null;
  await sequelize.transaction(async (transaction) => {
    const page = await AcademicCatalogPage.findByPk(pageId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!page) throw new CatalogPageError('Catalog page not found', 404);
    if (page.status === 'ARCHIVED') throw new CatalogPageError('Archived catalog pages cannot have their banner changed', 409);
    if (!page.bannerFileId) throw new CatalogPageError('Catalog page has no banner', 404);
    const banner = await AcademicCatalogPageBanner.findByPk(page.bannerFileId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!banner) throw new CatalogPageError('Catalog page has no banner', 404);
    storagePath = String(banner.storagePath);
    await page.update({ bannerFileId: null, updatedBy: actorId }, { transaction });
    await AcademicCatalogPageBanner.destroy({ where: { id: banner.id }, transaction });
    await audit(actorId, 'ACADEMIC_CATALOG_BANNER_DELETED', 'AcademicCatalogPage', pageId, {}, transaction);
  });
  if (storagePath) await removeStoredBanner(storagePath);
}

export async function isCatalogPageSlugRedirect(slug: string): Promise<boolean> {
  const row = await AcademicCatalogPageSlugHistory.findOne({
    where: { slug, isCurrent: false },
    attributes: ['id'],
  });
  return Boolean(row);
}
