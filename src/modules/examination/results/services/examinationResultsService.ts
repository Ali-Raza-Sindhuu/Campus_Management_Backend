import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { nextValue, withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../lib/errors.js';
import { getStudentStatus } from '../../../../services/studentStatus.js';
import { getFeeClearance } from '../../../finance/ledger/services/clearanceService.js';
import { attendanceSummary } from '../../../academic/index.js';
import { groupExamAccommodationFlags, type ExamAccommodationRow } from './examAccommodationPolicy.js';
import { getActiveHolds } from '../../../admissions/student-records/services/holdService.js';

type Row = Record<string, unknown>;
const one = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T | undefined> => (await sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction }))[0];
const many = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });

export async function validateExamPaper(input: { semesterId: number; sectionId: number; date: string; start: string; end: string; roomId?: number; employeeIds?: number[] }): Promise<Row[]> {
  const issues: Row[] = [];
  const window = await one<Row>(`SELECT id FROM academic_calendar_events WHERE semester_id=:semesterId AND window_type IN ('MID_EXAMS','FINAL_EXAMS','EXAM') AND starts_at<=:date AND ends_at>=:date LIMIT 1`, { semesterId: input.semesterId, date: `${input.date} ${input.start}` });
  if (!window) issues.push({ code: 'OUTSIDE_EXAM_WINDOW', message: 'The paper is outside the exam window' });
  const clashes = await many<Row>(`SELECT ep.id, ep.section_id AS sectionId, ep.room_id AS roomId, ep.start_time AS startTime, ep.end_time AS endTime FROM exam_papers ep JOIN exam_sessions es ON es.id=ep.session_id WHERE es.semester_id=:semesterId AND ep.examination_date=:date AND ep.start_time<:endTime AND ep.end_time>:start`, { semesterId: input.semesterId, date: input.date, start: input.start, endTime: input.end });
  if (input.roomId != null && clashes.some((row) => Number(row.roomId) === input.roomId)) issues.push({ code: 'ROOM_CLASH', message: 'Room is already booked at this time' });
  const studentClash = await one<Row>(`SELECT r.student_user_id FROM student_course_registrations r JOIN student_course_registrations r2 ON r2.student_user_id=r.student_user_id AND r2.id<>r.id AND r2.status='REGISTERED' JOIN exam_papers ep2 ON ep2.section_id=r2.section_id JOIN exam_sessions es2 ON es2.id=ep2.session_id WHERE r.section_id=:sectionId AND r.status='REGISTERED' AND ep2.examination_date=:date AND ep2.start_time<:endTime AND ep2.end_time>:start LIMIT 1`, { sectionId: input.sectionId, date: input.date, start: input.start, endTime: input.end });
  if (studentClash) issues.push({ code: 'STUDENT_CLASH', studentUserId: studentClash.student_user_id, message: 'A registered student has another paper at this time' });
  if (input.employeeIds?.length) { const count = await one<Row>(`SELECT COUNT(*) AS count FROM exam_paper_invigilators i JOIN exam_papers p ON p.id=i.paper_id WHERE p.examination_date=:date AND p.start_time<:endTime AND p.end_time>:start AND i.employee_id IN (:employeeIds)`, { date: input.date, start: input.start, endTime: input.end, employeeIds: input.employeeIds }); if (Number(count?.count ?? 0) > 0) issues.push({ code: 'INVIGILATOR_CLASH', message: 'An invigilator is already booked at this time' }); }
  return issues;
}

