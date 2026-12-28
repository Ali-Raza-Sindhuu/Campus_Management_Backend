import { pakistanToday } from '../../shared/lib/day.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, toApi } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';

/** Shared Finance helpers — docs/13 §10.0. Every helper takes an optional transaction so callers stay atomic. */

export const MONEY = ['amount', 'total', 'paid', 'balance', 'lateFee', 'debit', 'credit', 'debitTotal', 'creditTotal', 'value', 'subtotal', 'tax', 'spent', 'perSemester', 'semesterTotal'];
export const round2 = (value) => Math.round(Number(value) * 100) / 100;
export const isoDay = (value = pakistanToday()) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
export const daysBetween = (from, to) => Math.round((Date.parse(isoDay(to)) - Date.parse(isoDay(from))) / 86_400_000);
export const addDays = (day, days) => isoDay(new Date(Date.parse(isoDay(day)) + days * 86_400_000));

/** SELECT returning camelCased rows; runs inside `transaction` when given. */
export async function rows(sql, replacements = {}, transaction, numeric = MONEY) {
  const result = await sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
  return result.map((row) => toApi(row, numeric));
}
export async function one(sql, replacements = {}, transaction, numeric = MONEY) {
  const [row] = await rows(sql, replacements, transaction, numeric);
  return row ?? null;
}
export async function exec(sql, replacements = {}, transaction) {
  const [, meta] = await sequelize.query(sql, { replacements, transaction });
  return typeof meta === 'number' ? meta : meta?.affectedRows ?? 0;
}

export const fail = (status, code, message, errors) => new AppError(status, code, message, errors);
export const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
export function assertSod(firstUserId, actor, message) {
  if (firstUserId && Number(firstUserId) === Number(actor.userId)) throw fail(403, 'SOD_VIOLATION', message);
}

/** Gap-free sequence (row lock). */
export async function nextValue(name, transaction) {
  await sequelize.query('INSERT IGNORE INTO finance_sequences (name, next_value) VALUES (:name, 1)', { replacements: { name }, transaction });
  const [row] = await sequelize.query('SELECT next_value FROM finance_sequences WHERE name = :name FOR UPDATE', { replacements: { name }, type: QueryTypes.SELECT, transaction });
  await sequelize.query('UPDATE finance_sequences SET next_value = next_value + 1 WHERE name = :name', { replacements: { name }, transaction });
  return Number(row.next_value);
}
const yy = (day) => isoDay(day).slice(2, 4);
/** Document numbers: INV-27-000001, RCP-27-000001, REF-27-000001, JV-27-000001. */
export async function nextNumber(prefix, day, transaction) {
  const seq = await nextValue(`${prefix}-${yy(day)}`, transaction);
  return `${prefix}-${yy(day)}-${String(seq).padStart(6, '0')}`;
}
/** F8 consumer number: <biller prefix><YY><6-digit sequence>, never reused. */
export async function nextConsumerNo(day, transaction) {
  const { billerPrefix } = await policies(transaction);
  const seq = await nextValue(`VCH-${yy(day)}`, transaction);
  return `${billerPrefix}${yy(day)}${String(seq).padStart(6, '0')}`;
}

export const DEFAULT_POLICIES = {
  voucherTemplate: 'bank3', billerPrefix: '1001', validityDays: 15,
  lateFee: { graceDays: 0, perDay: 100, cap: 3000 },
  refundSchedule: [{ uptoDay: 10, percent: 100 }, { uptoDay: 15, percent: 80 }, { uptoDay: 20, percent: 60 }, { uptoDay: 30, percent: 50 }],
  tax236i: { enabled: false, rate: 5, threshold: 200000 },
  holdGraceDays: 15,
  voucherNotes: 'Fee once paid is not refundable except under the HEC refund policy. Keep the student copy as proof of payment.',
};
export async function policies(transaction) {
  const [row] = await sequelize.query("SELECT value FROM settings WHERE `key` = 'finance.policies'", { type: QueryTypes.SELECT, transaction });
  const stored = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : {};
  return { ...DEFAULT_POLICIES, ...stored, lateFee: { ...DEFAULT_POLICIES.lateFee, ...stored.lateFee }, tax236i: { ...DEFAULT_POLICIES.tax236i, ...stored.tax236i } };
}

/** F10: surcharge for paying `vouchersDue` (due dates) on `paidOn`. */
export function lateFeeFor(dueDate, paidOn, rule) {
  const days = daysBetween(dueDate, paidOn);
  if (days <= Number(rule.graceDays)) return 0;
  return round2(Math.min(Number(rule.cap) || Infinity, (days - Number(rule.graceDays)) * Number(rule.perDay)));
}

export async function accountId(code, transaction) {
  const row = await one("SELECT id FROM chart_of_accounts WHERE code = :code AND status = 'active'", { code }, transaction);
  if (!row) throw fail(409, 'ACCOUNT_MISSING', `Ledger account ${code} is missing. Run the migrations to restore the standard chart of accounts.`);
  return row.id;
}

