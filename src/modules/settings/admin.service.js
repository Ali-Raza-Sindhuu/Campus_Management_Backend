import { json } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { exec, fail, invalid, one, rows, transaction } from '../teaching/shared.js';

/** Settings admin (A-951 … A-954) — docs/13 §14.1, rules ST1–ST5. */
const stale = () => fail(409, 'VERSION_CONFLICT', 'Someone else changed these settings. Reload and try again.');
const snake = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const log = (actor, entityType, change) => audit({ userId: actor.userId, action: 'update', entityType, entityId: 0, ...change, context: actor.context });
/** Only what changed, so the audit log reads as "from → to". */
function difference(before, after) {
  const keys = Object.keys(after).filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null));
  return { before: Object.fromEntries(keys.map((key) => [key, before[key] ?? null])), after: Object.fromEntries(keys.map((key) => [key, after[key] ?? null])) };
}

const load = async (key, t) => { const row = await one(`SELECT value, version FROM settings WHERE \`key\` = :key ${t ? 'FOR UPDATE' : ''}`, { key }, t, ['version']); return { value: json(row?.value, null), version: row?.version ?? 0 }; };
async function store(key, value, module, version, t) {
  const current = await load(key, t);
  if (current.version !== version) throw stale();
  await exec(current.version ? 'UPDATE settings SET value = :value, version = version + 1 WHERE `key` = :key' : 'INSERT INTO settings (`key`, value, module) VALUES (:key, :value, :module)', { key, value: JSON.stringify(value), module }, t);
  return current.value ?? {};
}

/* ── A-951 Institution and website facts ─────────────────────────────────── */

const FACTS = { stats: ['public.stats', 'content'], highlights: ['public.home.highlights', 'content'], libraryHours: ['public.library.hours', 'library'] };
export async function institution() {
  const row = await one('SELECT * FROM institution_profile ORDER BY id LIMIT 1', {}, undefined, ['version', 'latitude', 'longitude']);
  const facts = {}; const versions = {};
  for (const [name, [key]] of Object.entries(FACTS)) { const item = await load(key); facts[name] = item.value; versions[name] = item.version; }
  return { profile: { ...row, socialLinks: json(row?.socialLinks, {}) }, facts, versions };
}
export async function saveInstitution({ version, ...input }, actor) {
  const change = await transaction(async (t) => {
    const before = await one('SELECT * FROM institution_profile ORDER BY id LIMIT 1 FOR UPDATE', {}, t, ['version', 'latitude', 'longitude']);
    if (!before || before.version !== version) throw stale();
    const row = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, value === '' || value === undefined ? null : key === 'socialLinks' ? JSON.stringify(Object.fromEntries(Object.entries(value).filter(([, link]) => link))) : value]));
    await exec(`UPDATE institution_profile SET ${Object.keys(row).map((key) => `${snake(key)} = :${key}`).join(', ')}, version = version + 1 WHERE id = :id`, { ...row, id: before.id }, t);
    return difference({ ...before, socialLinks: json(before.socialLinks, {}) }, { ...row, socialLinks: json(row.socialLinks, {}) });
  });
  await log(actor, 'institution', change);
  return institution();
}
export async function saveFact(name, { version, value }, actor) {
  const [key, module] = FACTS[name];
  const before = await transaction((t) => store(key, value, module, version, t));
  await log(actor, 'website_facts', { before: { [name]: before }, after: { [name]: value } });
  return institution();
}

/* ── A-952 Numbers ───────────────────────────────────────────────────────── */

/**
 * ST4 — number formats are fixed in code: banks, transcripts and door labels already carry them. The page shows each format,
 * the last number given and where it is made. [name, format, table, column, where, module]
 */
