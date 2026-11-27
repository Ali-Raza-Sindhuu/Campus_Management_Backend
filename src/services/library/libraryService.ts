import { QueryTypes, type Model, type ModelStatic, type Transaction } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { claimJob, updateWithVersion, withTransaction } from '../../lib/concurrency.js';
import { postCharge } from '../finance/ledgerService.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import {
  LibraryCategory,
  LibraryCopy,
  LibraryTitle,
  type LibraryMemberRow,
  type LibraryMemberType,
  type LibrarySettingsRow,
} from '../../models/library/index.js';

type Row = Record<string, unknown>;
type PageInput = { page?: number; pageSize?: number; search?: string; status?: string; categoryId?: number; titleId?: number };
type SettingsInput = Omit<LibrarySettingsRow, 'version' | 'unpaid_fine_threshold'> & { version?: number; unpaid_fine_threshold?: number };
type MemberInput = { memberType: LibraryMemberType; studentId?: number; hrEmployeeId?: number };
type TitleInput = {
  isbn?: string | null; title: string; authors: string[]; publisher?: string | null; year?: number | null;
  edition?: string | null; language?: string | null; categoryId?: number | null; subjects: string[];
  description?: string | null; status?: 'ACTIVE' | 'INACTIVE';
};
type CopyInput = { barcode: string; titleId: number; shelfLocation?: string | null; status?: string };
type VersionPatch = { version: number; values: Record<string, unknown> };
type MemberContext = { roleName: string; userId: number };

const page = (input: PageInput) => ({
  limit: Math.min(100, Math.max(1, Number(input.pageSize) || 25)),
  offset: (Math.max(1, Number(input.page) || 1) - 1) * Math.min(100, Math.max(1, Number(input.pageSize) || 25)),
});

async function selectOne<T extends Row>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction): Promise<T | null> {
  const rows = await sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
  return rows[0] ?? null;
}

async function selectMany<T extends Row>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
}

async function insert(sql: string, replacements: Record<string, unknown>, transaction: Transaction): Promise<number> {
  await sequelize.query(sql, { replacements, type: QueryTypes.INSERT, transaction });
  const row = await selectOne<{ id: number }>('SELECT LAST_INSERT_ID() AS id', {}, transaction);
  if (!row) throw new Error('The database did not return the inserted library record id.');
  return Number(row.id);
}

