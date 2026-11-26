import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok as sendOk } from '../../lib/apiHelpers.js';
import { ConflictError } from '../../lib/errors.js';
import type { LibraryMemberType } from '../../models/library/index.js';
import * as library from '../../services/library/libraryService.js';

const pageSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().optional(),
  status: z.string().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  titleId: z.coerce.number().int().positive().optional(),
});

const id = z.coerce.number().int().positive();
const categorySchema = z.object({ name: z.string().trim().min(1).max(120), description: z.string().nullable().optional() }).strict();
const categoryPatchSchema = z.object({
  version: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().nullable().optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), 'At least one field must be changed.');
const titleSchema = z.object({
  isbn: z.string().trim().max(20).nullable().optional(),
  title: z.string().trim().min(1).max(240),
  authors: z.array(z.string().trim().min(1)).min(1),
  publisher: z.string().trim().max(180).nullable().optional(),
  year: z.number().int().min(0).max(3000).nullable().optional(),
  edition: z.string().trim().max(80).nullable().optional(),
  language: z.string().trim().max(80).nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  subjects: z.array(z.string().trim().min(1)),
  description: z.string().nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
}).strict();
const titlePatchSchema = titleSchema.partial().extend({ version: z.number().int().nonnegative() }).strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'version'), 'At least one field must be changed.');
const copySchema = z.object({
  barcode: z.string().trim().min(1).max(80),
  titleId: z.number().int().positive(),
  shelfLocation: z.string().trim().max(120).nullable().optional(),
  status: z.enum(['AVAILABLE', 'LOST', 'DAMAGED', 'WITHDRAWN']).optional(),
}).strict();
const copyPatchSchema = z.object({
  version: z.number().int().nonnegative(),
  barcode: z.string().trim().min(1).max(80).optional(),
  titleId: z.number().int().positive().optional(),
  shelfLocation: z.string().trim().max(120).nullable().optional(),
  status: z.enum(['AVAILABLE', 'LOST', 'DAMAGED', 'WITHDRAWN']).optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), 'At least one field must be changed.');
const memberSchema = z.discriminatedUnion('memberType', [
  z.object({ memberType: z.literal('STUDENT'), studentId: z.number().int().positive() }).strict(),
  z.object({ memberType: z.literal('STAFF'), hrEmployeeId: z.number().int().positive() }).strict(),
]);
const settingsSchema = z.object({
  version: z.number().int().nonnegative().optional(),
  loanDays: z.number().int().positive().max(365),
  maxLoans: z.number().int().positive().max(100),
  maxRenewals: z.number().int().nonnegative().max(50),
  finePerDay: z.number().nonnegative(),
  fineCap: z.number().nonnegative(),
  unpaidFineThreshold: z.number().nonnegative().optional(),
  overdueBlockDays: z.number().int().nonnegative().max(365),
}).strict();
const issueSchema = z.object({ barcode: z.string().trim().min(1), memberId: z.number().int().positive() }).strict();
const readingListSchema = z.object({
  courseId: z.number().int().positive(),
  titleId: z.number().int().positive(),
  requirementType: z.enum(['REQUIRED', 'RECOMMENDED']),
}).strict();

function serialize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const apiKey = key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
      const serialized = serialize(item);
      return [apiKey, typeof serialized === 'string' && /(amount|finePerDay|fineCap|unpaidFineThreshold)$/i.test(apiKey) && Number.isFinite(Number(serialized)) ? Number(serialized) : serialized];
    }));
  }
  return value;
}

function ok(response: Response, message: string, data: unknown, extra: Record<string, unknown> = {}, status = 200): void {
  sendOk(response, message, serialize(data), extra, status);
}

function parsedPage(request: Request) {
  return pageSchema.parse(request.query);
}

function pagedData(items: unknown[], request: Request) {
  const parsed = parsedPage(request);
  return {
    items,
    page: parsed.page ?? 1,
    pageSize: Math.min(100, parsed.pageSize ?? 25),
  };
}

function requestId(request: Request, key = 'id'): number {
  return id.parse(request.params[key]);
}

function memberContext(request: Request): { roleName: string; userId: number } {
  const userId = request.authenticatedUser?.id;
  const roleName = request.authenticatedRole?.name;
  if (!userId || !roleName) throw new ConflictError('Authenticated member context is unavailable.');
  return { userId, roleName };
}

