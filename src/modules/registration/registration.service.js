import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne, toApi } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const fail = (status, code, message, errors = []) => new AppError(status, code, message, errors);
const invalid = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const courseSql = `SELECT e.id AS enrollment_id,e.status AS enrollment_status,e.enrollment_type,e.term_id,
  s.id AS class_section_id,s.code AS section_code,s.max_seats,s.enrolled_count,s.status AS section_status,
  o.status AS offering_status,c.id AS course_id,c.code AS course_code,c.title AS course_title,
  c.credit_hours_theory+c.credit_hours_lab AS credit_hours, d.name AS department_name,
  s.instructor_employee_id, t.code AS term_code
  FROM student_enrollments e JOIN class_sections s ON s.id=e.class_section_id
  JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
  JOIN departments d ON d.id=o.department_id JOIN terms t ON t.id=e.term_id`;

const student = async (userId) => {
  const row = await selectOne('SELECT id,program_id,batch_id,batch_section_id,status FROM students WHERE user_id=:userId', { userId });
  if (!row) throw fail(403, 'PORTAL_FORBIDDEN', 'Student record is unavailable.');
  return row;
};

async function activeWindow(termId, type, profile, transaction) {
  const rows = await sequelize.query(`SELECT * FROM registration_windows WHERE term_id=:termId AND window_type=:type AND status<>'closed'
    AND opens_at<=NOW() AND closes_at>=NOW() ORDER BY opens_at DESC`, { replacements: { termId, type }, type: QueryTypes.SELECT, transaction });
  return rows.find((row) => {
    if (!row.applies_to) return true;
    let applies = row.applies_to;
    if (typeof applies === 'string') { try { applies = JSON.parse(applies); } catch { return false; } }
    const programs = applies?.programIds ?? applies?.programs ?? [];
    const batches = applies?.batchIds ?? applies?.batches ?? [];
    return (!programs.length || programs.map(String).includes(String(profile.programId))) && (!batches.length || batches.map(String).includes(String(profile.batchId)));
  });
}

export async function listWindows({ termId } = {}) {
  // `status` is the stored state; `current_status` is what the window is right now, so a window
  // whose dates have arrived no longer reads "scheduled".
  return select(`SELECT w.id,w.term_id,w.window_type,w.opens_at,w.closes_at,w.applies_to,w.status,t.code AS term_code,
      CASE WHEN w.status = 'closed' OR NOW() > w.closes_at THEN 'closed'
           WHEN NOW() < w.opens_at THEN 'scheduled' ELSE 'open' END AS current_status
    FROM registration_windows w JOIN terms t ON t.id=w.term_id ${termId ? 'WHERE w.term_id=:termId' : ''}
    ORDER BY w.opens_at DESC`, { termId });
}
export async function saveWindow(input, actor, id = null) {
  if (input.opensAt >= input.closesAt) throw invalid('closesAt', 'Closing time must be after opening time.');
  if (!await selectOne('SELECT id FROM terms WHERE id=:id', { id: input.termId })) throw invalid('termId', 'Choose an existing term.');
  if (id) {
    const before = await selectOne('SELECT * FROM registration_windows WHERE id=:id', { id });
    if (!before) throw notFound('Registration window not found');
    await sequelize.query(`UPDATE registration_windows SET term_id=:termId,window_type=:windowType,opens_at=:opensAt,closes_at=:closesAt,applies_to=:appliesTo,status=:status WHERE id=:id`, { replacements: { ...input, appliesTo: input.appliesTo ? JSON.stringify(input.appliesTo) : null, id }, type: QueryTypes.BULKUPDATE });
    await audit({ userId: actor.userId, action: 'update', entityType: 'registration_window', entityId: id, before, after: input, context: actor.context });
    return selectOne('SELECT * FROM registration_windows WHERE id=:id', { id });
  }
  const newId = await insertRow('registration_windows', { ...input, appliesTo: input.appliesTo ?? null });
  await audit({ userId: actor.userId, action: 'create', entityType: 'registration_window', entityId: newId, after: input, context: actor.context });
  return selectOne('SELECT * FROM registration_windows WHERE id=:id', { id: newId });
}

