import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { AdmissionInterviewError, commitShortlist, consolidatedResults, generateSlots, previewShortlist, savePanelScore } from '../services/admissionInterviewService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const idSchema = z.coerce.number().int().positive();

function actorId(request: Request): number | null { return request.authenticatedUser?.id ?? null; }
function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionInterviewError) { response.status(error.status).json({ success: false, message: error.message, errors: error.errors }); return; }
  if (error instanceof z.ZodError) { response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) }); return; }
  next(error);
}
async function mutate(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>, status = 200) {
  const transaction = await sequelize.transaction();
  try { const data = await work(transaction); await transaction.commit(); response.status(status).json({ success: true, message: 'Request completed.', data }); }
  catch (error) { await transaction.rollback(); sendError(response, next, error); }
}

const ruleSchema = z.object({
  testId: idSchema.nullable(),
  minimumTestMarks: z.number().min(0).nullable().optional(),
  topN: z.number().int().positive().nullable().optional(),
}).strict();

router.post('/admin/admissions/interviews/shortlist/preview', requirePermission('admission.interview.view'), async (request, response, next) => {
  const parsed = z.object({ cycleId: idSchema, programOfferingId: idSchema, ...ruleSchema.shape }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  try { response.json({ success: true, message: 'Interview shortlist preview.', data: await previewShortlist(parsed.data.cycleId, parsed.data.programOfferingId, { testId: parsed.data.testId, minimumTestMarks: parsed.data.minimumTestMarks ?? null, topN: parsed.data.topN ?? null }) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/interviews/shortlist/commit', requirePermission('admission.interview.create'), async (request, response, next) => {
  const parsed = z.object({ cycleId: idSchema, programOfferingId: idSchema, ...ruleSchema.shape }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => commitShortlist(parsed.data.cycleId, parsed.data.programOfferingId, { testId: parsed.data.testId, minimumTestMarks: parsed.data.minimumTestMarks ?? null, topN: parsed.data.topN ?? null }, actorId(request)), 201);
});

router.get('/admin/admissions/interviews/rounds', requirePermission('admission.interview.view'), async (_request, response, next) => {
  try { response.json({ success: true, message: 'Interview rounds retrieved.', data: await sequelize.query('SELECT * FROM admission_interview_rounds ORDER BY interview_date DESC,id DESC', { type: QueryTypes.SELECT }) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/interviews/rounds', requirePermission('admission.interview.create'), async (request, response, next) => {
  const parsed = z.object({
    cycleId: idSchema,
    programOfferingId: idSchema,
    name: z.string().trim().min(1).max(180),
    roomId: idSchema.nullable().optional(),
    onlineLink: z.string().url().max(1000).nullable().optional(),
    interviewDate: z.string().date(),
    slotLengthMinutes: z.number().int().positive(),
    breaks: z.array(z.object({ start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })).optional().default([]),
    chairEmployeeId: idSchema,
    panelistEmployeeIds: z.array(idSchema).min(1).max(20),
    criteria: z.array(z.object({ name: z.string().trim().min(1).max(100), maximumMarks: z.number().positive(), weight: z.number().min(0).max(100) })).min(1).max(30),
    dropHighLow: z.boolean().optional().default(true),
  }).strict().refine((value) => value.roomId != null || value.onlineLink != null, 'A room or online link is required.')
    .safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    if (parsed.data.criteria.reduce((sum, item) => sum + item.weight, 0) !== 100) throw new AdmissionInterviewError(422, 'Interview criterion weights must total 100.');
    const employeeIds = [...new Set(parsed.data.panelistEmployeeIds)];
    const employees = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM hr_employees WHERE id IN (:ids) AND status=\'ACTIVE\'',
      { replacements: { ids: employeeIds }, type: QueryTypes.SELECT, transaction },
    );
    if (Number(employees[0]?.count ?? 0) !== employeeIds.length) throw new AdmissionInterviewError(422, 'One or more panelists are not active HR employees.');
    await sequelize.query(
      `INSERT INTO admission_interview_rounds
       (cycle_id,program_admission_session_id,name,room_id,online_link,interview_date,slot_length_minutes,breaks,chair_employee_id,criteria,status,drop_high_low,created_by,updated_by,created_at,updated_at)
       VALUES (:cycleId,:programOfferingId,:name,:roomId,:onlineLink,:interviewDate,:slotLengthMinutes,:breaks,:chairEmployeeId,:criteria,'DRAFT',:dropHighLow,:actorId,:actorId,NOW(),NOW())`,
      { replacements: { ...parsed.data, programOfferingId: parsed.data.programOfferingId, slotLengthMinutes: parsed.data.slotLengthMinutes, interviewDate: parsed.data.interviewDate, breaks: JSON.stringify(parsed.data.breaks), criteria: JSON.stringify(parsed.data.criteria), dropHighLow: parsed.data.dropHighLow, actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
    const created = await sequelize.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id', { type: QueryTypes.SELECT, transaction });
    const roundId = Number(created[0].id);
    for (const employeeId of employeeIds) await sequelize.query('INSERT INTO admission_interview_panelists (round_id,employee_id) VALUES (:roundId,:employeeId)', { replacements: { roundId, employeeId }, type: QueryTypes.INSERT, transaction });
    return { id: roundId };
  }, 201);
});

router.post('/admin/admissions/interviews/rounds/:roundId/slots/generate', requirePermission('admission.interview.update'), async (request, response, next) => {
  const roundId = idSchema.safeParse(request.params.roundId);
  if (!roundId.success) { sendError(response, next, roundId.error); return; }
  const parsed = z.object({ startsAt: z.string().datetime({ offset: true }) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => generateSlots(roundId.data, parsed.data.startsAt, actorId(request)), 201);
});

router.get('/admin/admissions/interviews/rounds/:roundId/schedule', requirePermission('admission.interview.view'), async (request, response, next) => {
  const roundId = idSchema.safeParse(request.params.roundId);
  if (!roundId.success) { sendError(response, next, roundId.error); return; }
  try {
    const rows = await sequelize.query('SELECT * FROM admission_interview_slots WHERE round_id=:roundId ORDER BY start_at,application_id', { replacements: { roundId: roundId.data }, type: QueryTypes.SELECT });
    response.json({ success: true, message: 'Interview schedule board retrieved.', data: rows });
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/interviews/slots/:slotId/reschedule', requirePermission('admission.interview.update'), async (request, response, next) => {
  const slotId = idSchema.safeParse(request.params.slotId);
  if (!slotId.success) { sendError(response, next, slotId.error); return; }
  const parsed = z.object({ startAt: z.string().datetime({ offset: true }), endAt: z.string().datetime({ offset: true }), reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!parsed.success || new Date(parsed.data.endAt) <= new Date(parsed.data.startAt)) { sendError(response, next, parsed.success ? new AdmissionInterviewError(422, 'End time must follow start time.') : parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const slots = await sequelize.query<{ roundId: number; status: string }>('SELECT round_id AS roundId,status FROM admission_interview_slots WHERE id=:slotId FOR UPDATE', { replacements: { slotId: slotId.data }, type: QueryTypes.SELECT, transaction });
    if (!slots[0]) throw new AdmissionInterviewError(404, 'Interview slot not found');
    if (slots[0].status === 'CANCELLED') throw new AdmissionInterviewError(409, 'Cancelled slots cannot be rescheduled.');
    const clashing = await sequelize.query<{ id: number }>(
      'SELECT id FROM admission_interview_slots WHERE round_id=:roundId AND id<>:slotId AND status=\'SCHEDULED\' AND start_at<:endAt AND end_at>:startAt LIMIT 1',
      { replacements: { roundId: slots[0].roundId, slotId: slotId.data, startAt: parsed.data.startAt, endAt: parsed.data.endAt }, type: QueryTypes.SELECT, transaction },
    );
    if (clashing[0]) throw new AdmissionInterviewError(409, 'The requested slot clashes with another candidate slot.', [{ field: 'schedule', clashingSlotId: clashing[0].id }]);
    await sequelize.query('UPDATE admission_interview_slots SET start_at=:startAt,end_at=:endAt,cancellation_reason=:reason WHERE id=:slotId', { replacements: { slotId: slotId.data, startAt: parsed.data.startAt, endAt: parsed.data.endAt, reason: parsed.data.reason }, type: QueryTypes.UPDATE, transaction });
  });
});

router.post('/admin/admissions/interviews/slots/:slotId/cancel', requirePermission('admission.interview.update'), async (request, response, next) => {
  const slotId = idSchema.safeParse(request.params.slotId);
  if (!slotId.success) { sendError(response, next, slotId.error); return; }
  const parsed = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => sequelize.query('UPDATE admission_interview_slots SET status=\'CANCELLED\',cancellation_reason=:reason,cancelled_at=NOW() WHERE id=:slotId', { replacements: { slotId: slotId.data, reason: parsed.data.reason }, type: QueryTypes.UPDATE, transaction }));
});

router.post('/admin/admissions/interviews/slots/:slotId/absence', requirePermission('admission.interview.update'), async (request, response, next) => {
  const slotId = idSchema.safeParse(request.params.slotId);
  if (!slotId.success) { sendError(response, next, slotId.error); return; }
  const parsed = z.object({ absent: z.boolean(), reason: z.string().trim().max(2000).nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => sequelize.query('UPDATE admission_interview_slots SET status=:status,cancellation_reason=:reason,cancelled_at=:cancelledAt WHERE id=:slotId', { replacements: { slotId: slotId.data, status: parsed.data.absent ? 'ABSENT' : 'SCHEDULED', reason: parsed.data.reason ?? null, cancelledAt: parsed.data.absent ? new Date() : null }, type: QueryTypes.UPDATE, transaction }));
});

router.post('/admin/admissions/interviews/slots/:slotId/scores', requirePermission('admission.interview.score'), async (request, response, next) => {
  const slotId = idSchema.safeParse(request.params.slotId);
  if (!slotId.success) { sendError(response, next, slotId.error); return; }
  const parsed = z.object({
    panelistEmployeeId: idSchema,
    actorEmployeeId: idSchema.optional(),
    criteriaScores: z.array(z.object({ name: z.string().trim().min(1).max(100), score: z.number().min(0), maximumMarks: z.number().positive() })).min(1).max(30),
    recommendation: z.enum(['SELECT', 'HOLD', 'REJECT']),
    remarks: z.string().max(4000).nullable().optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => savePanelScore(slotId.data, parsed.data.panelistEmployeeId, parsed.data.actorEmployeeId ?? null, parsed.data.criteriaScores, parsed.data.recommendation, parsed.data.remarks ?? null), 201);
});

router.get('/admin/admissions/interviews/rounds/:roundId/results', requirePermission('admission.interview.view'), async (request, response, next) => {
  const roundId = idSchema.safeParse(request.params.roundId);
  if (!roundId.success) { sendError(response, next, roundId.error); return; }
  try { response.json({ success: true, message: 'Consolidated interview results retrieved.', data: await consolidatedResults(roundId.data) }); }
  catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/interviews/rounds/:roundId/lock', requirePermission('admission.interview.lock'), async (request, response, next) => {
  const roundId = idSchema.safeParse(request.params.roundId);
  if (!roundId.success) { sendError(response, next, roundId.error); return; }
  await mutate(response, next, async (transaction) => {
    await sequelize.query('SELECT id FROM admission_interview_rounds WHERE id=:roundId FOR UPDATE', { replacements: { roundId: roundId.data }, type: QueryTypes.SELECT, transaction });
    await sequelize.query('UPDATE admission_interview_rounds SET status=\'LOCKED\',locked_at=NOW(),updated_at=NOW() WHERE id=:roundId', { replacements: { roundId: roundId.data }, type: QueryTypes.UPDATE, transaction });
  });
});

router.post('/admin/admissions/interviews/rounds/:roundId/amendments', requirePermission('admission.interview.update'), async (request, response, next) => {
  const roundId = idSchema.safeParse(request.params.roundId);
  if (!roundId.success) { sendError(response, next, roundId.error); return; }
  const parsed = z.object({ slotId: idSchema, oldValues: z.record(z.string(), z.unknown()), newValues: z.record(z.string(), z.unknown()), reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const round = await sequelize.query<{ lockedAt: Date | null }>('SELECT locked_at AS lockedAt FROM admission_interview_rounds WHERE id=:roundId FOR UPDATE', { replacements: { roundId: roundId.data }, type: QueryTypes.SELECT, transaction });
    if (!round[0]) throw new AdmissionInterviewError(404, 'Interview round not found');
    if (!round[0].lockedAt) throw new AdmissionInterviewError(409, 'Late changes require an amendment only after the round is locked.');
    await sequelize.query(
      `INSERT INTO admission_interview_amendments
       (round_id,slot_id,old_values,new_values,reason,requested_by,approved_by,status)
       VALUES (:roundId,:slotId,:oldValues,:newValues,:reason,:actorId,NULL,'PENDING')`,
      { replacements: { roundId: roundId.data, slotId: parsed.data.slotId, oldValues: JSON.stringify(parsed.data.oldValues), newValues: JSON.stringify(parsed.data.newValues), reason: parsed.data.reason, actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
  }, 201);
});

router.post('/admin/admissions/interviews/amendments/:amendmentId/approve', requirePermission('admission.interview.update'), async (request, response, next) => {
  const amendmentId = idSchema.safeParse(request.params.amendmentId);
  if (!amendmentId.success) { sendError(response, next, amendmentId.error); return; }
  await mutate(response, next, async (transaction) => {
    const amendments = await sequelize.query<{ id: number; roundId: number; slotId: number; requestedBy: number; newValues: unknown }>(
      'SELECT id,round_id AS roundId,slot_id AS slotId,requested_by AS requestedBy,new_values AS newValues FROM admission_interview_amendments WHERE id=:amendmentId FOR UPDATE',
      { replacements: { amendmentId: amendmentId.data }, type: QueryTypes.SELECT, transaction },
    );
    if (!amendments[0]) throw new AdmissionInterviewError(404, 'Interview amendment not found');
    if (Number(amendments[0].requestedBy) === actorId(request)) throw new AdmissionInterviewError(403, 'The requester cannot approve their own amendment.');
    await sequelize.query('UPDATE admission_interview_amendments SET status=\'APPROVED\',approved_by=:actorId WHERE id=:amendmentId', { replacements: { actorId: actorId(request), amendmentId: amendmentId.data }, type: QueryTypes.UPDATE, transaction });
  });
});

export default router;