export async function listCategories(request: Request, response: Response): Promise<void> {
  ok(response, 'Library categories retrieved', pagedData(await library.listCategories(parsedPage(request)), request));
}

export async function createCategory(request: Request, response: Response): Promise<void> {
  ok(response, 'Library category created', await library.createCategory(categorySchema.parse(request.body)), {}, 201);
}

export async function updateCategory(request: Request, response: Response): Promise<void> {
  const body = categoryPatchSchema.parse(request.body);
  const { version, ...values } = body;
  ok(response, 'Library category updated', await library.updateCategory(requestId(request), { version, values }));
}

export async function deleteCategory(request: Request, response: Response): Promise<void> {
  await library.deleteCategory(requestId(request));
  ok(response, 'Library category deleted', null);
}

export async function listTitles(request: Request, response: Response): Promise<void> {
  ok(response, 'Library titles retrieved', pagedData(await library.listTitles(parsedPage(request)), request));
}

export async function getTitle(request: Request, response: Response): Promise<void> {
  ok(response, 'Library title retrieved', await library.getTitle(requestId(request)));
}

export async function createTitle(request: Request, response: Response): Promise<void> {
  ok(response, 'Library title created', await library.createTitle(titleSchema.parse(request.body)), {}, 201);
}

export async function updateTitle(request: Request, response: Response): Promise<void> {
  const body = titlePatchSchema.parse(request.body);
  const { version, ...values } = body;
  ok(response, 'Library title updated', await library.updateTitle(requestId(request), { version, values }));
}

export async function deleteTitle(request: Request, response: Response): Promise<void> {
  await library.deleteTitle(requestId(request));
  ok(response, 'Library title deleted', null);
}

export async function listCopies(request: Request, response: Response): Promise<void> {
  ok(response, 'Library copies retrieved', pagedData(await library.listCopies(parsedPage(request)), request));
}

export async function createCopy(request: Request, response: Response): Promise<void> {
  ok(response, 'Library copy created', await library.createCopy(copySchema.parse(request.body)), {}, 201);
}

export async function updateCopy(request: Request, response: Response): Promise<void> {
  const body = copyPatchSchema.parse(request.body);
  const { version, ...values } = body;
  if (values.status === 'LOST' || values.status === 'DAMAGED') {
    ok(response, 'Library copy status updated', await library.markCopyStatus(requestId(request), values.status, version));
    return;
  }
  ok(response, 'Library copy updated', await library.updateCopy(requestId(request), { version, values }));
}

export async function deleteCopy(request: Request, response: Response): Promise<void> {
  await library.deleteCopy(requestId(request));
  ok(response, 'Library copy deleted', null);
}

export async function listMembers(request: Request, response: Response): Promise<void> {
  ok(response, 'Library members retrieved', pagedData(await library.listMembers(parsedPage(request)), request));
}

export async function createMember(request: Request, response: Response): Promise<void> {
  const body = memberSchema.parse(request.body);
  const input = body.memberType === 'STUDENT'
    ? { memberType: body.memberType as LibraryMemberType, studentId: body.studentId }
    : { memberType: body.memberType as LibraryMemberType, hrEmployeeId: body.hrEmployeeId };
  ok(response, 'Library member created', await library.createMember(input), {}, 201);
}

export async function updateMemberStatus(request: Request, response: Response): Promise<void> {
  const body = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'WITHDRAWN']) }).strict().parse(request.body);
  ok(response, 'Library member status updated', await library.updateMemberStatus(requestId(request, 'memberId'), body.status));
}

export async function saveSettings(request: Request, response: Response): Promise<void> {
  const memberType = z.enum(['STUDENT', 'STAFF']).parse(request.params.memberType);
  const body = settingsSchema.parse(request.body);
  const settings = await library.saveSettings(memberType, {
    member_type: memberType,
    version: body.version,
    loan_days: body.loanDays,
    max_loans: body.maxLoans,
    max_renewals: body.maxRenewals,
    fine_per_day: body.finePerDay,
    fine_cap: body.fineCap,
    unpaid_fine_threshold: body.unpaidFineThreshold,
    overdue_block_days: body.overdueBlockDays,
  });
  ok(response, 'Library settings saved', settings);
}