export async function getOfferings(userId, termId) {
  const profile = await student(userId);
  const holds = await select(`SELECT id,hold_type,reason,blocks FROM student_holds WHERE student_id=:studentId AND released_at IS NULL`, { studentId: profile.id });
  const blocked = holds.some((hold) => { let blocks = hold.blocks; if (typeof blocks === 'string') { try { blocks = JSON.parse(blocks); } catch { blocks = []; } } return blocks?.includes('registration'); });
  const windows = await listWindows({ termId });
  const window = windows.find((item) => item.windowType === 'regular' && item.status !== 'closed' && new Date(item.opensAt) <= new Date() && new Date(item.closesAt) >= new Date());
  const sections = await select(`SELECT s.id AS class_section_id,s.code AS section_code,s.max_seats,s.enrolled_count,
    c.code AS course_code,c.title AS course_title,c.credit_hours_theory+c.credit_hours_lab AS credit_hours,
    d.name AS department_name,s.instructor_employee_id,
    (SELECT GROUP_CONCAT(CONCAT(ts.day_of_week,':',TIME_FORMAT(ts.start_time,'%H:%i'),'-',TIME_FORMAT(ts.end_time,'%H:%i')) ORDER BY ts.day_of_week,ts.start_time SEPARATOR ',') FROM timetable_slots ts WHERE ts.class_section_id=s.id) AS schedule
    FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
    JOIN departments d ON d.id=o.department_id LEFT JOIN batch_sections bs ON bs.id=s.batch_section_id
    WHERE o.term_id=:termId AND o.status='open' AND s.status='active' AND (o.offered_for_batch_id IS NULL OR o.offered_for_batch_id=:batchId)
    AND (s.batch_section_id IS NULL OR s.batch_section_id=:batchSectionId) ORDER BY c.code,s.code`, { termId, batchId: profile.batchId, batchSectionId: profile.batchSectionId });
  return { termId, registrationOpen: Boolean(window) && !blocked && profile.status === 'active', window: window ?? null,
    holds: blocked ? holds.filter((h) => { let b=h.blocks; try { if(typeof b==='string') b=JSON.parse(b); } catch { b=[]; } return b?.includes('registration'); }) : [],
    offerings: sections.map((section) => ({ ...section, seatsLeft: Math.max(0, Number(section.maxSeats)-Number(section.enrolledCount)) })) };
}

export async function listEnrollments(userId, termId) {
  const profile = await student(userId);
  return select(`${courseSql} WHERE e.student_id=:studentId ${termId ? 'AND e.term_id=:termId' : ''} ORDER BY t.starts_on DESC,c.code,s.code`, { studentId: profile.id, termId });
}