async function requireRow<T extends Row>(sql: string, replacements: Record<string, unknown>, transaction?: Transaction, message = 'Library record not found'): Promise<T> {
  const row = await selectOne<T>(sql, replacements, transaction);
  if (!row) throw new NotFoundError(message);
  return row;
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      throw new Error(`Invalid JSON stored in the library catalogue: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return [];
}

function normalizedTitle(row: Row): Row {
  return { ...row, authors: parseJsonArray(row.authors), subjects: parseJsonArray(row.subjects) };
}

function paginationSql(input: PageInput): { limit: number; offset: number; search: string } {
  const { limit, offset } = page(input);
  return { limit, offset, search: input.search?.trim() ? `%${input.search.trim()}%` : '%' };
}

export async function listCategories(input: PageInput = {}): Promise<Row[]> {
  const { limit, offset, search } = paginationSql(input);
  return selectMany(
    'SELECT * FROM library_categories WHERE name LIKE :search ORDER BY name LIMIT :limit OFFSET :offset',
    { search, limit, offset },
  );
}

export async function listTitles(input: PageInput = {}, publicOnly = false): Promise<Row[]> {
  const { limit, offset, search } = paginationSql(input);
  const where: string[] = ['(:search = \'%\' OR t.title LIKE :search OR CAST(t.authors AS CHAR) LIKE :search OR t.isbn LIKE :search OR CAST(t.subjects AS CHAR) LIKE :search)'];
  const replacements: Record<string, unknown> = { search, limit, offset };
  if (publicOnly) where.push("t.status = 'ACTIVE'");
  if (input.status) { where.push('t.status = :status'); replacements.status = input.status; }
  if (input.categoryId) { where.push('t.category_id = :categoryId'); replacements.categoryId = input.categoryId; }
  const rows = await selectMany(
    `SELECT t.id, t.title, t.authors, t.isbn, t.publisher, t.year, t.edition, t.language,
            t.category_id AS categoryId, c.name AS category, t.subjects, t.description, t.status, t.version,
            COUNT(DISTINCT CASE WHEN cp.status = 'AVAILABLE' THEN cp.id END) AS availabilityCount
     FROM library_titles t LEFT JOIN library_categories c ON c.id = t.category_id
     LEFT JOIN library_copies cp ON cp.title_id = t.id
     WHERE ${where.join(' AND ')}
     GROUP BY t.id ORDER BY t.title LIMIT :limit OFFSET :offset`,
    replacements,
  );
  return rows.map(normalizedTitle);
}

export async function publicCatalogue(input: PageInput = {}): Promise<Row[]> {
  const rows = await listTitles(input, true);
  return rows.map((row) => ({
    title: row.title,
    authors: row.authors,
    category: row.category,
    availabilityCount: Number(row.availabilityCount ?? 0),
  }));
}

export async function getSettings(): Promise<Row[]> {
  return selectMany(
    `SELECT member_type AS memberType,loan_days AS loanDays,max_loans AS maxLoans,
            max_renewals AS maxRenewals,fine_per_day AS finePerDay,fine_cap AS fineCap,
            unpaid_fine_threshold AS unpaidFineThreshold,
            overdue_block_days AS overdueBlockDays,version
     FROM library_settings ORDER BY member_type`,
  );
}

export async function getTitle(id: number): Promise<Row> {
  const row = await requireRow<Row>(
    'SELECT t.*, t.category_id AS categoryId FROM library_titles t WHERE t.id = :id',
    { id },
  );
  return normalizedTitle(row);
}

export async function listCopies(input: PageInput = {}): Promise<Row[]> {
  const { limit, offset, search } = paginationSql(input);
  const where = ["(cp.barcode LIKE :search OR t.title LIKE :search)"];
  const replacements: Record<string, unknown> = { search, limit, offset };
  if (input.status) { where.push('cp.status = :status'); replacements.status = input.status; }
  if (input.titleId) { where.push('cp.title_id = :titleId'); replacements.titleId = input.titleId; }
  return selectMany(
    `SELECT cp.*, cp.title_id AS titleId, cp.shelf_location AS shelfLocation, t.title
     FROM library_copies cp JOIN library_titles t ON t.id = cp.title_id
     WHERE ${where.join(' AND ')} ORDER BY cp.barcode LIMIT :limit OFFSET :offset`,
    replacements,
  );
}

export async function createCategory(input: { name: string; description?: string | null }): Promise<Row> {
  return withTransaction(async (transaction) => {
    const id = await insert(
      'INSERT INTO library_categories (name, description, version, created_at, updated_at) VALUES (:name, :description, 0, NOW(), NOW())',
      { name: input.name, description: input.description ?? null },
      transaction,
    );
    return requireRow<Row>('SELECT * FROM library_categories WHERE id = :id', { id }, transaction);
  });
}

const categoryFields: Record<string, string> = { name: 'name', description: 'description' };
const titleFields: Record<string, string> = {
  isbn: 'isbn', title: 'title', authors: 'authors', publisher: 'publisher', year: 'year',
  edition: 'edition', language: 'language', categoryId: 'category_id', subjects: 'subjects',
  description: 'description', status: 'status',
};
const copyFields: Record<string, string> = { barcode: 'barcode', titleId: 'title_id', shelfLocation: 'shelf_location', status: 'status' };

async function updateVersioned(
  table: 'library_categories' | 'library_titles' | 'library_copies',
  model: ModelStatic<Model>,
  id: number,
  patch: VersionPatch,
  fields: Record<string, string>,
): Promise<Row> {
  return withTransaction(async (transaction) => {
    const current = await model.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!current) throw new NotFoundError(`${table.replace('library_', 'Library ').replace(/s$/, '')} not found.`);
    for (const key of Object.keys(patch.values)) {
      if (!fields[key]) throw new Error(`Unsupported field in library update: ${key}`);
    }
    await updateWithVersion(current, patch.version, patch.values, transaction);
    return current.toJSON() as Row;
  });
}

export const updateCategory = (id: number, patch: VersionPatch): Promise<Row> => updateVersioned('library_categories', LibraryCategory, id, patch, categoryFields);
export const updateTitle = async (id: number, patch: VersionPatch): Promise<Row> => normalizedTitle(await updateVersioned('library_titles', LibraryTitle, id, patch, titleFields));
export async function updateCopy(id: number, patch: VersionPatch): Promise<Row> {
  const status = patch.values.status;
  if (status === 'AVAILABLE' || status === 'WITHDRAWN') {
    const current = await selectOne<Row>('SELECT status FROM library_copies WHERE id=:id', { id });
    if (!current) throw new NotFoundError('Copy not found.');
    if (current.status === 'ISSUED' || current.status === 'RESERVED') {
      throw new ConflictError('Issued or reserved copies must be returned or their hold resolved before changing inventory status.');
    }
  }
  return updateVersioned('library_copies', LibraryCopy, id, patch, copyFields);
}

export async function deleteCategory(id: number): Promise<void> {
  await withTransaction(async (transaction) => {
    await requireRow('SELECT id FROM library_categories WHERE id = :id FOR UPDATE', { id }, transaction);
    await sequelize.query('DELETE FROM library_categories WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function createTitle(input: TitleInput): Promise<Row> {
  return withTransaction(async (transaction) => {
    const id = await insert(
      `INSERT INTO library_titles (isbn, title, authors, publisher, year, edition, language, category_id, subjects, description, status, version, created_at, updated_at)
       VALUES (:isbn, :title, :authors, :publisher, :year, :edition, :language, :categoryId, :subjects, :description, :status, 0, NOW(), NOW())`,
      {
        isbn: input.isbn ?? null, title: input.title, authors: JSON.stringify(input.authors),
        publisher: input.publisher ?? null, year: input.year ?? null, edition: input.edition ?? null,
        language: input.language ?? null, categoryId: input.categoryId ?? null, subjects: JSON.stringify(input.subjects),
        description: input.description ?? null, status: input.status ?? 'ACTIVE',
      },
      transaction,
    );
    return normalizedTitle(await requireRow<Row>('SELECT * FROM library_titles WHERE id = :id', { id }, transaction));
  });
}

export async function deleteTitle(id: number): Promise<void> {
  await withTransaction(async (transaction) => {
    await requireRow('SELECT id FROM library_titles WHERE id = :id FOR UPDATE', { id }, transaction);
    await sequelize.query('DELETE FROM library_titles WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function createCopy(input: CopyInput): Promise<Row> {
  return withTransaction(async (transaction) => {
    const id = await insert(
      `INSERT INTO library_copies (barcode, title_id, shelf_location, status, version, created_at, updated_at)
       VALUES (:barcode, :titleId, :shelfLocation, :status, 0, NOW(), NOW())`,
      { barcode: input.barcode, titleId: input.titleId, shelfLocation: input.shelfLocation ?? null, status: input.status ?? 'AVAILABLE' },
      transaction,
    );
    return requireRow<Row>('SELECT * FROM library_copies WHERE id = :id', { id }, transaction);
  });
}

export async function deleteCopy(id: number): Promise<void> {
  await withTransaction(async (transaction) => {
    const copy = await requireRow<Row>('SELECT * FROM library_copies WHERE id = :id FOR UPDATE', { id }, transaction);
    if (copy.status === 'ISSUED' || copy.status === 'RESERVED') throw new ConflictError('Issued or reserved copies cannot be deleted.');
    await sequelize.query('DELETE FROM library_copies WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function listMembers(input: PageInput = {}): Promise<Row[]> {
  const { limit, offset, search } = paginationSql(input);
  return selectMany(
    `SELECT m.*, m.member_type AS memberType, m.student_id AS studentId, m.hr_employee_id AS hrEmployeeId,
            COALESCE(u.name, e.full_name) AS personName
     FROM library_members m LEFT JOIN users u ON u.id = m.student_id
     LEFT JOIN hr_employees e ON e.id = m.hr_employee_id
     WHERE (:search = '%' OR u.name LIKE :search OR e.full_name LIKE :search OR CAST(m.id AS CHAR) LIKE :search)
     ORDER BY m.id DESC LIMIT :limit OFFSET :offset`,
    { search, limit, offset },
  );
}

export async function createMember(input: MemberInput): Promise<Row> {
  const student = input.memberType === 'STUDENT';
  if (student !== Boolean(input.studentId) || student === Boolean(input.hrEmployeeId)) {
    throw new ConflictError('Provide exactly the identifier matching memberType: studentId for STUDENT or hrEmployeeId for STAFF.');
  }
  return withTransaction(async (transaction) => {
    const personId = student ? input.studentId : input.hrEmployeeId;
    const personTable = student ? 'users' : 'hr_employees';
    await requireRow(`SELECT id FROM ${personTable} WHERE id = :id FOR UPDATE`, { id: personId }, transaction, 'The linked person does not exist.');
    const id = await insert(
      `INSERT INTO library_members (member_type, student_id, hr_employee_id, status, created_at, updated_at)
       VALUES (:memberType, :studentId, :employeeId, 'ACTIVE', NOW(), NOW())`,
      { memberType: input.memberType, studentId: student ? personId : null, employeeId: student ? null : personId },
      transaction,
    );
    return requireRow<Row>('SELECT * FROM library_members WHERE id = :id', { id }, transaction);
  });
}

export async function updateMemberStatus(memberId: number, status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN'): Promise<Row> {
  return withTransaction(async (transaction) => {
    await requireRow('SELECT id FROM library_members WHERE id=:memberId FOR UPDATE', { memberId }, transaction, 'Library member not found.');
    await sequelize.query(
      'UPDATE library_members SET status=:status,updated_at=NOW() WHERE id=:memberId',
      { replacements: { status, memberId }, type: QueryTypes.UPDATE, transaction },
    );
    return requireRow<Row>('SELECT * FROM library_members WHERE id=:memberId', { memberId }, transaction);
  });
}

export async function saveSettings(memberType: LibraryMemberType, input: SettingsInput): Promise<Row> {
  return withTransaction(async (transaction) => {
    const current = await selectOne<Row>('SELECT * FROM library_settings WHERE member_type = :memberType FOR UPDATE', { memberType }, transaction);
    if (current) {
      if (input.version == null || Number(current.version) !== input.version) throw new ConflictError('The library settings version is stale.');
      await sequelize.query(
        `UPDATE library_settings SET loan_days=:loanDays,max_loans=:maxLoans,max_renewals=:maxRenewals,
         fine_per_day=:finePerDay,fine_cap=:fineCap,unpaid_fine_threshold=:unpaidFineThreshold,
         overdue_block_days=:overdueBlockDays,version=version+1,updated_at=NOW()
         WHERE member_type=:memberType`,
        { replacements: { memberType, loanDays: input.loan_days, maxLoans: input.max_loans, maxRenewals: input.max_renewals, finePerDay: input.fine_per_day, fineCap: input.fine_cap, unpaidFineThreshold: input.unpaid_fine_threshold ?? current.unpaid_fine_threshold, overdueBlockDays: input.overdue_block_days }, type: QueryTypes.UPDATE, transaction },
      );
    } else {
      if (input.version != null && input.version !== 0) throw new ConflictError('New settings must use version 0 or omit version.');
      await sequelize.query(
        `INSERT INTO library_settings (member_type,loan_days,max_loans,max_renewals,fine_per_day,fine_cap,unpaid_fine_threshold,overdue_block_days,version,created_at,updated_at)
         VALUES (:memberType,:loanDays,:maxLoans,:maxRenewals,:finePerDay,:fineCap,:unpaidFineThreshold,:overdueBlockDays,0,NOW(),NOW())`,
        { replacements: { memberType, loanDays: input.loan_days, maxLoans: input.max_loans, maxRenewals: input.max_renewals, finePerDay: input.fine_per_day, fineCap: input.fine_cap, unpaidFineThreshold: input.unpaid_fine_threshold ?? 0, overdueBlockDays: input.overdue_block_days }, type: QueryTypes.INSERT, transaction },
      );
    }
    return requireRow<Row>('SELECT * FROM library_settings WHERE member_type = :memberType', { memberType }, transaction);
  });
}

async function assertEligible(member: LibraryMemberRow, transaction: Transaction): Promise<void> {
  if (member.status !== 'ACTIVE') throw new ForbiddenError('A suspended or withdrawn library member cannot borrow.');
  if (member.member_type === 'STAFF') {
    const employee = await selectOne<Row>(
      "SELECT id FROM hr_employees WHERE id = :id AND status = 'ACTIVE' FOR UPDATE",
      { id: member.hr_employee_id },
      transaction,
    );
    if (!employee) throw new ForbiddenError('The linked HR employee is not active.');
    return;
  }
  const columns = await sequelize.getQueryInterface().describeTable('student_profiles');
  if (!columns.status) {
    throw new ConflictError('Student eligibility cannot be verified: student_profiles.status is missing and no getStudentStatus helper exists.');
  }
  const profile = await selectOne<Row>(
    'SELECT status FROM student_profiles WHERE user_id = :userId FOR UPDATE',
    { userId: member.student_id },
    transaction,
  );
  if (!profile || profile.status !== 'ACTIVE') throw new ForbiddenError('The linked student is not active.');
}

async function getSelfMember(context: MemberContext, transaction: Transaction, create: boolean): Promise<LibraryMemberRow | null> {
  if (context.roleName === 'STUDENT') {
    const existing = await selectOne<LibraryMemberRow>(
      'SELECT * FROM library_members WHERE member_type = \'STUDENT\' AND student_id = :userId FOR UPDATE',
      { userId: context.userId },
      transaction,
    );
    if (existing || !create) return existing;
    const id = await insert(
      `INSERT INTO library_members (member_type,student_id,hr_employee_id,status,created_at,updated_at)
       VALUES ('STUDENT',:userId,NULL,'ACTIVE',NOW(),NOW())`,
      { userId: context.userId },
      transaction,
    );
    return requireRow<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:id FOR UPDATE', { id }, transaction);
  }
  const employee = await selectOne<{ id: number }>(
    "SELECT id FROM hr_employees WHERE user_id = :userId AND status = 'ACTIVE' FOR UPDATE",
    { userId: context.userId },
    transaction,
  );
  if (!employee) throw new ForbiddenError('The linked HR employee is not active.');
  const existing = await selectOne<LibraryMemberRow>(
    'SELECT * FROM library_members WHERE member_type = \'STAFF\' AND hr_employee_id = :employeeId FOR UPDATE',
    { employeeId: employee.id },
    transaction,
  );
  if (existing || !create) return existing;
  const id = await insert(
    `INSERT INTO library_members (member_type,student_id,hr_employee_id,status,created_at,updated_at)
     VALUES ('STAFF',NULL,:employeeId,'ACTIVE',NOW(),NOW())`,
    { employeeId: employee.id },
    transaction,
  );
  return requireRow<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:id FOR UPDATE', { id }, transaction);
}

export async function selfCatalogue(input: PageInput = {}): Promise<Row[]> {
  return listTitles(input, true);
}

export async function selfLoans(context: MemberContext): Promise<Row[]> {
  return withTransaction(async (transaction) => {
    const member = await getSelfMember(context, transaction, false);
    if (!member) return [];
    return selectMany(
      `SELECT l.*, l.copy_id AS copyId, l.member_id AS memberId, l.issued_at AS issuedAt, l.due_at AS dueAt,
              l.returned_at AS returnedAt, l.renew_count AS renewCount, cp.barcode, t.title
       FROM library_loans l JOIN library_copies cp ON cp.id=l.copy_id JOIN library_titles t ON t.id=cp.title_id
       WHERE l.member_id=:memberId ORDER BY l.issued_at DESC`,
      { memberId: member.id },
      transaction,
    );
  });
}

export async function selfReservations(context: MemberContext): Promise<Row[]> {
  return withTransaction(async (transaction) => {
    const member = await getSelfMember(context, transaction, false);
    if (!member) return [];
    return selectMany(
      `SELECT r.*, r.title_id AS titleId, r.member_id AS memberId, r.queue_position AS queuePosition,
              r.notified_at AS notifiedAt, r.expires_at AS expiresAt, t.title
       FROM library_reservations r JOIN library_titles t ON t.id=r.title_id
       WHERE r.member_id=:memberId ORDER BY r.created_at DESC`,
      { memberId: member.id },
      transaction,
    );
  });
}

export async function selfFines(context: MemberContext): Promise<Row[]> {
  return withTransaction(async (transaction) => {
    const member = await getSelfMember(context, transaction, false);
    if (!member) return [];
    return selectMany(
      `SELECT f.*, f.loan_id AS loanId, f.member_id AS memberId, f.ledger_entry_id AS ledgerEntryId,
              f.accrual_date AS accrualDate, l.due_at AS dueAt, cp.barcode, t.title
       FROM library_fines f JOIN library_loans l ON l.id=f.loan_id
       JOIN library_copies cp ON cp.id=l.copy_id JOIN library_titles t ON t.id=cp.title_id
       WHERE f.member_id=:memberId ORDER BY f.created_at DESC`,
      { memberId: member.id },
      transaction,
    );
  });
}

async function loadSettings(memberType: LibraryMemberType, transaction: Transaction): Promise<LibrarySettingsRow> {
  const settings = await selectOne<LibrarySettingsRow>('SELECT * FROM library_settings WHERE member_type=:memberType FOR UPDATE', { memberType }, transaction);
  if (!settings) throw new ConflictError(`Library settings for ${memberType} have not been configured.`);
  return settings;
}

export async function issueCopy(barcode: string, memberId: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const copy = await requireRow<Row>('SELECT * FROM library_copies WHERE barcode=:barcode FOR UPDATE', { barcode }, transaction, 'Copy barcode not found.');
    const member = await requireRow<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:memberId FOR UPDATE', { memberId }, transaction, 'Library member not found.');
    await assertEligible(member, transaction);
    const settings = await loadSettings(member.member_type, transaction);
    let heldReservation: Row | null = null;
    if (copy.status === 'RESERVED' && copy.held_for_reservation_id != null) {
      heldReservation = await selectOne<Row>(
        `SELECT * FROM library_reservations WHERE id=:reservationId AND member_id=:memberId
         AND status='HOLD' AND expires_at > NOW() FOR UPDATE`,
        { reservationId: copy.held_for_reservation_id, memberId },
        transaction,
      );
    }
    if (copy.status !== 'AVAILABLE' && !heldReservation) throw new ConflictError('The copy is not available for this member.');
    const activeLoans = await selectOne<{ total: number }>(
      "SELECT COUNT(*) AS total FROM library_loans WHERE member_id=:memberId AND status='ACTIVE'",
      { memberId },
      transaction,
    );
    if (Number(activeLoans?.total ?? 0) >= Number(settings.max_loans)) throw new ConflictError('The member has reached the configured active-loan limit.');
    const blocked = await selectOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM library_loans WHERE member_id=:memberId AND status='ACTIVE'
       AND due_at < NOW() AND DATEDIFF(CURDATE(),DATE(due_at)) >= :blockDays`,
      { memberId, blockDays: settings.overdue_block_days },
      transaction,
    );
    if (Number(blocked?.total ?? 0) > 0) throw new ConflictError('The member is blocked because of an overdue loan.');
    const unpaid = await selectOne<{ total: number }>(
      "SELECT COALESCE(SUM(amount),0) AS total FROM library_fines WHERE member_id=:memberId AND status IN ('UNPAID','POSTED')",
      { memberId },
      transaction,
    );
    const unpaidTotal = Number(unpaid?.total ?? 0);
    const unpaidThreshold = Number(settings.unpaid_fine_threshold);
    if (unpaidTotal > 0 && (unpaidThreshold === 0 || unpaidTotal >= unpaidThreshold)) {
      throw new ConflictError('The member has reached the configured unpaid-fine borrowing threshold.');
    }
    const title = await requireRow<Row>(
      "SELECT id FROM library_titles WHERE id=:titleId AND status='ACTIVE' FOR UPDATE",
      { titleId: copy.title_id },
      transaction,
      'The title is not active.',
    );
    void title;
    const loanId = await insert(
      `INSERT INTO library_loans (copy_id,member_id,issued_at,due_at,returned_at,renew_count,status,fine_amount,active_key,version,created_at,updated_at)
       VALUES (:copyId,:memberId,NOW(),DATE_ADD(NOW(), INTERVAL ${Math.max(1, Number(settings.loan_days))} DAY),NULL,0,'ACTIVE',0,:copyId,0,NOW(),NOW())`,
      { copyId: copy.id, memberId },
      transaction,
    );
    await sequelize.query(
      "UPDATE library_copies SET status='ISSUED',held_for_reservation_id=NULL,version=version+1,updated_at=NOW() WHERE id=:copyId",
      { replacements: { copyId: copy.id }, type: QueryTypes.UPDATE, transaction },
    );
    if (heldReservation) {
      await sequelize.query(
        "UPDATE library_reservations SET status='FULFILLED',updated_at=NOW() WHERE id=:reservationId",
        { replacements: { reservationId: heldReservation.id }, type: QueryTypes.UPDATE, transaction },
      );
    }
    return requireRow<Row>(
      'SELECT *, copy_id AS copyId, member_id AS memberId, issued_at AS issuedAt, due_at AS dueAt FROM library_loans WHERE id=:id',
      { id: loanId },
      transaction,
    );
  });
}

