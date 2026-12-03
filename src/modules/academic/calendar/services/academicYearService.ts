import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type AcademicYearStatus = 'planned' | 'active' | 'closed';

export const academicYearCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  startDate: z.string().date(),
  endDate: z.string().date(),
  status: z.enum(['planned', 'active', 'closed']).optional(),
  isCurrent: z.boolean().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

export const academicYearUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
  status: z.enum(['planned', 'active', 'closed']).optional(),
  isCurrent: z.boolean().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

type YearRow = {
  id: number;
  code: string;
  name: string;
  start_date: string;
  end_date: string;
  status: string;
  is_current: number;
  notes: string | null;
  description: string | null;
  term_count?: number;
  current_term_name?: string | null;
};

export type AcademicYearDto = {
  id: number;
  name: string;
  startDate: string;
  endDate: string;
  status: AcademicYearStatus;
  isCurrent: boolean;
  notes: string | null;
  termCount: number;
  currentTermName: string | null;
};

function statusToDto(status: string): AcademicYearStatus {
  const upper = status.toUpperCase();
  if (upper === 'ACTIVE') return 'active';
  if (upper === 'COMPLETED' || upper === 'ARCHIVED') return 'closed';
  return 'planned';
}

function statusToDb(status: AcademicYearStatus): 'DRAFT' | 'ACTIVE' | 'COMPLETED' {
  if (status === 'active') return 'ACTIVE';
  if (status === 'closed') return 'COMPLETED';
  return 'DRAFT';
}

function dto(row: YearRow): AcademicYearDto {
  return {
    id: Number(row.id),
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    status: statusToDto(row.status),
    isCurrent: Boolean(row.is_current),
    notes: row.notes ?? row.description ?? null,
    termCount: Number(row.term_count ?? 0),
    currentTermName: row.current_term_name ?? null,
  };
}