export async function registerSections(userId, termId, sectionIds) {
  const profile = await student(userId);
  if (profile.status !== 'active') throw fail(423, 'WINDOW_CLOSED', 'Only active students can register.');
  return sequelize.transaction(async (transaction) => {
    const window = await activeWindow(termId, 'regular', profile, transaction);
    if (!window) throw fail(423, 'WINDOW_CLOSED', 'The regular registration window is closed.');
    const blocks = await sequelize.query(`SELECT id,blocks FROM student_holds WHERE student_id=:studentId AND released_at IS NULL`, { replacements: { studentId: profile.id }, type: QueryTypes.SELECT, transaction });
    if (blocks.some((h) => { let b=h.blocks; try { if(typeof b==='string') b=JSON.parse(b); } catch { b=[]; } return b?.includes('registration'); })) throw fail(423, 'WINDOW_CLOSED', 'An active student hold blocks registration.');
    const registered = [];
    const selectedSlots = [];
    for (const sectionId of [...new Set(sectionIds)]) {
      const sections = await sequelize.query(`SELECT s.id,s.max_seats,s.enrolled_count,s.batch_section_id,o.term_id,o.offered_for_batch_id,o.status AS offering_status,s.status
        FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id WHERE s.id=:sectionId FOR UPDATE`, { replacements: { sectionId }, type: QueryTypes.SELECT, transaction });
      // Raw queries return snake_case columns; map before reading camelCase fields.
      const section = sections[0] ? toApi(sections[0]) : null;
      if (!section || Number(section.termId) !== Number(termId) || section.offeringStatus !== 'open' || section.status !== 'active' || (section.offeredForBatchId && Number(section.offeredForBatchId) !== Number(profile.batchId)) || (section.batchSectionId && Number(section.batchSectionId) !== Number(profile.batchSectionId))) throw invalid('sectionIds', 'One or more sections are not available to this student for the selected term.');
      const [exists] = await sequelize.query('SELECT id,status FROM student_enrollments WHERE student_id=:studentId AND class_section_id=:sectionId FOR UPDATE', { replacements: { studentId: profile.id, sectionId }, type: QueryTypes.SELECT, transaction });
      if (exists?.status === 'registered') continue;
      const clash = await sequelize.query(`SELECT 1 FROM timetable_slots mine JOIN timetable_slots theirs ON theirs.day_of_week=mine.day_of_week AND theirs.start_time<mine.end_time AND theirs.end_time>mine.start_time
        JOIN student_enrollments e ON e.class_section_id=theirs.class_section_id AND e.student_id=:studentId AND e.status='registered'
        WHERE mine.class_section_id=:sectionId LIMIT 1`, { replacements: { studentId: profile.id, sectionId }, type: QueryTypes.SELECT, transaction });
      if (clash.length) throw fail(409, 'SCHEDULE_CONFLICT', 'Selected sections conflict with your registered timetable.');
      const slots = await sequelize.query('SELECT day_of_week,start_time,end_time FROM timetable_slots WHERE class_section_id=:sectionId', { replacements: { sectionId }, type: QueryTypes.SELECT, transaction });
      if (slots.some((slot) => selectedSlots.some((previous) => previous.dayOfWeek === slot.dayOfWeek && previous.startTime < slot.endTime && previous.endTime > slot.startTime))) throw fail(409, 'SCHEDULE_CONFLICT', 'Selected sections conflict with each other.');
      selectedSlots.push(...slots.map((slot) => ({ dayOfWeek: slot.dayOfWeek, startTime: slot.start_time, endTime: slot.end_time })));
      const counts = await sequelize.query('UPDATE class_sections SET enrolled_count=enrolled_count+1 WHERE id=:sectionId AND enrolled_count<max_seats', { replacements: { sectionId }, type: QueryTypes.BULKUPDATE, transaction });
      if (!counts) throw fail(409, 'CAPACITY_EXCEEDED', 'A selected class section has no seats left.');
      if (exists) await sequelize.query("UPDATE student_enrollments SET term_id=:termId,status='registered',enrollment_type='regular',registered_at=NOW() WHERE id=:id", { replacements: { termId, id: exists.id }, type: QueryTypes.BULKUPDATE, transaction });
      else await insertRow('student_enrollments', { studentId: profile.id, classSectionId: sectionId, termId, enrollmentType: 'regular', status: 'registered' }, transaction);
      registered.push(Number(sectionId));
    }
    return { registeredSectionIds: registered };
  });
}

