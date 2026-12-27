import { audit, can } from '../identity/index.js';
import { regulations } from '../registration/index.js';
import { AppError } from '../../shared/errors/AppError.js';
import { select } from '../../shared/db/query.js';
import { REPORTS } from './catalogue.js';

/** A-921 Reports — docs/13 RP1–RP4. */
const SHOWN = 2000;
const EXPORTED = 10000;
const DAY = 86_400_000;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const back = (days) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(Date.now() - days * DAY));
/** The moment a day starts in Pakistan. */
const startOf = (day, plus = 0) => new Date(new Date(`${day}T00:00:00+05:00`).getTime() + plus * DAY);
const permitted = (access) => REPORTS.filter((item) => can(access, item.permission));

/** RP1: the reports this person may open. */
export const listReports = (access) => permitted(access).map(({ key, module, title }) => ({ key, module, title }));

/** The choices of each filter; the first one is used when nothing is chosen (RP3). */
const CHOICES = {
  term: () => select(`SELECT id, CONCAT(code, ', ', name) AS label FROM terms ORDER BY FIELD(status, 'in_progress', 'exams') DESC, status = 'planned', starts_on DESC`),
  cycle: () => select("SELECT id, name AS label FROM admission_cycles ORDER BY status = 'draft', opens_at DESC"),
  month: () => select("SELECT id, DATE_FORMAT(CONCAT(month, '-01'), '%M %Y') AS label FROM payroll_runs WHERE employee_count > 0 ORDER BY month DESC"),
  program: () => select("SELECT id, CONCAT(code, ', ', name) AS label FROM programs WHERE deleted_at IS NULL AND status <> 'draft' ORDER BY code"),
  department: () => select("SELECT id, name AS label FROM departments WHERE deleted_at IS NULL ORDER BY name"),
};
const REQUIRED = { term: 'termId', cycle: 'cycleId', month: 'runId' };
const OPTIONAL = { program: 'programId', department: 'departmentId' };

function find(access, key) {
  const item = permitted(access).find((entry) => entry.key === key);
  if (!item) throw new AppError(404, 'NOT_FOUND', 'This report does not exist or is not open to you');
  return item;
}

async function values(item, input) {
  const options = {}; const chosen = {};
  for (const filter of item.filters.filter((name) => CHOICES[name])) {
    const list = await CHOICES[filter](); const name = REQUIRED[filter] ?? OPTIONAL[filter];
    const match = list.find((row) => Number(row.id) === Number(input[name]));
    options[name] = list; chosen[name] = match ? Number(match.id) : REQUIRED[filter] && list[0] ? Number(list[0].id) : null;
  }
  if (item.filters.includes('dates')) {
    chosen.to = input.to ?? today(); chosen.from = input.from ?? back(29);
    if (chosen.from > chosen.to) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'to', message: 'The last day must be after the first day' }]);
  }
  return { options, chosen };
}

async function rowsOf(item, chosen, limit) {
  const replacements = { termId: null, cycleId: null, runId: null, programId: null, departmentId: null, ...chosen };
  if (chosen.from) Object.assign(replacements, { fromTime: startOf(chosen.from), toTime: startOf(chosen.to, 1) });
  if (item.sql.includes(':attendanceMinPercent')) replacements.attendanceMinPercent = (await regulations()).attendanceMinPercent;
  const numeric = item.columns.filter((column) => ['number', 'money', 'percent'].includes(column.type)).map((column) => column.key);
  const list = await select(`${item.sql} LIMIT ${limit + 1}`, replacements, numeric);
  return list.map((row) => { for (const { key, type } of item.columns) if (type === 'percent' && row[key] !== null) row[key] = Math.round(row[key] * 10) / 10; return row; });
}

/** RP2–RP4: the rows of one report with its filters, chart and totals. */
export async function runReport(access, key, input) {
  const item = find(access, key);
  const { options, chosen } = await values(item, input);
  const list = await rowsOf(item, chosen, SHOWN);
  const rows = list.slice(0, SHOWN);
  const totals = Object.fromEntries(item.columns.filter((column) => column.total).map(({ key: name }) => [name, Math.round(rows.reduce((sum, row) => sum + (row[name] ?? 0), 0) * 100) / 100]));
  return { key, module: item.module, title: item.title, filters: item.filters, options, chosen, columns: item.columns, chart: item.chart, rows, totals, more: list.length > SHOWN };
}

/** RP4: the rows for a file. Each export is in the audit log. */
export async function exportReport(access, key, input, { userId, context }) {
  const item = find(access, key);
  const { chosen } = await values(item, input);
  const rows = (await rowsOf(item, chosen, EXPORTED)).slice(0, EXPORTED);
  await audit({ userId, action: 'export', entityType: 'report', after: { report: key, rows: rows.length, ...chosen }, context });
  return { title: item.title, columns: item.columns, rows };
}
