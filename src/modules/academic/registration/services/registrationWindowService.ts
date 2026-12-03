import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';

export const windowInputSchema = z.object({
  termId: z.coerce.number().int().positive(),
  programId: z.coerce.number().int().positive().nullable().optional(),
  batchId: z.coerce.number().int().positive().nullable().optional(),
  opensAt: z.string().datetime({ offset: true }),
  closesAt: z.string().datetime({ offset: true }),
  addDropClosesAt: z.string().datetime({ offset: true }),
  minCreditHours: z.coerce.number().int().min(0).max(500).nullable().optional(),
  maxCreditHours: z.coerce.number().int().min(0).max(500).nullable().optional(),
  status: z.enum(['draft', 'scheduled', 'open', 'closed']).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

export type RegistrationWindowInput = z.infer<typeof windowInputSchema>;
type Row = Record<string, unknown>;

function invalid(message: string, status = 422, issues: unknown[] = []): Error & { status: number; issues: unknown[] } {
  return Object.assign(new Error(message), { status, issues });
}

function dbStatus(status: string | undefined): 'DRAFT' | 'SCHEDULED' | 'OPEN' | 'CLOSED' {
  if (!status) return 'DRAFT';
  return status.toUpperCase() as 'DRAFT' | 'SCHEDULED' | 'OPEN' | 'CLOSED';
}

function statusDto(status: unknown): 'draft' | 'scheduled' | 'open' | 'closed' {
  return String(status).toLowerCase() as 'draft' | 'scheduled' | 'open' | 'closed';
}

function dto(row: Row, effectiveMin?: number | null, effectiveMax?: number | null): Row {
  const now = new Date();
  const opens = row.opens_at ? new Date(String(row.opens_at)) : null;
  const closes = row.closes_at ? new Date(String(row.closes_at)) : null;
  const status = statusDto(row.status);
  const computedState = status === 'closed'
    ? 'closed'
    : status === 'open' && opens && closes && opens <= now && closes >= now
      ? 'open'
      : opens && now < opens
        ? 'scheduled'
        : closes && now > closes
          ? 'closed'
          : status;
  return {
    id: Number(row.id),
    termId: Number(row.term_id),
    programId: row.program_id == null ? null : Number(row.program_id),
    batchId: row.batch_id == null ? null : Number(row.batch_id),
    opensAt: row.opens_at,
    closesAt: row.closes_at,
    addDropClosesAt: row.add_drop_closes_at,
    minCreditHours: row.min_credit_hours == null ? null : Number(row.min_credit_hours),
    maxCreditHours: row.max_credit_hours == null ? null : Number(row.max_credit_hours),
    effectiveMinCreditHours: effectiveMin ?? (row.min_credit_hours == null ? null : Number(row.min_credit_hours)),
    effectiveMaxCreditHours: effectiveMax ?? (row.max_credit_hours == null ? null : Number(row.max_credit_hours)),
    status,
    computedState,
    notes: row.notes ?? null,
  };
}

async function validateWindow(input: RegistrationWindowInput, excludeId?: number, transaction?: Transaction): Promise<void> {
  const issues: unknown[] = [];
  const push = (field: string, message: string) => issues.push({ code: 'custom', path: [field], message });
  const opens = new Date(input.opensAt);
  const closes = new Date(input.closesAt);
  const addDrop = new Date(input.addDropClosesAt);
  if (opens >= closes) push('opensAt', 'opensAt must be before closesAt');
  if (closes > addDrop) push('closesAt', 'closesAt must not be after addDropClosesAt');
  if (input.minCreditHours != null && input.maxCreditHours != null && input.minCreditHours > input.maxCreditHours) {
    push('minCreditHours', 'minCreditHours cannot exceed maxCreditHours');
  }

  if (input.programId && input.batchId) {
    const batch = await sequelize.query<Row>(
      'SELECT program_id FROM programme_cohorts WHERE id = :batchId',
      { replacements: { batchId: input.batchId }, type: QueryTypes.SELECT, transaction },
    );
    if (!batch.length) push('batchId', 'Batch not found');
    else if (Number(batch[0].program_id) !== input.programId) push('batchId', 'Batch must belong to the selected program');
  }

  const term = await sequelize.query<Row>(
    'SELECT id, status, registration_start, add_drop_end FROM semesters WHERE id = :termId',
    { replacements: { termId: input.termId }, type: QueryTypes.SELECT, transaction },
  );
  if (!term.length) push('termId', 'Term not found');
  else {
    if (['closed', 'CLOSED', 'ARCHIVED'].includes(String(term[0].status))) push('termId', 'Registration window cannot be created for a closed term');
    if (term[0].registration_start && opens < new Date(`${String(term[0].registration_start)}T00:00:00Z`)) {
      push('opensAt', `opensAt cannot be before term registrationStart (${term[0].registration_start})`);
    }
    if (term[0].add_drop_end && addDrop > new Date(`${String(term[0].add_drop_end)}T23:59:59Z`)) {
      push('addDropClosesAt', `addDropClosesAt cannot be after term addDropEnd (${term[0].add_drop_end})`);
    }
  }

  if (!issues.length) {
    const clashes = await sequelize.query<Row>(
      `SELECT id FROM academic_registration_windows
       WHERE term_id = :termId
         AND COALESCE(program_id, 0) = COALESCE(:programId, 0)
         AND COALESCE(batch_id, 0) = COALESCE(:batchId, 0)
         AND (:excludeId IS NULL OR id <> :excludeId)
         AND opens_at < :closesAt AND closes_at > :opensAt
       LIMIT 1`,
      {
        replacements: {
          termId: input.termId,
          programId: input.programId ?? null,
          batchId: input.batchId ?? null,
          excludeId: excludeId ?? null,
          opensAt: input.opensAt,
          closesAt: input.addDropClosesAt,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    if (clashes.length) push('opensAt', `Registration window overlaps window ${clashes[0].id}`);
  }
  if (issues.length) throw invalid('Invalid registration window', 422, issues);
}

export async function listRegistrationWindows(filters: {
  termId?: number;
  programId?: number;
  batchId?: number;
  status?: string;
  computedState?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ data: Row[]; meta: { page: number; pageSize: number; total: number } }> {
  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? 20;
  const replacements: Record<string, unknown> = { offset: (page - 1) * pageSize, pageSize };
  const conditions: string[] = [];
  if (filters.termId) { conditions.push('term_id = :termId'); replacements.termId = filters.termId; }
  if (filters.programId) { conditions.push('program_id = :programId'); replacements.programId = filters.programId; }
  if (filters.batchId) { conditions.push('batch_id = :batchId'); replacements.batchId = filters.batchId; }
  if (filters.status) { conditions.push('status = :status'); replacements.status = dbStatus(filters.status); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(
    `SELECT * FROM academic_registration_windows ${where} ORDER BY opens_at DESC, id DESC LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const counts = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM academic_registration_windows ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  let data = rows.map((row) => dto(row));
  if (filters.computedState) data = data.filter((row) => row.computedState === filters.computedState);
  return { data, meta: { page, pageSize, total: Number(counts[0]?.total ?? 0) } };
}

export async function resolveRegistrationWindowForStudent(
  studentId: number,
  termId: number,
  now = new Date(),
  transaction?: Transaction,
): Promise<Row | null> {
  const admission = await sequelize.query<Row>(
    'SELECT cohort_id, program_id FROM student_admission_records WHERE student_user_id = :studentId LIMIT 1',
    { replacements: { studentId }, type: QueryTypes.SELECT, transaction },
  );
  const batchId = admission[0]?.cohort_id == null ? null : Number(admission[0].cohort_id);
  const programId = admission[0]?.program_id == null ? null : Number(admission[0].program_id);
  const rows = await sequelize.query<Row>(
    `SELECT * FROM academic_registration_windows
     WHERE term_id = :termId AND status = 'OPEN'
       AND opens_at <= :now AND closes_at >= :now
       AND (program_id IS NULL OR program_id = :programId)
       AND (batch_id IS NULL OR batch_id = :batchId)
     ORDER BY batch_id IS NOT NULL DESC, program_id IS NOT NULL DESC, id DESC
     LIMIT 1`,
    { replacements: { termId, now, programId, batchId }, type: QueryTypes.SELECT, transaction },
  );
  if (!rows.length) return null;
  const row = rows[0];
  let effectiveMin = row.min_credit_hours == null ? null : Number(row.min_credit_hours);
  let effectiveMax = row.max_credit_hours == null ? null : Number(row.max_credit_hours);
  if (effectiveMin == null || effectiveMax == null) {
    const program = await sequelize.query<Row>(
      'SELECT credit_hours, degree_level_id FROM programs WHERE id = :programId',
      { replacements: { programId }, type: QueryTypes.SELECT, transaction },
    );
    if (effectiveMin == null) effectiveMin = program[0]?.credit_hours == null ? null : 9;
    if (effectiveMax == null) effectiveMax = program[0]?.credit_hours == null ? null : 18;
  }
  return dto(row, effectiveMin, effectiveMax);
}

export async function createRegistrationWindow(input: RegistrationWindowInput, actorId: number | null): Promise<Row> {
  await validateWindow(input);
  return sequelize.transaction(async (transaction) => {
    const [id] = await sequelize.query(
      `INSERT INTO academic_registration_windows
       (term_id, program_id, batch_id, opens_at, closes_at, add_drop_closes_at,
        min_credit_hours, max_credit_hours, status, notes, created_at, updated_at)
       VALUES (:termId, :programId, :batchId, :opensAt, :closesAt, :addDropClosesAt,
               :minCreditHours, :maxCreditHours, :status, :notes, NOW(), NOW())`,
      { replacements: {
        ...input,
        programId: input.programId ?? null,
        batchId: input.batchId ?? null,
        minCreditHours: input.minCreditHours ?? null,
        maxCreditHours: input.maxCreditHours ?? null,
        status: dbStatus(input.status),
        notes: input.notes ?? null,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'REGISTRATION_WINDOW_CREATED', 'AcademicRegistrationWindow', id, input as unknown as Record<string, unknown>, transaction);
    const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    return dto(rows[0]);
  });
}

export async function getRegistrationWindow(id: number): Promise<Row | null> {
  const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.SELECT });
  return rows[0] ? dto(rows[0]) : null;
}

export async function updateRegistrationWindow(id: number, input: Partial<RegistrationWindowInput>, actorId: number | null): Promise<Row> {
  const currentRows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT });
  const current = currentRows[0];
  if (!current) throw invalid('Registration window not found', 404);
  const merged = {
    termId: input.termId ?? Number(current.term_id),
    programId: input.programId !== undefined ? input.programId : (current.program_id == null ? null : Number(current.program_id)),
    batchId: input.batchId !== undefined ? input.batchId : (current.batch_id == null ? null : Number(current.batch_id)),
    opensAt: input.opensAt ?? String(current.opens_at),
    closesAt: input.closesAt ?? String(current.closes_at),
    addDropClosesAt: input.addDropClosesAt ?? String(current.add_drop_closes_at),
    minCreditHours: input.minCreditHours !== undefined ? input.minCreditHours : (current.min_credit_hours == null ? null : Number(current.min_credit_hours)),
    maxCreditHours: input.maxCreditHours !== undefined ? input.maxCreditHours : (current.max_credit_hours == null ? null : Number(current.max_credit_hours)),
    status: input.status,
    notes: input.notes,
  } as RegistrationWindowInput;
  await validateWindow(merged, id);
  return sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `UPDATE academic_registration_windows SET
       term_id = :termId, program_id = :programId, batch_id = :batchId,
       opens_at = :opensAt, closes_at = :closesAt, add_drop_closes_at = :addDropClosesAt,
       min_credit_hours = :minCreditHours, max_credit_hours = :maxCreditHours,
       status = COALESCE(:status, status),
       notes = CASE WHEN :notesProvided = 1 THEN :notes ELSE notes END,
       updated_at = NOW() WHERE id = :id`,
      { replacements: {
        id, ...merged,
        status: input.status ? dbStatus(input.status) : null,
        notes: input.notes ?? null,
        notesProvided: input.notes !== undefined ? 1 : 0,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'REGISTRATION_WINDOW_UPDATED', 'AcademicRegistrationWindow', id, input, transaction);
    const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    return dto(rows[0]);
  });
}

export async function openRegistrationWindow(id: number, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!rows.length) throw invalid('Registration window not found', 404);
    const row = rows[0];
    const term = await sequelize.query<Row>('SELECT status FROM semesters WHERE id = :termId', { replacements: { termId: n(row.term_id) }, type: QueryTypes.SELECT, transaction });
    if (!term.length || !['registration_open', 'in_progress'].includes(String(term[0].status).toLowerCase())) {
      throw invalid('Registration window can open only when the term is registration_open or in_progress', 409);
    }
    await sequelize.query("UPDATE academic_registration_windows SET status = 'OPEN', opens_at = CASE WHEN opens_at > NOW() THEN NOW() ELSE opens_at END, updated_at = NOW() WHERE id = :id", { replacements: { id }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'REGISTRATION_WINDOW_OPENED', 'AcademicRegistrationWindow', id, {}, transaction);
    const updated = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    return dto(updated[0]);
  });
}

export async function closeRegistrationWindow(id: number, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!rows.length) throw invalid('Registration window not found', 404);
    await sequelize.query("UPDATE academic_registration_windows SET status = 'CLOSED', updated_at = NOW() WHERE id = :id", { replacements: { id }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'REGISTRATION_WINDOW_CLOSED', 'AcademicRegistrationWindow', id, {}, transaction);
    const updated = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    return dto(updated[0]);
  });
}

export async function deleteRegistrationWindow(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>('SELECT * FROM academic_registration_windows WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!rows.length) throw invalid('Registration window not found', 404);
    const row = rows[0];
    if (!['DRAFT', 'SCHEDULED'].includes(String(row.status).toUpperCase()) || new Date(String(row.opens_at)) <= new Date()) {
      throw invalid('Only unopened draft or scheduled registration windows can be deleted', 409);
    }
    await audit(actorId, 'REGISTRATION_WINDOW_DELETED', 'AcademicRegistrationWindow', id, {}, transaction);
    await sequelize.query('DELETE FROM academic_registration_windows WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function underLoadedStudents(termId: number, batchId?: number): Promise<Row[]> {
  const replacements: Record<string, unknown> = { termId };
  const batchFilter = batchId ? 'AND sar.cohort_id = :batchId' : '';
  if (batchId) replacements.batchId = batchId;
  return sequelize.query<Row>(
    `SELECT sar.student_user_id, u.name AS student_name, COALESCE(SUM(scr.credits), 0) AS credit_hours
     FROM student_admission_records sar
     JOIN users u ON u.id = sar.student_user_id
     LEFT JOIN student_course_registrations scr ON scr.student_user_id = sar.student_user_id AND scr.semester_id = :termId AND scr.status = 'REGISTERED'
     WHERE 1 = 1 ${batchFilter}
     GROUP BY sar.student_user_id, u.name
     HAVING COALESCE(SUM(scr.credits), 0) < 9`,
    { replacements, type: QueryTypes.SELECT },
  );
}

function n(value: unknown): number {
  return Number(value ?? 0);
}
