import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId } from '../lib/apiHelpers.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import {
  addDropCreateSchema,
  advisorAssignmentCreateSchema,
  assignmentUpdateSchema,
  cancelAddDropV2,
  createAddDropRequestV2,
  decideAdminV2,
  decideAdvisorV2,
  detailForRequest,
  listAddDropV2,
} from '../services/addDropAdvisorServiceV2.js';
import { sequelize } from '../db/connection.js';
import { QueryTypes } from 'sequelize';

const idSchema = z.coerce.number().int().positive();
type Row = Record<string, unknown>;

function fail(response: Response, message: string, errors: unknown = [], status = 422): void {
  response.status(status).json({ success: false, message, errors });
}
function conflict(response: Response, message: string): void {
  response.status(409).json({ success: false, message, errors: [] });
}
function notFound(response: Response, message: string): void {
  response.status(404).json({ success: false, message, errors: [] });
}
function handleError(error: unknown, response: Response): boolean {
  if (error instanceof ConflictError) {
    conflict(response, error.message);
    return true;
  }
  if (error instanceof NotFoundError) {
    notFound(response, error.message);
    return true;
  }
  return false;
}

export async function createAddDropV2(request: Request, response: Response): Promise<void> {
  const parsed = addDropCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid add/drop request', parsed.error.issues);
  const actor = actorId(request) ?? 0;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(request.authenticatedRole?.name ?? '');
  try {
    response.status(201).json({ success: true, message: 'Add/drop request created', data: await createAddDropRequestV2(parsed.data, actor, isAdmin) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export const createAddDropV2Resource = createAddDropV2;

export async function listAddDropV2Resource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    termId: z.coerce.number().int().positive().optional(),
    status: z.enum(['pending_advisor', 'advisor_approved', 'approved', 'rejected', 'cancelled']).optional(),
    action: z.enum(['add', 'drop', 'withdraw', 'swap']).optional(),
    programId: z.coerce.number().int().positive().optional(),
    batchId: z.coerce.number().int().positive().optional(),
    advisorEmployeeId: z.coerce.number().int().positive().optional(),
    search: z.string().trim().max(200).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid add/drop filters', parsed.error.issues);
  const result = await listAddDropV2(parsed.data);
  response.json({ success: true, message: 'Add/drop requests retrieved', data: result.data, meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.total } });
}

export async function getAddDropV2Resource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Add/drop request not found');
  try {
    response.json({ success: true, message: 'Add/drop request retrieved', data: await detailForRequest(id.data) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function cancelAddDropV2Resource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Add/drop request not found');
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(request.authenticatedRole?.name ?? '');
  try {
    await cancelAddDropV2(id.data, actorId(request) ?? 0, isAdmin);
    response.json({ success: true, message: 'Add/drop request cancelled', data: null });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function decideAdminV2Resource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  const parsed = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body);
  if (!id.success) return notFound(response, 'Add/drop request not found');
  if (!parsed.success) return fail(response, 'Invalid admin decision', parsed.error.issues);
  try {
    response.json({ success: true, message: 'Admin decision recorded', data: await decideAdminV2(id.data, parsed.data.decision, parsed.data.note ?? '', actorId(request) ?? 0) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function decideAdvisorV2Resource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.requestId);
  const parsed = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(2000).nullable().optional() }).strict().safeParse(request.body);
  if (!id.success) return notFound(response, 'Add/drop request not found');
  if (!parsed.success) return fail(response, 'Invalid advisor decision', parsed.error.issues);
  const role = request.authenticatedRole?.name ?? '';
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(role);
  try {
    response.json({ success: true, message: 'Advisor decision recorded', data: await decideAdvisorV2(id.data, parsed.data.decision, parsed.data.note ?? null, actorId(request) ?? 0, isAdmin, isAdmin) });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function listAssignments(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    advisorEmployeeId: z.coerce.number().int().positive().optional(),
    studentId: z.coerce.number().int().positive().optional(),
    batchId: z.coerce.number().int().positive().optional(),
    active: z.enum(['true', 'false']).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid advisor assignment filters', parsed.error.issues);
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = {};
  if (parsed.data.advisorEmployeeId) { conditions.push('aaa.employee_id = :advisorEmployeeId'); replacements.advisorEmployeeId = parsed.data.advisorEmployeeId; }
  if (parsed.data.studentId) { conditions.push('aaa.student_id = :studentId'); replacements.studentId = parsed.data.studentId; }
  if (parsed.data.batchId) { conditions.push('aaa.batch_id = :batchId'); replacements.batchId = parsed.data.batchId; }
  if (parsed.data.active !== undefined) { conditions.push('aaa.active = :active'); replacements.active = parsed.data.active === 'true'; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(`SELECT aaa.*, he.full_name AS advisor_name FROM academic_advisor_assignments aaa JOIN hr_employees he ON he.id = aaa.employee_id ${where} ORDER BY aaa.id DESC`, { replacements, type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Advisor assignments retrieved', data: rows });
}

export async function createAssignment(request: Request, response: Response): Promise<void> {
  const parsed = advisorAssignmentCreateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid advisor assignment', parsed.error.issues);
  try {
    const employee = await sequelize.query<Row>("SELECT id FROM hr_employees WHERE id = :id AND status = 'ACTIVE'", { replacements: { id: parsed.data.advisorEmployeeId }, type: QueryTypes.SELECT });
    if (!employee.length) throw new ConflictError('Advisor must be an active HR employee');
    if (parsed.data.studentId) {
      const existing = await sequelize.query<Row>('SELECT id FROM academic_advisor_assignments WHERE student_id = :studentId AND active = 1 LIMIT 1', { replacements: { studentId: parsed.data.studentId }, type: QueryTypes.SELECT });
      if (existing.length) throw new ConflictError('Student already has an active advisor');
    }
    const [id] = await sequelize.query(
      'INSERT INTO academic_advisor_assignments (student_id, batch_id, employee_id, effective_from, effective_to, active, created_at, updated_at) VALUES (:studentId, :batchId, :advisorEmployeeId, :effectiveFrom, :effectiveTo, :active, NOW(), NOW())',
      { replacements: {
        studentId: parsed.data.studentId ?? null,
        batchId: parsed.data.batchId ?? null,
        advisorEmployeeId: parsed.data.advisorEmployeeId,
        effectiveFrom: parsed.data.effectiveFrom ?? null,
        effectiveTo: parsed.data.effectiveTo ?? null,
        active: parsed.data.isActive ?? true,
      }, type: QueryTypes.INSERT },
    );
    response.status(201).json({ success: true, message: 'Advisor assignment created', data: { id } });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function updateAssignment(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Advisor assignment not found');
  const parsed = assignmentUpdateSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid advisor assignment', parsed.error.issues);
  try {
    await sequelize.query(
      'UPDATE academic_advisor_assignments SET employee_id = COALESCE(:advisorEmployeeId, employee_id), effective_from = CASE WHEN :effectiveFromProvided = 1 THEN :effectiveFrom ELSE effective_from END, effective_to = CASE WHEN :effectiveToProvided = 1 THEN :effectiveTo ELSE effective_to END, active = COALESCE(:active, active), updated_at = NOW() WHERE id = :id',
      { replacements: { id: id.data, advisorEmployeeId: parsed.data.advisorEmployeeId ?? null, effectiveFrom: parsed.data.effectiveFrom ?? null, effectiveFromProvided: parsed.data.effectiveFrom !== undefined ? 1 : 0, effectiveTo: parsed.data.effectiveTo ?? null, effectiveToProvided: parsed.data.effectiveTo !== undefined ? 1 : 0, active: parsed.data.isActive ?? null }, type: QueryTypes.UPDATE },
    );
    response.json({ success: true, message: 'Advisor assignment updated', data: { id: id.data, ...parsed.data } });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function deactivateAssignment(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Advisor assignment not found');
  await sequelize.query('UPDATE academic_advisor_assignments SET active = 0, updated_at = NOW() WHERE id = :id', { replacements: { id: id.data }, type: QueryTypes.UPDATE });
  response.json({ success: true, message: 'Advisor assignment deactivated', data: { id: id.data } });
}

export async function deleteAssignment(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Advisor assignment not found');
  await sequelize.query('DELETE FROM academic_advisor_assignments WHERE id = :id', { replacements: { id: id.data }, type: QueryTypes.DELETE });
  response.json({ success: true, message: 'Advisor assignment deleted', data: null });
}

export async function bulkAssignBatch(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ batchId: idSchema, advisorEmployeeId: idSchema, effectiveFrom: z.string().date().nullable().optional(), effectiveTo: z.string().date().nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid bulk advisor assignment', parsed.error.issues);
  await sequelize.query('UPDATE academic_advisor_assignments SET active = 0, updated_at = NOW() WHERE batch_id = :batchId AND active = 1', { replacements: { batchId: parsed.data.batchId }, type: QueryTypes.UPDATE });
  await sequelize.query('INSERT INTO academic_advisor_assignments (student_id, batch_id, employee_id, effective_from, effective_to, active, created_at, updated_at) VALUES (NULL, :batchId, :advisorEmployeeId, :effectiveFrom, :effectiveTo, 1, NOW(), NOW())', { replacements: { ...parsed.data, effectiveFrom: parsed.data.effectiveFrom ?? null, effectiveTo: parsed.data.effectiveTo ?? null }, type: QueryTypes.INSERT });
  response.json({ success: true, message: 'Batch advisor assignment created', data: parsed.data });
}

export async function lookupAdvisorEmployee(_request: Request, response: Response): Promise<void> {
  const rows = await sequelize.query<Row>("SELECT id, employee_number, full_name AS name FROM hr_employees WHERE status = 'ACTIVE' ORDER BY full_name", { type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Advisors retrieved', data: rows.map((row) => ({ id: Number(row.id), name: row.name, employeeNumber: row.employee_number })) });
}

export async function advisorAdvisees(request: Request, response: Response): Promise<void> {
  const employeeId = idSchema.safeParse(request.params.employeeId);
  if (!employeeId.success) return notFound(response, 'Advisor not found');
  const rows = await sequelize.query<Row>('SELECT sar.student_user_id, u.name FROM student_admission_records sar JOIN users u ON u.id = sar.student_user_id JOIN academic_advisor_assignments aaa ON (aaa.student_id = sar.student_user_id OR aaa.batch_id = sar.cohort_id) AND aaa.employee_id = :employeeId AND aaa.active = 1', { replacements: { employeeId: employeeId.data }, type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Advisor advisees retrieved', data: rows.map((row) => ({ studentId: Number(row.student_user_id), name: row.name })) });
}

export async function addDropSummary(request: Request, response: Response): Promise<void> {
  const termId = z.coerce.number().int().positive().safeParse(request.query.termId);
  const where = termId.success ? 'WHERE term_id = :termId' : '';
  const replacements = termId.success ? { termId: termId.data } : {};
  const rows = await sequelize.query<Row>(`SELECT status, COUNT(*) AS count FROM academic_add_drop_requests ${where} GROUP BY status`, { replacements, type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Add/drop summary retrieved', data: rows.map((row) => ({ status: String(row.status).toLowerCase(), count: Number(row.count) })) });
}

export async function checkAddDropRequest(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Add/drop request not found');
  try {
    const detail = await detailForRequest(id.data);
    response.json({ success: true, message: 'Add/drop request checked', data: detail });
  } catch (error) {
    if (!handleError(error, response)) throw error;
  }
}

export async function bulkDecideAddDrop(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ ids: z.array(idSchema).min(1).max(100), decision: z.enum(['approve', 'reject']), note: z.string().trim().max(2000).optional() }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid bulk decision', parsed.error.issues);
  const results: Row[] = [];
  for (const id of parsed.data.ids) {
    try {
      const data = await decideAdminV2(id, parsed.data.decision, parsed.data.note ?? '', actorId(request) ?? 0);
      results.push({ id, success: true, data });
    } catch (error) {
      results.push({ id, success: false, message: error instanceof Error ? error.message : 'Decision failed' });
    }
  }
  response.json({ success: true, message: 'Bulk decisions processed', data: results });
}

export async function listAdvisorApprovals(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) }).strict().safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid advisor approval list query', parsed.error.issues);
  const actor = actorId(request) ?? 0;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(request.authenticatedRole?.name ?? '');
  const viewAll = isAdmin;
  let where = "WHERE r.status IN ('PENDING_ADVISOR','PENDING')";
  const replacements: Record<string, unknown> = { offset: (parsed.data.page - 1) * parsed.data.pageSize, pageSize: parsed.data.pageSize };
  if (!viewAll) { where += ' AND r.advisor_employee_id IN (SELECT id FROM hr_employees WHERE user_id = :actorId)'; replacements.actorId = actor; }
  const rows = await sequelize.query<Row>(`SELECT r.* FROM academic_add_drop_requests r ${where} ORDER BY r.created_at DESC LIMIT :pageSize OFFSET :offset`, { replacements, type: QueryTypes.SELECT });
  const counts = await sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM academic_add_drop_requests r ${where}`, { replacements, type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Advisor approvals retrieved', data: rows, meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: Number(counts[0]?.total ?? 0) } });
}
