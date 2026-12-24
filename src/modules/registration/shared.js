import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, toApi } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';

/** Shared Registration helpers — docs/13 §6.0. Every query helper takes an optional transaction. */

export const NUMERIC = ['credits', 'creditHours', 'cgpa', 'maxSeats', 'enrolledCount', 'seatsLeft', 'gradePoint', 'sessionsHeld', 'present', 'absent', 'late', 'leaveCount', 'attendancePercent', 'semesterNo', 'averageAttendance', 'belowCount', 'enrolledStudents'];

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

/** HTTP status for each rule failure code (docs/13 RG2–RG9, RG12). */
export const CODE_STATUS = {
  NOT_ACTIVE: 423, NOT_ACTIVATED: 423, HOLD_BLOCKS: 423, STANDING_BLOCK: 423, WINDOW_CLOSED: 423, WITHDRAW_CLOSED: 423,
  NOT_OFFERED: 422, PREREQUISITE_MISSING: 422, CREDIT_LIMIT: 422,
  ALREADY_PASSED: 409, REPEAT_LIMIT: 409, ALREADY_REGISTERED: 409, SCHEDULE_CONFLICT: 409, CAPACITY_EXCEEDED: 409,
};

const DEFAULTS = {
  creditLoad: { min: 12, normalMax: 18, overloadMax: 21, overloadMinCgpa: 3.5 }, probationMaxCredits: 15, minCreditsWarning: 12,
  withdrawWeeks: 10, lateRegistrationFee: 1000, attendanceMinPercent: 75, attendanceCondonePercent: 5,
  repeatGrades: ['F', 'D', 'D+', 'C-'], maxRepeatsPerCourse: 2,
};
/** The shared `academic.regulations` setting (Students, Registration, Exams). */
export async function regulations(transaction) {
  const row = await one("SELECT value FROM settings WHERE `key` = 'academic.regulations'", {}, transaction, []);
  const value = json(row?.value, {}) ?? {};
  return { ...DEFAULTS, ...value, creditLoad: { ...DEFAULTS.creditLoad, ...(value.creditLoad ?? {}) } };
}

export const parseBlocks = (value) => {
  const parsed = json(value, []);
  return Array.isArray(parsed) ? parsed : [];
};

export async function studentByUser(userId, transaction) {
  const row = await one('SELECT id FROM students WHERE user_id = :userId', { userId }, transaction);
  if (!row) throw fail(403, 'PORTAL_FORBIDDEN', 'Student record is unavailable.');
  return row.id;
}

export async function mustTerm(termId, transaction) {
  const term = await one('SELECT id, code, name, status, classes_start_on, classes_end_on, starts_on FROM terms WHERE id = :termId', { termId }, transaction);
  if (!term) throw invalid('termId', 'Choose an existing term.');
  return term;
}

export const dateOnly = (value) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);
/** A date as people read it in a message: 31 Dec 2026. */
export const dateInWords = (value) => new Date(`${dateOnly(value)}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** The date in Pakistan (UTC+5, no daylight saving), whatever the time zone of the server. */
export const today = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
export const addDays = (date, days) => new Date(new Date(`${dateOnly(date)}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
