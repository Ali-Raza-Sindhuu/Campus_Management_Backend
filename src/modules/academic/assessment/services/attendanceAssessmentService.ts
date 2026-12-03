import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../lib/errors.js';

type Row = Record<string, unknown>;
const statuses = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED', 'LEAVE'] as const;
export type AttendanceStatus = typeof statuses[number];
const selectOne = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T | undefined> => (await sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction }))[0];
const selectMany = async <T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });

async function settings(transaction?: Transaction): Promise<Row> {
  let row = await selectOne('SELECT * FROM attendance_settings ORDER BY id LIMIT 1 FOR UPDATE', {}, transaction);
  if (!row) {
    await sequelize.query("INSERT INTO attendance_settings (created_at, updated_at) VALUES (NOW(), NOW())", { type: QueryTypes.INSERT, transaction });
    row = await selectOne('SELECT * FROM attendance_settings ORDER BY id LIMIT 1 FOR UPDATE', {}, transaction);
  }
  return row ?? {};
}

async function assertTeacherSection(userId: number, sectionId: number, transaction?: Transaction): Promise<void> {
  const row = await selectOne(`SELECT si.id FROM section_instructors si JOIN teachers_user tu ON tu.employee_id = si.employee_id
    JOIN hr_employees e ON e.id = si.employee_id WHERE tu.user_id=:userId AND si.section_id=:sectionId AND si.status IN ('PLANNED','CONFIRMED') AND tu.account_status='ACTIVE' AND e.status='ACTIVE' LIMIT 1`, { userId, sectionId }, transaction);
  if (!row) throw new ForbiddenError('You are not assigned to this section');
}

async function sessionForUpdate(sessionId: number, transaction: Transaction): Promise<Row> {
  const row = await selectOne('SELECT * FROM student_attendance_sessions WHERE id=:sessionId FOR UPDATE', { sessionId }, transaction);
  if (!row) throw new NotFoundError('Attendance session not found');
  return row;
}

export async function teacherSections(userId: number): Promise<Row[]> {
  return selectMany(`SELECT cos.id AS sectionId, cos.section_code AS sectionCode, c.code AS courseCode, c.title AS courseTitle,
    co.semester_id AS semesterId, si.role, si.status FROM section_instructors si JOIN teachers_user tu ON tu.employee_id=si.employee_id
    JOIN course_offering_sections cos ON cos.id=si.section_id JOIN course_offerings co ON co.id=cos.offering_id JOIN courses c ON c.id=co.course_id
    WHERE tu.user_id=:userId AND si.status IN ('PLANNED','CONFIRMED') ORDER BY c.code, cos.section_code`, { userId });
}

export async function sectionSessions(userId: number, sectionId: number): Promise<Row[]> { await assertTeacherSection(userId, sectionId); return selectMany('SELECT * FROM student_attendance_sessions WHERE section_id=:sectionId ORDER BY session_date,start_time', { sectionId }); }

export async function sessionRoster(userId: number, sessionId: number): Promise<Row[]> {
  return withTransaction(async (tx) => {
    const session = await sessionForUpdate(sessionId, tx); await assertTeacherSection(userId, Number(session.section_id), tx);
    return selectMany(`SELECT r.student_user_id AS studentUserId, r.id AS registrationId, u.first_name AS firstName, u.last_name AS lastName, u.email,
      ar.status, ar.version AS attendanceVersion FROM student_course_registrations r JOIN users u ON u.id=r.student_user_id
      LEFT JOIN student_attendance_records ar ON ar.session_id=:sessionId AND ar.student_user_id=r.student_user_id
      WHERE r.section_id=:sectionId AND r.status='REGISTERED' AND DATE(r.registered_at)<=:sessionDate ORDER BY u.first_name,u.last_name`, { sessionId, sectionId: session.section_id, sessionDate: session.session_date }, tx);
  });
}