async function promoteQueue(transaction: Transaction, copy: Row): Promise<void> {
  await requireRow<Row>('SELECT id FROM library_titles WHERE id=:titleId FOR UPDATE', { titleId: copy.title_id }, transaction);
  const reservation = await selectOne<Row>(
    `SELECT * FROM library_reservations WHERE title_id=:titleId AND status='QUEUED'
     ORDER BY queue_position,id LIMIT 1 FOR UPDATE`,
    { titleId: copy.title_id },
    transaction,
  );
  if (!reservation) {
    await sequelize.query(
      "UPDATE library_copies SET status='AVAILABLE',held_for_reservation_id=NULL,version=version+1,updated_at=NOW() WHERE id=:copyId",
      { replacements: { copyId: copy.id }, type: QueryTypes.UPDATE, transaction },
    );
    return;
  }
  await sequelize.query(
    `UPDATE library_reservations SET status='HOLD',notified_at=NOW(),expires_at=DATE_ADD(NOW(),INTERVAL 48 HOUR),updated_at=NOW()
     WHERE id=:reservationId`,
    { replacements: { reservationId: reservation.id }, type: QueryTypes.UPDATE, transaction },
  );
  await sequelize.query(
    "UPDATE library_copies SET status='RESERVED',held_for_reservation_id=:reservationId,version=version+1,updated_at=NOW() WHERE id=:copyId",
    { replacements: { reservationId: reservation.id, copyId: copy.id }, type: QueryTypes.UPDATE, transaction },
  );
}

