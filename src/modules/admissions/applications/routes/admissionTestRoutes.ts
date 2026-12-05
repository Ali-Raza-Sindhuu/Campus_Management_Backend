import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import PDFDocument from 'pdfkit';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { AcademicRoom } from '../../../academic/teaching/models/academicScheduling.js';
import { AdmissionTestError, commitAllocation, moveCandidate, previewAllocation } from '../services/admissionTestAllocationService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);
const idSchema = z.coerce.number().int().positive();

function actorId(request: Request): number | null { return request.authenticatedUser?.id ?? null; }
function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof AdmissionTestError) { response.status(error.status).json({ success: false, message: error.message, errors: error.errors }); return; }
  if (error instanceof z.ZodError) { response.status(422).json({ success: false, message: 'Invalid request.', errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })) }); return; }
  next(error);
}
async function mutate(response: Response, next: NextFunction, work: (transaction: Awaited<ReturnType<typeof sequelize.transaction>>) => Promise<unknown>, status = 200) {
  const transaction = await sequelize.transaction();
  try { const data = await work(transaction); await transaction.commit(); response.status(status).json({ success: true, message: 'Request completed.', data }); }
  catch (error) { await transaction.rollback(); sendError(response, next, error); }
}

const testSchema = z.object({
  cycleId: idSchema,
  name: z.string().trim().min(1).max(180),
  programScope: z.array(idSchema).nullable().optional(),
  totalMarks: z.number().positive(),
  durationMinutes: z.number().int().positive(),
  negativeMarking: z.record(z.string(), z.unknown()).optional().default({}),
  allocationOrder: z.enum(['PROGRAM_NAME', 'RANDOM']).optional().default('PROGRAM_NAME'),
  randomSeed: z.string().trim().min(1).max(128).nullable().optional(),
  rollNumberFormat: z.string().trim().min(1).max(100).optional().default('T{year}-{sequence}'),
  status: z.enum(['DRAFT', 'SCHEDULED', 'CANCELLED', 'COMPLETED']).optional(),
  instructions: z.string().max(5000).nullable().optional(),
}).strict();

router.get('/admin/admissions/tests', requirePermission('admission.test.view'), async (_request, response, next) => {
  try {
    const rows = await sequelize.query('SELECT * FROM admission_entry_tests ORDER BY cycle_id DESC, id DESC', { type: QueryTypes.SELECT });
    response.json({ success: true, message: 'Entry tests retrieved.', data: rows });
  } catch (error) { sendError(response, next, error); }
});
router.post('/admin/admissions/tests', requirePermission('admission.test.create'), async (request, response, next) => {
  const parsed = testSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const [existing] = await sequelize.query<{ id: number }>('SELECT id FROM admission_sessions WHERE id=:cycleId', { replacements: { cycleId: parsed.data.cycleId }, type: QueryTypes.SELECT, transaction });
    if (!existing) throw new AdmissionTestError(404, 'Admission cycle not found');
    await sequelize.query(
      `INSERT INTO admission_entry_tests
       (cycle_id,name,total_marks,duration_minutes,negative_marking,allocation_order,random_seed,roll_number_format,status,instructions,created_by,updated_by,created_at,updated_at)
       VALUES (:cycleId,:name,:totalMarks,:durationMinutes,:negativeMarking,:allocationOrder,:randomSeed,:rollNumberFormat,:status,:instructions,:actorId,:actorId,NOW(),NOW())`,
      { replacements: { ...parsed.data, negativeMarking: JSON.stringify(parsed.data.negativeMarking), totalMarks: parsed.data.totalMarks, durationMinutes: parsed.data.durationMinutes, status: parsed.data.status ?? 'DRAFT', instructions: parsed.data.instructions ?? null, randomSeed: parsed.data.randomSeed ?? null, actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
    const inserted = await sequelize.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id', { type: QueryTypes.SELECT, transaction });
    const testId = Number(inserted[0]?.id);
    if (parsed.data.programScope) {
      for (const offeringId of parsed.data.programScope) await sequelize.query('INSERT IGNORE INTO admission_entry_test_program_scopes (test_id,program_admission_session_id) VALUES (:testId,:offeringId)', { replacements: { testId, offeringId }, type: QueryTypes.INSERT, transaction });
    }
    return { id: testId };
  }, 201);
});

router.get('/admin/admissions/tests/:id', requirePermission('admission.test.view'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) { sendError(response, next, id.error); return; }
  try {
    const rows = await sequelize.query('SELECT * FROM admission_entry_tests WHERE id=:id', { replacements: { id: id.data }, type: QueryTypes.SELECT });
    if (!rows.length) throw new AdmissionTestError(404, 'Entry test not found');
    const scopes = await sequelize.query('SELECT program_admission_session_id AS programOfferingId FROM admission_entry_test_program_scopes WHERE test_id=:id', { replacements: { id: id.data }, type: QueryTypes.SELECT });
    response.json({ success: true, message: 'Entry test retrieved.', data: { ...(rows[0] as object), programScope: scopes } });
  } catch (error) { sendError(response, next, error); }
});

