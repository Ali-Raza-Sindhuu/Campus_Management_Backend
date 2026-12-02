import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import { audit } from './admission/auditLog.js';
import { dropStudentCourse, registerStudentForCourse } from './courseRegistration/registrationService.js';

export type AddDropStatus = 'pending_advisor' | 'advisor_approved' | 'approved' | 'rejected' | 'cancelled';
export type AddDropAction = 'add' | 'drop' | 'withdraw' | 'swap';

export const addDropCreateSchema = z.object({
  studentId: z.coerce.number().int().positive().optional(),
  termId: z.coerce.number().int().positive().optional(),
  action: z.enum(['add', 'drop', 'withdraw', 'swap']),
  sectionId: z.coerce.number().int().positive(),
  swapFromSectionId: z.coerce.number().int().positive().nullable().optional(),
  enrollmentId: z.coerce.number().int().positive().nullable().optional(),
  reason: z.string().trim().min(1).max(2000),
}).strict();

export const advisorAssignmentCreateSchema = z.object({
  advisorEmployeeId: z.coerce.number().int().positive(),
  studentId: z.coerce.number().int().positive().nullable().optional(),
  batchId: z.coerce.number().int().positive().nullable().optional(),
  effectiveFrom: z.string().date().nullable().optional(),
  effectiveTo: z.string().date().nullable().optional(),
  isActive: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  if ((value.studentId == null) === (value.batchId == null)) {
    context.addIssue({ code: 'custom', path: ['studentId'], message: 'Provide exactly one of studentId or batchId' });
  }
  if (value.effectiveFrom && value.effectiveTo && value.effectiveFrom > value.effectiveTo) {
    context.addIssue({ code: 'custom', path: ['effectiveTo'], message: 'effectiveTo must be on or after effectiveFrom' });
  }
});