async function findYear(id: number, transaction?: Transaction): Promise<YearRow | null> {
  const rows = await sequelize.query<YearRow>(
    'SELECT * FROM academic_years WHERE id = :id LIMIT 1',
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return rows[0] ?? null;
}

async function validateDates(startDate: string, endDate: string, excludeId?: number): Promise<void> {
  if (startDate >= endDate) throw new ConflictError('Academic year startDate must be before endDate');
  const rows = await sequelize.query<YearRow>(
    `SELECT id, name, start_date, end_date
     FROM academic_years
     WHERE (:excludeId IS NULL OR id <> :excludeId)
       AND start_date <= :endDate
       AND end_date >= :startDate`,
    { replacements: { startDate, endDate, excludeId: excludeId ?? null }, type: QueryTypes.SELECT },
  );
  if (rows.length) {
    throw new ConflictError(`Academic year dates overlap "${rows[0].name}"`);
  }
}

async function validateUniqueName(name: string, excludeId?: number): Promise<void> {
  const rows = await sequelize.query<YearRow>(
    `SELECT id FROM academic_years
     WHERE LOWER(TRIM(name)) = LOWER(TRIM(:name))
       AND (:excludeId IS NULL OR id <> :excludeId)
     LIMIT 1`,
    { replacements: { name, excludeId: excludeId ?? null }, type: QueryTypes.SELECT },
  );
  if (rows.length) throw new ConflictError('Academic year name already exists');
}

async function outsideTerms(yearId: number, startDate: string, endDate: string): Promise<Array<{ id: number; name: string }>> {
  const rows = await sequelize.query<{ id: number; name: string }>(
    `SELECT id, name FROM semesters
     WHERE academic_year_id = :yearId
       AND (start_date < :startDate OR end_date > :endDate)
     ORDER BY start_date, sequence_number`,
    { replacements: { yearId, startDate, endDate }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({ id: Number(row.id), name: row.name }));
}

function uniqueCode(name: string, id?: number): string {
  const normalized = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
  return `${normalized || 'AY'}-${id ?? Date.now()}`.slice(0, 30);
}

export async function listAcademicYears(params: {
  page: number;
  pageSize: number;
  search?: string;
  status?: AcademicYearStatus;
  isCurrent?: boolean;
  sort?: string;
}) {
  const replacements: Record<string, unknown> = {
    offset: (params.page - 1) * params.pageSize,
    pageSize: params.pageSize,
  };
  const conditions: string[] = [];
  if (params.search) {
    conditions.push('(ay.name LIKE :search)');
    replacements.search = `%${params.search}%`;
  }
  if (params.status) {
    if (params.status === 'active') conditions.push("ay.status = 'ACTIVE'");
    if (params.status === 'closed') conditions.push("ay.status IN ('COMPLETED','ARCHIVED')");
    if (params.status === 'planned') conditions.push("ay.status IN ('DRAFT','UPCOMING')");
  }
  if (params.isCurrent !== undefined) {
    conditions.push('ay.is_current = :isCurrent');
    replacements.isCurrent = params.isCurrent;
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortMap: Record<string, string> = {
    startDate: 'ay.start_date',
    name: 'ay.name',
  };
  const descending = params.sort?.startsWith('-') ?? false;
  const sortKey = (params.sort ?? 'startDate').replace(/^-/, '');
  const order = sortMap[sortKey] ? `${sortMap[sortKey]} ${descending ? 'DESC' : 'ASC'}` : 'ay.start_date DESC';
  const rows = await sequelize.query<YearRow>(
    `SELECT ay.*,
      (SELECT COUNT(*) FROM semesters s WHERE s.academic_year_id = ay.id) AS term_count,
      (SELECT s.name FROM semesters s WHERE s.academic_year_id = ay.id AND s.is_current = 1 LIMIT 1) AS current_term_name
     FROM academic_years ay
     ${where}
     ORDER BY ${order}
     LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const countRows = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM academic_years ay ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return { data: rows.map(dto), total: Number(countRows[0]?.total ?? 0) };
}

export async function getAcademicYear(id: number): Promise<AcademicYearDto & { terms: Array<Record<string, unknown>> }> {
  const row = await findYear(id);
  if (!row) throw new NotFoundError('Academic year not found');
  const countRows = await sequelize.query<YearRow>(
    `SELECT ay.*,
      (SELECT COUNT(*) FROM semesters s WHERE s.academic_year_id = ay.id) AS term_count,
      (SELECT s.name FROM semesters s WHERE s.academic_year_id = ay.id AND s.is_current = 1 LIMIT 1) AS current_term_name
     FROM academic_years ay WHERE ay.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  const terms = await sequelize.query<Record<string, unknown>>(
    'SELECT id, code, name, sequence_number AS sequenceNumber, start_date AS startDate, end_date AS endDate, status, is_current AS isCurrent FROM semesters WHERE academic_year_id = :id ORDER BY sequence_number, start_date',
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  return { ...dto(countRows[0] ?? row), terms };
}

export async function createAcademicYear(
  data: z.infer<typeof academicYearCreateSchema>,
  actorId: number | null,
): Promise<AcademicYearDto & { terms: Array<Record<string, unknown>> }> {
  await validateDates(data.startDate, data.endDate);
  await validateUniqueName(data.name);
  return sequelize.transaction(async (transaction) => {
    await sequelize.query(
      'SELECT id FROM academic_years WHERE is_current = 1 FOR UPDATE',
      { type: QueryTypes.SELECT, transaction },
    );
    if (data.isCurrent) {
      await sequelize.query(
        'UPDATE academic_years SET is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE is_current = 1',
        { replacements: { actorId }, type: QueryTypes.UPDATE, transaction },
      );
    }
    const code = uniqueCode(data.name);
    const [id] = await sequelize.query(
      `INSERT INTO academic_years
       (code, name, start_date, end_date, status, is_active, is_current, description, notes,
        created_by, updated_by, created_at, updated_at)
       VALUES (:code, :name, :startDate, :endDate, :status, 1, :isCurrent, :notes, :notes,
               :actorId, :actorId, NOW(), NOW())`,
      { replacements: {
        code,
        name: data.name,
        startDate: data.startDate,
        endDate: data.endDate,
        status: data.status ? statusToDb(data.status) : 'DRAFT',
        isCurrent: data.isCurrent ?? false,
        notes: data.notes ?? null,
        actorId,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'ACADEMIC_YEAR_CREATED', 'AcademicYear', id, data, transaction);
    return getAcademicYear(Number(id));
  });
}

export async function updateAcademicYear(
  id: number,
  data: z.infer<typeof academicYearUpdateSchema>,
  actorId: number | null,
): Promise<AcademicYearDto & { terms: Array<Record<string, unknown>> }> {
  return sequelize.transaction(async (transaction) => {
    const row = await sequelize.query<YearRow>(
      'SELECT * FROM academic_years WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    ).then((rows) => rows[0] ?? null);
    if (!row) throw new NotFoundError('Academic year not found');
    const startDate = data.startDate ?? row.start_date;
    const endDate = data.endDate ?? row.end_date;
    await validateDates(startDate, endDate, id);
    if (data.name) await validateUniqueName(data.name, id);

    if (data.startDate !== undefined || data.endDate !== undefined) {
      const terms = await outsideTerms(id, startDate, endDate);
      if (terms.length) {
        throw new ConflictError(`Cannot change academic year dates: terms outside the new range: ${terms.map((term) => `${term.name} (${term.id})`).join(', ')}`);
      }
    }
    if (data.status === 'closed' && row.status !== 'COMPLETED') {
      const openTerms = await sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM semesters WHERE academic_year_id = :id AND status NOT IN ('COMPLETED','ARCHIVED')",
        { replacements: { id }, type: QueryTypes.SELECT, transaction },
      );
      if (Number(openTerms[0]?.count ?? 0) > 0) throw new ConflictError(`Cannot close academic year: ${openTerms[0]?.count} term(s) are not closed`);
    }
    if (data.isCurrent === true) {
      if (statusToDto(data.status ? statusToDb(data.status) : row.status) === 'closed') {
        throw new ConflictError('A closed academic year cannot be set current');
      }
      await sequelize.query(
        'UPDATE academic_years SET is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE is_current = 1 AND id <> :id',
        { replacements: { actorId, id }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await sequelize.query(
      `UPDATE academic_years SET
       name = COALESCE(:name, name),
       start_date = COALESCE(:startDate, start_date),
       end_date = COALESCE(:endDate, end_date),
       status = COALESCE(:status, status),
       is_current = COALESCE(:isCurrent, is_current),
       notes = COALESCE(:notes, notes),
       description = COALESCE(:notes, description),
       updated_by = :actorId,
       updated_at = NOW()
       WHERE id = :id`,
      { replacements: {
        id,
        name: data.name ?? null,
        startDate: data.startDate ?? null,
        endDate: data.endDate ?? null,
        status: data.status ? statusToDb(data.status) : null,
        isCurrent: data.isCurrent ?? null,
        notes: data.notes ?? null,
        actorId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ACADEMIC_YEAR_UPDATED', 'AcademicYear', id, data, transaction);
    return getAcademicYear(id);
  });
}

export async function setCurrentAcademicYear(id: number, actorId: number | null): Promise<AcademicYearDto & { terms: Array<Record<string, unknown>> }> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<YearRow>(
      'SELECT * FROM academic_years WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const row = rows[0];
    if (!row) throw new NotFoundError('Academic year not found');
    if (statusToDto(row.status) === 'closed') throw new ConflictError('A closed academic year cannot be set current');
    await sequelize.query('SELECT id FROM academic_years WHERE is_current = 1 FOR UPDATE', { type: QueryTypes.SELECT, transaction });
    await sequelize.query(
      'UPDATE academic_years SET is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE is_current = 1',
      { replacements: { actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await sequelize.query(
      'UPDATE academic_years SET is_current = 1, updated_by = :actorId, updated_at = NOW() WHERE id = :id',
      { replacements: { id, actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ACADEMIC_YEAR_SET_CURRENT', 'AcademicYear', id, {}, transaction);
    return getAcademicYear(id);
  });
}

export async function closeAcademicYear(id: number, actorId: number | null): Promise<AcademicYearDto & { terms: Array<Record<string, unknown>> }> {
  return sequelize.transaction(async (transaction) => {
    const row = await sequelize.query<YearRow>(
      'SELECT * FROM academic_years WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    ).then((rows) => rows[0] ?? null);
    if (!row) throw new NotFoundError('Academic year not found');
    const openTerms = await sequelize.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM semesters WHERE academic_year_id = :id AND status NOT IN ('COMPLETED','ARCHIVED')",
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const count = Number(openTerms[0]?.count ?? 0);
    if (count > 0) throw new ConflictError(`Cannot close academic year: ${count} term(s) are not closed`);
    await sequelize.query(
      'UPDATE academic_years SET status = \'COMPLETED\', is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE id = :id',
      { replacements: { id, actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ACADEMIC_YEAR_CLOSED', 'AcademicYear', id, { openTermCount: count }, transaction);
    return getAcademicYear(id);
  });
}

export async function deleteAcademicYear(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const row = await sequelize.query<YearRow>(
      'SELECT * FROM academic_years WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    ).then((rows) => rows[0] ?? null);
    if (!row) throw new NotFoundError('Academic year not found');
    const countRows = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM semesters WHERE academic_year_id = :id',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const count = Number(countRows[0]?.count ?? 0);
    if (count > 0) throw new ConflictError(`Cannot delete academic year: ${count} term(s) belong to it`);
    await audit(actorId, 'ACADEMIC_YEAR_DELETED', 'AcademicYear', id, {}, transaction);
    await sequelize.query(
      'DELETE FROM academic_years WHERE id = :id',
      { replacements: { id }, type: QueryTypes.DELETE, transaction },
    );
  });
}

export async function lookupAcademicYears(): Promise<Array<{ id: number; label: string; status: AcademicYearStatus; isCurrent: boolean; startDate: string; endDate: string }>> {
  const rows = await sequelize.query<YearRow>(
    'SELECT id, name, status, is_current, start_date, end_date FROM academic_years ORDER BY start_date DESC, name',
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: Number(row.id),
    label: row.name,
    status: statusToDto(row.status),
    isCurrent: Boolean(row.is_current),
    startDate: row.start_date,
    endDate: row.end_date,
  }));
}