export async function createExamSession(input: { semesterId: number; type: string; title: string; actorId: number }): Promise<Row> { const [id] = await sequelize.query('INSERT INTO exam_sessions (semester_id,type,title,created_by,created_at,updated_at) VALUES (:semesterId,:type,:title,:actorId,NOW(),NOW())', { replacements: input, type: QueryTypes.INSERT }); return (await one('SELECT * FROM exam_sessions WHERE id=:id', { id })) ?? {}; }
export async function addExamPaper(input: { sessionId: number; offeringId: number; sectionId: number; semesterId: number; date: string; start: string; end: string; roomId?: number; maxMarks: number; employeeIds?: number[]; actorId: number }): Promise<Row> {
  return withTransaction(async (tx) => { const issues = await validateExamPaper({ semesterId: input.semesterId, sectionId: input.sectionId, date: input.date, start: input.start, end: input.end, roomId: input.roomId, employeeIds: input.employeeIds }); if (issues.length) throw new ConflictError(`Date-sheet validation failed: ${issues.map((issue) => String(issue.code)).join(', ')}`); const [id] = await sequelize.query(`INSERT INTO exam_papers (session_id,offering_id,section_id,examination_date,start_time,end_time,room_id,max_marks,created_by,created_at,updated_at) VALUES (:sessionId,:offeringId,:sectionId,:date,:start,:end,:roomId,:maxMarks,:actorId,NOW(),NOW())`, { replacements: { ...input, roomId: input.roomId ?? null }, type: QueryTypes.INSERT, transaction: tx }); for (const employeeId of input.employeeIds ?? []) await sequelize.query('INSERT INTO exam_paper_invigilators (paper_id,employee_id,created_at,updated_at) VALUES (:id,:employeeId,NOW(),NOW())', { replacements: { id, employeeId }, type: QueryTypes.INSERT, transaction: tx }); return (await one('SELECT * FROM exam_papers WHERE id=:id', { id }, tx)) ?? {}; });
}
export async function generateSeats(paperId: number, confirm: boolean): Promise<Row> {
  if (!confirm) throw new ForbiddenError('Seat regeneration requires confirm=true');
  return withTransaction(async (tx) => {
    const paper = await one<Row>('SELECT * FROM exam_papers WHERE id=:paperId FOR UPDATE', { paperId }, tx);
    if (!paper) throw new NotFoundError('Exam paper not found');
    await sequelize.query('DELETE FROM exam_seats WHERE paper_id=:paperId', { replacements: { paperId }, type: QueryTypes.DELETE, transaction: tx });
    const students = await many<Row>(
      `SELECT DISTINCT student_user_id AS studentUserId
         FROM student_course_registrations
        WHERE section_id=:sectionId AND status='REGISTERED'
        ORDER BY student_user_id`,
      { sectionId: paper.section_id },
      tx,
    );
    const studentIds = students.map((student) => Number(student.studentUserId));
    const accommodations = studentIds.length
      ? await many<ExamAccommodationRow>(
        `SELECT record.student_user_id AS studentUserId,
                request.accommodation_type AS accommodationType, request.details
           FROM student_admission_records record
           JOIN admission_accommodation_requests request
             ON request.application_id=record.application_id AND request.status='APPROVED'
          WHERE record.student_user_id IN (:studentIds)
          ORDER BY record.student_user_id, request.id`,
        { studentIds },
        tx,
      )
      : [];
    const flagsByStudent = groupExamAccommodationFlags(accommodations.map((row) => ({
      studentUserId: Number(row.studentUserId),
      accommodationType: row.accommodationType,
      details: row.details == null ? null : String(row.details),
    })));
    for (let i = 0; i < students.length; i += 1) {
      const studentUserId = Number(students[i]?.studentUserId);
      await sequelize.query(
        'INSERT INTO exam_seats (paper_id,student_user_id,seat_number,accommodation_flags,created_at) VALUES (:paperId,:studentUserId,:seatNumber,:accommodationFlags,NOW())',
        {
          replacements: {
            paperId,
            studentUserId,
            seatNumber: `S-${String(i + 1).padStart(3, '0')}`,
            accommodationFlags: JSON.stringify(flagsByStudent.get(studentUserId) ?? []),
          },
          type: QueryTypes.INSERT,
          transaction: tx,
        },
      );
    }
    return {
      paperId,
      generated: students.length,
      seats: await many('SELECT * FROM exam_seats WHERE paper_id=:paperId ORDER BY seat_number', { paperId }, tx),
    };
  });
}