export async function createAddDrop(userId, input) {
  const profile = await student(userId);
  const section = await selectOne('SELECT o.term_id FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id WHERE s.id=:id', { id: input.classSectionId });
  if (!section || Number(section.termId) !== Number(input.termId)) throw invalid('classSectionId', 'Choose a section from the selected term.');
  const window = await activeWindow(input.termId, 'add_drop', profile);
  if (!window) throw fail(423, 'WINDOW_CLOSED', 'The add/drop window is closed.');
  if (['drop','swap'].includes(input.action)) {
    const enrollment = await selectOne("SELECT id FROM student_enrollments WHERE student_id=:studentId AND class_section_id=:sectionId AND term_id=:termId AND status='registered'", { studentId: profile.id, sectionId: input.classSectionId, termId: input.termId });
    if (!enrollment) throw invalid('classSectionId', 'Choose a course that you are currently registered in.');
  }
  if (['add','swap'].includes(input.action)) {
    const target = input.action === 'swap' ? input.toClassSectionId : input.classSectionId;
    const candidate = await selectOne(`SELECT o.term_id,o.status AS offering_status,s.status,s.batch_section_id,o.offered_for_batch_id FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id WHERE s.id=:id`, { id: target });
    if (!candidate || Number(candidate.termId) !== Number(input.termId) || candidate.offeringStatus !== 'open' || candidate.status !== 'active' || (candidate.offeredForBatchId && Number(candidate.offeredForBatchId) !== Number(profile.batchId)) || (candidate.batchSectionId && Number(candidate.batchSectionId) !== Number(profile.batchSectionId))) throw invalid('toClassSectionId', 'Choose an available section for your batch and selected term.');
  }
  const id = await insertRow('add_drop_requests', { studentId: profile.id, ...input, status: 'pending', advisorStatus: 'pending' });
  return { id };
}
export async function listAddDrop({ status } = {}) {
  return select(`SELECT r.id,r.student_id,s.registration_no,s.full_name,r.term_id,r.action,r.class_section_id,r.to_class_section_id,r.reason,r.status,r.advisor_status,r.created_at
    FROM add_drop_requests r JOIN students s ON s.id=r.student_id ${status ? 'WHERE r.status=:status' : ''} ORDER BY r.created_at DESC`, { status });
}
export async function listStudentAddDrop(userId) {
  const profile = await student(userId);
  return select(`SELECT r.id,r.term_id,r.action,r.class_section_id,r.to_class_section_id,r.reason,r.status,r.advisor_status,r.created_at
    FROM add_drop_requests r WHERE r.student_id=:studentId ORDER BY r.created_at DESC`, { studentId: profile.id });
}
export async function reviewAddDrop(id, decision, note, actor) {
  const request = await selectOne('SELECT * FROM add_drop_requests WHERE id=:id', { id });
  if (!request) throw notFound('Add/drop request not found');
  if (request.status !== 'pending') throw fail(409, 'VERSION_CONFLICT', 'This request has already been reviewed.');
  await sequelize.transaction(async (transaction) => {
    const [locked] = await sequelize.query('SELECT id,status FROM add_drop_requests WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!locked || locked.status !== 'pending') throw fail(409, 'VERSION_CONFLICT', 'This request has already been reviewed.');
    const act = request.action;
    if (decision === 'approve') {
    const dropId = act === 'swap' ? request.classSectionId : act === 'drop' ? request.classSectionId : null;
    const addId = act === 'swap' ? request.toClassSectionId : act === 'add' ? request.classSectionId : null;
    if (dropId) {
      const changed = await sequelize.query("UPDATE student_enrollments SET status='dropped' WHERE student_id=:studentId AND class_section_id=:sectionId AND term_id=:termId AND status='registered'", { replacements: { studentId: request.studentId, sectionId: dropId, termId: request.termId }, type: QueryTypes.BULKUPDATE, transaction });
      if (!changed) throw fail(409, 'VERSION_CONFLICT', 'The course is no longer registered.');
      await sequelize.query('UPDATE class_sections SET enrolled_count=GREATEST(0,enrolled_count-1) WHERE id=:dropId', { replacements: { dropId }, type: QueryTypes.BULKUPDATE, transaction });
    }
    if (addId) {
      const [targetRow] = await sequelize.query(`SELECT s.id,s.status,o.status AS offering_status,o.term_id,s.batch_section_id,o.offered_for_batch_id,st.batch_id,st.batch_section_id AS student_batch_section_id
        FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN students st ON st.id=:studentId WHERE s.id=:addId`, { replacements: { studentId: request.studentId, addId }, type: QueryTypes.SELECT, transaction });
      // Raw queries return snake_case columns; map before reading camelCase fields.
      const target = targetRow ? toApi(targetRow) : null;
      if (!target || Number(target.termId) !== Number(request.termId) || target.status !== 'active' || target.offeringStatus !== 'open' || (target.offeredForBatchId && Number(target.offeredForBatchId) !== Number(target.batchId)) || (target.batchSectionId && Number(target.batchSectionId) !== Number(target.studentBatchSectionId))) throw fail(409, 'VALIDATION_FAILED', 'The target section is no longer available to this student.');
      const seat = await sequelize.query('UPDATE class_sections SET enrolled_count=enrolled_count+1 WHERE id=:addId AND enrolled_count<max_seats', { replacements: { addId }, type: QueryTypes.BULKUPDATE, transaction });
      if (!seat) throw fail(409, 'CAPACITY_EXCEEDED', 'The target class section has no seats left.');
      const [existing] = await sequelize.query('SELECT id,status FROM student_enrollments WHERE student_id=:studentId AND class_section_id=:sectionId FOR UPDATE', { replacements: { studentId: request.studentId, sectionId: addId }, type: QueryTypes.SELECT, transaction });
      if (existing) await sequelize.query("UPDATE student_enrollments SET status='registered',registered_at=NOW() WHERE id=:id", { replacements: { id: existing.id }, type: QueryTypes.BULKUPDATE, transaction });
      else await insertRow('student_enrollments', { studentId: request.studentId, classSectionId: addId, termId: request.termId, enrollmentType: 'regular', status: 'registered' }, transaction);
    }
    }
    await sequelize.query('UPDATE add_drop_requests SET status=:status,reviewed_by=:userId,reviewed_at=NOW(),review_note=:note WHERE id=:id AND status=\'pending\'', { replacements: { status: decision === 'approve' ? 'approved' : 'rejected', userId: actor.userId, note: note ?? null, id }, type: QueryTypes.BULKUPDATE, transaction });
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'add_drop_request', entityId: id, before: request, after: { decision, note }, context: actor.context });
  return { id, status: decision === 'approve' ? 'approved' : 'rejected' };
}

export async function studentTimetable(userId, termId) {
  const profile = await student(userId);
  return select(`SELECT ts.day_of_week,ts.start_time,ts.end_time,ts.slot_type,r.code AS room_code,s.id AS class_section_id,s.code AS section_code,c.code AS course_code,c.title AS course_title
    FROM student_enrollments e JOIN class_sections s ON s.id=e.class_section_id JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
    JOIN timetable_slots ts ON ts.class_section_id=s.id LEFT JOIN rooms r ON r.id=ts.room_id
    WHERE e.student_id=:studentId AND e.term_id=:termId AND e.status='registered' ORDER BY ts.day_of_week,ts.start_time`, { studentId: profile.id, termId });
}
export async function studentTerms(userId) {
  const profile = await student(userId);
  return select(`SELECT DISTINCT t.id,t.code,t.name,t.term_type,t.starts_on,t.ends_on,t.status
    FROM terms t LEFT JOIN course_offerings o ON o.term_id=t.id AND (o.offered_for_batch_id IS NULL OR o.offered_for_batch_id=:batchId)
    WHERE (t.status IN ('registration','in_progress','planned') AND (o.id IS NOT NULL OR t.id=:admissionTermId))
      OR EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id=:studentId AND e.term_id=t.id)
    ORDER BY t.starts_on DESC`, { batchId: profile.batchId, admissionTermId: profile.admissionTermId, studentId: profile.id });
}
export async function attendanceSummary(userId, termId, sectionId) {
  const profile = await student(userId);
  return select(`SELECT s.id AS class_section_id,s.code AS section_code,c.code AS course_code,c.title AS course_title,
    COUNT(DISTINCT a.id) AS sessions_held,SUM(m.status='present') AS present,SUM(m.status='absent') AS absent,SUM(m.status='late') AS late,SUM(m.status='leave') AS leave_count,
    ROUND(100*SUM(m.status IN ('present','late'))/NULLIF(COUNT(DISTINCT a.id),0),1) AS attendance_percent
    FROM student_enrollments e JOIN class_sections s ON s.id=e.class_section_id JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
    LEFT JOIN attendance_sessions a ON a.class_section_id=s.id AND a.status IN ('submitted','locked')
    LEFT JOIN attendance_marks m ON m.attendance_session_id=a.id AND m.student_enrollment_id=e.id
    WHERE e.student_id=:studentId AND e.term_id=:termId AND e.status='registered' ${sectionId ? 'AND s.id=:sectionId' : ''}
    GROUP BY s.id,s.code,c.code,c.title ORDER BY c.code`, { studentId: profile.id, termId, sectionId });
}
export async function attendanceDetail(userId, sectionId) {
  const profile = await student(userId);
  return select(`SELECT a.id,a.session_date,a.start_time,a.end_time,a.topic,a.status,m.status AS attendance_status,m.remarks
    FROM attendance_sessions a JOIN student_enrollments e ON e.class_section_id=a.class_section_id AND e.student_id=:studentId AND e.status='registered'
    LEFT JOIN attendance_marks m ON m.attendance_session_id=a.id AND m.student_enrollment_id=e.id
    WHERE a.class_section_id=:sectionId ORDER BY a.session_date DESC`, { studentId: profile.id, sectionId });
}
export async function requestLeave(userId, input) {
  const profile = await student(userId);
  if (input.fromDate > input.toDate) throw invalid('toDate', 'End date must be on or after start date.');
  const enrolled = await selectOne("SELECT id FROM student_enrollments WHERE student_id=:studentId AND class_section_id=:sectionId AND status='registered'", { studentId: profile.id, sectionId: input.classSectionId });
  if (!enrolled) throw invalid('classSectionId', 'Choose one of your registered courses.');
  return { id: await insertRow('attendance_leave_requests', { studentId: profile.id, ...input, status: 'pending' }) };
}

export async function adminEnrollments({ termId, search, limit = 25, offset = 0 } = {}) {
  return select(`SELECT e.id,e.student_id,s.registration_no,s.full_name,e.term_id,e.class_section_id,cs.code AS section_code,c.code AS course_code,c.title AS course_title,e.enrollment_type,e.status,e.registered_at
    FROM student_enrollments e JOIN students s ON s.id=e.student_id JOIN class_sections cs ON cs.id=e.class_section_id JOIN course_offerings o ON o.id=cs.course_offering_id JOIN courses c ON c.id=o.course_id
    WHERE (:termId IS NULL OR e.term_id=:termId) AND (:search IS NULL OR s.registration_no LIKE :searchLike OR s.full_name LIKE :searchLike OR c.code LIKE :searchLike)
    ORDER BY s.registration_no,c.code LIMIT :limit OFFSET :offset`, { termId: termId ?? null, search: search ?? null, searchLike: `%${search ?? ''}%`, limit, offset });
}
export async function adminDropEnrollment(id, reason, actor) {
  const enrollment = await selectOne('SELECT id,student_id,class_section_id,term_id,status FROM student_enrollments WHERE id=:id', { id });
  if (!enrollment) throw notFound('Enrollment not found');
  if (enrollment.status !== 'registered') throw fail(409, 'VERSION_CONFLICT', 'Only registered courses can be dropped.');
  await sequelize.transaction(async (transaction) => {
    const changed = await sequelize.query("UPDATE student_enrollments SET status='dropped' WHERE id=:id AND status='registered'", { replacements: { id }, type: QueryTypes.BULKUPDATE, transaction });
    if (!changed) throw fail(409, 'VERSION_CONFLICT', 'This enrollment was already changed.');
    await sequelize.query('UPDATE class_sections SET enrolled_count=GREATEST(0,enrolled_count-1) WHERE id=:sectionId', { replacements: { sectionId: enrollment.classSectionId }, type: QueryTypes.BULKUPDATE, transaction });
  });
  await audit({ userId: actor.userId, action: 'drop', entityType: 'student_enrollment', entityId: id, before: enrollment, after: { status: 'dropped', reason }, context: actor.context });
  return { id, status: 'dropped' };
}
export async function bulkRegister(batchId, termId, sectionIds) {
  const students = await select("SELECT id,user_id FROM students WHERE batch_id=:batchId AND status='active'", { batchId });
  const results = [];
  for (const item of students) {
    try { results.push({ studentId: item.id, ...(await registerSections(item.userId, termId, sectionIds)) }); }
    catch (error) { results.push({ studentId: item.id, error: error.message }); }
  }
  return { total: students.length, results };
}
export async function adminRegisterStudent(studentId, termId, sectionIds) {
  const profile = await selectOne("SELECT user_id FROM students WHERE id=:studentId AND status='active'", { studentId });
  if (!profile) throw notFound('Active student not found');
  return registerSections(profile.userId, termId, sectionIds);
}

export async function createAttendanceSession(sectionId, input, actor) {
  const section = await selectOne('SELECT s.id,o.term_id FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id WHERE s.id=:sectionId', { sectionId });
  if (!section) throw notFound('Class section not found');
  const id = await insertRow('attendance_sessions', { classSectionId: sectionId, sessionDate: input.sessionDate, startTime: input.startTime ?? null, endTime: input.endTime ?? null, roomId: input.roomId ?? null, topic: input.topic ?? null, markedBy: actor.userId, status: 'open' });
  await sequelize.query(`INSERT INTO attendance_marks (attendance_session_id,student_enrollment_id,status)
    SELECT :sessionId,e.id,'absent' FROM student_enrollments e WHERE e.class_section_id=:sectionId AND e.term_id=:termId AND e.status='registered'`, { replacements: { sessionId: id, sectionId, termId: section.termId }, type: QueryTypes.INSERT });
  return selectOne('SELECT * FROM attendance_sessions WHERE id=:id', { id });
}
export async function adminAttendance({ termId } = {}) {
  return select(`SELECT s.id AS class_section_id,s.code AS section_code,c.code AS course_code,c.title AS course_title,COUNT(DISTINCT e.id) AS enrolled_count,COUNT(DISTINCT a.id) AS sessions_count,
    ROUND(AVG(CASE WHEN m.status IN ('present','late') THEN 100 WHEN m.status='absent' THEN 0 ELSE NULL END),1) AS average_attendance
    FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
    LEFT JOIN student_enrollments e ON e.class_section_id=s.id AND e.term_id=o.term_id AND e.status='registered'
    LEFT JOIN attendance_sessions a ON a.class_section_id=s.id AND a.status IN ('submitted','locked') LEFT JOIN attendance_marks m ON m.attendance_session_id=a.id AND m.student_enrollment_id=e.id
    WHERE o.term_id=:termId GROUP BY s.id,s.code,c.code,c.title ORDER BY c.code,s.code`, { termId });
}
export async function attendanceSessions(sectionId) {
  return select('SELECT * FROM attendance_sessions WHERE class_section_id=:sectionId ORDER BY session_date DESC,start_time DESC', { sectionId });
}
export async function attendanceRoster(sessionId) {
  return select(`SELECT m.attendance_session_id,m.student_enrollment_id,m.status,m.remarks,s.registration_no,s.full_name
    FROM attendance_marks m JOIN student_enrollments e ON e.id=m.student_enrollment_id JOIN students s ON s.id=e.student_id WHERE m.attendance_session_id=:sessionId ORDER BY s.registration_no`, { sessionId });
}
export async function saveAttendance(sessionId, marks) {
  const session = await selectOne('SELECT id,status FROM attendance_sessions WHERE id=:id', { id: sessionId });
  if (!session) throw notFound('Attendance session not found');
  if (session.status !== 'open') throw fail(409, 'VERSION_CONFLICT', 'Only open sessions can be edited.');
  const unique = new Set(marks.map((mark) => String(mark.studentEnrollmentId)));
  if (unique.size !== marks.length) throw invalid('marks', 'Each enrolled student can appear only once.');
  const enrolledIds = new Set((await attendanceRoster(sessionId)).map((mark) => String(mark.studentEnrollmentId)));
  if (marks.some((mark) => !enrolledIds.has(String(mark.studentEnrollmentId)))) throw invalid('marks', 'Marks must belong to students enrolled in this attendance session.');
  await sequelize.transaction(async (transaction) => {
    for (const mark of marks) await sequelize.query('UPDATE attendance_marks SET status=:status,remarks=:remarks WHERE attendance_session_id=:sessionId AND student_enrollment_id=:enrollmentId', { replacements: { status: mark.status, remarks: mark.remarks ?? null, sessionId, enrollmentId: mark.studentEnrollmentId }, type: QueryTypes.BULKUPDATE, transaction });
  });
  return attendanceRoster(sessionId);
}
export async function setAttendanceStatus(sessionId, nextStatus, actor) {
  const allowed = { submitted: ['open'], locked: ['submitted'] };
  const session = await selectOne('SELECT * FROM attendance_sessions WHERE id=:id', { id: sessionId });
  if (!session) throw notFound('Attendance session not found');
  if (!allowed[nextStatus]?.includes(session.status)) throw fail(409, 'VERSION_CONFLICT', 'Attendance session cannot move to that status.');
  await sequelize.query('UPDATE attendance_sessions SET status=:status WHERE id=:id', { replacements: { status: nextStatus, id: sessionId }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: nextStatus, entityType: 'attendance_session', entityId: sessionId, before: session, after: { status: nextStatus }, context: actor.context });
  return selectOne('SELECT * FROM attendance_sessions WHERE id=:id', { id: sessionId });
}
