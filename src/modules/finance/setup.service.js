import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { assertSod, exec, fail, notFound, one, policies, rows } from './shared.js';

/** Fee setup — docs/13 §10.0 F1–F4, A-602 (fee heads, fee structures, policies, collection bank accounts). */

export const listFeeHeads = () => rows(`SELECT h.id, h.code, h.name, h.is_refundable, h.is_one_time, h.sort_order, h.gl_account_id, a.code AS account_code, a.name AS account_name
  FROM fee_heads h LEFT JOIN chart_of_accounts a ON a.id = h.gl_account_id ORDER BY h.sort_order, h.name`);

async function checkAccount(accountId) {
  const account = await one("SELECT id, account_type FROM chart_of_accounts WHERE id = :accountId AND is_postable = 1 AND status = 'active'", { accountId });
  if (!account || !['revenue', 'liability', 'expense'].includes(account.accountType)) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'glAccountId', message: 'Choose an active revenue, liability or expense account' }]);
}

/** F1 */
export async function saveFeeHead(data, id, actor) {
  await checkAccount(data.glAccountId);
  if (id) {
    const affected = await exec('UPDATE fee_heads SET name=:name, gl_account_id=:glAccountId, is_refundable=:refundable, is_one_time=:oneTime, sort_order=:sortOrder WHERE id=:id',
      { ...data, refundable: data.refundable ? 1 : 0, oneTime: data.oneTime ? 1 : 0, id });
    if (!affected && !await one('SELECT id FROM fee_heads WHERE id=:id', { id })) throw notFound('Fee head');
  } else {
    if (await one('SELECT id FROM fee_heads WHERE code=:code', { code: data.code })) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This code is already used' }]);
    id = await insertRow('fee_heads', { code: data.code, name: data.name, glAccountId: data.glAccountId, isRefundable: data.refundable ? 1 : 0, isOneTime: data.oneTime ? 1 : 0, sortOrder: data.sortOrder });
  }
  await audit({ userId: actor.userId, action: id ? 'update' : 'create', entityType: 'fee_head', entityId: id, after: data, context: actor.context });
  return one('SELECT id, code, name FROM fee_heads WHERE id=:id', { id });
}

const STRUCTURE_SELECT = `SELECT fs.id, fs.name, fs.basis, fs.academic_year_label, fs.status, fs.version, fs.supersedes_id, fs.program_id, fs.batch_id,
    fs.created_by, fs.approved_at, p.code AS program_code, p.name AS program_name, p.total_semesters, b.code AS batch_code,
    cu.full_name AS created_by_name, au.full_name AS approved_by_name, fs.created_at
  FROM fee_structures fs JOIN programs p ON p.id = fs.program_id LEFT JOIN batches b ON b.id = fs.batch_id
  LEFT JOIN users cu ON cu.id = fs.created_by LEFT JOIN users au ON au.id = fs.approved_by`;

async function withLines(structures) {
  if (!structures.length) return structures;
  const lines = await rows(`SELECT l.id, l.fee_structure_id, l.fee_head_id, h.code AS fee_head_code, h.name AS fee_head_name, h.is_one_time, h.is_refundable, l.amount
    FROM fee_structure_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.fee_structure_id IN (:ids) ORDER BY h.sort_order`, { ids: structures.map((row) => row.id) });
  return structures.map((row) => {
    const own = lines.filter((line) => line.feeStructureId === row.id);
    const recurring = own.filter((line) => !line.isOneTime).reduce((sum, line) => sum + line.amount, 0);
    const oneTime = own.filter((line) => line.isOneTime).reduce((sum, line) => sum + line.amount, 0);
    return { ...row, lines: own, perTermTotal: recurring, oneTimeTotal: oneTime, firstTermTotal: recurring + oneTime };
  });
}

export async function listFeeStructures(filters = {}) {
  const where = ['1=1'];
  if (filters.status) where.push('fs.status = :status');
  if (filters.programId) where.push('fs.program_id = :programId');
  return withLines(await rows(`${STRUCTURE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.code, fs.batch_id IS NOT NULL, fs.academic_year_label DESC, fs.version DESC`, filters));
}
export async function getFeeStructure(id) {
  const [row] = await withLines(await rows(`${STRUCTURE_SELECT} WHERE fs.id = :id`, { id }));
  if (!row) throw notFound('Fee structure');
  row.usedBy = (await one('SELECT COUNT(*) AS invoices FROM invoices WHERE fee_structure_id = :id', { id })).invoices;
  return row;
}