export async function hallTicketEligibility(studentUserId: number, sessionId: number): Promise<Row> { const session = await one<Row>('SELECT * FROM exam_sessions WHERE id=:sessionId', { sessionId }); if (!session) throw new NotFoundError('Exam session not found'); const reasons: Row[] = []; const status = await getStudentStatus(studentUserId); if (status !== 'ACTIVE') reasons.push({ code: 'STUDENT_STATUS', message: `Student status is ${status ?? 'unknown'}` }); const registered = await one<Row>(`SELECT r.id FROM student_course_registrations r JOIN exam_papers p ON p.section_id=r.section_id WHERE p.session_id=:sessionId AND r.student_user_id=:studentUserId AND r.status='REGISTERED' LIMIT 1`, { sessionId, studentUserId }); if (!registered) reasons.push({ code: 'NOT_REGISTERED', message: 'Student is not registered in an exam course' }); const fee = await getFeeClearance(studentUserId, Number(session.semester_id)); if (!fee.cleared) reasons.push({ code: 'FEE_CLEARANCE', message: 'Outstanding fee balance blocks the hall ticket', dueAmount: fee.dueAmount }); const papers = await many<Row>('SELECT section_id AS sectionId FROM exam_papers WHERE session_id=:sessionId', { sessionId }); for (const paper of papers) { const summary = await attendanceSummary(studentUserId, Number(paper.sectionId)); if (!summary.eligible) reasons.push({ code: 'ATTENDANCE', sectionId: paper.sectionId, message: 'Attendance is below the required threshold' }); } const holds = await getActiveHolds(studentUserId); if (holds.some((hold) => Boolean(hold.blocks_results ?? hold.blocksResults))) reasons.push({ code: 'DISCIPLINE_HOLD', message: 'An active hold blocks examination results' }); return { eligible: reasons.length === 0, reasons, fee, status }; }
export async function issueHallTicket(studentUserId: number, sessionId: number, actorId: number, overrideReason?: string): Promise<Row> { return withTransaction(async (tx) => { const existing = await one<Row>('SELECT * FROM hall_tickets WHERE session_id=:sessionId AND student_user_id=:studentUserId FOR UPDATE', { sessionId, studentUserId }, tx); if (existing) return existing; const eligibility = await hallTicketEligibility(studentUserId, sessionId); if (!eligibility.eligible && !overrideReason) throw new ForbiddenError('Hall ticket blocked; an override reason is required'); const seq = await nextValue('HALL_TICKET', String(sessionId), tx); const serial = `HT-${sessionId}-${seq}`; await sequelize.query('INSERT INTO hall_tickets (session_id,student_user_id,serial,issued_by,override_reason,issued_at,created_at,updated_at) VALUES (:sessionId,:studentUserId,:serial,:actorId,:overrideReason,NOW(),NOW(),NOW())', { replacements: { sessionId, studentUserId, serial, actorId, overrideReason: overrideReason ?? null }, type: QueryTypes.INSERT, transaction: tx }); return (await one('SELECT * FROM hall_tickets WHERE serial=:serial', { serial }, tx)) ?? {}; }); }

