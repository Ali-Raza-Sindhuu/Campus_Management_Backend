import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, toApi } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';

/** Shared Students helpers — docs/13 §8.0. Every query helper takes an optional transaction. */

export const NUMERIC = ['cgpa', 'earnedCredits', 'sgpa', 'activeHolds', 'semesterNo', 'currentSemester', 'fineAmount', 'creditsTransferred', 'totalItems', 'clearedItems'];
/** The date in Pakistan (UTC+5, no daylight saving), whatever the time zone of the server. */
export const today = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
export const publicId = () => randomUUID().replaceAll('-', '').slice(0, 26).toUpperCase();

export async function rows(sql, replacements = {}, transaction, numeric = NUMERIC) {
  const result = await sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
  return result.map((row) => toApi(row, numeric));
}
export async function one(sql, replacements = {}, transaction, numeric = NUMERIC) {
  const [row] = await rows(sql, replacements, transaction, numeric);
  return row ?? null;
}
export async function exec(sql, replacements = {}, transaction) {
  const [, meta] = await sequelize.query(sql, { replacements, transaction });
  return typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
}
export { insertRow, json };

export const fail = (status, code, message, errors) => new AppError(status, code, message, errors);
export const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
export function assertSod(firstUserId, actor, message) {
  if (firstUserId && Number(firstUserId) === Number(actor.userId)) throw fail(403, 'SOD_VIOLATION', message);
}

export const STATUSES = ['active', 'on_leave', 'suspended', 'withdrawn', 'dismissed', 'graduated'];
/** ST4 — allowed status transitions. */
export const TRANSITIONS = {
  active: ['on_leave', 'suspended', 'withdrawn', 'dismissed', 'graduated'],
  on_leave: ['active', 'withdrawn'],
  suspended: ['active', 'dismissed'],
  withdrawn: ['active'],
  dismissed: [],
  graduated: [],
};
export const HOLD_TYPES = ['FINANCE', 'ACADEMIC', 'LIBRARY', 'DISCIPLINE', 'DOCUMENTS', 'HOSTEL'];
export const HOLD_BLOCKS = ['registration', 'exams', 'results', 'transcript', 'degree'];
/** TR16 — an open hold on results also hides the CGPA and the standing that comes from it, on every student page. */
export const resultsHeld = (holds) => holds.some((hold) => !hold.releasedAt && json(hold.blocks, []).includes('results'));
export const CLEARANCE_OFFICES = ['library', 'finance', 'hostel', 'transport', 'department', 'examinations'];

const DEFAULT_REGULATIONS = {
  probationCgpa: 2, dismissAfterProbations: 2, deansListSgpa: 3.5, deansListMinCredits: 15, maxFrozenTerms: 2, maxExtraSemesters: 6,
  idCardReissueFee: 500, creditLoad: { min: 12, normalMax: 18, overloadMax: 21, overloadMinCgpa: 3.5 }, attendanceMinPercent: 75,
  attendanceCondonePercent: 5, repeatGrades: ['F', 'D', 'D+', 'C-'], maxRepeatsPerCourse: 2, repeatPolicy: 'best',
};
/** The shared `academic.regulations` setting (Students, Registration, Exams). */
export async function regulations(transaction) {
  const row = await one("SELECT value FROM settings WHERE `key` = 'academic.regulations'", {}, transaction, []);
  return { ...DEFAULT_REGULATIONS, ...json(row?.value, {}) };
}

export async function mustStudent(id, transaction, lock = false) {
  const student = await one(`SELECT s.*, p.total_semesters, p.code AS program_code FROM students s JOIN programs p ON p.id = s.program_id
    WHERE s.id = :id ${lock ? 'FOR UPDATE' : ''}`, { id }, transaction);
  if (!student) throw notFound('Student');
  return student;
}
export async function studentForUser(userId, transaction) {
  const student = await one('SELECT id FROM students WHERE user_id = :userId', { userId }, transaction);
  if (!student) throw fail(403, 'STUDENT_RECORD_REQUIRED', 'No student record is linked to this account.');
  return mustStudent(student.id, transaction);
}

/** ST4 — the only place that changes `students.status`; writes the history row. */
export async function setStatus(student, toStatus, { reason, effectiveOn = today(), actor }, transaction) {
  if (!TRANSITIONS[student.status]?.includes(toStatus)) {
    throw fail(409, 'INVALID_TRANSITION', `A student who is ${student.status.replace('_', ' ')} cannot become ${toStatus.replace('_', ' ')}.`);
  }
  await exec('UPDATE students SET status = :toStatus, version = version + 1 WHERE id = :id', { toStatus, id: student.id }, transaction);
  await insertRow('student_status_history', { studentId: student.id, fromStatus: student.status, toStatus, reason, effectiveOn, approvedBy: actor?.userId ?? null }, transaction);
  student.status = toStatus;
}

/** Frozen-term count and the maximum number of activated semesters for the student's programme (ST6, ST7). */
export async function termCounts(studentId, transaction) {
  const row = await one(`SELECT COALESCE(MAX(CASE WHEN status <> 'frozen' THEN semester_no END), 0) AS last_semester,
    SUM(status = 'frozen') AS frozen FROM student_terms WHERE student_id = :studentId`, { studentId }, transaction, ['lastSemester', 'frozen']);
  return { lastSemester: Number(row?.lastSemester ?? 0), frozen: Number(row?.frozen ?? 0) };
}

export function auditContext(actor) {
  return actor?.context ?? {};
}