async function validateStructure(data) {
  const program = await one("SELECT id FROM programs WHERE id = :programId AND status = 'active'", { programId: data.programId });
  if (!program) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'programId', message: 'Choose an active programme' }]);
  if (data.batchId) {
    const batch = await one('SELECT id, program_id FROM batches WHERE id = :batchId', { batchId: data.batchId });
    if (!batch || Number(batch.programId) !== Number(data.programId)) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'batchId', message: 'The batch must belong to this programme' }]);
  }
  const heads = data.lines.map((line) => line.feeHeadId);
  if (new Set(heads).size !== heads.length) throw fail(422, 'VALIDATION_FAILED', 'Each fee head may appear only once.', [{ path: 'lines', message: 'Remove the duplicate fee head' }]);
  const found = await rows("SELECT id, code FROM fee_heads WHERE id IN (:heads)", { heads });
  if (found.length !== heads.length) throw fail(422, 'VALIDATION_FAILED', 'Unknown fee head in the lines.');
  if (found.some((head) => ['CONCESSION', 'TAX_236I', 'LATE_FEE'].includes(head.code))) throw fail(422, 'VALIDATION_FAILED', 'Concession, advance tax and late fee lines are added automatically; remove them from the structure.');
  if (data.basis === 'per_credit_hour' && !found.some((head) => head.code === 'TUITION')) throw fail(422, 'VALIDATION_FAILED', 'A per-credit-hour structure needs a TUITION line (the rate per credit hour).');
}

/** F2: new draft. */
export async function createFeeStructure(data, actor, supersedesId = null) {
  await validateStructure(data);
  const id = await sequelize.transaction(async (transaction) => {
    const newId = await insertRow('fee_structures', { programId: data.programId, batchId: data.batchId ?? null, name: data.name, basis: data.basis, academicYearLabel: data.academicYearLabel, status: 'draft', version: 1, supersedesId, createdBy: actor.userId }, transaction);
    for (const line of data.lines) await insertRow('fee_structure_lines', { feeStructureId: newId, feeHeadId: line.feeHeadId, amount: line.amount }, transaction);
    return newId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'fee_structure', entityId: id, after: data, context: actor.context });
  return getFeeStructure(id);
}

/** Drafts are editable; approved ones are locked (F3). */
export async function updateFeeStructure(id, data, actor) {
  const row = await one('SELECT id, status, version FROM fee_structures WHERE id = :id', { id });
  if (!row) throw notFound('Fee structure');
  if (row.status !== 'draft') throw fail(409, 'INVALID_STATE', 'An approved fee structure is locked. Create a new version to change it.');
  if (Number(row.version) !== data.version) throw fail(409, 'VERSION_CONFLICT', 'This fee structure changed. Reload and try again.');
  await validateStructure(data);
  await sequelize.transaction(async (transaction) => {
    await exec('UPDATE fee_structures SET program_id=:programId, batch_id=:batchId, name=:name, basis=:basis, academic_year_label=:academicYearLabel, version=version+1 WHERE id=:id AND version=:version',
      { ...data, batchId: data.batchId ?? null, id }, transaction);
    await exec('DELETE FROM fee_structure_lines WHERE fee_structure_id = :id', { id }, transaction);
    for (const line of data.lines) await insertRow('fee_structure_lines', { feeStructureId: id, feeHeadId: line.feeHeadId, amount: line.amount }, transaction);
  });
  await audit({ userId: actor.userId, action: 'update', entityType: 'fee_structure', entityId: id, after: data, context: actor.context });
  return getFeeStructure(id);
}