export async function transitionBatch(batchId: number, action: 'COMPUTE'|'APPROVE'|'LOCK'|'PUBLISH', actorId: number): Promise<Row> { return withTransaction(async (tx) => { const batch = await one<Row>('SELECT * FROM result_batches WHERE id=:batchId FOR UPDATE', { batchId }, tx); if (!batch) throw new NotFoundError('Result batch not found'); const state = String(batch.state); const next: Record<string, string> = { COMPUTE: 'COMPUTED', APPROVE: 'APPROVED', LOCK: 'LOCKED', PUBLISH: 'PUBLISHED' }; const required: Record<string, string> = { COMPUTE: 'DRAFT', APPROVE: 'COMPUTED', LOCK: 'APPROVED', PUBLISH: 'LOCKED' }; if (state !== required[action]) throw new ConflictError(`Batch is ${state}; cannot ${action}`); await sequelize.query(`UPDATE result_batches SET state=:next, version=version+1, ${action === 'COMPUTE' ? 'computed_at' : action === 'LOCK' ? 'locked_at' : action === 'PUBLISH' ? 'published_at' : 'approved_by'}=${action === 'APPROVE' ? ':actorId' : 'NOW()'}, updated_at=NOW() WHERE id=:batchId`, { replacements: { batchId, next: next[action], actorId }, type: QueryTypes.UPDATE, transaction: tx }); return (await one('SELECT * FROM result_batches WHERE id=:batchId', { batchId }, tx)) ?? {}; }); }
export async function studentResults(studentUserId: number): Promise<Row[]> { return many(`SELECT sm.*, e.title, e.type, e.examination_date AS examinationDate FROM student_marks sm JOIN student_examinations e ON e.id=sm.examination_id WHERE sm.student_user_id=:studentUserId AND sm.status='PUBLISHED' AND (sm.held_reason IS NULL OR sm.held_reason='') ORDER BY e.examination_date`, { studentUserId }); }
export async function studentGpa(studentUserId: number): Promise<Row[]> { return many('SELECT * FROM student_gpa_snapshots WHERE student_user_id=:studentUserId ORDER BY semester_id', { studentUserId }); }
export async function requestTranscript(studentUserId: number, type: 'OFFICIAL'|'PROVISIONAL', actorId: number): Promise<Row> { return withTransaction(async (tx) => { const fee = await getFeeClearance(studentUserId, undefined, tx); if (!fee.cleared) throw new ForbiddenError('Transcript blocked by outstanding fee dues'); const [id] = await sequelize.query('INSERT INTO transcript_requests (student_user_id,type,status,created_at,updated_at) VALUES (:studentUserId,:type,\'REQUESTED\',NOW(),NOW())', { replacements: { studentUserId, type }, type: QueryTypes.INSERT, transaction: tx }); void actorId; return (await one('SELECT * FROM transcript_requests WHERE id=:id', { id }, tx)) ?? {}; }); }
export async function issueTranscript(requestId: number, actorId: number): Promise<Row> { return withTransaction(async (tx) => { const req = await one<Row>('SELECT * FROM transcript_requests WHERE id=:requestId FOR UPDATE', { requestId }, tx); if (!req) throw new NotFoundError('Transcript request not found'); if (req.status === 'ISSUED') return req; const seq = await nextValue('TRANSCRIPT', 'GLOBAL', tx); const serial = `TR-${seq}`; const code = `VERIFY-${serial}`; const snapshot = await studentResults(Number(req.student_user_id)); const [transcriptId] = await sequelize.query('INSERT INTO student_transcripts (student_user_id,status,snapshot,verification_code,serial,generated_by,issued_at,created_at,updated_at) VALUES (:studentUserId,:status,:snapshot,:code,:serial,:actorId,NOW(),NOW(),NOW())', { replacements: { studentUserId: req.student_user_id, status: req.type === 'OFFICIAL' ? 'OFFICIAL' : 'UNOFFICIAL', snapshot: JSON.stringify(snapshot), code, serial, actorId }, type: QueryTypes.INSERT, transaction: tx }); await sequelize.query("UPDATE transcript_requests SET status='ISSUED',transcript_id=:transcriptId,serial=:serial,updated_at=NOW() WHERE id=:requestId", { replacements: { requestId, transcriptId, serial }, type: QueryTypes.UPDATE, transaction: tx }); return (await one('SELECT * FROM transcript_requests WHERE id=:requestId', { requestId }, tx)) ?? {}; }); }
export async function verifyTranscript(code: string): Promise<Row> { const row = await one<Row>('SELECT verification_code AS verificationCode,issued_at AS issuedAt,status FROM student_transcripts WHERE verification_code=:code', { code }); return row ? { valid: true, issueDate: row.issuedAt, status: row.status } : { valid: false }; }
export async function graduation(studentUserId: number, actorId: number, approve = false): Promise<Row> { return withTransaction(async (tx) => { let app = await one<Row>('SELECT * FROM graduation_applications WHERE student_user_id=:studentUserId FOR UPDATE', { studentUserId }, tx); if (!app) { const [id] = await sequelize.query('INSERT INTO graduation_applications (student_user_id,created_at,updated_at) VALUES (:studentUserId,NOW(),NOW())', { replacements: { studentUserId }, type: QueryTypes.INSERT, transaction: tx }); app = await one<Row>('SELECT * FROM graduation_applications WHERE id=:id FOR UPDATE', { id }, tx); } if (!app) throw new NotFoundError('Graduation application not found'); const fee = await getFeeClearance(studentUserId, undefined, tx); if (!fee.cleared) throw new ForbiddenError('Fee clearance is required'); if (approve) { if (app.status !== 'CLEARED') throw new ConflictError('Graduation application is not cleared'); const status = await getStudentStatus(studentUserId, tx); if (status !== 'ACTIVE') throw new ForbiddenError('Student must be ACTIVE before graduation'); const serial = `DEG-${await nextValue('DEGREE_CERTIFICATE','GLOBAL',tx)}`; await sequelize.query("UPDATE graduation_applications SET status='DEGREE_ISSUED',approved_by=:actorId,approved_at=NOW(),updated_at=NOW() WHERE id=:id", { replacements: { actorId, id: app.id }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query('INSERT INTO degree_certificates (graduation_application_id,student_user_id,serial,issued_at,created_at,updated_at) VALUES (:id,:studentUserId,:serial,NOW(),NOW(),NOW())', { replacements: { id: app.id, studentUserId, serial }, type: QueryTypes.INSERT, transaction: tx }); } return (await one('SELECT * FROM graduation_applications WHERE id=:id', { id: app.id }, tx)) ?? {}; }); }