export async function returnLoan(loanId: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const loan = await requireRow<Row>('SELECT * FROM library_loans WHERE id=:loanId FOR UPDATE', { loanId }, transaction, 'Loan not found.');
    if (loan.status !== 'ACTIVE' || loan.active_key == null) throw new ConflictError('The loan has already been closed.');
    const copy = await requireRow<Row>('SELECT * FROM library_copies WHERE id=:copyId FOR UPDATE', { copyId: loan.copy_id }, transaction, 'Copy not found.');
    const member = await requireRow<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:memberId FOR UPDATE', { memberId: loan.member_id }, transaction);
    const settings = await loadSettings(member.member_type, transaction);
    const due = await selectOne<{ overdue_days: number }>(
      'SELECT GREATEST(DATEDIFF(CURDATE(),DATE(:dueAt)),0) AS overdue_days',
      { dueAt: loan.due_at },
      transaction,
    );
    const targetFine = Math.min(Number(due?.overdue_days ?? 0) * Number(settings.fine_per_day), Number(settings.fine_cap));
    const adjustment = Math.max(0, Number((targetFine - Number(loan.fine_amount)).toFixed(2)));
    if (adjustment > 0) {
      const [fineId] = await sequelize.query(
        `INSERT INTO library_fines (loan_id,member_id,amount,reason,status,ledger_entry_id,accrual_date,created_at,updated_at)
         VALUES (:loanId,:memberId,:amount,'RETURN_OVERDUE_ADJUSTMENT','UNPAID',NULL,NULL,NOW(),NOW())`,
        { replacements: { loanId, memberId: loan.member_id, amount: adjustment }, type: QueryTypes.INSERT, transaction },
      );
      const member = await selectOne<{ member_type: string; student_id: number | null }>(
        'SELECT member_type, student_id FROM library_members WHERE id=:memberId',
        { memberId: loan.member_id },
        transaction,
      );
      if (member?.member_type === 'STUDENT' && member.student_id) {
        const entry = await postCharge({
          studentUserId: Number(member.student_id),
          entryType: 'FINE',
          amount: adjustment,
          referenceType: 'LIBRARY_FINE',
          referenceId: fineId,
          description: `Library overdue adjustment (loan #${loanId})`,
          idempotencyKey: `library-fine:${fineId}`,
          transaction,
        });
        await sequelize.query(
          "UPDATE library_fines SET ledger_entry_id=:entryId, status='POSTED', updated_at=NOW() WHERE id=:fineId",
          { replacements: { entryId: entry.id, fineId }, type: QueryTypes.UPDATE, transaction },
        );
      }
    }
    await sequelize.query(
      "UPDATE library_loans SET status='RETURNED',returned_at=NOW(),active_key=NULL,fine_amount=:fineAmount,version=version+1,updated_at=NOW() WHERE id=:loanId",
      { replacements: { fineAmount: targetFine, loanId }, type: QueryTypes.UPDATE, transaction },
    );
    await promoteQueue(transaction, copy);
    return requireRow<Row>(
      'SELECT *, copy_id AS copyId, member_id AS memberId, issued_at AS issuedAt, due_at AS dueAt, returned_at AS returnedAt, renew_count AS renewCount FROM library_loans WHERE id=:loanId',
      { loanId },
      transaction,
    );
  });
}