export async function markSession(input: { sessionId: number; version: number; marks: Array<{ studentUserId: number; status: AttendanceStatus }>; actorId: number; admin?: boolean; reason?: string }): Promise<Row> {
  return withTransaction(async (tx) => {
    const session = await sessionForUpdate(input.sessionId, tx); const sectionId = Number(session.section_id);
    if (Number(session.version) !== input.version) throw new ConflictError('Attendance session changed by someone else, reload');
    if (!input.admin) await assertTeacherSection(input.actorId, sectionId, tx);
    if (input.admin && (!input.reason || input.reason.trim().length < 3)) throw new ForbiddenError('A reason is required for an administrator attendance override');
    if (session.status === 'LOCKED' && !input.admin) throw new ConflictError('Attendance session is locked');
    const cfg = await settings(tx); const date = new Date(String(session.session_date)); const age = Math.floor((Date.now() - date.getTime()) / 86400000);
    if (!input.admin && age > Number(cfg.marking_window_days ?? 7)) throw new ForbiddenError('The attendance marking window has closed');
    for (const mark of input.marks) {
      if (!statuses.includes(mark.status)) throw new ForbiddenError('Invalid attendance status');
      const registration = await selectOne<Row>(`SELECT id FROM student_course_registrations WHERE student_user_id=:studentUserId AND section_id=:sectionId AND status='REGISTERED' AND DATE(registered_at)<=:sessionDate LIMIT 1`, { studentUserId: mark.studentUserId, sectionId, sessionDate: session.session_date }, tx);
      if (!registration) throw new ForbiddenError('Student is not registered for this session');
      await sequelize.query(`INSERT INTO student_attendance_records (session_id,student_user_id,registration_id,status,version,marked_by,marked_at,created_at,updated_at)
        VALUES (:sessionId,:studentUserId,:registrationId,:status,0,:actorId,NOW(),NOW(),NOW()) ON DUPLICATE KEY UPDATE status=:status, version=version+1, marked_by=:actorId, marked_at=NOW(), updated_at=NOW()`, { replacements: { ...mark, sessionId: input.sessionId, registrationId: registration.id, actorId: input.actorId }, type: QueryTypes.INSERT, transaction: tx });
    }
    await sequelize.query(`UPDATE student_attendance_sessions SET version=version+1, status='SUBMITTED', submitted_by=:actorId, submitted_at=NOW(), updated_at=NOW() WHERE id=:sessionId`, { replacements: { actorId: input.actorId, sessionId: input.sessionId }, type: QueryTypes.UPDATE, transaction: tx });
    if (input.admin) await sequelize.query('INSERT INTO attendance_override_audit (session_id,actor_id,reason,created_at) VALUES (:sessionId,:actorId,:reason,NOW())', { replacements: { sessionId: input.sessionId, actorId: input.actorId, reason: input.reason }, type: QueryTypes.INSERT, transaction: tx });
    return (await sessionForUpdate(input.sessionId, tx));
  });
}

export async function submitSession(userId: number, sessionId: number, version: number): Promise<Row> { return withTransaction(async (tx) => { const row = await sessionForUpdate(sessionId, tx); if (Number(row.version) !== version) throw new ConflictError('Attendance session changed by someone else, reload'); await assertTeacherSection(userId, Number(row.section_id), tx); if (row.status !== 'SUBMITTED') await sequelize.query("UPDATE student_attendance_sessions SET status='SUBMITTED',submitted_by=:userId,submitted_at=NOW(),version=version+1,updated_at=NOW() WHERE id=:id", { replacements: { userId, id: sessionId }, type: QueryTypes.UPDATE, transaction: tx }); return sessionForUpdate(sessionId, tx); }); }

export async function attendanceSummary(studentUserId: number, sectionId: number): Promise<Row> {
  const cfg = await settings(); const row = await selectOne<Row>(`SELECT COUNT(DISTINCT s.id) totalSessions,
    SUM(CASE WHEN r.status='PRESENT' THEN 1 ELSE 0 END) attended, SUM(CASE WHEN r.status='ABSENT' THEN 1 ELSE 0 END) absent,
    SUM(CASE WHEN r.status='LATE' THEN 1 ELSE 0 END) late, SUM(CASE WHEN r.status IN ('EXCUSED','LEAVE') THEN 1 ELSE 0 END) excused
    FROM student_attendance_sessions s LEFT JOIN student_attendance_records r ON r.session_id=s.id AND r.student_user_id=:studentUserId
    WHERE s.section_id=:sectionId AND s.status IN ('SUBMITTED','LOCKED')`, { studentUserId, sectionId });
  const total = Number(row?.totalSessions ?? 0), excused = Number(row?.excused ?? 0); const denominator = Math.max(total - excused, 0); const attended = Number(row?.attended ?? 0); const late = Number(row?.late ?? 0); const percentage = denominator ? ((attended + late * Number(cfg.late_fraction ?? 0.5)) / denominator) * 100 : 0;
  return { studentUserId, sectionId, totalSessions: total, attended, absent: Number(row?.absent ?? 0), late, excused, percentage, thresholdPercent: Number(cfg.threshold_percent ?? 75), eligible: percentage >= Number(cfg.threshold_percent ?? 75) };
}

export async function studentAttendance(studentUserId: number): Promise<Row[]> { const rows = await selectMany<Row>(`SELECT r.section_id AS sectionId,c.code,c.title FROM student_course_registrations r JOIN course_offerings co ON co.id=r.course_offering_id JOIN courses c ON c.id=co.course_id WHERE r.student_user_id=:studentUserId AND r.status IN ('REGISTERED','COMPLETED')`, { studentUserId }); return Promise.all(rows.map(async (row) => ({ ...row, summary: await attendanceSummary(studentUserId, Number(row.sectionId)) }))); }