router.patch('/admin/admissions/tests/:id', requirePermission('admission.test.update'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) { sendError(response, next, id.error); return; }
  const parsed = testSchema.partial().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const fields: string[] = [];
    const replacements: Record<string, unknown> = { id: id.data, actorId: actorId(request) };
    const mapping: Record<string, string> = { cycleId: 'cycle_id', name: 'name', totalMarks: 'total_marks', durationMinutes: 'duration_minutes', negativeMarking: 'negative_marking', allocationOrder: 'allocation_order', randomSeed: 'random_seed', rollNumberFormat: 'roll_number_format', status: 'status', instructions: 'instructions' };
    for (const [key, column] of Object.entries(mapping)) {
      if (parsed.data[key as keyof typeof parsed.data] !== undefined) {
        fields.push(`${column}=:${key}`);
        replacements[key] = key === 'negativeMarking' ? JSON.stringify(parsed.data[key as 'negativeMarking']) : parsed.data[key as keyof typeof parsed.data];
      }
    }
    if (!fields.length) return null;
    fields.push('updated_by=:actorId', 'updated_at=NOW()');
    await sequelize.query(`UPDATE admission_entry_tests SET ${fields.join(',')} WHERE id=:id`, { replacements, type: QueryTypes.UPDATE, transaction });
    if (parsed.data.programScope !== undefined) {
      await sequelize.query('DELETE FROM admission_entry_test_program_scopes WHERE test_id=:id', { replacements: { id: id.data }, type: QueryTypes.DELETE, transaction });
      for (const offeringId of parsed.data.programScope ?? []) await sequelize.query('INSERT IGNORE INTO admission_entry_test_program_scopes (test_id,program_admission_session_id) VALUES (:id,:offeringId)', { replacements: { id: id.data, offeringId }, type: QueryTypes.INSERT, transaction });
    }
    return null;
  });
});

router.delete('/admin/admissions/tests/:id', requirePermission('admission.test.delete'), async (request, response, next) => {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) { sendError(response, next, id.error); return; }
  await mutate(response, next, async (transaction) => {
    const countRows = await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM admission_test_candidates WHERE test_id=:id', { replacements: { id: id.data }, type: QueryTypes.SELECT, transaction });
    if (Number(countRows[0]?.count ?? 0) > 0) throw new AdmissionTestError(409, 'Entry test has allocations and cannot be deleted.');
    await sequelize.query('DELETE FROM admission_entry_tests WHERE id=:id', { replacements: { id: id.data }, type: QueryTypes.DELETE, transaction });
  });
});

const sessionSchema = z.object({ testId: idSchema, testDate: z.string().date(), startTime: z.string().time(), endTime: z.string().time(), shift: z.string().trim().min(1).max(40), status: z.enum(['DRAFT','PUBLISHED','IN_PROGRESS','COMPLETED','CANCELLED']).optional() }).strict();

router.get('/admin/admissions/test-sessions', requirePermission('admission.test.view'), async (_request, response, next) => {
  try { response.json({ success: true, message: 'Test sessions retrieved.', data: await sequelize.query('SELECT * FROM admission_test_sessions ORDER BY test_date,start_time', { type: QueryTypes.SELECT }) }); }
  catch (error) { sendError(response, next, error); }
});
router.post('/admin/admissions/test-sessions', requirePermission('admission.test.create'), async (request, response, next) => {
  const parsed = sessionSchema.safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => sequelize.query(
    `INSERT INTO admission_test_sessions (test_id,test_date,start_time,end_time,shift,status,published_slips,created_by,updated_by,created_at,updated_at)
     VALUES (:testId,:testDate,:startTime,:endTime,:shift,:status,0,:actorId,:actorId,NOW(),NOW())`,
    { replacements: { ...parsed.data, status: parsed.data.status ?? 'DRAFT', actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
  ), 201);
});

router.patch('/admin/admissions/test-sessions/:sessionId', requirePermission('admission.test.update'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = sessionSchema.omit({ testId: true }).partial().refine((value) => Object.keys(value).length > 0).safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const fields: string[] = [];
    const replacements: Record<string, unknown> = { sessionId: sessionId.data };
    const mapping: Record<string, string> = { testDate: 'test_date', startTime: 'start_time', endTime: 'end_time', shift: 'shift', status: 'status' };
    for (const [key, column] of Object.entries(mapping)) if (parsed.data[key as keyof typeof parsed.data] !== undefined) { fields.push(`${column}=:${key}`); replacements[key] = parsed.data[key as keyof typeof parsed.data]; }
    fields.push('updated_at=NOW()');
    await sequelize.query(`UPDATE admission_test_sessions SET ${fields.join(',')} WHERE id=:sessionId`, { replacements, type: QueryTypes.UPDATE, transaction });
    return null;
  });
});