export const assignmentUpdateSchema = z.object({
  advisorEmployeeId: z.coerce.number().int().positive().optional(),
  effectiveFrom: z.string().date().nullable().optional(),
  effectiveTo: z.string().date().nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

type Row = Record<string, unknown>;
function n(value: unknown): number {
  return Number(value ?? 0);
}

function statusDto(status: unknown): AddDropStatus {
  const value = String(status ?? '').toUpperCase();
  if (value === 'PENDING_ADVISOR' || value === 'PENDING') return 'pending_advisor';
  if (value === 'ADVISOR_APPROVED') return 'advisor_approved';
  if (value === 'APPROVED') return 'approved';
  if (value === 'REJECTED') return 'rejected';
  return 'cancelled';
}

function actionDto(action: unknown): AddDropAction {
  return String(action).toLowerCase() as AddDropAction;
}

async function advisorForStudent(studentId: number, date = new Date().toISOString().slice(0, 10), transaction?: Transaction): Promise<Row | null> {
  const student = await sequelize.query<Row>(
    'SELECT cohort_id FROM student_admission_records WHERE student_user_id = :studentId LIMIT 1',
    { replacements: { studentId }, type: QueryTypes.SELECT, transaction },
  );
  const batchId = student[0]?.cohort_id == null ? null : n(student[0].cohort_id);
  const studentAssignments = batchId
    ? await sequelize.query<Row>(
      `SELECT aaa.*, he.full_name, he.employee_number
       FROM academic_advisor_assignments aaa
       JOIN hr_employees he ON he.id = aaa.employee_id
       WHERE aaa.student_id = :studentId AND aaa.active = 1
         AND (aaa.effective_from IS NULL OR aaa.effective_from <= :date)
         AND (aaa.effective_to IS NULL OR aaa.effective_to >= :date)
       ORDER BY aaa.effective_from DESC, aaa.id DESC LIMIT 1`,
      { replacements: { studentId, date }, type: QueryTypes.SELECT, transaction },
    )
    : [];
  if (studentAssignments.length) return studentAssignments[0];

  if (batchId) {
    const batchAssignments = await sequelize.query<Row>(
      `SELECT aaa.*, he.full_name, he.employee_number
       FROM academic_advisor_assignments aaa
       JOIN hr_employees he ON he.id = aaa.employee_id
       WHERE aaa.batch_id = :batchId AND aaa.active = 1
         AND (aaa.effective_from IS NULL OR aaa.effective_from <= :date)
         AND (aaa.effective_to IS NULL OR aaa.effective_to >= :date)
       ORDER BY aaa.effective_from DESC, aaa.id DESC LIMIT 1`,
      { replacements: { batchId, date }, type: QueryTypes.SELECT, transaction },
    );
    if (batchAssignments.length) return batchAssignments[0];
  }

  if (batchId) {
    const batchDefault = await sequelize.query<Row>(
      `SELECT pc.default_advisor_employee_id AS employee_id, he.full_name, he.employee_number
       FROM programme_cohorts pc
       JOIN hr_employees he ON he.id = pc.default_advisor_employee_id
       WHERE pc.id = :batchId LIMIT 1`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    );
    if (batchDefault.length) return batchDefault[0];
  }
  return null;
}

export async function resolveAdvisor(studentId: number, date?: string, transaction?: Transaction): Promise<Row | null> {
  return advisorForStudent(studentId, date, transaction);
}

async function requestBaseRow(id: number, transaction?: Transaction): Promise<Row | null> {
  const rows = await sequelize.query<Row>(
    `SELECT r.*, u.name AS student_name, u.phone AS student_phone,
            sec.section_code, sec.capacity, sec.enrolled_count,
            sec.status AS section_status,
            o.course_id, c.code AS course_code, c.name AS course_name,
            o.semester_id, sem.name AS term_name
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     JOIN course_offering_sections sec ON sec.id = r.section_id
     JOIN course_offerings o ON o.id = sec.offering_id
     JOIN courses c ON c.id = o.course_id
     LEFT JOIN semesters sem ON sem.id = r.term_id
     WHERE r.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return rows[0] ?? null;
}

export async function detailForRequest(id: number, transaction?: Transaction): Promise<Row> {
  const row = await requestBaseRow(id, transaction);
  if (!row) throw new NotFoundError('Add/drop request not found');
  const seatAvailable = n(row.capacity) - n(row.enrolled_count);
  const advisor = row.advisor_employee_id
    ? await sequelize.query<Row>('SELECT id, employee_number, full_name AS name FROM hr_employees WHERE id = :id', { replacements: { id: n(row.advisor_employee_id) }, type: QueryTypes.SELECT, transaction })
    : [];
  return {
    id: n(row.id),
    student: { id: n(row.student_id), name: row.student_name },
    term: row.term_id == null ? null : { id: n(row.term_id), name: row.term_name },
    action: actionDto(row.action),
    section: {
      id: n(row.section_id),
      code: row.section_code,
      capacity: n(row.capacity),
      enrolled: n(row.enrolled_count),
      available: seatAvailable,
      status: row.section_status,
    },
    swapFromSectionId: row.swap_from_section_id == null ? null : n(row.swap_from_section_id),
    course: { id: n(row.course_id), code: row.course_code, name: row.course_name },
    reason: row.reason,
    status: statusDto(row.status),
    noAdvisor: Boolean(row.no_advisor),
    advisor: advisor[0] ? { id: n(advisor[0].id), name: advisor[0].name, employeeNumber: advisor[0].employee_number } : null,
    advisorDecision: {
      decidedBy: row.advisor_decided_by == null ? null : n(row.advisor_decided_by),
      decidedAt: row.advisor_decided_at,
      note: row.advisor_decision_note,
    },
    adminDecision: {
      decidedBy: row.admin_decided_by == null ? null : n(row.admin_decided_by),
      decidedAt: row.admin_decided_at,
      note: row.decision_note,
    },
    seatAvailability: { capacity: n(row.capacity), enrolled: n(row.enrolled_count), available: seatAvailable },
    ruleChecks: [
      { code: 'WINDOW', passed: row.section_status === 'OPEN', message: row.section_status === 'OPEN' ? 'Section is open' : 'Section is not open' },
    ],
  };
}

export async function createAddDropRequestV2(
  data: z.infer<typeof addDropCreateSchema>,
  actorId: number,
  _isAdmin: boolean,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const studentId = data.studentId ?? actorId;
    const section = await sequelize.query<Row>(
      'SELECT id, offering_id FROM course_offering_sections WHERE id = :sectionId',
      { replacements: { sectionId: data.sectionId }, type: QueryTypes.SELECT, transaction },
    );
    if (!section.length) throw new NotFoundError('Section not found');
    const termId = data.termId ?? await sequelize.query<Row>(
      'SELECT semester_id AS id FROM course_offerings WHERE id = :offeringId',
      { replacements: { offeringId: n(section[0].offering_id) }, type: QueryTypes.SELECT, transaction },
    ).then((rows) => rows[0]?.id as number | undefined);
    const advisor = await advisorForStudent(studentId, undefined, transaction);
    const status = advisor ? 'PENDING_ADVISOR' : 'PENDING_ADVISOR';
    const [id] = await sequelize.query(
      `INSERT INTO academic_add_drop_requests
       (student_id, term_id, section_id, swap_from_section_id, enrollment_id, action,
        reason, status, advisor_employee_id, no_advisor, created_at, updated_at)
       VALUES (:studentId, :termId, :sectionId, :swapFromSectionId, :enrollmentId, :action,
               :reason, :status, :advisorEmployeeId, :noAdvisor, NOW(), NOW())`,
      { replacements: {
        studentId,
        termId: termId ?? null,
        sectionId: data.sectionId,
        swapFromSectionId: data.swapFromSectionId ?? null,
        enrollmentId: data.enrollmentId ?? null,
        action: data.action.toUpperCase(),
        reason: data.reason,
        status,
        advisorEmployeeId: advisor ? n(advisor.employee_id) : null,
        noAdvisor: advisor ? 0 : 1,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'ADD_DROP_REQUEST_CREATED', 'AcademicAddDropRequest', id, { studentId, ...data, noAdvisor: !advisor }, transaction);
    return detailForRequest(n(id), transaction);
  });
}

export async function listAddDropV2(filters: {
  page: number;
  pageSize: number;
  termId?: number;
  status?: AddDropStatus;
  action?: AddDropAction;
  programId?: number;
  batchId?: number;
  advisorEmployeeId?: number;
  search?: string;
}): Promise<{ data: Row[]; total: number }> {
  const replacements: Record<string, unknown> = { offset: (filters.page - 1) * filters.pageSize, pageSize: filters.pageSize };
  const conditions: string[] = [];
  if (filters.termId) { conditions.push('r.term_id = :termId'); replacements.termId = filters.termId; }
  if (filters.status) {
    const statusMap: Record<AddDropStatus, string> = {
      pending_advisor: 'PENDING',
      advisor_approved: 'ADVISOR_APPROVED',
      approved: 'APPROVED',
      rejected: 'REJECTED',
      cancelled: 'CANCELLED',
    };
    const legacyStatus = filters.status === 'pending_advisor' ? 'PENDING_ADVISOR' : statusMap[filters.status];
    conditions.push('r.status = :status');
    replacements.status = legacyStatus;
  }
  if (filters.action) { conditions.push('UPPER(r.action) = :action'); replacements.action = filters.action.toUpperCase(); }
  if (filters.advisorEmployeeId) { conditions.push('r.advisor_employee_id = :advisorEmployeeId'); replacements.advisorEmployeeId = filters.advisorEmployeeId; }
  if (filters.search) {
    conditions.push('(u.name LIKE :search OR sar.roll_number LIKE :search OR sar.student_number LIKE :search)');
    replacements.search = `%${filters.search}%`;
  }
  if (filters.batchId) { conditions.push('sar.cohort_id = :batchId'); replacements.batchId = filters.batchId; }
  if (filters.programId) { conditions.push('sar.program_id = :programId'); replacements.programId = filters.programId; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(
    `SELECT r.*, u.name AS student_name, sar.roll_number, sar.student_number,
            sar.cohort_id AS batch_id, sar.program_id
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     LEFT JOIN student_admission_records sar ON sar.student_user_id = r.student_id
     ${where}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const counts = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     LEFT JOIN student_admission_records sar ON sar.student_user_id = r.student_id
     ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return {
    data: rows.map((row) => ({
      id: n(row.id),
      studentId: n(row.student_id),
      studentName: row.student_name,
      termId: row.term_id == null ? null : n(row.term_id),
      action: actionDto(row.action),
      sectionId: n(row.section_id),
      swapFromSectionId: row.swap_from_section_id == null ? null : n(row.swap_from_section_id),
      status: statusDto(row.status),
      advisorEmployeeId: row.advisor_employee_id == null ? null : n(row.advisor_employee_id),
      noAdvisor: Boolean(row.no_advisor),
      reason: row.reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    total: n(counts[0]?.total),
  };
}

export async function cancelAddDropV2(id: number, actorId: number, isAdmin: boolean): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>('SELECT * FROM academic_add_drop_requests WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!rows.length) throw new NotFoundError('Add/drop request not found');
    const row = rows[0];
    if (String(row.status).toUpperCase() !== 'PENDING_ADVISOR' && String(row.status).toUpperCase() !== 'PENDING') {
      throw new ConflictError('Only pending add/drop requests can be cancelled');
    }
    if (!isAdmin && n(row.student_id) !== actorId) throw new ConflictError('Only the request owner or an admin can cancel this request');
    await sequelize.query("UPDATE academic_add_drop_requests SET status = 'CANCELLED', updated_at = NOW() WHERE id = :id", { replacements: { id }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADD_DROP_REQUEST_CANCELLED', 'AcademicAddDropRequest', id, {}, transaction);
  });
}

export async function decideAdvisorV2(
  id: number,
  decision: 'approve' | 'reject',
  note: string | null,
  actorId: number,
  isAdmin: boolean,
  isViewAllAdmin: boolean,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const row = await requestBaseRow(id, transaction);
    if (!row) throw new NotFoundError('Add/drop request not found');
    if (!['PENDING_ADVISOR', 'PENDING'].includes(String(row.status).toUpperCase())) throw new ConflictError('Add/drop request is already decided');
    if (!isAdmin && n(row.advisor_employee_id) !== actorId) throw new ConflictError('Forbidden: this request belongs to another advisor', 403);
    if (decision === 'reject' && !note?.trim()) throw new ConflictError('A rejection note is required');
    const status = decision === 'approve' ? 'ADVISOR_APPROVED' : 'REJECTED';
    await sequelize.query(
      `UPDATE academic_add_drop_requests
       SET status = :status, advisor_decided_by = :actorId, advisor_decided_at = NOW(),
           advisor_decision_note = :note, updated_at = NOW()
       WHERE id = :id AND status IN ('PENDING_ADVISOR','PENDING')`,
      { replacements: { id, status, actorId, note: note ?? null }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, `ADD_DROP_ADVISOR_${decision.toUpperCase()}`, 'AcademicAddDropRequest', id, { note, isViewAllAdmin }, transaction);
    return detailForRequest(id, transaction);
  });
}

export async function decideAdminV2(
  id: number,
  decision: 'approve' | 'reject',
  note: string,
  actorId: number,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    if (decision === 'reject' && !note.trim()) throw new ConflictError('A rejection note is required');
    const row = await sequelize.query<Row>('SELECT * FROM academic_add_drop_requests WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!row.length) throw new NotFoundError('Add/drop request not found');
    const request = row[0];
    if (!['PENDING_ADVISOR', 'ADVISOR_APPROVED'].includes(String(request.status).toUpperCase())) throw new ConflictError('Add/drop request is already decided');
    if (decision === 'reject') {
      await sequelize.query(
        `UPDATE academic_add_drop_requests
         SET status = 'REJECTED', admin_decided_by = :actorId, admin_decided_at = NOW(),
             decision_note = :note, updated_at = NOW()
         WHERE id = :id`,
        { replacements: { id, actorId, note }, type: QueryTypes.UPDATE, transaction },
      );
      await audit(actorId, 'ADD_DROP_REQUEST_REJECTED', 'AcademicAddDropRequest', id, { note, adminOverride: true }, transaction);
      return detailForRequest(id, transaction);
    }

    const action = String(request.action).toUpperCase();
    if (action === 'ADD') {
      const section = await sequelize.query<Row>('SELECT offering_id FROM course_offering_sections WHERE id = :sectionId', { replacements: { sectionId: n(request.section_id) }, type: QueryTypes.SELECT, transaction });
      if (!section.length) throw new ConflictError('Target section not found');
      try {
        await registerStudentForCourse({
          studentUserId: n(request.student_id),
          offeringId: n(section[0].offering_id),
          sectionId: n(request.section_id),
          actorUserId: actorId,
          overrideApproved: true,
          overrideReason: note,
          transaction,
        });
      } catch (error) {
        throw new ConflictError(error instanceof Error ? error.message : 'Registration rules failed');
      }
    } else if (action === 'DROP' || action === 'WITHDRAW') {
      if (request.enrollment_id == null) throw new ConflictError('An enrollment is required');
      await dropStudentCourse(n(request.enrollment_id), actorId, note);
    } else {
      throw new ConflictError('SWAP approval is not available in this backend step');
    }
    await sequelize.query(
      `UPDATE academic_add_drop_requests
       SET status = 'APPROVED', admin_decided_by = :actorId, admin_decided_at = NOW(),
           decision_note = :note, updated_at = NOW()
       WHERE id = :id`,
      { replacements: { id, actorId, note }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADD_DROP_REQUEST_APPROVED', 'AcademicAddDropRequest', id, { note, adminOverride: true }, transaction);
    return detailForRequest(id, transaction);
  });
}
