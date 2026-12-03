import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type TermStatus = 'planned' | 'registration_open' | 'in_progress' | 'exams' | 'grading' | 'closed';
export type TermType = 'fall' | 'spring' | 'summer' | 'other';

export const termCreateSchema = z.object({
  academicYearId: z.coerce.number().int().positive(),
  name: z.string().trim().min(2).max(120),
  type: z.enum(['fall', 'spring', 'summer', 'other']),
  sequence: z.coerce.number().int().positive(),
  startDate: z.string().date(),
  endDate: z.string().date(),
  registrationStart: z.string().date().nullable().optional(),
  registrationEnd: z.string().date().nullable().optional(),
  addDropEnd: z.string().date().nullable().optional(),
  withdrawalDeadline: z.string().date().nullable().optional(),
  examStart: z.string().date().nullable().optional(),
  examEnd: z.string().date().nullable().optional(),
  resultPublishDate: z.string().date().nullable().optional(),
  status: z.enum(['planned', 'registration_open', 'in_progress', 'exams', 'grading', 'closed']).optional(),
  isCurrent: z.boolean().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

export const termUpdateSchema = z.object({
  academicYearId: z.coerce.number().int().positive().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  type: z.enum(['fall', 'spring', 'summer', 'other']).optional(),
  sequence: z.coerce.number().int().positive().optional(),
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
  registrationStart: z.string().date().nullable().optional(),
  registrationEnd: z.string().date().nullable().optional(),
  addDropEnd: z.string().date().nullable().optional(),
  withdrawalDeadline: z.string().date().nullable().optional(),
  examStart: z.string().date().nullable().optional(),
  examEnd: z.string().date().nullable().optional(),
  resultPublishDate: z.string().date().nullable().optional(),
  status: z.enum(['planned', 'registration_open', 'in_progress', 'exams', 'grading', 'closed']).optional(),
  isCurrent: z.boolean().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

type Row = Record<string, unknown>;
export type TermValidationIssue = { code: 'custom'; path: string[]; message: string };

function n(value: unknown): number {
  return Number(value ?? 0);
}

function statusFromDb(value: unknown): TermStatus {
  const status = String(value ?? '').toLowerCase();
  if (status === 'active') return 'in_progress';
  if (status === 'upcoming') return 'planned';
  if (status === 'grading') return 'grading';
  if (status === 'completed' || status === 'archived') return 'closed';
  if (['planned', 'registration_open', 'in_progress', 'exams', 'grading', 'closed'].includes(status)) return status as TermStatus;
  return 'planned';
}

function computedPhase(row: Row): 'before_registration' | 'registration' | 'classes' | 'exams' | 'grading' | 'closed' | 'completed' {
  const today = new Date().toISOString().slice(0, 10);
  if (statusFromDb(row.status) === 'closed') return 'closed';
  if (row.exam_end && today > String(row.exam_end)) return 'grading';
  if (row.exam_start && row.exam_end && today >= String(row.exam_start) && today <= String(row.exam_end)) return 'exams';
  if (row.start_date && row.end_date && today >= String(row.start_date) && today <= String(row.end_date)) return 'classes';
  if (row.registration_start && row.registration_end && today >= String(row.registration_start) && today <= String(row.registration_end)) return 'registration';
  if (row.end_date && today > String(row.end_date)) return 'completed';
  return 'before_registration';
}

function dto(row: Row, offeringCount = 0, year?: Row): Record<string, unknown> {
  return {
    id: n(row.id),
    academicYearId: n(row.academic_year_id),
    academicYear: year ? {
      id: n(year.id),
      name: year.name,
      startDate: year.start_date,
      endDate: year.end_date,
      status: year.status,
      isCurrent: Boolean(year.is_current),
    } : undefined,
    code: row.code,
    name: row.name,
    type: row.type ?? 'other',
    sequence: n(row.sequence_number),
    startDate: row.start_date,
    endDate: row.end_date,
    registrationStart: row.registration_start,
    registrationEnd: row.registration_end,
    addDropEnd: row.add_drop_end,
    withdrawalDeadline: row.withdrawal_deadline,
    examStart: row.examination_start,
    examEnd: row.examination_end,
    resultPublishDate: row.result_publish_date,
    status: statusFromDb(row.status),
    isCurrent: Boolean(row.is_current),
    notes: row.notes ?? row.description ?? null,
    offeringCount,
    computedPhase: computedPhase(row),
  };
}

async function termRow(id: number, transaction?: Transaction): Promise<Row | null> {
  const rows = await sequelize.query<Row>(
    'SELECT s.*, ay.name AS academic_year_name, ay.start_date AS year_start_date, ay.end_date AS year_end_date, ay.status AS year_status, ay.is_current AS year_is_current FROM semesters s JOIN academic_years ay ON ay.id = s.academic_year_id WHERE s.id = :id',
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return rows[0] ?? null;
}

export async function validateTermDates(
  yearId: number,
  values: {
    name?: string;
    sequence?: number;
    startDate: string;
    endDate: string;
    registrationStart?: string | null;
    registrationEnd?: string | null;
    addDropEnd?: string | null;
    withdrawalDeadline?: string | null;
    examStart?: string | null;
    examEnd?: string | null;
    resultPublishDate?: string | null;
  },
  excludeId?: number,
): Promise<TermValidationIssue[]> {
  const issues: TermValidationIssue[] = [];
  const push = (field: string, message: string) => issues.push({ code: 'custom', path: [field], message });
  const years = await sequelize.query<Row>(
    'SELECT id, name, start_date, end_date, status FROM academic_years WHERE id = :yearId',
    { replacements: { yearId }, type: QueryTypes.SELECT },
  );
  if (!years.length) {
    push('academicYearId', 'Academic year not found');
    return issues;
  }
  const year = years[0];
  const yearStatus = String(year.status).toUpperCase();
  if (yearStatus === 'COMPLETED' || yearStatus === 'ARCHIVED') push('academicYearId', 'A term cannot be created inside a closed academic year');
  if (values.startDate >= values.endDate) push('startDate', 'Start date must be before end date');
  if (values.startDate < String(year.start_date) || values.endDate > String(year.end_date)) push('startDate', 'Term must lie inside the academic year');
  if (values.registrationStart && values.registrationEnd && values.registrationStart > values.registrationEnd) push('registrationEnd', 'Registration end must be on or after registration start');
  if (values.registrationStart && values.registrationStart > values.startDate) push('registrationStart', 'Registration start must be on or before the first class day');
  if (values.registrationEnd && values.registrationEnd > values.startDate) push('registrationEnd', 'Registration end must be on or before the first class day');
  if (values.addDropEnd && values.addDropEnd < values.startDate) push('addDropEnd', 'Add/drop end cannot be before classes start');
  if (values.addDropEnd && values.withdrawalDeadline && values.addDropEnd > values.withdrawalDeadline) push('withdrawalDeadline', 'Withdrawal deadline must be on or after add/drop end');
  if (values.withdrawalDeadline && values.examStart && values.withdrawalDeadline > values.examStart) push('examStart', 'Exam start must be on or after withdrawal deadline');
  if (values.examStart && values.examEnd && values.examStart > values.examEnd) push('examEnd', 'Exam end must be on or after exam start');
  if (values.examStart && values.examStart < values.startDate) push('examStart', 'Exam start cannot be before classes start');
  if (values.examEnd && values.examEnd > values.endDate) push('examEnd', 'Exam end must not be after the term end date');
  if (values.resultPublishDate && values.examEnd && values.resultPublishDate < values.examEnd) push('resultPublishDate', 'Result publish date must be on or after exam end');

  if (values.name) {
    const duplicate = await sequelize.query<Row>(
      'SELECT id FROM semesters WHERE academic_year_id = :yearId AND LOWER(TRIM(name)) = LOWER(TRIM(:name)) AND (:excludeId IS NULL OR id <> :excludeId) LIMIT 1',
      { replacements: { yearId, name: values.name, excludeId: excludeId ?? null }, type: QueryTypes.SELECT },
    );
    if (duplicate.length) push('name', 'Term name already exists in this academic year');
  }
  if (values.sequence) {
    const duplicate = await sequelize.query<Row>(
      'SELECT id FROM semesters WHERE academic_year_id = :yearId AND sequence_number = :sequence AND (:excludeId IS NULL OR id <> :excludeId) LIMIT 1',
      { replacements: { yearId, sequence: values.sequence, excludeId: excludeId ?? null }, type: QueryTypes.SELECT },
    );
    if (duplicate.length) push('sequence', 'Term sequence already exists in this academic year');
  }
  const overlap = await sequelize.query<Row>(
    'SELECT id, name FROM semesters WHERE academic_year_id = :yearId AND start_date <= :endDate AND end_date >= :startDate AND (:excludeId IS NULL OR id <> :excludeId) LIMIT 1',
    { replacements: { yearId, startDate: values.startDate, endDate: values.endDate, excludeId: excludeId ?? null }, type: QueryTypes.SELECT },
  );
  if (overlap.length) push('startDate', `Term dates overlap "${overlap[0].name}"`);
  return issues;
}

export async function listTerms(params: {
  page: number; pageSize: number; search?: string; academicYearId?: number; type?: TermType; status?: TermStatus; isCurrent?: boolean; sort?: string;
}) {
  const replacements: Record<string, unknown> = { offset: (params.page - 1) * params.pageSize, pageSize: params.pageSize };
  const conditions: string[] = [];
  if (params.search) { conditions.push('s.name LIKE :search'); replacements.search = `%${params.search}%`; }
  if (params.academicYearId) { conditions.push('s.academic_year_id = :academicYearId'); replacements.academicYearId = params.academicYearId; }
  if (params.type) { conditions.push('s.type = :type'); replacements.type = params.type; }
  if (params.status) { conditions.push('s.status = :status'); replacements.status = params.status; }
  if (params.isCurrent !== undefined) { conditions.push('s.is_current = :isCurrent'); replacements.isCurrent = params.isCurrent; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const descending = params.sort?.startsWith('-') ?? false;
  const sortKey = (params.sort ?? 'startDate').replace(/^-/, '');
  const order = sortKey === 'sequence' ? `s.sequence_number ${descending ? 'DESC' : 'ASC'}` : `s.start_date ${descending ? 'DESC' : 'ASC'}`;
  const rows = await sequelize.query<Row>(
    `SELECT s.*, ay.name AS academic_year_name, ay.start_date AS year_start_date, ay.end_date AS year_end_date,
            ay.status AS year_status, ay.is_current AS year_is_current,
            (SELECT COUNT(*) FROM course_offerings co WHERE co.semester_id = s.id) AS offering_count
     FROM semesters s JOIN academic_years ay ON ay.id = s.academic_year_id ${where}
     ORDER BY ${order} LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const counts = await sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM semesters s ${where}`, { replacements, type: QueryTypes.SELECT });
  return { data: rows.map((row) => dto(row, n(row.offering_count))), total: n(counts[0]?.total) };
}

export async function getTerm(id: number): Promise<Record<string, unknown>> {
  const row = await termRow(id);
  if (!row) throw new NotFoundError('Term not found');
  const [offerings, windows, batches, results, timetable, programOfferings] = await Promise.all([
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM course_offerings WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_registration_windows WHERE term_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM programme_cohorts WHERE entry_semester_id = :id OR expected_completion_semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_result_records WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_timetable_slots WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_program_offerings WHERE intake_semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT }),
  ]);
  const year = { id: n(row.academic_year_id), name: row.academic_year_name, start_date: row.year_start_date, end_date: row.year_end_date, status: row.year_status, is_current: row.year_is_current };
  return {
    ...dto(row, n(offerings[0]?.count), year),
    counts: { offerings: n(offerings[0]?.count), registrationWindows: n(windows[0]?.count), batches: n(batches[0]?.count), results: n(results[0]?.count), timetableSlots: n(timetable[0]?.count), programOfferings: n(programOfferings[0]?.count) },
  };
}

export async function createTerm(data: z.infer<typeof termCreateSchema>, actorId: number | null): Promise<Record<string, unknown>> {
  const issues = await validateTermDates(data.academicYearId, data);
  if (issues.length) throw new ConflictError('Term validation failed', 422, issues);
  return sequelize.transaction(async (transaction) => {
    const [id] = await sequelize.query(
      `INSERT INTO semesters
       (academic_year_id, code, name, sequence_number, term_type, season, type, start_date, end_date,
        registration_start, registration_end, add_drop_end, withdrawal_deadline,
        teaching_start, teaching_end, examination_start, examination_end, result_publish_date,
        status, is_active, is_current, description, notes, created_by, updated_by, created_at, updated_at)
       VALUES (:academicYearId, :code, :name, :sequence, :termType, :season, :type, :startDate, :endDate,
               :registrationStart, :registrationEnd, :addDropEnd, :withdrawalDeadline,
               :startDate, :endDate, :examStart, :examEnd, :resultPublishDate,
               :status, 1, :isCurrent, :notes, :notes, :actorId, :actorId, NOW(), NOW())`,
      { replacements: {
        ...data,
        code: `${data.type}-${data.sequence}-${Date.now()}`.slice(0, 30),
        termType: data.type === 'summer' ? 'SUMMER' : 'REGULAR',
        season: data.type === 'fall' ? 'FALL' : data.type === 'spring' ? 'SPRING' : data.type === 'summer' ? 'SUMMER' : null,
        status: data.status ?? 'planned',
        isCurrent: data.isCurrent ?? false,
        registrationStart: data.registrationStart ?? null,
        registrationEnd: data.registrationEnd ?? null,
        addDropEnd: data.addDropEnd ?? null,
        withdrawalDeadline: data.withdrawalDeadline ?? null,
        examStart: data.examStart ?? null,
        examEnd: data.examEnd ?? null,
        resultPublishDate: data.resultPublishDate ?? null,
        notes: data.notes ?? null,
        actorId,
      }, type: QueryTypes.INSERT, transaction },
    );
    if (data.isCurrent) await setCurrentInTransaction(Number(id), actorId, transaction);
    await audit(actorId, 'TERM_CREATED', 'Semester', id, data, transaction);
    return getTerm(Number(id));
  });
}

async function setCurrentInTransaction(id: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const row = await termRow(id, transaction);
  if (!row) throw new NotFoundError('Term not found');
  if (statusFromDb(row.status) === 'closed') throw new ConflictError('A closed term cannot be set current');
  await sequelize.query('SELECT id FROM semesters WHERE is_current = 1 FOR UPDATE', { type: QueryTypes.SELECT, transaction });
  await sequelize.query('SELECT id FROM academic_years WHERE is_current = 1 FOR UPDATE', { type: QueryTypes.SELECT, transaction });
  await sequelize.query('UPDATE semesters SET is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE is_current = 1', { replacements: { actorId }, type: QueryTypes.UPDATE, transaction });
  await sequelize.query('UPDATE academic_years SET is_current = 0, updated_by = :actorId, updated_at = NOW() WHERE is_current = 1', { replacements: { actorId }, type: QueryTypes.UPDATE, transaction });
  await sequelize.query('UPDATE semesters SET is_current = 1, updated_by = :actorId, updated_at = NOW() WHERE id = :id', { replacements: { id, actorId }, type: QueryTypes.UPDATE, transaction });
  await sequelize.query('UPDATE academic_years ay JOIN semesters s ON s.academic_year_id = ay.id SET ay.is_current = 1, ay.updated_by = :actorId, ay.updated_at = NOW() WHERE s.id = :id', { replacements: { id, actorId }, type: QueryTypes.UPDATE, transaction });
}

export async function setCurrentTerm(id: number, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    await setCurrentInTransaction(id, actorId, transaction);
    await audit(actorId, 'TERM_SET_CURRENT', 'Semester', id, {}, transaction);
    return getTerm(id);
  });
}

export async function updateTerm(id: number, data: z.infer<typeof termUpdateSchema>, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const row = await termRow(id, transaction);
    if (!row) throw new NotFoundError('Term not found');
    if (statusFromDb(row.status) === 'closed') throw new ConflictError('Closed terms are read-only');
    const yearId = data.academicYearId ?? n(row.academic_year_id);
    const startDate = data.startDate ?? String(row.start_date);
    const endDate = data.endDate ?? String(row.end_date);
    const merged = {
      name: data.name ?? String(row.name),
      sequence: data.sequence ?? n(row.sequence_number),
      startDate,
      endDate,
      registrationStart: data.registrationStart !== undefined ? data.registrationStart : row.registration_start as string | null,
      registrationEnd: data.registrationEnd !== undefined ? data.registrationEnd : row.registration_end as string | null,
      addDropEnd: data.addDropEnd !== undefined ? data.addDropEnd : row.add_drop_end as string | null,
      withdrawalDeadline: data.withdrawalDeadline !== undefined ? data.withdrawalDeadline : row.withdrawal_deadline as string | null,
      examStart: data.examStart !== undefined ? data.examStart : row.examination_start as string | null,
      examEnd: data.examEnd !== undefined ? data.examEnd : row.examination_end as string | null,
      resultPublishDate: data.resultPublishDate !== undefined ? data.resultPublishDate : row.result_publish_date as string | null,
    };
    const issues = await validateTermDates(yearId, merged, id);
    if (issues.length) throw new ConflictError('Term validation failed', 422, issues);
    if (data.status !== undefined && data.status !== statusFromDb(row.status)) throw new ConflictError('Use a transition endpoint to change term status');

    if (data.startDate !== undefined || data.endDate !== undefined) {
      const dependentIssues: TermValidationIssue[] = [];
      const windows = await sequelize.query<Row>('SELECT id, opens_at, closes_at FROM academic_registration_windows WHERE term_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
      for (const window of windows) {
        if (String(window.opens_at) < startDate || String(window.closes_at) > endDate) dependentIssues.push({ code: 'custom', path: ['startDate'], message: `Registration window ${window.id} would fall outside the new term dates` });
      }
      const offerings = await sequelize.query<Row>('SELECT id, application_open_date, application_close_date FROM academic_program_offerings WHERE intake_semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
      for (const offering of offerings) {
        if (String(offering.application_open_date) < startDate || String(offering.application_close_date) > endDate) dependentIssues.push({ code: 'custom', path: ['startDate'], message: `Program offering ${offering.id} would fall outside the new term dates` });
      }
      if (dependentIssues.length) throw new ConflictError('Term date change conflicts with dependent records', 422, dependentIssues);
    }

    await sequelize.query(
      `UPDATE semesters SET
       academic_year_id = COALESCE(:academicYearId, academic_year_id),
       name = COALESCE(:name, name),
       type = COALESCE(:type, type),
       season = CASE WHEN :season IS NULL THEN season ELSE :season END,
       term_type = CASE WHEN :termType IS NULL THEN term_type ELSE :termType END,
       sequence_number = COALESCE(:sequence, sequence_number),
       start_date = COALESCE(:startDate, start_date),
       end_date = COALESCE(:endDate, end_date),
       registration_start = CASE WHEN :registrationStartProvided = 1 THEN :registrationStart ELSE registration_start END,
       registration_end = CASE WHEN :registrationEndProvided = 1 THEN :registrationEnd ELSE registration_end END,
       add_drop_end = CASE WHEN :addDropEndProvided = 1 THEN :addDropEnd ELSE add_drop_end END,
       withdrawal_deadline = CASE WHEN :withdrawalDeadlineProvided = 1 THEN :withdrawalDeadline ELSE withdrawal_deadline END,
       examination_start = CASE WHEN :examStartProvided = 1 THEN :examStart ELSE examination_start END,
       examination_end = CASE WHEN :examEndProvided = 1 THEN :examEnd ELSE examination_end END,
       result_publish_date = CASE WHEN :resultPublishDateProvided = 1 THEN :resultPublishDate ELSE result_publish_date END,
       is_current = COALESCE(:isCurrent, is_current),
       notes = CASE WHEN :notesProvided = 1 THEN :notes ELSE notes END,
       description = CASE WHEN :notesProvided = 1 THEN :notes ELSE description END,
       updated_by = :actorId, updated_at = NOW()
       WHERE id = :id`,
      { replacements: {
        id, actorId,
        academicYearId: data.academicYearId ?? null,
        name: data.name ?? null,
        type: data.type ?? null,
        season: data.type === 'fall' ? 'FALL' : data.type === 'spring' ? 'SPRING' : data.type === 'summer' ? 'SUMMER' : null,
        termType: data.type === 'summer' ? 'SUMMER' : data.type ? 'REGULAR' : null,
        sequence: data.sequence ?? null,
        startDate: data.startDate ?? null,
        endDate: data.endDate ?? null,
        registrationStart: data.registrationStart ?? null,
        registrationStartProvided: data.registrationStart !== undefined ? 1 : 0,
        registrationEnd: data.registrationEnd ?? null,
        registrationEndProvided: data.registrationEnd !== undefined ? 1 : 0,
        addDropEnd: data.addDropEnd ?? null,
        addDropEndProvided: data.addDropEnd !== undefined ? 1 : 0,
        withdrawalDeadline: data.withdrawalDeadline ?? null,
        withdrawalDeadlineProvided: data.withdrawalDeadline !== undefined ? 1 : 0,
        examStart: data.examStart ?? null,
        examStartProvided: data.examStart !== undefined ? 1 : 0,
        examEnd: data.examEnd ?? null,
        examEndProvided: data.examEnd !== undefined ? 1 : 0,
        resultPublishDate: data.resultPublishDate ?? null,
        resultPublishDateProvided: data.resultPublishDate !== undefined ? 1 : 0,
        isCurrent: data.isCurrent ?? null,
        notes: data.notes ?? null,
        notesProvided: data.notes !== undefined ? 1 : 0,
      }, type: QueryTypes.UPDATE, transaction },
    );
    if (data.isCurrent) await setCurrentInTransaction(id, actorId, transaction);
    await audit(actorId, 'TERM_UPDATED', 'Semester', id, data, transaction);
    return getTerm(id);
  });
}

export async function deleteTerm(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const row = await termRow(id, transaction);
    if (!row) throw new NotFoundError('Term not found');
    const [offerings, windows, batches, results] = await Promise.all([
      sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM course_offerings WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction }),
      sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_registration_windows WHERE term_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction }),
      sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM programme_cohorts WHERE entry_semester_id = :id OR expected_completion_semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction }),
      sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM academic_result_records WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction }),
    ]);
    const counts = {
      offerings: n(offerings[0]?.count),
      registrationWindows: n(windows[0]?.count),
      batches: n(batches[0]?.count),
      results: n(results[0]?.count),
    };
    if (counts.offerings + counts.registrationWindows + counts.batches + counts.results > 0) {
      throw new ConflictError(`Cannot delete term: ${counts.offerings} offering(s), ${counts.registrationWindows} registration window(s), ${counts.batches} batch(es), and ${counts.results} result(s) are linked`);
    }
    await audit(actorId, 'TERM_DELETED', 'Semester', id, counts, transaction);
    await sequelize.query('DELETE FROM semesters WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

const transitionMap: Array<{ from: TermStatus; to: TermStatus; action: string }> = [
  { from: 'planned', to: 'registration_open', action: 'TERM_OPEN_REGISTRATION' },
  { from: 'registration_open', to: 'in_progress', action: 'TERM_STARTED' },
  { from: 'in_progress', to: 'exams', action: 'TERM_EXAMS_STARTED' },
  { from: 'exams', to: 'grading', action: 'TERM_GRADING_STARTED' },
  { from: 'grading', to: 'closed', action: 'TERM_CLOSED' },
];

export async function transitionTerm(id: number, target: TermStatus, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const row = await termRow(id, transaction);
    if (!row) throw new NotFoundError('Term not found');
    const current = statusFromDb(row.status);
    const transition = transitionMap.find((item) => item.to === target);
    if (!transition) throw new ConflictError('Invalid term transition');
    if (current !== transition.from) throw new ConflictError(`Invalid term transition from ${current} to ${target}`);

    if (target === 'registration_open') {
      if (!row.registration_start || !row.registration_end) throw new ConflictError('Registration cannot open until registrationStart and registrationEnd are set');
      const offerings = await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM course_offerings WHERE semester_id = :id', { replacements: { id }, type: QueryTypes.SELECT, transaction });
      if (n(offerings[0]?.count) === 0) await audit(actorId, 'TERM_OPEN_REGISTRATION_WARNING', 'Semester', id, { warning: 'No course offerings exist for this term' }, transaction);
    }
    if (target === 'closed') {
      const unpublished = await sequelize.query<{ count: number }>("SELECT COUNT(*) AS count FROM academic_result_records WHERE semester_id = :id AND status <> 'PUBLISHED'", { replacements: { id }, type: QueryTypes.SELECT, transaction });
      const count = n(unpublished[0]?.count);
      if (count > 0) throw new ConflictError(`Cannot close term: ${count} result(s) are not published`);
    }
    await sequelize.query('UPDATE semesters SET status = :status, updated_by = :actorId, updated_at = NOW() WHERE id = :id', { replacements: { status: target, actorId, id }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, transition.action, 'Semester', id, { from: current, to: target }, transaction);
    return getTerm(id);
  });
}
