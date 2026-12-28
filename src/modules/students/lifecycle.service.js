import { plural } from '../../shared/lib/plural.js';
import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';
import { notifyStudent } from '../comms/index.js';
import { closeTermEnrollments } from '../registration/index.js';
import { assertSod, exec, fail, insertRow, mustStudent, notFound, one, publicId, regulations, rows, setStatus, studentForUser, termCounts, today } from './shared.js';
import { startClearance } from './services.service.js';

/** Student lifecycle — docs/13 ST4–ST10. */

async function inTransaction(work) {
  const transaction = await sequelize.transaction();
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

/** The term a student is in now: the latest activated (not frozen) term. */
async function currentTerm(studentId, transaction) {
  return one(`SELECT st.term_id, t.code FROM student_terms st JOIN terms t ON t.id = st.term_id WHERE st.student_id = :studentId AND st.status = 'activated'
    ORDER BY t.starts_on DESC LIMIT 1`, { studentId }, transaction);
}

/** ST6 / ST7 — the semester limit for the programme. */
const maxSemesters = (student, rules) => Number(student.totalSemesters ?? 8) + Number(rules.maxExtraSemesters);

/** ST4 — a status change made by the Registrar (suspend, dismiss, reinstate, readmit …) with a reason. */
export async function changeStatus(id, { toStatus, reason, effectiveOn }, actor) {
  const result = await inTransaction(async (transaction) => {
    const student = await mustStudent(id, transaction, true);
    const from = student.status;
    if (toStatus === 'graduated') throw fail(409, 'INVALID_TRANSITION', 'Graduation is recorded by Exams at degree conferral.');
    if (toStatus === 'active' && from === 'withdrawn') await assertWithinDuration(student, transaction);
    await setStatus(student, toStatus, { reason, effectiveOn, actor }, transaction);
    if (toStatus === 'withdrawn') await withdrawEffects(student, actor, transaction);
    if (toStatus === 'dismissed' && student.academicStanding === 'dismissal_recommended') {
      await insertRow('academic_standing_history', { studentId: student.id, standing: 'dismissed', source: 'registrar', note: reason, decidedBy: actor.userId }, transaction);
    }
    return { from, to: toStatus };
  });
  await audit({ userId: actor.userId, action: 'status_change', entityType: 'student', entityId: id, before: { status: result.from }, after: { status: result.to, reason }, context: actor.context });
  return { id, status: result.to };
}

async function assertWithinDuration(student, transaction) {
  const rules = await regulations(transaction);
  const { lastSemester } = await termCounts(student.id, transaction);
  if (lastSemester >= maxSemesters(student, rules)) throw fail(409, 'MAX_DURATION', `The student has used ${lastSemester} of ${maxSemesters(student, rules)} semesters allowed for ${student.programCode}; readmission needs an Academic Council decision.`);
}

/** ST8 — withdrawal effects: current-term courses become W and a withdrawal clearance opens. */
async function withdrawEffects(student, actor, transaction) {
  const term = await currentTerm(student.id, transaction);
  if (term) {
    await closeTermEnrollments(student.id, term.termId, 'withdrawn', transaction);
    await exec("UPDATE student_terms SET status = 'withdrawn', note = 'Withdrawn from the university' WHERE student_id = :studentId AND term_id = :termId", { studentId: student.id, termId: term.termId }, transaction);
  }
  await startClearance(student.id, 'withdrawal', actor, transaction);
}

// ── Status requests (ST7, ST8) ──────────────────────────────────────────────

export async function listStatusRequests({ status } = {}) {
  return rows(`SELECT r.id, r.public_id, r.student_id, r.request_type, r.term_id, r.reason, r.status, r.review_note, r.version, r.created_at, r.reviewed_at,
    s.registration_no, s.full_name, s.status AS student_status, p.code AS program_code, t.code AS term_code, u.full_name AS reviewed_by_name,
    (SELECT COUNT(*) FROM student_terms st WHERE st.student_id = s.id AND st.status = 'frozen') AS frozen_terms
    FROM student_status_requests r JOIN students s ON s.id = r.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN terms t ON t.id = r.term_id
    LEFT JOIN users u ON u.id = r.reviewed_by ${status ? 'WHERE r.status = :status' : ''} ORDER BY r.status = 'pending' DESC, r.created_at DESC`, { status }, undefined, ['frozenTerms']);
}

const REQUEST_NEEDS = { freeze_semester: ['active'], withdraw: ['active', 'on_leave'], readmit: ['on_leave', 'withdrawn'] };

export async function createStatusRequest(userId, { requestType, termId, reason }) {
  const student = await studentForUser(userId);
  if (!REQUEST_NEEDS[requestType].includes(student.status)) throw fail(409, 'INVALID_STATE', `A ${requestType.replace('_', ' ')} request needs the status ${REQUEST_NEEDS[requestType].join(' or ').replace('_', ' ')}.`);
  if (requestType === 'freeze_semester') {
    if (!termId) throw fail(422, 'VALIDATION_FAILED', 'Choose the term to freeze.', [{ path: 'termId', message: 'Choose a term' }]);
    const term = await one("SELECT id, ends_on FROM terms WHERE id = :termId AND ends_on >= CURRENT_DATE", { termId });
    if (!term) throw fail(422, 'VALIDATION_FAILED', 'Only a current or upcoming term can be frozen.', [{ path: 'termId', message: 'Choose a current or upcoming term' }]);
  }
  if (await one("SELECT id FROM student_status_requests WHERE student_id = :studentId AND request_type = :requestType AND status = 'pending'", { studentId: student.id, requestType })) {
    throw fail(409, 'DUPLICATE', 'You already have a pending request of this type.');
  }
  const id = await insertRow('student_status_requests', { publicId: publicId(), studentId: student.id, requestType, termId: termId ?? null, reason, status: 'pending' });
  await audit({ userId, action: 'request', entityType: 'student_status_request', entityId: id, after: { requestType, termId }, context: {} });
  return { id, status: 'pending' };
}

export async function myRequests(userId) {
  const student = await studentForUser(userId);
  const [requests, transfers] = await Promise.all([
    rows(`SELECT r.id, r.request_type, r.reason, r.status, r.review_note, r.created_at, t.code AS term_code FROM student_status_requests r
      LEFT JOIN terms t ON t.id = r.term_id WHERE r.student_id = :id ORDER BY r.id DESC`, { id: student.id }),
    rows(`SELECT tr.id, tr.status, tr.reason, tr.review_note, tr.created_at, p.code AS to_program_code, p.name AS to_program_name FROM student_program_transfers tr
      JOIN programs p ON p.id = tr.to_program_id WHERE tr.student_id = :id ORDER BY tr.id DESC`, { id: student.id }),
  ]);
  const terms = await rows("SELECT id, code, name FROM terms WHERE ends_on >= CURRENT_DATE ORDER BY starts_on");
  const programs = await rows("SELECT id, code, name FROM programs WHERE status = 'active' AND deleted_at IS NULL AND id <> :programId ORDER BY name", { programId: student.programId });
  return { student: { status: student.status, programCode: student.programCode }, requests, transfers, terms, programs };
}

/** Approve / reject a status request (ST7, ST8, ST9). */
export async function reviewStatusRequest(id, { decision, note, version }, actor) {
  const outcome = await inTransaction(async (transaction) => {
    const request = await one('SELECT * FROM student_status_requests WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!request) throw notFound('Status request');
    if (Number(request.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This request changed. Reload and try again.');
    if (request.status !== 'pending') throw fail(409, 'INVALID_STATE', 'Only a pending request can be reviewed.');
    const student = await mustStudent(request.studentId, transaction, true);
    assertSod(student.userId, actor, 'You cannot decide your own request.');
    if (decision === 'approve') await applyRequest(request, student, note, actor, transaction);
    await exec('UPDATE student_status_requests SET status = :status, review_note = :note, reviewed_by = :userId, reviewed_at = NOW(3), version = version + 1 WHERE id = :id',
      { status: decision === 'approve' ? 'approved' : 'rejected', note: note ?? null, userId: actor.userId, id }, transaction);
    await notifyStudent(student.id, { category: 'record', title: `Your ${request.requestType.replaceAll('_', ' ')} request was ${decision === 'approve' ? 'approved' : 'rejected'}`, body: note, link: '/student/requests' }, transaction);
    return { requestType: request.requestType, studentId: student.id };
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'student_status_request', entityId: id, after: { ...outcome, note }, context: actor.context });
  return { id, status: decision === 'approve' ? 'approved' : 'rejected' };
}

async function applyRequest(request, student, note, actor, transaction) {
  const reason = note || request.reason;
  if (request.requestType === 'freeze_semester') {
    const rules = await regulations(transaction);
    const { frozen } = await termCounts(student.id, transaction);
    const already = await one('SELECT status FROM student_terms WHERE student_id = :studentId AND term_id = :termId', { studentId: student.id, termId: request.termId }, transaction);
    if (already?.status === 'frozen') throw fail(409, 'INVALID_STATE', 'That term is already frozen.');
    if (frozen >= Number(rules.maxFrozenTerms)) throw fail(409, 'FREEZE_LIMIT', `The student has already frozen ${plural(frozen, 'term')}; the limit is ${rules.maxFrozenTerms}.`);
    await closeTermEnrollments(student.id, request.termId, 'dropped', transaction);
    await exec(`INSERT INTO student_terms (student_id, term_id, semester_no, status, activated_by, note) VALUES (:studentId, :termId, NULL, 'frozen', :userId, :note)
      ON DUPLICATE KEY UPDATE status = 'frozen', semester_no = NULL, activated_by = :userId, note = :note`, { studentId: student.id, termId: request.termId, userId: actor.userId, note: `Frozen: ${reason}`.slice(0, 500) }, transaction);
    await setStatus(student, 'on_leave', { reason: `Semester freeze approved — ${reason}`, actor }, transaction);
  } else if (request.requestType === 'withdraw') {
    await setStatus(student, 'withdrawn', { reason: `Withdrawal approved — ${reason}`, actor }, transaction);
    await withdrawEffects(student, actor, transaction);
  } else if (request.requestType === 'readmit') {
    await assertWithinDuration(student, transaction);
    await setStatus(student, 'active', { reason: `Readmitted — ${reason}`, actor }, transaction);
  }
}

// ── Programme transfers (ST10) ──────────────────────────────────────────────

export async function listTransfers({ status } = {}) {
  return rows(`SELECT t.id, t.public_id, t.student_id, t.from_program_id, t.to_program_id, t.to_batch_id, t.credits_transferred, t.reason, t.status, t.review_note, t.version, t.created_at,
    s.registration_no, s.full_name, s.cgpa, s.earned_credits, st.intake_term_id, p1.code AS from_program_code, p2.code AS to_program_code, p2.name AS to_program_name, b.code AS to_batch_code
    FROM student_program_transfers t JOIN students s ON s.id = t.student_id JOIN programs p1 ON p1.id = t.from_program_id JOIN programs p2 ON p2.id = t.to_program_id
    LEFT JOIN batches b ON b.id = t.to_batch_id LEFT JOIN batches st ON st.id = s.batch_id ${status ? 'WHERE t.status = :status' : ''} ORDER BY t.status = 'pending' DESC, t.id DESC`, { status });
}

export async function requestTransfer(userId, { toProgramId, reason }) {
  const student = await studentForUser(userId);
  if (student.status !== 'active') throw fail(409, 'INVALID_STATE', 'Only an active student can request a programme transfer.');
  if (Number(student.programId) === Number(toProgramId)) throw fail(422, 'VALIDATION_FAILED', 'Choose a different programme.', [{ path: 'toProgramId', message: 'Choose a different programme' }]);
  if (!await one("SELECT id FROM programs WHERE id = :toProgramId AND status = 'active' AND deleted_at IS NULL", { toProgramId })) throw notFound('Programme');
  if (await one("SELECT id FROM student_program_transfers WHERE student_id = :studentId AND status = 'pending'", { studentId: student.id })) throw fail(409, 'DUPLICATE', 'You already have a pending transfer request.');
  const id = await insertRow('student_program_transfers', { publicId: publicId(), studentId: student.id, fromProgramId: student.programId, toProgramId, reason, status: 'pending' });
  await audit({ userId, action: 'request', entityType: 'student_program_transfer', entityId: id, after: { toProgramId }, context: {} });
  return { id, status: 'pending' };
}

export async function reviewTransfer(id, { decision, toBatchId, creditsTransferred, note, version }, actor) {
  const result = await inTransaction(async (transaction) => {
    const transfer = await one('SELECT * FROM student_program_transfers WHERE id = :id FOR UPDATE', { id }, transaction);
    if (!transfer) throw notFound('Transfer request');
    if (Number(transfer.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This transfer changed. Reload and try again.');
    if (transfer.status !== 'pending') throw fail(409, 'INVALID_STATE', 'Only a pending transfer can be reviewed.');
    const student = await mustStudent(transfer.studentId, transaction, true);
    assertSod(student.userId, actor, 'You cannot decide your own transfer.');
    if (decision === 'approve') {
      const batch = await one('SELECT id, program_id FROM batches WHERE id = :toBatchId', { toBatchId }, transaction);
      if (!batch || Number(batch.programId) !== Number(transfer.toProgramId)) throw fail(422, 'VALIDATION_FAILED', 'Choose a batch of the target programme.', [{ path: 'toBatchId', message: 'Choose a batch of the target programme' }]);
      await exec('UPDATE students SET program_id = :programId, batch_id = :batchId, batch_section_id = NULL, version = version + 1 WHERE id = :studentId', { programId: transfer.toProgramId, batchId: batch.id, studentId: student.id }, transaction);
      await insertRow('student_status_history', { studentId: student.id, fromStatus: student.status, toStatus: student.status, reason: `Programme transfer approved (${creditsTransferred ?? 0} credits carried) — ${note ?? transfer.reason}`.slice(0, 1000), effectiveOn: today(), approvedBy: actor.userId }, transaction);
    }
    await exec(`UPDATE student_program_transfers SET status = :status, to_batch_id = :toBatchId, credits_transferred = :credits, review_note = :note, reviewed_by = :userId, reviewed_at = NOW(3), version = version + 1 WHERE id = :id`,
      { status: decision === 'approve' ? 'approved' : 'rejected', toBatchId: decision === 'approve' ? toBatchId : null, credits: decision === 'approve' ? creditsTransferred ?? 0 : 0, note: note ?? null, userId: actor.userId, id }, transaction);
    await notifyStudent(student.id, { category: 'record', title: `Your programme transfer was ${decision === 'approve' ? 'approved' : 'rejected'}`, body: note, link: '/student/requests' }, transaction);
    return { studentId: student.id };
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'student_program_transfer', entityId: id, after: { ...result, toBatchId, creditsTransferred, note }, context: actor.context });
  return { id, status: decision === 'approve' ? 'approved' : 'rejected' };
}

// ── Term activation (ST6) ───────────────────────────────────────────────────

/** Preview who would be activated for a term and why others are skipped. */
export async function previewActivation({ termId, programId, batchId }) {
  const term = await one('SELECT id, code, name, starts_on FROM terms WHERE id = :termId', { termId });
  if (!term) throw notFound('Term');
  const rules = await regulations();
  const candidates = await rows(`SELECT s.id, s.registration_no, s.full_name, s.status, s.academic_standing, s.batch_id, p.code AS program_code, p.total_semesters, b.code AS batch_code,
    (SELECT st.status FROM student_terms st WHERE st.student_id = s.id AND st.term_id = :termId) AS term_status,
    (SELECT COALESCE(MAX(st.semester_no), 0) FROM student_terms st JOIN terms t2 ON t2.id = st.term_id WHERE st.student_id = s.id AND st.status <> 'frozen' AND t2.starts_on < :startsOn) AS last_semester,
    bt.starts_on AS intake_starts_on
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN terms bt ON bt.id = b.intake_term_id
    WHERE s.status IN ('active', 'on_leave', 'suspended') ${programId ? 'AND s.program_id = :programId' : ''} ${batchId ? 'AND s.batch_id = :batchId' : ''}
    ORDER BY s.registration_no`, { termId, startsOn: term.startsOn, programId, batchId }, undefined, ['totalSemesters', 'lastSemester']);
  const result = candidates.map((row) => {
    const next = Number(row.lastSemester) + 1;
    let skip = null;
    if (row.termStatus === 'activated') skip = 'Already activated';
    else if (row.termStatus === 'frozen') skip = 'Term frozen';
    else if (row.status !== 'active') skip = `Status is ${row.status.replace('_', ' ')}`;
    else if (row.academicStanding === 'dismissal_recommended') skip = 'The Registrar must decide about dismissal first';
    else if (row.intakeStartsOn && String(row.intakeStartsOn).slice(0, 10) > String(term.startsOn).slice(0, 10)) skip = 'Intake term is later than this term';
    else if (next > Number(row.totalSemesters ?? 8) + Number(rules.maxExtraSemesters)) skip = 'Exceeds the maximum duration';
    return { studentId: row.id, registrationNo: row.registrationNo, fullName: row.fullName, programCode: row.programCode, batchCode: row.batchCode, semesterNo: skip ? null : next, skip };
  });
  return { term, eligible: result.filter((row) => !row.skip), skipped: result.filter((row) => row.skip) };
}

export async function activateTerm({ termId, programId, batchId, studentIds }, actor) {
  const preview = await previewActivation({ termId, programId, batchId });
  const chosen = preview.eligible.filter((row) => !studentIds?.length || studentIds.includes(row.studentId));
  await inTransaction(async (transaction) => {
    for (const row of chosen) {
      await exec(`INSERT INTO student_terms (student_id, term_id, semester_no, status, activated_by, note) VALUES (:studentId, :termId, :semesterNo, 'activated', :userId, 'Term activation')
        ON DUPLICATE KEY UPDATE status = 'activated', semester_no = :semesterNo, activated_by = :userId, note = 'Term activation'`, { studentId: row.studentId, termId, semesterNo: row.semesterNo, userId: actor.userId }, transaction);
    }
  });
  await audit({ userId: actor.userId, action: 'activate_term', entityType: 'term', entityId: termId, after: { activated: chosen.length, skipped: preview.skipped.length, programId, batchId }, context: actor.context });
  return { activated: chosen.length, skipped: preview.skipped };
}

// ── Academic standing (ST5) ─────────────────────────────────────────────────

/**
 * Called by Exams when a term's results are published for a student (inside its transaction).
 * `summary` = { sgpa, cgpa, credits, hasFail }. Returns the new standing.
 */
export async function applyTermStanding(studentId, termId, summary, transaction) {
  const rules = await regulations(transaction);
  const previous = await rows(`SELECT standing FROM academic_standing_history WHERE student_id = :studentId AND source = 'results' AND (term_id IS NULL OR term_id <> :termId)
    ORDER BY id DESC LIMIT :limit`, { studentId, termId, limit: Math.max(1, Number(rules.dismissAfterProbations) - 1) }, transaction);
  let standing = 'good';
  if (Number(summary.cgpa) < Number(rules.probationCgpa)) {
    const streak = previous.filter((row) => ['probation', 'dismissal_recommended'].includes(row.standing)).length;
    standing = streak + 1 >= Number(rules.dismissAfterProbations) && previous.length >= Number(rules.dismissAfterProbations) - 1 ? 'dismissal_recommended' : 'probation';
  } else if (Number(summary.sgpa) >= Number(rules.deansListSgpa) && Number(summary.credits) >= Number(rules.deansListMinCredits) && !summary.hasFail) {
    standing = 'deans_list';
  }
  await exec('DELETE FROM academic_standing_history WHERE student_id = :studentId AND term_id = :termId AND source = \'results\'', { studentId, termId }, transaction);
  await insertRow('academic_standing_history', { studentId, termId, sgpa: summary.sgpa, cgpa: summary.cgpa, standing, source: 'results' }, transaction);
  await exec('UPDATE students SET academic_standing = :standing WHERE id = :studentId', { standing, studentId }, transaction);
  return standing;
}

/** Registrar override of a standing (e.g. keep on probation instead of dismissal) — reason required (ST5). */
export async function overrideStanding(id, { standing, note }, actor) {
  await inTransaction(async (transaction) => {
    const student = await mustStudent(id, transaction, true);
    if (!['dismissal_recommended', 'probation'].includes(student.academicStanding)) throw fail(409, 'INVALID_STATE', 'Only a probation or dismissal recommendation can be overridden.');
    await insertRow('academic_standing_history', { studentId: student.id, standing, source: 'registrar', note, decidedBy: actor.userId }, transaction);
    await exec('UPDATE students SET academic_standing = :standing WHERE id = :id', { standing, id: student.id }, transaction);
  });
  await audit({ userId: actor.userId, action: 'override_standing', entityType: 'student', entityId: id, after: { standing, note }, context: actor.context });
  return { id, standing };
}