export async function renewLoan(loanId: number, context?: MemberContext): Promise<Row> {
  return withTransaction(async (transaction) => {
    const loan = await requireRow<Row>('SELECT * FROM library_loans WHERE id=:loanId FOR UPDATE', { loanId }, transaction, 'Loan not found.');
    if (loan.status !== 'ACTIVE' || loan.active_key == null) throw new ConflictError('Only an active loan can be renewed.');
    const member = await requireRow<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:memberId FOR UPDATE', { memberId: loan.member_id }, transaction);
    if (context) {
      const own = await getSelfMember(context, transaction, false);
      if (!own || own.id !== member.id) throw new ForbiddenError('This loan does not belong to the authenticated member.');
    }
    await assertEligible(member, transaction);
    const settings = await loadSettings(member.member_type, transaction);
    if (Number(loan.renew_count) >= Number(settings.max_renewals)) throw new ConflictError('The configured maximum renewal count has been reached.');
    const copy = await requireRow<Row>('SELECT * FROM library_copies WHERE id=:copyId FOR UPDATE', { copyId: loan.copy_id }, transaction);
    const queued = await selectOne<{ total: number }>(
      "SELECT COUNT(*) AS total FROM library_reservations WHERE title_id=:titleId AND status IN ('QUEUED','HOLD')",
      { titleId: copy.title_id },
      transaction,
    );
    if (Number(queued?.total ?? 0) > 0) throw new ConflictError('A loan cannot be renewed while the title has a reservation queue.');
    await sequelize.query(
      `UPDATE library_loans SET due_at=DATE_ADD(GREATEST(due_at,NOW()),INTERVAL ${Math.max(1, Number(settings.loan_days))} DAY),
       renew_count=renew_count+1,version=version+1,updated_at=NOW() WHERE id=:loanId`,
      { replacements: { loanId }, type: QueryTypes.UPDATE, transaction },
    );
    return requireRow<Row>('SELECT *, due_at AS dueAt, renew_count AS renewCount FROM library_loans WHERE id=:loanId', { loanId }, transaction);
  });
}

