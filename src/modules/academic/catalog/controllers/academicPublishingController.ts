import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, ok, paramId } from '../../../../lib/apiHelpers.js';
import * as publishing from '../services/academicPublishingService.js';
import * as offeringProjection from '../services/academicProgramOfferingProjectionService.js';
import { createOrDedupeLead } from '../../../admissions/applications/services/admissionLeadService.js';
import {
  publicShortCourse,
  publicShortCourses,
  publishedProgramSlugRedirect,
  publishedShortCourseSlugRedirect,
} from '../services/catalogPageService.js';
const id = z.coerce.number().int().positive();
const offering = z.object({ programId: id, intakeSemesterId: id, admissionSessionId: id.optional(), seats: z.coerce.number().int().nonnegative().optional(), applicationOpenDate: z.string().date(), applicationCloseDate: z.string().date(), feeAmount: z.coerce.number().nonnegative().nullable().optional(), mode: z.enum(['ON_CAMPUS', 'HYBRID', 'ONLINE']).default('ON_CAMPUS'), eligibilityText: z.string().max(5000).nullable().optional() }).strict();
const run = async (response: Response, fn: () => Promise<unknown>): Promise<void> => { try { ok(response, 'Academic publishing operation completed', await fn()); } catch (e) { const x = e as { message?: string; status?: number; errors?: unknown[] }; fail(response, x.message ?? 'Academic publishing operation failed', x.errors ?? [], x.status ?? 500); } };
export const listOfferings = (r: Request, s: Response) => run(s, () => offeringProjection.listProjectedOfferings({ status: typeof r.query.status === 'string' ? r.query.status : undefined, programId: r.query.programId ? id.parse(r.query.programId) : undefined, intakeSemesterId: r.query.intakeSemesterId ? id.parse(r.query.intakeSemesterId) : undefined }));
export const getOffering = (r: Request, s: Response) => run(s, () => offeringProjection.getProjectedOffering(paramId(r) ?? 0));
export const saveOffering = (r: Request, s: Response) => { const parsed = offering.safeParse(r.body); if (!parsed.success) return fail(s, 'Invalid program offering', parsed.error.issues); return run(s, () => offeringProjection.saveProjectedOffering(parsed.data, actorId(r) ?? 0, r.params.id ? paramId(r) : undefined)); };
export const transitionOffering = (r: Request, s: Response) => { const parsed = z.object({ status: z.enum(['ACADEMIC_REVIEW', 'MARKETING_REVIEW', 'PUBLISHED', 'CLOSED', 'ARCHIVED']) }).strict().safeParse(r.body); if (!parsed.success) return fail(s, 'Invalid offering transition', parsed.error.issues); return run(s, () => offeringProjection.transitionProjectedOffering(paramId(r) ?? 0, parsed.data.status, actorId(r) ?? 0)); };
export const events = (r: Request, s: Response) => run(s, () => publishing.catalogEvents(paramId(r) ?? 0));
export async function publicList(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(12),
    search: z.string().trim().max(120).optional(),
    faculty: z.string().trim().max(120).optional(),
    degreeLevel: z.string().trim().max(120).optional(),
    intakeTerm: z.string().trim().max(120).optional(),
    duration: z.string().trim().max(120).optional(),
    sort: z.enum(['name', '-name']).default('name'),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid program catalog query', parsed.error.issues, 422);
  try {
    const result = await publishing.publicPrograms(parsed.data);
    ok(response, 'Public programs loaded', result.rows, {
      meta: {
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / parsed.data.pageSize),
      },
    });
  } catch (error) {
    const cause = error as { message?: string; status?: number; errors?: unknown[] };
    fail(response, cause.message ?? 'Unable to load public programs', cause.errors ?? [], cause.status ?? 500);
  }
}
export async function publicShortCourseList(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(120).optional(),
    categoryId: id.optional(),
    departmentId: id.optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid short-course query', parsed.error.issues, 422);
  try {
    const result = await publicShortCourses(parsed.data);
    ok(response, 'Public short courses loaded', result.rows, {
      meta: {
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / parsed.data.pageSize),
      },
    });
  } catch (error) {
    if (error instanceof Error && 'status' in error) {
      fail(response, error.message, [], Number((error as Error & { status: number }).status));
      return;
    }
    throw error;
  }
}