/**
 * F22: the open period covering `day`. A missing fiscal year (1 Jul – 30 Jun) or month is opened automatically, so the
 * first voucher of a new year never fails; a CLOSED period refuses the posting.
 */
export async function periodFor(day, transaction) {
  const date = isoDay(day);
  const period = await one('SELECT id, status, code FROM fiscal_periods WHERE starts_on <= :date AND ends_on >= :date ORDER BY id LIMIT 1', { date }, transaction);
  if (period) {
    if (period.status !== 'open') throw fail(409, 'PERIOD_CLOSED', `Fiscal period ${period.code} is closed; nothing can be posted on ${date}.`);
    return period.id;
  }
  const [year, month] = date.split('-').map(Number);
  const startYear = month >= 7 ? year : year - 1;
  let fy = await one('SELECT id, status FROM fiscal_years WHERE starts_on <= :date AND ends_on >= :date LIMIT 1', { date }, transaction);
  if (fy?.status === 'closed') throw fail(409, 'PERIOD_CLOSED', `The fiscal year covering ${date} is closed.`);
  if (!fy) {
    const code = `FY${startYear}-${String(startYear + 1).slice(2)}`;
    await exec("INSERT IGNORE INTO fiscal_years (code, starts_on, ends_on, status) VALUES (:code, :starts, :ends, 'open')", { code, starts: `${startYear}-07-01`, ends: `${startYear + 1}-06-30` }, transaction);
    fy = await one('SELECT id FROM fiscal_years WHERE code = :code', { code }, transaction);
  }
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const end = isoDay(new Date(Date.UTC(year, month, 0)));
  const code = `FY${String(startYear + 1).slice(2)}-${String(month).padStart(2, '0')}`;
  await exec("INSERT IGNORE INTO fiscal_periods (fiscal_year_id, code, starts_on, ends_on, status) VALUES (:fy, :code, :start, :end, 'open')", { fy: fy.id, code, start, end }, transaction);
  return (await one('SELECT id FROM fiscal_periods WHERE fiscal_year_id = :fy AND code = :code', { fy: fy.id, code }, transaction)).id;
}

/**
 * Automatic, already-posted journal for a business event (F13, F14, F17). `lines` = [{ code | accountId, debit, credit, memo }].
 * One journal per (sourceType, sourceId); a second call returns the existing entry.
 */
export async function autoJournal({ sourceType, sourceId, date, narration, lines, userId, status = 'posted' }, transaction) {
  const existing = await one('SELECT id, entry_no FROM journal_entries WHERE source_type = :sourceType AND source_id = :sourceId', { sourceType, sourceId }, transaction);
  if (existing) return existing;
  const resolved = [];
  for (const line of lines) {
    const debit = round2(line.debit ?? 0); const credit = round2(line.credit ?? 0);
    if (debit === 0 && credit === 0) continue;
    resolved.push({ accountId: line.accountId ?? await accountId(line.code, transaction), debit, credit, memo: line.memo ?? null, costCenterId: line.costCenterId ?? null });
  }
  const debits = round2(resolved.reduce((sum, line) => sum + line.debit, 0));
  const credits = round2(resolved.reduce((sum, line) => sum + line.credit, 0));
  if (resolved.length < 2 || Math.abs(debits - credits) > 0.005) throw fail(500, 'UNBALANCED_JOURNAL', `Automatic journal for ${sourceType} ${sourceId} does not balance (${debits} / ${credits}).`);
  const fiscalPeriodId = await periodFor(date, transaction);
  const entryNo = await nextNumber('JV', date, transaction);
  const id = await insertRow('journal_entries', {
    entryNo, entryDate: isoDay(date), fiscalPeriodId, sourceType, sourceId, narration: narration.slice(0, 500), status, version: 1,
    createdBy: userId, postedBy: status === 'posted' ? userId : null, postedAt: status === 'posted' ? new Date() : null,
  }, transaction);
  for (const line of resolved) await insertRow('journal_lines', { journalEntryId: id, ...line }, transaction);
  return { id, entryNo };
}

/** Payer display fields, shared by invoices, vouchers, payments and refunds. */
export const PAYER_JOIN = `LEFT JOIN students s ON i.payer_type = 'student' AND s.id = i.payer_id
  LEFT JOIN admission_applications a ON i.payer_type = 'applicant' AND a.id = i.payer_id`;
export const PAYER_COLUMNS = `COALESCE(s.registration_no, a.application_no) AS payer_reference,
  COALESCE(s.full_name, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName'))) AS payer_name`;
/** Invoice display status: issued/partially_paid past due → overdue. */
export const INVOICE_STATUS = `CASE WHEN i.status IN ('issued','partially_paid') AND i.balance > 0 AND i.due_date < CURRENT_DATE THEN 'overdue' ELSE i.status END`;
export const VOUCHER_STATUS = `CASE WHEN c.status IN ('unpaid','partially_paid') AND c.valid_until < CURRENT_DATE THEN 'expired'
  WHEN c.status IN ('unpaid','partially_paid') AND c.due_date < CURRENT_DATE THEN 'overdue' ELSE c.status END`;
