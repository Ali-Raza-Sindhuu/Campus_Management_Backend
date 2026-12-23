import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, toApi } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';

/** Shared Exams helpers — docs/13 §9.0. Every query helper takes an optional transaction. */

export const NUMERIC = ['totalMarks', 'weightPercent', 'obtainedMarks', 'totalPercent', 'gradePoint', 'qualityPoints', 'creditHours', 'credits',
  'attemptedCredits', 'earnedCredits', 'sgpa', 'cgpa', 'attendancePercent', 'examCapacity', 'seatsAllocated', 'assignedSeats', 'durationMin',
  'enrolled', 'enrollmentCount', 'publishedCount', 'markedCount', 'totalCreditHours', 'minCgpa'];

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
export const transaction = (work) => sequelize.transaction(work);
export { insertRow, json };

export const fail = (status, code, message, errors) => new AppError(status, code, message, errors);
export const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
export const invalid = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);

const DEFAULTS = { attendanceMinPercent: 75, attendanceCondonePercent: 5, minGraduationCgpa: 2.0, gradeChangeDays: 30, maxPapersPerDay: 2 };
/** The shared `academic.regulations` setting (Students, Registration, Exams). */
export async function regulations(transaction) {
  const row = await one("SELECT value FROM settings WHERE `key` = 'academic.regulations'", {}, transaction, []);
  return { ...DEFAULTS, ...(json(row?.value, {}) ?? {}) };
}

/** Students (of `ids`) with an active hold that blocks `block` → Map studentId → hold type. */
export async function holdsBlocking(ids, block, transaction) {
  const found = new Map();
  if (!ids.length) return found;
  const list = await rows('SELECT student_id, hold_type, blocks FROM student_holds WHERE released_at IS NULL AND student_id IN (:ids)', { ids }, transaction, []);
  for (const row of list) {
    const blocks = json(row.blocks, []);
    if (Array.isArray(blocks) && blocks.includes(block)) found.set(Number(row.studentId), row.holdType);
  }
  return found;
}

export async function studentByUser(userId, transaction) {
  const row = await one('SELECT id FROM students WHERE user_id = :userId', { userId }, transaction);
  if (!row) throw fail(403, 'PORTAL_FORBIDDEN', 'Student record is unavailable.');
  return Number(row.id);
}

/** DATETIME columns hold UTC (docs/02). Pakistan has no daylight saving: local = UTC + 5 h. */
const OFFSET_MS = 5 * 3_600_000;
export const utc = (value) => new Date(value).toISOString().slice(0, 19).replace('T', ' ');
export const fromLocal = (date, time) => utc(`${date}T${time.length === 5 ? `${time}:00` : time}+05:00`);
export const asDate = (value) => (value instanceof Date ? value : new Date(`${String(value).replace(' ', 'T')}${/Z|\+/.test(String(value)) ? '' : 'Z'}`));
export const localDay = (value) => new Date(asDate(value).getTime() + OFFSET_MS).toISOString().slice(0, 10);
export const today = () => new Date(Date.now() + OFFSET_MS).toISOString().slice(0, 10);