const NUMBERS = [
  ['Registration number', 'NBU-SP27-000123', 'students', 'registration_no', "registration_no LIKE 'NBU-%'", 'Students', 'Given when an admitted applicant becomes a student. Never changes.'],
  ['Application', 'APP-SP27-00001', 'admission_applications', 'application_no', '1 = 1', 'Admissions', 'One series for each admission cycle.'],
  ['Employee number', 'EMP-2026-0001', 'employees', 'employee_no', "employee_no LIKE 'EMP-%'", 'Human resources', 'Starts again every year.'],
  ['Fee invoice', 'INV-26-000001', 'invoices', 'invoice_no', '1 = 1', 'Finance', 'Starts again every year. No number is skipped or used twice.'],
  ['Fee voucher', '100126000001', 'challans', 'challan_no', '1 = 1', 'Finance', 'The number typed at the bank: biller code, year, series.'],
  ['Receipt', 'RCP-26-000001', 'payments', 'receipt_no', 'receipt_no IS NOT NULL', 'Finance', 'Given when a payment is posted.'],
  ['Journal entry', 'JV-26-000001', 'journal_entries', 'entry_no', '1 = 1', 'Finance', 'Every entry of the ledger.'],
  ['Transcript', null, 'transcripts', 'transcript_no', '1 = 1', 'Examinations', 'Printed on the transcript, used to check it.'],
  ['Degree', null, 'degree_conferrals', 'degree_no', 'degree_no IS NOT NULL', 'Examinations', 'Given at conferral.'],
  ['Admission offer', 'O-SP27-000001', 'admission_offers', 'offer_no', '1 = 1', 'Admissions', 'Printed on the offer letter.'],
  ['Refund', 'REF-26-000001', 'refunds', 'refund_no', '1 = 1', 'Finance', 'Starts again every year.'],
  ['Payslip', null, 'payslips', 'payslip_no', '1 = 1', 'Human resources', 'One for each person and month.'],
  ['Disciplinary case', 'DC-2026-0001', 'disciplinary_cases', 'case_no', '1 = 1', 'Students', 'Starts again every year.'],
  ['Maintenance request', 'MR-26-0001', 'maintenance_requests', 'ticket_no', '1 = 1', 'Campus', 'One series.'],
  ['Asset tag', 'ITE-0001', 'assets', 'asset_tag', '1 = 1', 'Campus', 'One series for each category. Never reused.'],
];
export async function numbers() {
  // A table or column of a module that is not installed yet simply leaves its number out of the list.
  const columns = new Set((await rows('SELECT CONCAT(table_name, \'.\', column_name) AS name FROM information_schema.columns WHERE table_schema = DATABASE()')).map((row) => row.name));
  return Promise.all(NUMBERS.filter(([, , table, column]) => columns.has(`${table}.${column}`)).map(async ([name, format, table, column, where, module, note]) => {
    const row = await one(`SELECT COUNT(*) AS n, (SELECT ${column} FROM ${table} WHERE ${where} ORDER BY id DESC LIMIT 1) AS last FROM ${table} WHERE ${where}`, {}, undefined, ['n']);
    return { name, format: format ?? row.last, module, note, count: row.n, last: row.last };
  }));
}

/* ── A-953 Texts on documents ────────────────────────────────────────────── */

export const documentTexts = () => load('document.texts');
export async function saveDocumentTexts({ version, ...value }, actor) {
  const before = await transaction((t) => store('document.texts', value, 'settings', version, t));
  await log(actor, 'document_texts', difference(before, value));
  return documentTexts();
}

/* ── A-954 Academic rules ────────────────────────────────────────────────── */

/** ST2 — limits that contradict each other are refused; ST3 — a reason is kept, and past results stay as they are. */
export async function academicRules() {
  const [rules, history] = await Promise.all([
    load('academic.regulations'),
    rows("SELECT a.id, a.created_at, a.`before`, a.`after`, u.full_name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.entity_type = 'academic_regulations' ORDER BY a.id DESC LIMIT 15"),
  ]);
  return { ...rules, history: history.map((row) => { const { reason, ...after } = json(row.after, {}) ?? {}; return { id: row.id, at: row.createdAt, userName: row.userName, reason, before: json(row.before, {}), after }; }) };
}
export async function saveAcademicRules({ version, reason, ...input }, actor) {
  const { creditLoad: load_ } = input;
  if (load_.min > load_.normalMax) throw invalid('creditLoad.normalMax', 'Must not be below the usual minimum.');
  if (load_.normalMax > load_.overloadMax) throw invalid('creditLoad.overloadMax', 'Must not be below the normal maximum.');
  if (input.probationMaxCredits > load_.normalMax) throw invalid('probationMaxCredits', 'Must not be above the normal maximum.');
  if (input.attendanceCondonePercent >= input.attendanceMinPercent) throw invalid('attendanceCondonePercent', 'Must be below the attendance needed.');
  if (input.deansListSgpa <= input.probationCgpa) throw invalid('deansListSgpa', 'Must be above the probation limit.');
  const change = await transaction(async (t) => {
    const before = (await load('academic.regulations', t)).value ?? {};
    // Keys this page does not show are kept as they are.
    const value = { ...before, ...input, minCreditsWarning: load_.min };
    const diff = difference(before, value);
    if (!Object.keys(diff.after).length) throw fail(409, 'INVALID_STATE', 'Nothing was changed.');
    await store('academic.regulations', value, 'academic', version, t);
    return diff;
  });
  await log(actor, 'academic_regulations', { before: change.before, after: { ...change.after, reason } });
  return academicRules();
}