export async function getSettings(_request: Request, response: Response): Promise<void> {
  ok(response, 'Library settings retrieved', await library.getSettings());
}

export async function issueCopy(request: Request, response: Response): Promise<void> {
  const body = issueSchema.parse(request.body);
  ok(response, 'Library copy issued', await library.issueCopy(body.barcode, body.memberId), {}, 201);
}

export async function returnLoan(request: Request, response: Response): Promise<void> {
  ok(response, 'Library loan returned', await library.returnLoan(requestId(request, 'loanId')));
}

export async function renewLoan(request: Request, response: Response): Promise<void> {
  ok(response, 'Library loan renewed', await library.renewLoan(requestId(request, 'loanId')));
}

export async function reserveTitle(request: Request, response: Response): Promise<void> {
  const body = z.object({ titleId: z.number().int().positive() }).strict().parse(request.body);
  ok(response, 'Library reservation created', await library.reserveTitle(body.titleId, memberContext(request)), {}, 201);
}

export async function studentCatalogue(request: Request, response: Response): Promise<void> {
  ok(response, 'Library catalogue retrieved', pagedData(await library.selfCatalogue(parsedPage(request)), request));
}

export async function publicCatalogue(request: Request, response: Response): Promise<void> {
  ok(response, 'Public library catalogue retrieved', pagedData(await library.publicCatalogue(parsedPage(request)), request));
}

export async function selfLoans(request: Request, response: Response): Promise<void> {
  ok(response, 'Library loans retrieved', await library.selfLoans(memberContext(request)));
}

export async function selfReservations(request: Request, response: Response): Promise<void> {
  ok(response, 'Library reservations retrieved', await library.selfReservations(memberContext(request)));
}

export async function selfFines(request: Request, response: Response): Promise<void> {
  ok(response, 'Library fines retrieved', await library.selfFines(memberContext(request)));
}

export async function selfRenew(request: Request, response: Response): Promise<void> {
  ok(response, 'Library loan renewed', await library.selfRenew(requestId(request, 'loanId'), memberContext(request)));
}

export async function overdueReport(request: Request, response: Response): Promise<void> {
  ok(response, 'Overdue loans retrieved', pagedData(await library.overdueReport(parsedPage(request)), request));
}

export async function mostBorrowed(request: Request, response: Response): Promise<void> {
  ok(response, 'Most borrowed titles retrieved', pagedData(await library.mostBorrowed(parsedPage(request)), request));
}

export async function memberHistory(request: Request, response: Response): Promise<void> {
  ok(response, 'Member loan history retrieved', pagedData(await library.memberHistory(requestId(request, 'memberId'), parsedPage(request)), request));
}

export async function finesSummary(_request: Request, response: Response): Promise<void> {
  ok(response, 'Library fines summary retrieved', await library.finesSummary());
}

export async function studentClearance(request: Request, response: Response): Promise<void> {
  ok(response, 'Library clearance retrieved', await library.getStudentClearance(requestId(request, 'studentId')));
}

export async function accrueFines(_request: Request, response: Response): Promise<void> {
  ok(response, 'Library overdue fine job completed', await library.accrueDailyFines());
}

export async function expireHolds(_request: Request, response: Response): Promise<void> {
  ok(response, 'Library reservation hold expiry job completed', await library.expireReservationHolds());
}

export async function getReadingList(request: Request, response: Response): Promise<void> {
  ok(response, 'Course reading list retrieved', await library.listReadingList(requestId(request, 'courseId')));
}

export async function addReadingListItem(request: Request, response: Response): Promise<void> {
  const body = readingListSchema.parse({ ...request.body, courseId: request.params.courseId });
  ok(response, 'Course reading-list item added', await library.addReadingListItem(body.courseId, body.titleId, body.requirementType), {}, 201);
}

export async function removeReadingListItem(request: Request, response: Response): Promise<void> {
  await library.removeReadingListItem(requestId(request, 'itemId'));
  ok(response, 'Course reading-list item removed', null);
}

export async function cancelReservation(request: Request, response: Response): Promise<void> {
  await library.cancelReservation(requestId(request, 'reservationId'), memberContext(request));
  ok(response, 'Library reservation cancelled', null);
}