export async function deleteFeeStructure(id, actor) {
  const row = await one('SELECT status FROM fee_structures WHERE id = :id', { id });
  if (!row) throw notFound('Fee structure');
  if (row.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft can be deleted.');
  await sequelize.transaction(async (transaction) => {
    await exec('DELETE FROM fee_structure_lines WHERE fee_structure_id = :id', { id }, transaction);
    await exec("DELETE FROM fee_structures WHERE id = :id AND status = 'draft'", { id }, transaction);
  });
  await audit({ userId: actor.userId, action: 'delete', entityType: 'fee_structure', entityId: id, context: actor.context });
}

/** F3: approval by a second person; the approved version retires the older approved one for the same scope. */
export async function approveFeeStructure(id, version, actor) {
  const row = await one('SELECT id, status, version, created_by, program_id, batch_id, academic_year_label FROM fee_structures WHERE id = :id', { id });
  if (!row) throw notFound('Fee structure');
  if (row.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft fee structure can be approved.');
  if (Number(row.version) !== version) throw fail(409, 'VERSION_CONFLICT', 'This fee structure changed. Reload and try again.');
  assertSod(row.createdBy, actor, 'The person who prepared this fee structure cannot approve it. Ask another finance manager.');
  await sequelize.transaction(async (transaction) => {
    await exec(`UPDATE fee_structures SET status='retired', version=version+1 WHERE status='approved' AND id<>:id AND program_id=:programId
      AND academic_year_label=:year AND ${row.batchId ? 'batch_id=:batchId' : 'batch_id IS NULL'}`, { id, programId: row.programId, year: row.academicYearLabel, batchId: row.batchId }, transaction);
    await exec("UPDATE fee_structures SET status='approved', approved_by=:userId, approved_at=NOW(3), version=version+1 WHERE id=:id AND version=:version", { id, version, userId: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'fee_structure', entityId: id, before: { status: 'draft' }, after: { status: 'approved' }, context: actor.context });
  return getFeeStructure(id);
}

/** F3: copy an approved structure into a new draft. */
export async function newFeeStructureVersion(id, actor) {
  const source = await getFeeStructure(id);
  if (source.status === 'draft') throw fail(409, 'INVALID_STATE', 'This structure is still a draft; edit it directly.');
  const open = await one("SELECT id FROM fee_structures WHERE supersedes_id = :id AND status = 'draft'", { id });
  if (open) throw fail(409, 'INVALID_STATE', 'A draft new version already exists for this structure.', [{ path: 'draftId', message: String(open.id) }]);
  return createFeeStructure({ programId: source.programId, batchId: source.batchId, name: source.name, basis: source.basis, academicYearLabel: source.academicYearLabel,
    lines: source.lines.map((line) => ({ feeHeadId: line.feeHeadId, amount: line.amount })) }, actor, id);
}

/** F4: structure for a student in a term — batch-specific first, then programme. */
export async function resolveStructure({ programId, batchId, yearLabel }, transaction) {
  const found = await rows(`SELECT id, basis, name FROM fee_structures WHERE status = 'approved' AND program_id = :programId AND academic_year_label = :yearLabel
    AND (batch_id = :batchId OR batch_id IS NULL) ORDER BY batch_id IS NULL, id DESC LIMIT 1`, { programId, batchId: batchId ?? 0, yearLabel }, transaction);
  if (!found.length) return null;
  const structure = found[0];
  structure.lines = await rows(`SELECT l.fee_head_id, l.amount, h.code, h.name, h.is_one_time, h.is_refundable
    FROM fee_structure_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.fee_structure_id = :id ORDER BY h.sort_order`, { id: structure.id }, transaction);
  return structure;
}

// ── Policies (Fee setup → Policies) ───────────────────────────────────────────
export async function getPolicies() {
  const [value, banks] = await Promise.all([policies(), listBankAccounts()]);
  return { ...value, bankAccounts: banks };
}
export async function savePolicies(data, actor) {
  const ordered = [...data.refundSchedule].sort((a, b) => a.uptoDay - b.uptoDay);
  if (ordered.some((band, index) => index > 0 && band.percent > ordered[index - 1].percent)) throw fail(422, 'VALIDATION_FAILED', 'Refund percentages must go down as days go up.', [{ path: 'refundSchedule', message: 'Percentages must decrease over time' }]);
  const value = JSON.stringify({ ...data, refundSchedule: ordered });
  await exec("INSERT INTO settings (`key`, value, module, description) VALUES ('finance.policies', :value, 'finance', 'Finance policies') ON DUPLICATE KEY UPDATE value = :value", { value });
  await audit({ userId: actor.userId, action: 'update', entityType: 'finance_policies', entityId: 0, after: data, context: actor.context });
  return getPolicies();
}

export const listBankAccounts = () => rows(`SELECT b.id, b.bank_name, b.branch_name, b.branch_code, b.account_title, b.account_no, b.iban, b.gl_account_id, a.code AS account_code,
  b.is_collection, b.show_on_voucher, b.sort_order, b.status FROM bank_accounts b LEFT JOIN chart_of_accounts a ON a.id = b.gl_account_id ORDER BY b.sort_order, b.id`);
export async function saveBankAccount(data, id, actor) {
  const gl = await one("SELECT id FROM chart_of_accounts WHERE id = :id AND account_type = 'asset' AND is_postable = 1", { id: data.glAccountId });
  if (!gl) throw fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'glAccountId', message: 'Choose a postable asset account (e.g. 1120 Bank — fee collection)' }]);
  const values = { bankName: data.bankName, branchName: data.branchName ?? null, branchCode: data.branchCode ?? null, accountTitle: data.accountTitle, accountNo: data.accountNo, iban: data.iban ?? null,
    glAccountId: data.glAccountId, isCollection: data.isCollection ? 1 : 0, showOnVoucher: data.showOnVoucher ? 1 : 0, sortOrder: data.sortOrder ?? 0, status: data.status ?? 'active' };
  if (id) {
    await exec(`UPDATE bank_accounts SET bank_name=:bankName, branch_name=:branchName, branch_code=:branchCode, account_title=:accountTitle, account_no=:accountNo, iban=:iban,
      gl_account_id=:glAccountId, is_collection=:isCollection, show_on_voucher=:showOnVoucher, sort_order=:sortOrder, status=:status WHERE id=:id`, { ...values, id });
  } else id = await insertRow('bank_accounts', values);
  await audit({ userId: actor.userId, action: 'save', entityType: 'bank_account', entityId: id, after: values, context: actor.context });
  return one('SELECT id, bank_name, account_no FROM bank_accounts WHERE id = :id', { id });
}

/** F7: 236I ATL flag per student account. */
export async function saveStudentProfile(studentId, data, actor) {
  if (!await one('SELECT id FROM students WHERE id = :studentId', { studentId })) throw notFound('Student');
  await exec(`INSERT INTO student_finance_profiles (student_id, guardian_atl, guardian_ntn, notes, updated_by) VALUES (:studentId, :atl, :ntn, :notes, :userId)
    ON DUPLICATE KEY UPDATE guardian_atl = :atl, guardian_ntn = :ntn, notes = :notes, updated_by = :userId`,
  { studentId, atl: data.guardianAtl ? 1 : 0, ntn: data.guardianNtn ?? null, notes: data.notes ?? null, userId: actor.userId });
  await audit({ userId: actor.userId, action: 'update', entityType: 'student_finance_profile', entityId: studentId, after: data, context: actor.context });
  return { studentId, ...data };
}

/** Public fee pages (prospectus): current approved programme-level structure per public programme. */
export async function listPublicFeeStructures({ program } = {}) {
  const structures = await rows(`SELECT fs.id, fs.name, fs.basis, fs.academic_year_label, p.code AS program_code, p.name AS program_name, p.total_semesters, dl.name AS level_name
    FROM fee_structures fs JOIN programs p ON p.id = fs.program_id JOIN degree_levels dl ON dl.id = p.degree_level_id
    WHERE fs.status = 'approved' AND fs.batch_id IS NULL AND p.is_public = 1 AND p.status = 'active' ${program ? 'AND p.code = :program' : ''}
    ORDER BY dl.sort_order, p.name, fs.academic_year_label DESC`, { program });
  const latest = [...new Map(structures.map((row) => [row.programCode, row])).values()];
  if (!latest.length) return [];
  const lines = await rows(`SELECT l.fee_structure_id, h.code, h.name, h.is_one_time, h.is_refundable, l.amount
    FROM fee_structure_lines l JOIN fee_heads h ON h.id = l.fee_head_id WHERE l.fee_structure_id IN (:ids) ORDER BY h.sort_order`, { ids: latest.map((row) => row.id) });
  return latest.map(({ id, ...structure }) => {
    const own = lines.filter((line) => line.feeStructureId === id).map(({ feeStructureId, ...line }) => line);
    const oneTime = own.filter((line) => line.isOneTime);
    const perSemester = own.filter((line) => !line.isOneTime);
    const semesterTotal = perSemester.reduce((sum, line) => sum + line.amount, 0);
    const oneTimeTotal = oneTime.reduce((sum, line) => sum + line.amount, 0);
    return { ...structure, oneTime, perSemester, semesterTotal, oneTimeTotal, firstSemesterTotal: semesterTotal + oneTimeTotal, programTotal: semesterTotal * structure.totalSemesters + oneTimeTotal };
  });
}

export const listPublicScholarships = () => rows(`SELECT id, code, name, scheme_type, funding_source, value_type, value, summary, eligibility, how_to_apply, renewal_min_cgpa
  FROM scholarship_schemes WHERE is_public = 1 AND status = 'active'
  ORDER BY FIELD(scheme_type, 'merit', 'need_based', 'external', 'sports', 'hafiz', 'employee_ward'), value DESC`, {}, undefined, ['value', 'renewalMinCgpa']);