router.delete('/admin/admissions/test-sessions/:sessionId', requirePermission('admission.test.delete'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  await mutate(response, next, async (transaction) => {
    const candidates = await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM admission_test_candidates WHERE session_id=:sessionId', { replacements: { sessionId: sessionId.data }, type: QueryTypes.SELECT, transaction });
    if (Number(candidates[0]?.count ?? 0) > 0) throw new AdmissionTestError(409, 'Session has allocated candidates and cannot be deleted.');
    await sequelize.query('DELETE FROM admission_test_sessions WHERE id=:sessionId', { replacements: { sessionId: sessionId.data }, type: QueryTypes.DELETE, transaction });
  });
});

router.post('/admin/admissions/test-sessions/:sessionId/venue-rooms', requirePermission('admission.test.update'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = z.object({ roomId: idSchema, testCapacity: z.number().int().positive(), genderRestriction: z.enum(['MALE','FEMALE','OTHER']).nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const room = await AcademicRoom.findByPk(parsed.data.roomId, { transaction });
    if (!room || room.status !== 'AVAILABLE') throw new AdmissionTestError(404, 'Academic room not found or unavailable');
    if (parsed.data.testCapacity > room.capacity) throw new AdmissionTestError(422, 'Test capacity cannot exceed the academic room capacity.', [{ field: 'testCapacity', message: `Room capacity is ${room.capacity}.` }]);
    await sequelize.query(
      `INSERT INTO admission_test_venue_rooms (session_id,room_id,test_capacity,gender_restriction,created_by,created_at,updated_at)
       VALUES (:sessionId,:roomId,:testCapacity,:genderRestriction,:actorId,NOW(),NOW())
       ON DUPLICATE KEY UPDATE test_capacity=:testCapacity,gender_restriction=:genderRestriction,updated_at=NOW()`,
      { replacements: { sessionId: sessionId.data, ...parsed.data, genderRestriction: parsed.data.genderRestriction ?? null, actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
  });
});

router.get('/admin/admissions/test-sessions/:sessionId/venue-rooms/summary', requirePermission('admission.test.view'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try {
    const rows = await sequelize.query(
      `SELECT vr.id,vr.room_id AS roomId,r.code,r.name,r.capacity AS roomCapacity,vr.test_capacity AS testCapacity,
              vr.gender_restriction AS genderRestriction,
              (SELECT COUNT(*) FROM admission_test_candidates c WHERE c.venue_room_id=vr.id) AS allocatedCount
         FROM admission_test_venue_rooms vr JOIN academic_rooms r ON r.id=vr.room_id
        WHERE vr.session_id=:sessionId ORDER BY r.code`,
      { replacements: { sessionId: sessionId.data }, type: QueryTypes.SELECT },
    );
    response.json({
      success: true,
      message: 'Venue room capacity summary retrieved.',
      data: {
        rooms: rows,
        totalRoomCapacity: rows.reduce((sum, row) => sum + Number((row as Record<string, unknown>).roomCapacity), 0),
        totalTestCapacity: rows.reduce((sum, row) => sum + Number((row as Record<string, unknown>).testCapacity), 0),
        allocatedCount: rows.reduce((sum, row) => sum + Number((row as Record<string, unknown>).allocatedCount), 0),
      },
    });
  } catch (error) { sendError(response, next, error); }
});

router.delete('/admin/admissions/test-sessions/:sessionId/venue-rooms/:venueRoomId', requirePermission('admission.test.update'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  const venueRoomId = idSchema.safeParse(request.params.venueRoomId);
  if (!sessionId.success || !venueRoomId.success) { sendError(response, next, sessionId.success ? venueRoomId.error : sessionId.error); return; }
  await mutate(response, next, async (transaction) => {
    const allocated = await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM admission_test_candidates WHERE venue_room_id=:venueRoomId', { replacements: { venueRoomId: venueRoomId.data }, type: QueryTypes.SELECT, transaction });
    if (Number(allocated[0]?.count ?? 0) > 0) throw new AdmissionTestError(409, 'Venue room has allocated candidates and cannot be deleted.');
    await sequelize.query('DELETE FROM admission_test_venue_rooms WHERE id=:venueRoomId AND session_id=:sessionId', { replacements: { venueRoomId: venueRoomId.data, sessionId: sessionId.data }, type: QueryTypes.DELETE, transaction });
  });
});

router.get('/admin/admissions/test-sessions/:sessionId/allocation/preview', requirePermission('admission.test_allocation.preview'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try {
    const sessions = await sequelize.query<{ testId: number }>('SELECT test_id AS testId FROM admission_test_sessions WHERE id=:sessionId', { replacements: { sessionId: sessionId.data }, type: QueryTypes.SELECT });
    if (!sessions[0]) throw new AdmissionTestError(404, 'Test session not found');
    response.json({ success: true, message: 'Allocation preview.', data: await previewAllocation(sessions[0].testId, sessionId.data) });
  } catch (error) { sendError(response, next, error); }
});
router.post('/admin/admissions/test-sessions/:sessionId/allocation/commit', requirePermission('admission.test_allocation.commit'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try {
    const sessions = await sequelize.query<{ testId: number }>('SELECT test_id AS testId FROM admission_test_sessions WHERE id=:sessionId', { replacements: { sessionId: sessionId.data }, type: QueryTypes.SELECT });
    if (!sessions[0]) throw new AdmissionTestError(404, 'Test session not found');
    await mutate(response, next, async () => commitAllocation(sessions[0].testId, sessionId.data, actorId(request)));
  } catch (error) { sendError(response, next, error); }
});
router.post('/admin/admissions/test-candidates/:candidateId/move', requirePermission('admission.test_allocation.move'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  const parsed = z.object({ venueRoomId: idSchema, seatNumber: z.number().int().positive(), note: z.string().trim().max(2000).nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async () => moveCandidate(candidateId.data, parsed.data.venueRoomId, parsed.data.seatNumber, actorId(request), parsed.data.note ?? null));
});

router.get('/admin/admissions/test-sessions/:sessionId/candidates', requirePermission('admission.test_allocation.view'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  try {
    const roomId = request.query.roomId ? idSchema.safeParse(request.query.roomId) : null;
    const rows = await sequelize.query(
      `SELECT c.*, r.code AS roomCode
         FROM admission_test_candidates c
         LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
         LEFT JOIN academic_rooms r ON r.id=vr.room_id
        WHERE c.session_id=:sessionId ${roomId?.success ? 'AND vr.room_id=:roomId' : ''}
        ORDER BY r.code,c.seat_number,c.roll_number`,
      { replacements: { sessionId: sessionId.data, ...(roomId?.success ? { roomId: roomId.data } : {}) }, type: QueryTypes.SELECT },
    );
    response.json({ success: true, message: 'Test candidates retrieved.', data: rows });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/test-candidates/:candidateId/slip', requirePermission('admission.roll_slip.view'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  try {
    const rows = await sequelize.query(
      `SELECT c.roll_number AS rollNumber,c.seat_number AS seatNumber,c.application_id AS applicationId,
              s.test_date AS testDate,s.start_time AS startTime,s.end_time AS endTime,s.shift,
              r.code AS roomCode,r.name AS roomName,b.name AS buildingName,t.name AS testName,t.instructions
         FROM admission_test_candidates c
         JOIN admission_test_sessions s ON s.id=c.session_id
         JOIN admission_entry_tests t ON t.id=c.test_id
         LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
         LEFT JOIN academic_rooms r ON r.id=vr.room_id
         LEFT JOIN academic_buildings b ON b.id=r.building_id
        WHERE c.id=:candidateId`,
      { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT },
    );
    if (!rows[0]) throw new AdmissionTestError(404, 'Roll slip not found');
    response.json({ success: true, message: 'Roll slip data retrieved.', data: rows[0] });
  } catch (error) { sendError(response, next, error); }
});

router.get('/admin/admissions/test-candidates/:candidateId/slip/pdf', requirePermission('admission.roll_slip.view'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  try {
    const rows = await sequelize.query(
      `SELECT c.roll_number AS rollNumber,c.seat_number AS seatNumber,
              s.test_date AS testDate,s.start_time AS startTime,s.end_time AS endTime,
              r.code AS roomCode,t.name AS testName,t.instructions,
              COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.fullName')),applicant.name,'Candidate') AS name
         FROM admission_test_candidates c
         JOIN admission_test_sessions s ON s.id=c.session_id
         JOIN admission_entry_tests t ON t.id=c.test_id
         JOIN admission_applications a ON a.id=c.application_id
         LEFT JOIN admission_applicants applicant ON applicant.id=a.applicant_id
         LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
         LEFT JOIN academic_rooms r ON r.id=vr.room_id
        WHERE c.id=:candidateId`,
      { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT },
    );
    if (!rows[0]) throw new AdmissionTestError(404, 'Roll slip not found');
    const slip = rows[0] as Record<string, unknown>;
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `inline; filename="roll-slip-${String(slip.rollNumber)}.pdf"`);
    const document = new PDFDocument({ size: 'A4', margin: 48 });
    document.pipe(response);
    document.fontSize(20).text('Entry Test Roll Slip', { align: 'center' });
    document.moveDown();
    document.fontSize(12).text(`Name: ${String(slip.name)}`);
    document.text(`Roll Number: ${String(slip.rollNumber ?? '')}`);
    document.text(`Test: ${String(slip.testName)}`);
    document.text(`Date: ${String(slip.testDate)}  Time: ${String(slip.startTime)} - ${String(slip.endTime)}`);
    document.text(`Venue Room: ${String(slip.roomCode ?? '')}  Seat: ${String(slip.seatNumber ?? '')}`);
    document.moveDown();
    document.text(`Instructions:\n${String(slip.instructions ?? 'Follow invigilator instructions.')}`);
    document.end();
  } catch (error) { sendError(response, next, error); }
});

router.post('/admin/admissions/test-candidates/:candidateId/slip/generate', requirePermission('admission.roll_slip.generate'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  await mutate(response, next, async (transaction) => {
    const rows = await sequelize.query<{ id: number }>('SELECT id FROM admission_test_candidates WHERE id=:candidateId FOR UPDATE', { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction });
    if (!rows[0]) throw new AdmissionTestError(404, 'Candidate not found');
    const versions = await sequelize.query<{ version: number }>('SELECT version FROM admission_test_roll_slips WHERE candidate_id=:candidateId ORDER BY version DESC LIMIT 1', { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction });
    const next = Number(versions[0]?.version ?? 0) + 1;
    const slipData = await sequelize.query('SELECT * FROM admission_test_candidates WHERE id=:candidateId', { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction });
    await sequelize.query('INSERT INTO admission_test_roll_slips (candidate_id,version,slip_data,pdf_path,generated_by,generated_at) VALUES (:candidateId,:next,:slipData,NULL,:actorId,NOW())', { replacements: { candidateId: candidateId.data, next, slipData: JSON.stringify(slipData[0]), actorId: actorId(request) }, type: QueryTypes.INSERT, transaction });
    return { candidateId: candidateId.data, version: next };
  }, 201);
});

router.post('/admin/admissions/test-candidates/:candidateId/slip/reissue', requirePermission('admission.roll_slip.reissue'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  await mutate(response, next, async (transaction) => {
    const candidates = await sequelize.query<{ id: number; sessionId: number }>(
      'SELECT id,session_id AS sessionId FROM admission_test_candidates WHERE id=:candidateId FOR UPDATE',
      { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction },
    );
    if (!candidates[0]) throw new AdmissionTestError(404, 'Candidate not found');
    const versions = await sequelize.query<{ version: number }>(
      'SELECT version FROM admission_test_roll_slips WHERE candidate_id=:candidateId ORDER BY version DESC LIMIT 1',
      { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction },
    );
    const next = Number(versions[0]?.version ?? 0) + 1;
    const slipData = await sequelize.query('SELECT * FROM admission_test_candidates WHERE id=:candidateId', { replacements: { candidateId: candidateId.data }, type: QueryTypes.SELECT, transaction });
    await sequelize.query(
      'INSERT INTO admission_test_roll_slips (candidate_id,version,slip_data,pdf_path,generated_by,generated_at) VALUES (:candidateId,:next,:slipData,NULL,:actorId,NOW())',
      { replacements: { candidateId: candidateId.data, next, slipData: JSON.stringify(slipData[0]), actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
    await sequelize.query(
      `INSERT INTO admission_test_allocation_events
       (session_id,candidate_id,event_type,previous_venue_room_id,new_venue_room_id,previous_seat_number,new_seat_number,actor_id,note,occurred_at)
       VALUES (:sessionId,:candidateId,'SLIP_REISSUE',NULL,NULL,NULL,NULL,:actorId,'Roll slip reissued',NOW())`,
      { replacements: { sessionId: candidates[0].sessionId, candidateId: candidateId.data, actorId: actorId(request) }, type: QueryTypes.INSERT, transaction },
    );
    return { candidateId: candidateId.data, version: next };
  }, 201);
});

router.post('/admin/admissions/test-sessions/:sessionId/publish-slips', requirePermission('admission.roll_slip.publish'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  await mutate(response, next, async (transaction) => {
    await sequelize.query('UPDATE admission_test_sessions SET published_slips=1,updated_at=NOW() WHERE id=:sessionId', { replacements: { sessionId: sessionId.data }, type: QueryTypes.UPDATE, transaction });
    const candidates = await sequelize.query<{ applicationId: number }>(
      'SELECT DISTINCT application_id AS applicationId FROM admission_test_candidates WHERE session_id=:sessionId',
      { replacements: { sessionId: sessionId.data }, type: QueryTypes.SELECT, transaction },
    );
    const { AdmissionApplication } = await import('../../../../models/index.js');
    const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
    for (const candidate of candidates) {
      const application = await AdmissionApplication.findByPk(candidate.applicationId, { transaction });
      if (application) {
        await notifyApplication(application, `test-slips-published:${sessionId.data}`, 'SLIP_PUBLISHED', 'Admission test roll slips published', 'Your admission test roll slip is available.', transaction);
      }
    }
  });
});

router.post('/admin/admissions/test-candidates/:candidateId/attendance', requirePermission('admission.test_allocation.move'), async (request, response, next) => {
  const candidateId = idSchema.safeParse(request.params.candidateId);
  if (!candidateId.success) { sendError(response, next, candidateId.error); return; }
  const parsed = z.object({ status: z.enum(['PRESENT','ABSENT','EXCUSED','NOT_RECORDED']) }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => sequelize.query('UPDATE admission_test_candidates SET attendance_status=:status,updated_at=NOW() WHERE id=:candidateId', { replacements: { status: parsed.data.status, candidateId: candidateId.data }, type: QueryTypes.UPDATE, transaction }));
});

router.post('/admin/admissions/test-sessions/:sessionId/attendance/bulk', requirePermission('admission.test_allocation.move'), async (request, response, next) => {
  const sessionId = idSchema.safeParse(request.params.sessionId);
  if (!sessionId.success) { sendError(response, next, sessionId.error); return; }
  const parsed = z.object({
    roomId: idSchema.optional(),
    rows: z.array(z.object({ candidateId: idSchema, status: z.enum(['PRESENT', 'ABSENT', 'EXCUSED', 'NOT_RECORDED']) })).min(1).max(500),
  }).strict().safeParse(request.body);
  if (!parsed.success) { sendError(response, next, parsed.error); return; }
  await mutate(response, next, async (transaction) => {
    const results: Array<Record<string, unknown>> = [];
    for (const row of parsed.data.rows) {
      const candidates = await sequelize.query<{ id: number }>(
        `SELECT c.id
           FROM admission_test_candidates c
           LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
          WHERE c.id=:candidateId AND c.session_id=:sessionId ${parsed.data.roomId ? 'AND vr.room_id=:roomId' : ''}`,
        { replacements: { candidateId: row.candidateId, sessionId: sessionId.data, ...(parsed.data.roomId ? { roomId: parsed.data.roomId } : {}) }, type: QueryTypes.SELECT, transaction },
      );
      if (!candidates[0]) { results.push({ candidateId: row.candidateId, success: false, status: 404 }); continue; }
      await sequelize.query('UPDATE admission_test_candidates SET attendance_status=:status,updated_at=NOW() WHERE id=:candidateId', { replacements: { status: row.status, candidateId: row.candidateId }, type: QueryTypes.UPDATE, transaction });
      results.push({ candidateId: row.candidateId, success: true });
    }
    return { processed: results.filter((row) => row.success).length, failed: results.filter((row) => !row.success).length, results };
  });
});

export default router;