export async function reserveTitle(titleId: number, context: MemberContext): Promise<Row> {
  return withTransaction(async (transaction) => {
    const title = await requireRow<Row>(
      "SELECT * FROM library_titles WHERE id=:titleId AND status='ACTIVE' FOR UPDATE",
      { titleId },
      transaction,
      'Active title not found.',
    );
    const member = await getSelfMember(context, transaction, true);
    if (!member) throw new ForbiddenError('No library membership is associated with this account.');
    await assertEligible(member, transaction);
    const available = await selectOne<{ total: number }>(
      "SELECT COUNT(*) AS total FROM library_copies WHERE title_id=:titleId AND status='AVAILABLE'",
      { titleId },
      transaction,
    );
    if (Number(available?.total ?? 0) > 0) throw new ConflictError('A copy is available; reservations are only accepted when all copies are unavailable.');
    const duplicate = await selectOne<Row>(
      "SELECT id FROM library_reservations WHERE title_id=:titleId AND member_id=:memberId AND status IN ('QUEUED','HOLD') FOR UPDATE",
      { titleId, memberId: member.id },
      transaction,
    );
    if (duplicate) throw new ConflictError('The member already has an active reservation for this title.');
    const position = await selectOne<{ next_position: number }>(
      "SELECT COALESCE(MAX(queue_position),0)+1 AS next_position FROM library_reservations WHERE title_id=:titleId AND status IN ('QUEUED','HOLD')",
      { titleId },
      transaction,
    );
    const reservationId = await insert(
      `INSERT INTO library_reservations (title_id,member_id,status,queue_position,notified_at,expires_at,created_at,updated_at)
       VALUES (:titleId,:memberId,'QUEUED',:position,NULL,NULL,NOW(),NOW())`,
      { titleId: title.id, memberId: member.id, position: position?.next_position ?? 1 },
      transaction,
    );
    return requireRow<Row>(
      'SELECT *, title_id AS titleId, member_id AS memberId, queue_position AS queuePosition FROM library_reservations WHERE id=:id',
      { id: reservationId },
      transaction,
    );
  });
}