export async function saveScheme(sectionId: number, actorId: number, components: Array<{ type: string; title: string; weightPercent: number; maxMarks: number }>, version?: number): Promise<Row> { return withTransaction(async (tx) => { await assertTeacherSection(actorId, sectionId, tx); let scheme = await selectOne<Row>('SELECT * FROM assessment_schemes WHERE section_id=:sectionId FOR UPDATE', { sectionId }, tx); if (scheme && version !== undefined && Number(scheme.version) !== version) throw new ConflictError('Assessment scheme changed by someone else, reload'); if (!scheme) { await sequelize.query('INSERT INTO assessment_schemes (section_id,created_by,created_at,updated_at) VALUES (:sectionId,:actorId,NOW(),NOW())', { replacements: { sectionId, actorId }, type: QueryTypes.INSERT, transaction: tx }); scheme = await selectOne<Row>('SELECT * FROM assessment_schemes WHERE section_id=:sectionId FOR UPDATE', { sectionId }, tx); } if (!scheme) throw new NotFoundError('Assessment scheme not found'); await sequelize.query('DELETE FROM assessment_scheme_components WHERE scheme_id=:id', { replacements: { id: scheme.id }, type: QueryTypes.DELETE, transaction: tx }); for (const c of components) await sequelize.query(`INSERT INTO assessment_scheme_components (scheme_id,component_type,title,weight_percent,max_marks,created_at,updated_at) VALUES (:schemeId,:type,:title,:weightPercent,:maxMarks,NOW(),NOW())`, { replacements: { schemeId: scheme.id, type: c.type, title: c.title, weightPercent: c.weightPercent, maxMarks: c.maxMarks }, type: QueryTypes.INSERT, transaction: tx }); return { ...(scheme as Row), components: await selectMany('SELECT * FROM assessment_scheme_components WHERE scheme_id=:id', { id: scheme.id }, tx) }; }); }
export async function getScheme(sectionId: number): Promise<Row> { const scheme = await selectOne<Row>('SELECT * FROM assessment_schemes WHERE section_id=:sectionId', { sectionId }); if (!scheme) throw new NotFoundError('Assessment scheme not found'); return { ...scheme, components: await selectMany('SELECT * FROM assessment_scheme_components WHERE scheme_id=:id ORDER BY id', { id: scheme.id }) }; }
export async function enterMarks(componentId: number, actorId: number, marks: Array<{ studentUserId: number; registrationId: number; marks?: number; status?: string }>): Promise<Row[]> { return withTransaction(async (tx) => { const component = await selectOne<Row>('SELECT c.*,s.section_id,s.status AS scheme_status FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id=c.scheme_id WHERE c.id=:componentId', { componentId }, tx); if (!component) throw new NotFoundError('Assessment component not found'); await assertTeacherSection(actorId, Number(component.section_id), tx); if (component.scheme_status === 'LOCKED') throw new ConflictError('Assessment scheme is locked'); for (const mark of marks) await sequelize.query(`INSERT INTO student_assessment_marks (component_id,student_user_id,registration_id,marks_obtained,status,version,entered_by,entered_at,created_at,updated_at) VALUES (:componentId,:studentUserId,:registrationId,:marks,:status,0,:actorId,NOW(),NOW(),NOW()) ON DUPLICATE KEY UPDATE marks_obtained=:marks,status=:status,version=version+1,entered_by=:actorId,entered_at=NOW(),updated_at=NOW()`, { replacements: { componentId, actorId, marks: mark.marks ?? null, status: mark.status ?? 'ENTERED', ...mark }, type: QueryTypes.INSERT, transaction: tx }); return selectMany('SELECT * FROM student_assessment_marks WHERE component_id=:componentId', { componentId }, tx); }); }
export async function studentAssessment(studentUserId: number, sectionId: number): Promise<Row[]> { return selectMany(`SELECT c.id AS componentId,c.title,c.component_type AS componentType,c.weight_percent AS weightPercent,c.max_marks AS maxMarks,m.marks_obtained AS marks,m.status FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id=c.scheme_id LEFT JOIN student_assessment_marks m ON m.component_id=c.id AND m.student_user_id=:studentUserId WHERE s.section_id=:sectionId AND s.status IN ('APPROVED','LOCKED')`, { studentUserId, sectionId }); }
export async function requestLeave(studentUserId: number, input: { sectionId: number; startDate: string; endDate: string; reason: string; documentPath?: string }): Promise<Row> { const result = await sequelize.query('INSERT INTO attendance_leave_requests (student_user_id,section_id,start_date,end_date,reason,document_path,created_at,updated_at) VALUES (:studentUserId,:sectionId,:startDate,:endDate,:reason,:documentPath,NOW(),NOW())', { replacements: { studentUserId, ...input, documentPath: input.documentPath ?? null }, type: QueryTypes.INSERT }); return { id: result[0] }; }
export async function listShortages(): Promise<Row[]> { return selectMany(`SELECT r.student_user_id AS studentUserId,r.section_id AS sectionId,u.first_name AS firstName,u.last_name AS lastName,AVG(CASE WHEN ar.status='PRESENT' THEN 100 WHEN ar.status='LATE' THEN 50 ELSE 0 END) AS percentage FROM student_course_registrations r JOIN users u ON u.id=r.student_user_id JOIN student_attendance_sessions s ON s.section_id=r.section_id LEFT JOIN student_attendance_records ar ON ar.session_id=s.id AND ar.student_user_id=r.student_user_id WHERE r.status='REGISTERED' GROUP BY r.student_user_id,r.section_id,u.first_name,u.last_name HAVING percentage < 75`, {}); }