export async function publicShortCourseDetail(request: Request, response: Response): Promise<void> {
  try {
    const redirect = await publishedShortCourseSlugRedirect(String(request.params.slug));
    if (redirect) {
      response.setHeader('Cache-Control', 'public, max-age=300');
      ok(response, 'Published short-course page moved', redirect);
      return;
    }
    await run(response, () => publicShortCourse(String(request.params.slug)));
  } catch (error) {
    if (error instanceof Error && 'status' in error) {
      fail(response, error.message, [], Number((error as Error & { status: number }).status));
      return;
    }
    throw error;
  }
}
export const publicDetail = async (r: Request, s: Response): Promise<void> => {
  try {
    if (/^[1-9]\d*$/.test(String(r.params.slug))) {
      const idRedirect = await publishing.publicProgramIdRedirect(Number(r.params.slug));
      if (idRedirect) {
        s.setHeader('Cache-Control', 'public, max-age=300');
        ok(s, 'Published program page moved', idRedirect);
        return;
      }
    }
    const redirect = await publishedProgramSlugRedirect(String(r.params.slug));
    if (redirect) {
      s.setHeader('Cache-Control', 'public, max-age=300');
      ok(s, 'Published program page moved', redirect);
      return;
    }
    await run(s, () => publishing.publicProgram(String(r.params.slug)));
  } catch (error) {
    if (error instanceof Error && 'status' in error) {
      const status = Number((error as Error & { status: number }).status);
      fail(s, error.message, [], status);
      return;
    }
    throw error;
  }
};
export async function captureLead(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    name: z.string().trim().min(2).max(100),
    email: z.string().email().max(190),
    phone: z.string().trim().min(5).max(30).nullable().optional(),
    message: z.string().trim().min(10).max(2000),
    programId: id,
    intakeId: id,
    consent: z.boolean().optional().default(false),
    source: z.enum(['WEBSITE', 'WALK_IN', 'SOCIAL', 'CAMPAIGN', 'REFERRAL', 'CALL']).optional().default('WEBSITE'),
    utmSource: z.string().trim().max(120).nullable().optional(),
    utmMedium: z.string().trim().max(120).nullable().optional(),
    utmCampaign: z.string().trim().max(120).nullable().optional(),
    utmTerm: z.string().trim().max(120).nullable().optional(),
    utmContent: z.string().trim().max(120).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid program enquiry', parsed.error.issues);
  try {
    const { programName, intakeName, cycleId } = await publishing.publicProgramLeadContext(parsed.data.programId, parsed.data.intakeId);
    const { lead, deduplicated } = await createOrDedupeLead({
      name: parsed.data.name,
      email: parsed.data.email,
      phone: parsed.data.phone,
      message: `Program: ${programName}\nIntake: ${intakeName}\n\n${parsed.data.message}`,
      programInterestId: parsed.data.programId,
      cycleId,
      consent: parsed.data.consent,
      source: parsed.data.source,
      utmSource: parsed.data.utmSource,
      utmMedium: parsed.data.utmMedium,
      utmCampaign: parsed.data.utmCampaign,
      utmTerm: parsed.data.utmTerm,
      utmContent: parsed.data.utmContent,
      actorId: null,
    });
    ok(response, deduplicated ? 'Your inquiry was added to the existing lead' : 'Your program enquiry has been received', { reference: lead.get('reference'), status: lead.get('leadStatus') ?? lead.get('status'), deduplicated }, {}, deduplicated ? 200 : 201);
  } catch (error) {
    const cause = error as { message?: string; status?: number; errors?: unknown[] };
    fail(response, cause.message ?? 'Unable to receive the program enquiry', cause.errors ?? [], cause.status ?? 500);
  }
}
