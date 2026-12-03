import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { isUsableCurriculumVersionStatus } from '../../curriculum/constants/curriculumLifecycle.js';

export type BatchStatus = 'active' | 'graduated' | 'inactive';

export const batchCreateSchema = z.object({
  programId: z.coerce.number().int().positive(),
  specializationId: z.coerce.number().int().positive().nullable().optional(),
  curriculumVersionId: z.coerce.number().int().positive(),
  admissionSessionId: z.coerce.number().int().positive().nullable().optional(),
  intakeTermId: z.coerce.number().int().positive().nullable().optional(),
  name: z.string().trim().min(2).max(180),
  currentSemesterNumber: z.coerce.number().int().positive().optional(),
  defaultAdvisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
  status: z.enum(['active', 'graduated', 'inactive']).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

export const batchUpdateSchema = z.object({
  specializationId: z.coerce.number().int().positive().nullable().optional(),
  curriculumVersionId: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive().nullable().optional(),
  intakeTermId: z.coerce.number().int().positive().nullable().optional(),
  name: z.string().trim().min(2).max(180).optional(),
  currentSemesterNumber: z.coerce.number().int().positive().optional(),
  defaultAdvisorEmployeeId: z.coerce.number().int().positive().nullable().optional(),
  status: z.enum(['active', 'graduated', 'inactive']).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

type Row = Record<string, unknown>;
function n(value: unknown): number {
  return Number(value ?? 0);
}

function statusDto(value: unknown): BatchStatus {
  const status = String(value ?? '').toUpperCase();
  if (status === 'COMPLETED') return 'graduated';
  if (status === 'ACTIVE') return 'active';
  return 'inactive';
}

function statusDb(value: BatchStatus): 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED' {
  if (value === 'active') return 'ACTIVE';
  if (value === 'graduated') return 'COMPLETED';
  return 'CANCELLED';
}

async function batchUsage(batchId: number, transaction?: Transaction): Promise<{
  students: number;
  registrations: number;
  advisorAssignments: number;
}> {
  const [students, registrations, assignments] = await Promise.all([
    sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM student_admission_records WHERE cohort_id = :batchId',
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM student_course_registrations r
       JOIN student_admission_records sar ON sar.student_user_id = r.student_user_id
       WHERE sar.cohort_id = :batchId`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM academic_advisor_assignments WHERE batch_id = :batchId',
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    ),
  ]);
  return {
    students: n(students[0]?.count),
    registrations: n(registrations[0]?.count),
    advisorAssignments: n(assignments[0]?.count),
  };
}

async function validateCurriculum(
  programId: number,
  specializationId: number | null | undefined,
  curriculumVersionId: number,
  transaction?: Transaction,
): Promise<Row> {
  const rows = await sequelize.query<Row>(
    `SELECT cv.id, cv.status, cu.program_id, cu.specialization_id
     FROM curriculum_versions cv
     JOIN curricula cu ON cu.id = cv.curriculum_id
     WHERE cv.id = :curriculumVersionId
     LIMIT 1`,
    { replacements: { curriculumVersionId }, type: QueryTypes.SELECT, transaction },
  );
  const curriculum = rows[0];
  if (!curriculum) throw new ConflictError('Curriculum version not found');
  if (n(curriculum.program_id) !== programId) throw new ConflictError('Curriculum must belong to the selected program');
  if (specializationId != null && (curriculum.specialization_id == null || n(curriculum.specialization_id) !== specializationId)) {
    throw new ConflictError('Curriculum must belong to the selected specialization');
  }
  if (!isUsableCurriculumVersionStatus(String(curriculum.status).toUpperCase())) {
    throw new ConflictError('Curriculum must be approved or published');
  }
  return curriculum;
}

function batchDto(row: Row, studentCount = 0, advisor?: Row | null): Record<string, unknown> {
  return {
    id: n(row.id),
    programId: n(row.program_id),
    program: row.program_name ? { id: n(row.program_id), name: row.program_name } : null,
    specializationId: row.specialization_id == null ? null : n(row.specialization_id),
    specialization: row.specialization_name ? { id: n(row.specialization_id), name: row.specialization_name } : null,
    curriculumVersionId: n(row.curriculum_version_id),
    curriculum: row.curriculum_name ? { id: n(row.curriculum_version_id), versionCode: row.curriculum_name } : null,
    intakeTermId: row.entry_semester_id == null ? null : n(row.entry_semester_id),
    intakeTerm: row.intake_term_name ? { id: n(row.entry_semester_id), name: row.intake_term_name } : null,
    admissionSessionId: row.admission_session_id == null ? null : n(row.admission_session_id),
    name: row.name,
    code: row.code,
    currentSemesterNumber: n(row.entry_semester_number),
    defaultAdvisorEmployeeId: row.default_advisor_employee_id == null ? null : n(row.default_advisor_employee_id),
    defaultAdvisor: advisor ?? null,
    status: statusDto(row.status),
    studentCount,
    notes: row.notes,
  };
}

export async function listBatches(params: {
  page: number;
  pageSize: number;
  search?: string;
  programId?: number;
  specializationId?: number;
  curriculumVersionId?: number;
  status?: BatchStatus;
  intakeTermId?: number;
  sort?: string;
}) {
  const replacements: Record<string, unknown> = { offset: (params.page - 1) * params.pageSize, pageSize: params.pageSize };
  const conditions: string[] = [];
  if (params.search) { conditions.push('(pc.name LIKE :search OR p.name LIKE :search)'); replacements.search = `%${params.search}%`; }
  if (params.programId) { conditions.push('pc.program_id = :programId'); replacements.programId = params.programId; }
  if (params.specializationId) { conditions.push('pc.specialization_id = :specializationId'); replacements.specializationId = params.specializationId; }
  if (params.curriculumVersionId) { conditions.push('pc.curriculum_version_id = :curriculumVersionId'); replacements.curriculumVersionId = params.curriculumVersionId; }
  if (params.intakeTermId) { conditions.push('pc.entry_semester_id = :intakeTermId'); replacements.intakeTermId = params.intakeTermId; }
  if (params.status) {
    if (params.status === 'active') { conditions.push("pc.status = 'ACTIVE'"); }
    if (params.status === 'graduated') { conditions.push("pc.status = 'COMPLETED'"); }
    if (params.status === 'inactive') { conditions.push("pc.status IN ('PLANNED','CANCELLED')"); }
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const descending = params.sort?.startsWith('-') ?? false;
  const sortKey = (params.sort ?? 'name').replace(/^-/, '');
  const sortMap: Record<string, string> = { name: 'pc.name', programName: 'p.name', currentSemesterNumber: 'pc.entry_semester_number', status: 'pc.status' };
  const order = `${sortMap[sortKey] ?? 'pc.name'} ${descending ? 'DESC' : 'ASC'}`;
  const rows = await sequelize.query<Row>(
    `SELECT pc.*, p.name AS program_name,
            s.name AS specialization_name, cv.name AS curriculum_name,
            sem.name AS intake_term_name
     FROM programme_cohorts pc
     JOIN programs p ON p.id = pc.program_id
     LEFT JOIN academic_specializations s ON s.id = pc.specialization_id
     LEFT JOIN curriculum_versions cv ON cv.id = pc.curriculum_version_id
     LEFT JOIN semesters sem ON sem.id = pc.entry_semester_id
     ${where}
     ORDER BY ${order}
     LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const counts = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM programme_cohorts pc JOIN programs p ON p.id = pc.program_id ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  const batchIds = rows.map((row) => n(row.id));
  const countRows = batchIds.length ? await sequelize.query<{ batchId: number; count: number }>(
    `SELECT cohort_id AS batchId, COUNT(*) AS count
     FROM student_admission_records
     WHERE cohort_id IN (:batchIds)
       AND status <> 'WITHDRAWN'
     GROUP BY cohort_id`,
    { replacements: { batchIds }, type: QueryTypes.SELECT },
  ) : [];
  const countMap = new Map(countRows.map((row) => [n(row.batchId), n(row.count)]));
  return { data: rows.map((row) => batchDto(row, countMap.get(n(row.id)) ?? 0)), total: n(counts[0]?.total) };
}

export async function getBatch(id: number): Promise<Record<string, unknown>> {
  const rows = await sequelize.query<Row>(
    `SELECT pc.*, p.name AS program_name, p.duration_semesters, p.maximum_semesters,
            s.name AS specialization_name, cv.name AS curriculum_name,
            sem.name AS intake_term_name
     FROM programme_cohorts pc
     JOIN programs p ON p.id = pc.program_id
     LEFT JOIN academic_specializations s ON s.id = pc.specialization_id
     LEFT JOIN curriculum_versions cv ON cv.id = pc.curriculum_version_id
     LEFT JOIN semesters sem ON sem.id = pc.entry_semester_id
     WHERE pc.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  if (!rows.length) throw new NotFoundError('Batch not found');
  const row = rows[0];
  const usage = await batchUsage(id);
  let advisor: Row | null = null;
  if (row.default_advisor_employee_id != null) {
    const advisorRows = await sequelize.query<Row>(
      'SELECT id, employee_number, full_name AS name FROM hr_employees WHERE id = :id',
      { replacements: { id: n(row.default_advisor_employee_id) }, type: QueryTypes.SELECT },
    );
    advisor = advisorRows[0] ?? null;
  }
  return {
    ...batchDto(row, usage.students, advisor),
    counts: usage,
  };
}

export async function createBatch(data: z.infer<typeof batchCreateSchema>, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const programs = await sequelize.query<Row>(
      'SELECT id, name, duration_semesters, maximum_semesters FROM programs WHERE id = :id',
      { replacements: { id: data.programId }, type: QueryTypes.SELECT, transaction },
    );
    if (!programs.length) throw new NotFoundError('Program not found');
    if (data.specializationId) {
      const specialization = await sequelize.query<Row>(
        'SELECT id FROM academic_specializations WHERE id = :id AND program_id = :programId AND status <> \'ARCHIVED\'',
        { replacements: { id: data.specializationId, programId: data.programId }, type: QueryTypes.SELECT, transaction },
      );
      if (!specialization.length) throw new ConflictError('Specialization must belong to the selected program');
    }
    await validateCurriculum(data.programId, data.specializationId, data.curriculumVersionId, transaction);
    if (data.admissionSessionId) {
      const session = await sequelize.query<Row>(
        'SELECT id FROM admission_sessions WHERE id = :id',
        { replacements: { id: data.admissionSessionId }, type: QueryTypes.SELECT, transaction },
      );
      if (!session.length) throw new ConflictError('Admission session not found');
    }
    if (data.intakeTermId) {
      const term = await sequelize.query<Row>(
        'SELECT id FROM semesters WHERE id = :id',
        { replacements: { id: data.intakeTermId }, type: QueryTypes.SELECT, transaction },
      );
      if (!term.length) throw new ConflictError('Intake term not found');
    }
    if (data.defaultAdvisorEmployeeId) {
      const advisor = await sequelize.query<Row>(
        'SELECT id FROM hr_employees WHERE id = :id AND status = \'ACTIVE\'',
        { replacements: { id: data.defaultAdvisorEmployeeId }, type: QueryTypes.SELECT, transaction },
      );
      if (!advisor.length) throw new ConflictError('Default advisor must be an active HR employee');
    }
    const duplicateName = await sequelize.query<Row>(
      'SELECT id FROM programme_cohorts WHERE program_id = :programId AND LOWER(TRIM(name)) = LOWER(TRIM(:name)) LIMIT 1',
      { replacements: { programId: data.programId, name: data.name }, type: QueryTypes.SELECT, transaction },
    );
    if (duplicateName.length) throw new ConflictError('Batch name already exists for this program');
    const currentSemester = data.currentSemesterNumber ?? 1;
    const programDuration = n(programs[0].duration_semesters) || n(programs[0].maximum_semesters);
    if (programDuration > 0 && currentSemester > programDuration) {
      throw new ConflictError(`Current semester cannot exceed program duration (${programDuration})`);
    }
    const code = `COHORT-${data.programId}-${Date.now()}`.slice(0, 50);
    const [id] = await sequelize.query(
      `INSERT INTO programme_cohorts
       (program_id, curriculum_version_id, specialization_id, code, name, admission_session_id,
        entry_semester_id, entry_semester_number, default_advisor_employee_id,
        intake_capacity, status, notes, created_by, updated_by, created_at, updated_at)
       VALUES (:programId, :curriculumVersionId, :specializationId, :code, :name, :admissionSessionId,
               :intakeTermId, :currentSemester, :defaultAdvisorEmployeeId,
               NULL, :status, :notes, :actorId, :actorId, NOW(), NOW())`,
      { replacements: {
        programId: data.programId,
        curriculumVersionId: data.curriculumVersionId,
        specializationId: data.specializationId ?? null,
        code,
        name: data.name,
        admissionSessionId: data.admissionSessionId ?? null,
        intakeTermId: data.intakeTermId ?? null,
        currentSemester,
        defaultAdvisorEmployeeId: data.defaultAdvisorEmployeeId ?? null,
        status: statusDb(data.status ?? 'active'),
        notes: data.notes ?? null,
        actorId,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'BATCH_CREATED', 'ProgrammeCohort', id, data, transaction);
    return getBatch(n(id));
  });
}

export async function updateBatch(id: number, data: z.infer<typeof batchUpdateSchema>, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>(
      'SELECT * FROM programme_cohorts WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Batch not found');
    const row = rows[0];
    const usage = await batchUsage(id, transaction);
    const nextCurriculumId = data.curriculumVersionId ?? n(row.curriculum_version_id);
    if (data.curriculumVersionId !== undefined && nextCurriculumId !== n(row.curriculum_version_id) && (usage.students > 0 || usage.registrations > 0)) {
      throw new ConflictError(`Cannot change batch curriculum: ${usage.students} student(s) and ${usage.registrations} registration(s) exist`);
    }
    const specializationId = data.specializationId !== undefined ? data.specializationId : (row.specialization_id == null ? null : n(row.specialization_id));
    await validateCurriculum(n(row.program_id), specializationId, nextCurriculumId, transaction);
    if (data.specializationId) {
      const specialization = await sequelize.query<Row>(
        'SELECT id FROM academic_specializations WHERE id = :id AND program_id = :programId AND status <> \'ARCHIVED\'',
        { replacements: { id: data.specializationId, programId: n(row.program_id) }, type: QueryTypes.SELECT, transaction },
      );
      if (!specialization.length) throw new ConflictError('Specialization must belong to the batch program');
    }
    if (data.name) {
      const duplicate = await sequelize.query<Row>(
        'SELECT id FROM programme_cohorts WHERE program_id = :programId AND LOWER(TRIM(name)) = LOWER(TRIM(:name)) AND id <> :id LIMIT 1',
        { replacements: { programId: n(row.program_id), name: data.name, id }, type: QueryTypes.SELECT, transaction },
      );
      if (duplicate.length) throw new ConflictError('Batch name already exists for this program');
    }
    if (data.currentSemesterNumber !== undefined) {
      const program = await sequelize.query<Row>(
        'SELECT duration_semesters, maximum_semesters FROM programs WHERE id = :id',
        { replacements: { id: n(row.program_id) }, type: QueryTypes.SELECT, transaction },
      );
      const duration = n(program[0]?.duration_semesters) || n(program[0]?.maximum_semesters);
      if (duration > 0 && data.currentSemesterNumber > duration) throw new ConflictError(`Current semester cannot exceed program duration (${duration})`);
    }
    await sequelize.query(
      `UPDATE programme_cohorts SET
       specialization_id = CASE WHEN :specializationProvided = 1 THEN :specializationId ELSE specialization_id END,
       curriculum_version_id = COALESCE(:curriculumVersionId, curriculum_version_id),
       admission_session_id = CASE WHEN :admissionSessionProvided = 1 THEN :admissionSessionId ELSE admission_session_id END,
       entry_semester_id = CASE WHEN :intakeTermProvided = 1 THEN :intakeTermId ELSE entry_semester_id END,
       entry_semester_number = COALESCE(:currentSemesterNumber, entry_semester_number),
       default_advisor_employee_id = CASE WHEN :advisorProvided = 1 THEN :defaultAdvisorEmployeeId ELSE default_advisor_employee_id END,
       name = COALESCE(:name, name),
       status = COALESCE(:status, status),
       notes = CASE WHEN :notesProvided = 1 THEN :notes ELSE notes END,
       updated_by = :actorId,
       updated_at = NOW()
       WHERE id = :id`,
      { replacements: {
        id,
        specializationProvided: data.specializationId !== undefined ? 1 : 0,
        specializationId: data.specializationId ?? null,
        curriculumVersionId: data.curriculumVersionId ?? null,
        admissionSessionProvided: data.admissionSessionId !== undefined ? 1 : 0,
        admissionSessionId: data.admissionSessionId ?? null,
        intakeTermProvided: data.intakeTermId !== undefined ? 1 : 0,
        intakeTermId: data.intakeTermId ?? null,
        currentSemesterNumber: data.currentSemesterNumber ?? null,
        advisorProvided: data.defaultAdvisorEmployeeId !== undefined ? 1 : 0,
        defaultAdvisorEmployeeId: data.defaultAdvisorEmployeeId ?? null,
        name: data.name ?? null,
        status: data.status ? statusDb(data.status) : null,
        notesProvided: data.notes !== undefined ? 1 : 0,
        notes: data.notes ?? null,
        actorId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'BATCH_UPDATED', 'ProgrammeCohort', id, data, transaction);
    return getBatch(id);
  });
}

export async function advanceBatchSemester(id: number, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>(
      'SELECT pc.*, p.duration_semesters, p.maximum_semesters FROM programme_cohorts pc JOIN programs p ON p.id = pc.program_id WHERE pc.id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Batch not found');
    const row = rows[0];
    const duration = n(row.duration_semesters) || n(row.maximum_semesters);
    const current = n(row.entry_semester_number);
    if (duration > 0 && current >= duration) throw new ConflictError(`Batch is already at the final semester (${duration})`);
    const next = current + 1;
    await sequelize.query(
      'UPDATE programme_cohorts SET entry_semester_number = :next, updated_by = :actorId, updated_at = NOW() WHERE id = :id',
      { replacements: { next, actorId, id }, type: QueryTypes.UPDATE, transaction },
    );
    const warnings: Array<{ code: string; message: string }> = [];
    const unpublished = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM academic_result_records arr
       JOIN student_admission_records sar ON sar.student_user_id = arr.student_user_id
       WHERE sar.cohort_id = :id AND arr.status <> 'PUBLISHED'`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const count = n(unpublished[0]?.count);
    if (count > 0) warnings.push({ code: 'UNPUBLISHED_RESULTS', message: `${count} unpublished result(s) remain in the batch` });
    await audit(actorId, 'BATCH_ADVANCED_SEMESTER', 'ProgrammeCohort', id, { currentSemesterNumber: current, nextSemesterNumber: next, warnings }, transaction);
    const result = await getBatch(id);
    return { ...result, warnings };
  });
}

export async function closeBatch(id: number, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>(
      'SELECT * FROM programme_cohorts WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Batch not found');
    const activeStudents = await sequelize.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM student_admission_records WHERE cohort_id = :id AND status NOT IN ('WITHDRAWN','GRADUATED')",
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const count = n(activeStudents[0]?.count);
    if (count > 0) throw new ConflictError(`Cannot close batch: ${count} active student(s) remain`);
    await sequelize.query(
      'UPDATE programme_cohorts SET status = \'COMPLETED\', updated_by = :actorId, updated_at = NOW() WHERE id = :id',
      { replacements: { actorId, id }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'BATCH_CLOSED', 'ProgrammeCohort', id, { activeStudentCount: count }, transaction);
    return getBatch(id);
  });
}

export async function deleteBatch(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>(
      'SELECT * FROM programme_cohorts WHERE id = :id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Batch not found');
    const usage = await batchUsage(id, transaction);
    if (usage.students > 0 || usage.registrations > 0 || usage.advisorAssignments > 0) {
      throw new ConflictError(`Cannot delete batch: ${usage.students} student(s), ${usage.registrations} registration(s), and ${usage.advisorAssignments} advisor assignment(s) use it. Set it inactive instead.`);
    }
    await audit(actorId, 'BATCH_DELETED', 'ProgrammeCohort', id, usage, transaction);
    await sequelize.query('DELETE FROM programme_cohorts WHERE id = :id', { replacements: { id }, type: QueryTypes.DELETE, transaction });
  });
}

export async function lookupBatches(params: { programId?: number; status?: BatchStatus }): Promise<Row[]> {
  const replacements: Record<string, unknown> = {};
  const conditions: string[] = [];
  if (params.programId) { conditions.push('pc.program_id = :programId'); replacements.programId = params.programId; }
  if (params.status) {
    if (params.status === 'active') conditions.push("pc.status = 'ACTIVE'");
    if (params.status === 'graduated') conditions.push("pc.status = 'COMPLETED'");
    if (params.status === 'inactive') conditions.push("pc.status IN ('PLANNED','CANCELLED')");
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(
    `SELECT pc.id, pc.name, pc.program_id, pc.entry_semester_number, pc.status, p.name AS program_name
     FROM programme_cohorts pc JOIN programs p ON p.id = pc.program_id
     ${where} ORDER BY p.name, pc.name`,
    { replacements, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: n(row.id),
    label: `${row.program_name} - ${row.name}`,
    program: { id: n(row.program_id), name: row.program_name },
    currentSemesterNumber: n(row.entry_semester_number),
    status: statusDto(row.status),
  }));
}

export async function listBatchStudents(id: number, page: number, pageSize: number): Promise<{ data: Row[]; total: number }> {
  const rows = await sequelize.query<Row>(
    `SELECT sar.id, sar.student_user_id, sar.student_number, sar.roll_number, sar.status,
            u.name AS student_name
     FROM student_admission_records sar
     JOIN users u ON u.id = sar.student_user_id
     WHERE sar.cohort_id = :id
     ORDER BY sar.student_number, u.name
     LIMIT :pageSize OFFSET :offset`,
    { replacements: { id, pageSize, offset: (page - 1) * pageSize }, type: QueryTypes.SELECT },
  );
  const countRows = await sequelize.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM student_admission_records WHERE cohort_id = :id',
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  return { data: rows, total: n(countRows[0]?.total) };
}

export async function getBatchRegistrationPlan(batchId: number, termId: number): Promise<Row> {
  const batchRows = await sequelize.query<Row>(
    'SELECT pc.*, p.duration_semesters, p.maximum_semesters FROM programme_cohorts pc JOIN programs p ON p.id = pc.program_id WHERE pc.id = :batchId',
    { replacements: { batchId }, type: QueryTypes.SELECT },
  );
  if (!batchRows.length) throw new NotFoundError('Batch not found');
  const batch = batchRows[0];
  const termRows = await sequelize.query<Row>(
    'SELECT id, name, status FROM semesters WHERE id = :termId',
    { replacements: { termId }, type: QueryTypes.SELECT },
  );
  if (!termRows.length) throw new NotFoundError('Term not found');
  const semesterNumber = n(batch.entry_semester_number);
  const courses = await sequelize.query<Row>(
    `SELECT cc.id AS allocation_id, cc.course_id, cc.classification AS requirement_type,
            cc.credits_override, cc.position, cc.display_order,
            c.code, c.name, c.credit_hours
     FROM curriculum_courses cc
     JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
     WHERE cs.curriculum_version_id = :curriculumVersionId
       AND cs.semester_number = :semesterNumber
     ORDER BY cc.position, cc.display_order, cc.id`,
    { replacements: { curriculumVersionId: n(batch.curriculum_version_id), semesterNumber }, type: QueryTypes.SELECT },
  );
  const courseIds = courses.map((course) => n(course.course_id));
  const offerings = courseIds.length ? await sequelize.query<Row>(
    `SELECT course_id, COUNT(*) AS offering_count,
            SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) AS open_offering_count
     FROM course_offerings
     WHERE semester_id = :termId AND course_id IN (:courseIds)
     GROUP BY course_id`,
    { replacements: { termId, courseIds }, type: QueryTypes.SELECT },
  ) : [];
  const offeringMap = new Map(offerings.map((row) => [n(row.course_id), row]));
  const sections = courseIds.length ? await sequelize.query<Row>(
    `SELECT o.course_id, COUNT(s.id) AS section_count,
            COALESCE(SUM(GREATEST(s.capacity - s.enrolled_count, 0)), 0) AS available_seats
     FROM course_offerings o
     JOIN course_offering_sections s ON s.offering_id = o.id
     WHERE o.semester_id = :termId AND o.course_id IN (:courseIds)
       AND s.status <> 'CANCELLED'
     GROUP BY o.course_id`,
    { replacements: { termId, courseIds }, type: QueryTypes.SELECT },
  ) : [];
  const sectionMap = new Map(sections.map((row) => [n(row.course_id), row]));
  return {
    batchId,
    term: { id: termId, name: termRows[0].name, status: termRows[0].status },
    semesterNumber,
    courses: courses.map((course) => {
      const courseId = n(course.course_id);
      const offering = offeringMap.get(courseId);
      const section = sectionMap.get(courseId);
      return {
        courseId,
        code: course.code,
        name: course.name,
        creditHours: course.credits_override == null ? n(course.credit_hours) : n(course.credits_override),
        requirementType: String(course.requirement_type).toLowerCase(),
        offeringExists: n(offering?.offering_count) > 0,
        sectionCount: n(section?.section_count),
        availableSeats: n(section?.available_seats),
      };
    }),
  };
}
