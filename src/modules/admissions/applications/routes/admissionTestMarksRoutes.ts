import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  AdmissionTestMarksError,
  approveAmendment,
  importMarks,
  lockSession,
  marksGrid,
  mismatches,
  publishTest,
  requestAmendment,
  resolveMismatch,
  saveMarkEntry,
  testStatistics,
  verifySession,
} from '../services/admissionTestMarksService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const idSchema = z.coerce.number().int().positive();

function actorId(request: Request): number | null { return request.authenticatedUser?.id ?? null; }
function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionTestMarksError) { response.status(error.status).json({ success: false, message: error.message, errors: error.errors }); return; }
  if (error instanceof z.ZodError) { response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) }); return; }
  next(error);
}
async function mutate(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>, status = 200) {
  const transaction = await sequelize.transaction();
  try { const data = await work(transaction); await transaction.commit(); response.status(status).json({ success: true, message: 'Request completed.', data }); }
  catch (error) { await transaction.rollback(); sendError(response, next, error); }
}

const entryRow = z.object({
  rollNumber: z.string().trim().min(1).max(40),
  marks: z.number().min(0).nullable(),
  isAbsent: z.boolean().optional(),
}).strict();
const entrySchema = z.object({ gridVersion: z.string().length(64), rows: z.array(entryRow).min(1).max(1000) }).strict();

router.get('/admin/admissions/test-sessions/:sessionId/marks-grid', requirePermission('admission.test_marks.view'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try { response.json({ success: true, message: 'Marks grid retrieved.', data: await marksGrid(sessionId.data) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/entry1', requirePermission('admission.test_marks.entry'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = entrySchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Entry 1 saved.', data: await saveMarkEntry(sessionId.data, 'ENTRY1', parsed.data.rows, parsed.data.gridVersion, actorId(request)) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/entry2', requirePermission('admission.test_marks.entry'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = entrySchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Entry 2 saved.', data: await saveMarkEntry(sessionId.data, 'ENTRY2', parsed.data.rows, parsed.data.gridVersion, actorId(request)) }); }
  catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/test-sessions/:sessionId/marks/mismatches', requirePermission('admission.test_marks.verify'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try { response.json({ success: true, message: 'Marks mismatches retrieved.', data: await mismatches(sessionId.data) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/mismatches/:rollNumber/resolve', requirePermission('admission.test_marks.verify'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = z.object({ marks: z.number().min(0).nullable(), isAbsent: z.boolean().optional().default(false) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => resolveMismatch(sessionId.data, String(request.params.rollNumber), parsed.data.marks, parsed.data.isAbsent, actorId(request)));
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/verify', requirePermission('admission.test_marks.verify'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  await mutate(response, next, async () => verifySession(sessionId.data, actorId(request)));
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/lock', requirePermission('admission.test_marks.lock'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  await mutate(response, next, async () => lockSession(sessionId.data, actorId(request)));
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/amendments', requirePermission('admission.test_marks.amend'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = z.object({ rollNumber: z.string().trim().min(1).max(40), newMarks: z.number().min(0).nullable(), newIsAbsent: z.boolean().optional().default(false), reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => requestAmendment(sessionId.data, parsed.data.rollNumber, parsed.data.newMarks, parsed.data.newIsAbsent, parsed.data.reason, actorId(request)), 201);
});

router.post('/admin/admissions/test-mark-amendments/:amendmentId/approve', requirePermission('admission.test_marks.amend_approve'), async (request, response, next) => {
  const amendmentId = idSchema.safeParse(request.params.amendmentId);
  if (!amendmentId.success) { sendError(response, next, amendmentId.error); return; }
  await mutate(response, next, async () => approveAmendment(amendmentId.data, actorId(request)));
});

router.post('/admin/admissions/test-sessions/:sessionId/marks/import', requirePermission('admission.test_marks.entry'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = z.object({ gridVersion: z.string().length(64), rows: z.array(entryRow).min(1).max(1000) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Marks import completed.', data: await importMarks(sessionId.data, parsed.data.rows, parsed.data.gridVersion, actorId(request)) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/tests/:testId/results/publish', requirePermission('admission.test_marks.publish'), async (request, response, next) => {
  const testId = idSchema.safeParse(request.params.testId);
  if (!testId.success) { sendError(response, next, testId.error); return; }
  const parsed = z.object({ published: z.boolean() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => publishTest(testId.data, parsed.data.published, actorId(request)));
});

router.get('/admin/admissions/test-sessions/:sessionId/marks/statistics', requirePermission('admission.test_marks.view'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try { response.json({ success: true, message: 'Test marks statistics retrieved.', data: await testStatistics(sessionId.data) }); }
  catch (error) { sendError(response, next, error); }
});

export default router;