export async function markCopyStatus(copyId: number, status: 'LOST' | 'DAMAGED', version: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const copy = await requireRow<Row>('SELECT * FROM library_copies WHERE id=:copyId FOR UPDATE', { copyId }, transaction, 'Copy not found.');
    if (Number(copy.version) !== version) throw new ConflictError('The record was changed by another request. Reload and try again.');
    if (copy.status === 'ISSUED') {
      const loan = await selectOne<Row>('SELECT * FROM library_loans WHERE copy_id=:copyId AND active_key=:copyId FOR UPDATE', { copyId }, transaction);
      if (loan) {
        const closedStatus = status === 'LOST' ? 'LOST' : 'RETURNED';
        await sequelize.query(
          "UPDATE library_loans SET status=:status,returned_at=NOW(),active_key=NULL,version=version+1,updated_at=NOW() WHERE id=:loanId",
          { replacements: { status: closedStatus, loanId: loan.id }, type: QueryTypes.UPDATE, transaction },
        );
      }
    }
    if (copy.held_for_reservation_id != null) {
      await sequelize.query(
        "UPDATE library_reservations SET status='CANCELLED',updated_at=NOW() WHERE id=:reservationId AND status='HOLD'",
        { replacements: { reservationId: copy.held_for_reservation_id }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await sequelize.query(
      'UPDATE library_copies SET status=:status,held_for_reservation_id=NULL,version=version+1,updated_at=NOW() WHERE id=:copyId',
      { replacements: { status, copyId }, type: QueryTypes.UPDATE, transaction },
    );
    return requireRow<Row>('SELECT * FROM library_copies WHERE id=:copyId', { copyId }, transaction);
  });
}

export async function overdueReport(input: PageInput = {}): Promise<Row[]> {
  const { limit, offset } = page(input);
  return selectMany(
    `SELECT l.id AS loanId,l.member_id AS memberId,m.member_type AS memberType,
            l.copy_id AS copyId,cp.barcode,t.title,l.issued_at AS issuedAt,l.due_at AS dueAt,
            GREATEST(DATEDIFF(CURDATE(),DATE(l.due_at)),0) AS overdueDays,l.fine_amount AS fineAmount
     FROM library_loans l JOIN library_members m ON m.id=l.member_id
     JOIN library_copies cp ON cp.id=l.copy_id JOIN library_titles t ON t.id=cp.title_id
     WHERE l.status='ACTIVE' AND l.due_at<NOW()
     ORDER BY l.due_at LIMIT :limit OFFSET :offset`,
    { limit, offset },
  );
}

export async function mostBorrowed(input: PageInput = {}): Promise<Row[]> {
  const { limit, offset } = page(input);
  return selectMany(
    `SELECT t.id,t.title,t.isbn,COUNT(l.id) AS borrowCount
     FROM library_titles t LEFT JOIN library_copies cp ON cp.title_id=t.id
     LEFT JOIN library_loans l ON l.copy_id=cp.id
     GROUP BY t.id ORDER BY borrowCount DESC,t.title LIMIT :limit OFFSET :offset`,
    { limit, offset },
  );
}

export async function memberHistory(memberId: number, input: PageInput = {}): Promise<Row[]> {
  const { limit, offset } = page(input);
  await requireRow('SELECT id FROM library_members WHERE id=:memberId', { memberId }, undefined, 'Library member not found.');
  return selectMany(
    `SELECT l.*,l.copy_id AS copyId,l.issued_at AS issuedAt,l.due_at AS dueAt,l.returned_at AS returnedAt,
            l.renew_count AS renewCount,cp.barcode,t.title
     FROM library_loans l JOIN library_copies cp ON cp.id=l.copy_id JOIN library_titles t ON t.id=cp.title_id
     WHERE l.member_id=:memberId ORDER BY l.issued_at DESC LIMIT :limit OFFSET :offset`,
    { memberId, limit, offset },
  );
}

export async function finesSummary(): Promise<Row[]> {
  return selectMany(
    `SELECT status,COUNT(*) AS fineCount,COALESCE(SUM(amount),0) AS totalAmount
     FROM library_fines GROUP BY status ORDER BY status`,
  );
}

export async function getLibraryClearance(memberId: number): Promise<{ cleared: boolean; openLoans: number; unpaidFines: number }> {
  const member = await selectOne<LibraryMemberRow>('SELECT * FROM library_members WHERE id=:memberId', { memberId });
  if (!member) return { cleared: true, openLoans: 0, unpaidFines: 0 };
  const loans = await selectOne<{ total: number }>(
    "SELECT COUNT(*) AS total FROM library_loans WHERE member_id=:memberId AND status='ACTIVE'",
    { memberId },
  );
  const fines = await selectOne<{ total: number }>(
    "SELECT COALESCE(SUM(amount),0) AS total FROM library_fines WHERE member_id=:memberId AND status IN ('UNPAID','POSTED')",
    { memberId },
  );
  const openLoans = Number(loans?.total ?? 0);
  const unpaidFines = Number(fines?.total ?? 0);
  return { cleared: openLoans === 0 && unpaidFines === 0, openLoans, unpaidFines };
}

export async function getStudentClearance(studentId: number): Promise<{ cleared: boolean; openLoans: number; unpaidFines: number }> {
  const member = await selectOne<LibraryMemberRow>(
    "SELECT * FROM library_members WHERE member_type='STUDENT' AND student_id=:studentId",
    { studentId },
  );
  return member ? getLibraryClearance(member.id) : { cleared: true, openLoans: 0, unpaidFines: 0 };
}

export async function accrueDailyFines(periodKey?: string): Promise<{ claimed: boolean; accrued: number }> {
  const databaseDate = await selectOne<{ day: string }>("SELECT DATE_FORMAT(CURDATE(),'%Y-%m-%d') AS day");
  if (!databaseDate) throw new Error('Unable to read database date for library fine accrual.');
  const claimed = await claimJob('library-overdue-fines', periodKey ?? databaseDate.day);
  if (!claimed) return { claimed: false, accrued: 0 };
  const accrued = await withTransaction(async (transaction) => {
    const loans = await selectMany<Row>(
      `SELECT l.*,m.member_type AS memberType FROM library_loans l JOIN library_members m ON m.id=l.member_id
       WHERE l.status='ACTIVE' AND DATE(l.due_at)<CURDATE() AND l.fine_amount < 1000000000
       ORDER BY l.id FOR UPDATE`,
      {},
      transaction,
    );
    let totalAccrued = 0;
    for (const loan of loans) {
      const day = await selectOne<{ day: string }>('SELECT CURDATE() AS day', {}, transaction);
      if (!day) throw new Error('Unable to read database date for library fine accrual.');
      const settings = await loadSettings(String(loan.memberType) as LibraryMemberType, transaction);
      const amount = Math.max(0, Math.min(Number(settings.fine_per_day), Number(settings.fine_cap) - Number(loan.fine_amount)));
      if (amount <= 0) continue;
      const existing = await selectOne<Row>(
        'SELECT id FROM library_fines WHERE loan_id=:loanId AND accrual_date=:accrualDate',
        { loanId: loan.id, accrualDate: day.day },
        transaction,
      );
      if (existing) continue;
      const [fineId] = await sequelize.query(
        `INSERT INTO library_fines (loan_id,member_id,amount,reason,status,ledger_entry_id,accrual_date,created_at,updated_at)
         VALUES (:loanId,:memberId,:amount,'DAILY_OVERDUE_ACCRUAL','UNPAID',NULL,:accrualDate,NOW(),NOW())`,
        { replacements: { loanId: loan.id, memberId: loan.member_id, amount, accrualDate: day.day }, type: QueryTypes.INSERT, transaction },
      );
      const member = await selectOne<{ member_type: string; student_id: number | null }>(
        'SELECT member_type, student_id FROM library_members WHERE id=:memberId',
        { memberId: loan.member_id },
        transaction,
      );
      if (member?.member_type === 'STUDENT' && member.student_id) {
        const entry = await postCharge({
          studentUserId: Number(member.student_id),
          entryType: 'FINE',
          amount,
          referenceType: 'LIBRARY_FINE',
          referenceId: fineId,
          description: `Library daily overdue accrual (${day.day}, loan #${loan.id})`,
          idempotencyKey: `library-fine:${fineId}`,
          transaction,
        });
        await sequelize.query(
          "UPDATE library_fines SET ledger_entry_id=:entryId, status='POSTED', updated_at=NOW() WHERE id=:fineId",
          { replacements: { entryId: entry.id, fineId }, type: QueryTypes.UPDATE, transaction },
        );
      }
      await sequelize.query(
        'UPDATE library_loans SET fine_amount=:fineAmount,version=version+1,updated_at=NOW() WHERE id=:loanId',
        { replacements: { fineAmount: Number(loan.fine_amount) + amount, loanId: loan.id }, type: QueryTypes.UPDATE, transaction },
      );
      totalAccrued += amount;
    }
    return totalAccrued;
  });
  return { claimed: true, accrued };
}

export async function expireReservationHolds(periodKey = new Date().toISOString().slice(0, 13)): Promise<{ claimed: boolean; expired: number }> {
  const claimed = await claimJob('library-expire-holds', periodKey);
  if (!claimed) return { claimed: false, expired: 0 };
  const candidates = await selectMany<{ id: number }>(
    "SELECT id FROM library_reservations WHERE status='HOLD' AND expires_at<=NOW() ORDER BY title_id,queue_position",
  );
  let expired = 0;
  for (const candidate of candidates) {
    const didExpire = await withTransaction(async (transaction) => {
      const copy = await selectOne<Row>(
        'SELECT * FROM library_copies WHERE held_for_reservation_id=:reservationId FOR UPDATE',
        { reservationId: candidate.id },
        transaction,
      );
      if (!copy) return false;
      await requireRow('SELECT id FROM library_titles WHERE id=:titleId FOR UPDATE', { titleId: copy.title_id }, transaction);
      const reservation = await selectOne<Row>(
        "SELECT * FROM library_reservations WHERE id=:id AND status='HOLD' AND expires_at<=NOW() FOR UPDATE",
        { id: candidate.id },
        transaction,
      );
      if (!reservation) return false;
      await sequelize.query(
        "UPDATE library_reservations SET status='EXPIRED',updated_at=NOW() WHERE id=:id",
        { replacements: { id: candidate.id }, type: QueryTypes.UPDATE, transaction },
      );
      await promoteQueue(transaction, copy);
      return true;
    });
    if (didExpire) expired += 1;
  }
  return { claimed: true, expired };
}

export async function listReadingList(courseId: number): Promise<Row[]> {
  return selectMany(
    `SELECT r.*,r.course_id AS courseId,r.title_id AS titleId,r.requirement_type AS requirementType,
            t.title,t.authors,t.isbn
     FROM course_reading_list r JOIN library_titles t ON t.id=r.title_id
     WHERE r.course_id=:courseId ORDER BY t.title`,
    { courseId },
  );
}

export async function addReadingListItem(courseId: number, titleId: number, requirementType: 'REQUIRED' | 'RECOMMENDED'): Promise<Row> {
  return withTransaction(async (transaction) => {
    await requireRow('SELECT id FROM courses WHERE id=:courseId FOR UPDATE', { courseId }, transaction, 'Academic course not found.');
    await requireRow('SELECT id FROM library_titles WHERE id=:titleId FOR UPDATE', { titleId }, transaction, 'Library title not found.');
    const id = await insert(
      `INSERT INTO course_reading_list (course_id,title_id,requirement_type,created_at,updated_at)
       VALUES (:courseId,:titleId,:requirementType,NOW(),NOW())`,
      { courseId, titleId, requirementType },
      transaction,
    );
    return requireRow<Row>('SELECT *,course_id AS courseId,title_id AS titleId,requirement_type AS requirementType FROM course_reading_list WHERE id=:id', { id }, transaction);
  });
}

export async function removeReadingListItem(id: number): Promise<void> {
  await withTransaction(async (transaction) => {
    await requireRow('SELECT id FROM course_reading_list WHERE id=:id FOR UPDATE', { id }, transaction, 'Reading-list item not found.');
    await sequelize.query('DELETE FROM course_reading_list WHERE id=:id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function selfRenew(loanId: number, context: MemberContext): Promise<Row> {
  return renewLoan(loanId, context);
}

export async function cancelReservation(reservationId: number, context: MemberContext): Promise<void> {
  await withTransaction(async (transaction) => {
    const snapshot = await requireRow<Row>(
      'SELECT * FROM library_reservations WHERE id=:reservationId',
      { reservationId },
      transaction,
      'Reservation not found.',
    );
    let copy: Row | null = null;
    if (snapshot.status === 'HOLD') {
      copy = await selectOne<Row>(
        'SELECT * FROM library_copies WHERE held_for_reservation_id=:reservationId FOR UPDATE',
        { reservationId },
        transaction,
      );
    }
    const member = await getSelfMember(context, transaction, false);
    await requireRow('SELECT id FROM library_titles WHERE id=:titleId FOR UPDATE', { titleId: snapshot.title_id }, transaction);
    const reservation = await requireRow<Row>(
      'SELECT * FROM library_reservations WHERE id=:reservationId FOR UPDATE',
      { reservationId },
      transaction,
      'Reservation not found.',
    );
    if (!member || member.id !== Number(reservation.member_id)) throw new ForbiddenError('This reservation does not belong to the authenticated member.');
    if (!['QUEUED', 'HOLD'].includes(String(reservation.status))) throw new ConflictError('Only queued reservations or active holds can be cancelled.');
    if (reservation.status === 'HOLD') {
      if (copy) {
        await sequelize.query(
          "UPDATE library_reservations SET status='CANCELLED',updated_at=NOW() WHERE id=:reservationId",
          { replacements: { reservationId }, type: QueryTypes.UPDATE, transaction },
        );
        await promoteQueue(transaction, copy);
        return;
      }
    }
    await sequelize.query(
      "UPDATE library_reservations SET status='CANCELLED',updated_at=NOW() WHERE id=:reservationId",
      { replacements: { reservationId }, type: QueryTypes.UPDATE, transaction },
    );
  });
}

export async function findSelfMember(context: MemberContext): Promise<LibraryMemberRow | null> {
  return withTransaction((transaction) => getSelfMember(context, transaction, false));
}
