import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import {
  HrRequisition,
  HrCandidate,
  HrCandidateStageHistory,
  HrCandidateNotification,
  HrOffer,
  HrOnboardingTask,
  HrStaffingNorm,
  HrRequisitionApprovalChain,
  HrRequisitionApprovalDecision,
} from '../models/recruitment.js';
import { HrPosition, HrDesignation, HrGrade } from '../../people/models/foundation.js';
import { HrAppointment } from '../../appointments/models/appointments.js';
import { HrEmployee, HrEmployeeStatusHistory } from '../../people/models/employee.js';
import { HrNotification } from '../../reports/models/reports.js';
import { getPositionHeadcountSnapshot } from '../../people/services/orgService.js';
import { createEmployee } from '../../people/services/employeeService.js';
import { provisionAccount } from '../../access/services/accountService.js';
import { HrQualification, HrExperience, HrPublication } from '../../people/models/qualifications.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { canonicalHrRoleName } from '../../../../constants/hrPermissions.js';
import { Op } from 'sequelize';
import { scopeAllows } from '../../../../services/hr/scope.js';
import { todayIso } from '../../people/services/dates.js';

export async function checkStaffingNorm(
  departmentId: number | null | undefined
): Promise<{ ratio: number | null; norm: number | null; snapshot: Record<string, any> }> {
  let activeStudents = 0;
  const hasStudents = await sequelize.getQueryInterface().tableExists('student_admission_records');
  if (hasStudents && departmentId) {
    const [row] = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM student_admission_records sar
       JOIN programs p ON p.id = sar.program_id
       WHERE p.department_id = :deptId AND sar.status = 'ENROLLED'`,
      { replacements: { deptId: departmentId }, type: QueryTypes.SELECT }
    );
    activeStudents = Number(row?.count ?? 0);
  }

  // Count active faculty FTE in department
  const [facultyRow] = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM hr_employees
     WHERE primary_department_id = :deptId AND category = 'FACULTY' AND status IN ('ACTIVE','ONBOARDING')`,
    { replacements: { deptId: departmentId ?? 0 }, type: QueryTypes.SELECT }
  );
  const facultyCount = Number(facultyRow?.count ?? 0);

  // Look up norm
  const norm = await HrStaffingNorm.findOne({
    where: {
      normType: 'STUDENT_FACULTY_RATIO',
      status: 'PUBLISHED',
      [Op.or]: [{ scopeId: departmentId ?? 0 }, { scopeType: 'UNIVERSITY' }],
    },
    order: [['scopeType', 'DESC']],
  });

  const ratio = facultyCount > 0 ? Math.round((activeStudents / facultyCount) * 10) / 10 : null;
  const normValue = norm ? Number(norm.value) : null;

  return {
    ratio,
    norm: normValue,
    snapshot: {
      activeStudents,
      facultyCount,
      ratio,
      norm: normValue,
      checkedAt: new Date().toISOString(),
    },
  };
}

export async function validateRequisitionReferences(input: {
  designationId: number;
  positionId?: number | null;
  departmentId?: number | null;
  academicUnitId?: number | null;
  officeId?: number | null;
  gradeId?: number | null;
}, transaction?: Transaction): Promise<{ academicRank: string | null; staffingWarnings: Record<string, unknown>[] }> {
  const designation = await HrDesignation.findByPk(input.designationId, { transaction });
  if (!designation) throw new HrError('Designation not found', 404);
  if (input.gradeId) {
    const grade = await HrGrade.findByPk(input.gradeId, { transaction });
    if (!grade) throw new HrError('Grade not found', 404);
  }
  if (input.positionId) {
    const position = await HrPosition.findByPk(input.positionId, { transaction, lock: transaction?.LOCK?.UPDATE });
    if (!position) throw new HrError('Position not found', 404);
    if (Number(position.designationId) !== input.designationId) throw new HrError('Position does not belong to the selected designation', 409);
    if (input.departmentId != null && position.departmentId != null && Number(position.departmentId) !== input.departmentId) throw new HrError('Position does not belong to the selected department', 409);
  }
  if (input.departmentId) {
    const exists = await sequelize.query<{ id: number }>('SELECT id FROM departments WHERE id = :id LIMIT 1', { replacements: { id: input.departmentId }, type: QueryTypes.SELECT, transaction });
    if (!exists.length) throw new HrError('Department not found', 404);
  }
  if (input.academicUnitId) {
    const exists = await sequelize.query<{ id: number }>('SELECT id FROM academic_units WHERE id = :id LIMIT 1', { replacements: { id: input.academicUnitId }, type: QueryTypes.SELECT, transaction });
    if (!exists.length) throw new HrError('Academic unit not found', 404);
  }
  if (input.officeId) {
    const exists = await sequelize.query<{ id: number }>('SELECT id FROM org_offices WHERE id = :id LIMIT 1', { replacements: { id: input.officeId }, type: QueryTypes.SELECT, transaction });
    if (!exists.length) throw new HrError('Office not found', 404);
  }
  return { academicRank: (designation.academicRank as string | null) ?? null, staffingWarnings: [] };
}

export async function validateRequisitionHeadcount(
  positionId: number | null | undefined,
  departmentId: number | null | undefined,
  requestedPositions: number,
  transaction: Transaction,
  excludeRequisitionId?: number,
  enforceCapacity = true
): Promise<{ snapshot: Record<string, unknown>; warnings: Record<string, unknown>[] }> {
  let authorizedHeadcount = 0;
  let existingCount = 0;
  let pendingCount = 0;
  let headcountEnforcementMode = 'STRICT';

  if (positionId) {
    const position = await HrPosition.findByPk(positionId, { transaction, lock: transaction.LOCK.UPDATE });
    if (position) {
      headcountEnforcementMode = String(position.enforcementMode ?? 'STRICT');
      const positionHeadcount = await getPositionHeadcountSnapshot(
        positionId,
        Number(position.sanctionedHeadcount ?? 0),
        transaction,
        excludeRequisitionId,
      );
      authorizedHeadcount = positionHeadcount.authorizedHeadcount;
      existingCount = positionHeadcount.filledCount;
      pendingCount = positionHeadcount.reservedCount;
    }
  }

  const staffing = await checkStaffingNorm(departmentId);
  const warnings: Record<string, unknown>[] = [];
  let norm: { value: number; enforcementMode: string } | null = null;
  const normRow = await HrStaffingNorm.findOne({
    where: { normType: 'STUDENT_FACULTY_RATIO', status: 'PUBLISHED', [Op.or]: [{ scopeId: departmentId ?? 0 }, { scopeType: 'UNIVERSITY' }] },
    order: [['scopeType', 'DESC']],
    transaction,
  });
  if (normRow) norm = { value: Number(normRow.value), enforcementMode: String(normRow.enforcementMode) };

  if (positionId) {
    const available = authorizedHeadcount - existingCount - pendingCount;
    if (requestedPositions > available) {
      const message = `Requested positions (${requestedPositions}) exceed vacant authorized headcount (${Math.max(available, 0)}).`;
      warnings.push({ code: 'AUTHORIZED_HEADCOUNT', severity: headcountEnforcementMode === 'STRICT' ? 'CRITICAL' : 'WARNING', message });
      if (enforceCapacity && headcountEnforcementMode === 'STRICT') throw new HrError(message, 409);
    }
  }

  if (staffing.norm != null && staffing.ratio != null && staffing.ratio > staffing.norm) {
    const message = `Student-to-faculty ratio ${staffing.ratio} exceeds staffing norm ${staffing.norm}.`;
    warnings.push({ code: 'STAFFING_RATIO', severity: norm?.enforcementMode === 'STRICT' ? 'CRITICAL' : 'WARNING', message });
    if (norm?.enforcementMode === 'STRICT') throw new HrError(message, 409);
  }

  return {
    snapshot: {
      authorizedHeadcount,
      existingCount,
      vacantPositions: Math.max(authorizedHeadcount - existingCount - pendingCount, 0),
      filledPositions: existingCount,
      reservedPositions: pendingCount,
      availableVacancies: Math.max(authorizedHeadcount - existingCount - pendingCount, 0),
      requestedPositions,
      pendingRequisitions: pendingCount,
      ...staffing.snapshot,
    },
    warnings,
  };
}

async function createRequisitionNotification(
  requisition: any,
  title: string,
  message: string,
  transaction: Transaction,
  userId: number | null = requisition.requestedBy == null ? null : Number(requisition.requestedBy),
  stage?: any,
): Promise<void> {
  if (userId == null) return;
  await HrNotification.create({
    userId,
    employeeId: null,
    ruleId: null,
    title,
    message,
    severity: 'INFO',
    notificationType: 'RECRUITMENT_APPROVAL',
    entityType: 'HR_REQUISITION',
    entityId: Number(requisition.id),
    link: Number(requisition.requestedBy) === userId
      ? `/admin/hrms/recruitment/requisition-details/${Number(requisition.id)}`
      : `/admin/hrms/recruitment/approval-inbox?requisitionId=${Number(requisition.id)}`,
    metadata: {
      requisitionId: Number(requisition.id),
      requisitionNumber: requisition.requisitionNumber,
      departmentId: requisition.departmentId == null ? null : Number(requisition.departmentId),
      designationId: Number(requisition.designationId),
      approvalStage: stage?.roleName ?? null,
      status: requisition.status,
    },
    readAt: null,
    createdAt: new Date(),
  }, { transaction });
}

interface ApproverResolution { userId: number | null; error: string | null }

export type ApprovalInboxTab = 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'ALL' | 'BLOCKED';
export interface ApprovalInboxFilters {
  tab: ApprovalInboxTab;
  search?: string;
  fromDate?: string;
  toDate?: string;
  limit: number;
  offset: number;
}

async function enrichInboxRequisitions(rows: any[]): Promise<any[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => Number(row.id));
  const [labels, history] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `SELECT r.id, d.name AS departmentName, au.name AS academicUnitName, o.name AS officeName,
              dg.title AS designationName, p.code AS positionName, g.name AS gradeName,
              requester.name AS requestedByName, submitter.name AS submittedByName
       FROM hr_requisitions r
       LEFT JOIN departments d ON d.id = r.department_id
       LEFT JOIN academic_units au ON au.id = r.academic_unit_id
       LEFT JOIN org_offices o ON o.id = r.office_id
       LEFT JOIN hr_designations dg ON dg.id = r.designation_id
       LEFT JOIN hr_positions p ON p.id = r.position_id
       LEFT JOIN hr_grades g ON g.id = r.grade_id
       LEFT JOIN users requester ON requester.id = r.requested_by
       LEFT JOIN users submitter ON submitter.id = r.submitted_by
       WHERE r.id IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT d.*, u.name AS approverName
       FROM hr_requisition_approval_decisions d
       LEFT JOIN users u ON u.id = d.approver_id
       WHERE d.requisition_id IN (:ids)
       ORDER BY d.approval_cycle ASC, d.stage_no ASC, d.decided_at ASC`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    ),
  ]);
  const labelById = new Map(labels.map((label) => [Number(label.id), label]));
  const historyById = new Map<number, Record<string, unknown>[]>();
  for (const decision of history) {
    const requisitionId = Number(decision.requisition_id);
    historyById.set(requisitionId, [...(historyById.get(requisitionId) ?? []), {
      id: Number(decision.id),
      approvalCycle: Number(decision.approval_cycle),
      stageNo: Number(decision.stage_no),
      roleName: decision.role_name,
      approverId: decision.approver_id == null ? null : Number(decision.approver_id),
      approverName: decision.approverName,
      decision: decision.decision,
      remarks: decision.remarks,
      decidedAt: decision.decided_at,
    }]);
  }
  return rows.map((row) => {
    const requisition = row.toJSON() as Record<string, any>;
    const snapshot = (requisition.staffingSnapshot ?? {}) as Record<string, unknown>;
    const authorized = Number(snapshot.authorizedHeadcount ?? 0);
    const filled = Number(snapshot.filledPositions ?? snapshot.existingCount ?? 0);
    const reserved = Number(snapshot.reservedPositions ?? snapshot.pendingRequisitions ?? 0);
    const available = Number(snapshot.availableVacancies ?? snapshot.vacantPositions ?? Math.max(authorized - filled - reserved, 0));
    const stage = Array.isArray(requisition.approvalChainSnapshot)
      ? requisition.approvalChainSnapshot.find((item: any) => Number(item.stageNo) === Number(requisition.currentApprovalStage))
      : null;
    return {
      ...requisition,
      ...(labelById.get(Number(requisition.id)) ?? {}),
      approvalChain: Array.isArray(requisition.approvalChainSnapshot) ? requisition.approvalChainSnapshot : [],
      currentApprovalRole: stage?.roleName ?? null,
      approvalHistory: historyById.get(Number(requisition.id)) ?? [],
      headcountSummary: {
        authorizedPositions: authorized,
        filledPositions: filled,
        reservedPositions: reserved,
        availableVacancies: available,
        requestedPositions: Number(requisition.requestedPositions),
      },
    };
  });
}

export async function listRequisitionApprovalInbox(actor: RequisitionActor, filters: ApprovalInboxFilters) {
  const where: Record<string | symbol, unknown> = {};
  if (filters.tab === 'PENDING') {
    where.status = 'SUBMITTED';
    where.currentApproverUserId = actor.id;
  } else if (filters.tab === 'BLOCKED') {
    if (actor.scope.level !== 'ALL') throw new HrError('Only authorized HR administrators can view blocked approval routing.', 403);
    where.status = 'SUBMITTED';
    where.approvalBlockReason = { [Op.ne]: null };
  } else if (filters.tab === 'ALL') {
    if (actor.scope.level !== 'ALL') throw new HrError('All Requests is available only to authorized HR administrators.', 403);
  } else {
    const decision = filters.tab === 'APPROVED' ? 'APPROVED' : filters.tab === 'REJECTED' ? 'REJECTED' : 'RETURNED';
    const decisions = await HrRequisitionApprovalDecision.findAll({
      attributes: ['requisitionId'],
      where: { approverId: actor.id, decision },
      group: ['requisitionId'],
    });
    const ids = decisions.map((item) => Number(item.requisitionId));
    where.id = { [Op.in]: ids.length ? ids : [0] };
  }
  if (filters.search) where.requisitionNumber = { [Op.like]: `%${filters.search}%` };
  if (filters.fromDate || filters.toDate) {
    where.createdAt = {
      ...(filters.fromDate ? { [Op.gte]: new Date(`${filters.fromDate}T00:00:00.000Z`) } : {}),
      ...(filters.toDate ? { [Op.lte]: new Date(`${filters.toDate}T23:59:59.999Z`) } : {}),
    };
  }
  const { rows, count } = await HrRequisition.findAndCountAll({
    where,
    order: [['createdAt', 'DESC']],
    limit: filters.limit,
    offset: filters.offset,
  });
  const ownDecisions = await HrRequisitionApprovalDecision.findAll({ attributes: ['decision'], where: { approverId: actor.id } });
  const summary = {
    pending: await HrRequisition.count({ where: { status: 'SUBMITTED', currentApproverUserId: actor.id } }),
    approved: ownDecisions.filter((row) => row.decision === 'APPROVED').length,
    rejected: ownDecisions.filter((row) => row.decision === 'REJECTED').length,
    returned: ownDecisions.filter((row) => row.decision === 'RETURNED').length,
    blocked: actor.scope.level === 'ALL'
      ? await HrRequisition.count({ where: { status: 'SUBMITTED', approvalBlockReason: { [Op.ne]: null } } })
      : 0,
  };
  return { items: await enrichInboxRequisitions(rows), total: count, summary, limit: filters.limit, offset: filters.offset };
}

export async function getRequisitionApprovalInboxItem(id: number, actor: RequisitionActor) {
  const req = await HrRequisition.findByPk(id);
  if (!req) throw new HrError('Requisition not found', 404);
  const assignedToActor = req.status === 'SUBMITTED' && Number(req.currentApproverUserId) === actor.id;
  const hasPriorDecision = Boolean(await HrRequisitionApprovalDecision.findOne({ where: { requisitionId: id, approverId: actor.id } }));
  if (!assignedToActor && !hasPriorDecision && actor.scope.level !== 'ALL') {
    throw new HrError('This requisition is not assigned to your approval inbox.', 403);
  }
  return (await enrichInboxRequisitions([req]))[0];
}

export async function retryRequisitionApprovalRouting(id: number, actor: RequisitionActor) {
  if (actor.scope.level !== 'ALL') throw new HrError('Only authorized HR administrators can retry blocked approval routing.', 403);
  return sequelize.transaction(async (transaction) => {
    const req = await HrRequisition.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['SUBMITTED'], 'retry approval routing for');
    if (!req.approvalBlockReason) throw new HrError('This requisition is not blocked by approver configuration.', 409);
    const chain = await getRequisitionApprovalChain(req, transaction);
    const stage = chain.find((item) => Number(item.stageNo) === Number(req.currentApprovalStage));
    if (!stage) throw new HrError('The current approval stage is missing from the configured chain.', 409);
    const assignment = await resolveRequisitionApprover(req, stage, transaction);
    const selfApproval = assignment.userId != null && assignment.userId === Number(req.requestedBy);
    const error = selfApproval
      ? 'The configured approver is also the requisition requester. Assign a different approver to preserve separation of duties.'
      : assignment.error;
    const assignedUserId = error ? null : assignment.userId;
    const assignedChain = withStageAssignee(chain, Number(stage.stageNo), assignedUserId);
    await req.update({ currentApproverUserId: assignedUserId, approvalBlockReason: error, approvalChainSnapshot: assignedChain }, { transaction });
    await audit(actor.id, 'HR_REQUISITION_APPROVAL_ROUTING_RETRIED', 'HrRequisition', id, { assignedUserId, error }, transaction);
    if (assignedUserId) await notifyPendingApprover(req, stage, assignedUserId, transaction);
    return req.toJSON();
  });
}

async function uniqueApprover(candidates: number[], roleName: string, scopeLabel: string): Promise<ApproverResolution> {
  const distinct = [...new Set(candidates.filter((id) => Number.isInteger(id) && id > 0))];
  if (distinct.length === 1) return { userId: distinct[0], error: null };
  if (!distinct.length) return { userId: null, error: `No active ${roleName.replaceAll('_', ' ')} is configured for ${scopeLabel}. Configure the organization head or an active HR role assignment, then retry routing.` };
  return { userId: null, error: `Multiple active ${roleName.replaceAll('_', ' ')} users are configured for ${scopeLabel}. Leave exactly one authorized assignment, then retry routing.` };
}

async function resolveRequisitionApprover(requisition: any, stage: any, transaction: Transaction): Promise<ApproverResolution> {
  const roleName = String(stage.roleName).toUpperCase();
  const today = todayIso();
  if (roleName === 'DEPARTMENT_HEAD') {
    if (requisition.departmentId == null) return { userId: null, error: 'The requisition has no department, so its HOD cannot be resolved.' };
    const [department] = await sequelize.query<{ headEmployeeId: number | null; academicUnitId: number | null }>(
      'SELECT head_employee_id AS headEmployeeId, academic_unit_id AS academicUnitId FROM departments WHERE id = :departmentId',
      { replacements: { departmentId: Number(requisition.departmentId) }, type: QueryTypes.SELECT, transaction },
    );
    if (!department) return { userId: null, error: 'The requisition department no longer exists.' };
    const candidates = await sequelize.query<{ userId: number }>(
      `SELECT e.user_id AS userId
       FROM hr_role_assignments a
       JOIN hr_employees e ON e.id = a.employee_id AND e.status = 'ACTIVE'
       JOIN users u ON u.id = e.user_id AND u.is_active = 1
       WHERE a.role_type = 'HEAD_OF_DEPARTMENT' AND a.scope_type = 'DEPARTMENT'
         AND a.scope_id = :departmentId AND a.status = 'ACTIVE'
         AND a.start_date <= :today AND (a.end_date IS NULL OR a.end_date >= :today)
       UNION
       SELECT e.user_id AS userId
       FROM hr_employees e JOIN users u ON u.id = e.user_id AND u.is_active = 1
       WHERE e.id = :headEmployeeId AND e.status = 'ACTIVE' AND e.user_id IS NOT NULL`,
      { replacements: { departmentId: Number(requisition.departmentId), headEmployeeId: department.headEmployeeId ?? 0, today }, type: QueryTypes.SELECT, transaction },
    );
    return uniqueApprover(candidates.map((row) => Number(row.userId)), roleName, `department ${Number(requisition.departmentId)}`);
  }
  if (roleName === 'DEAN') {
    const [department] = requisition.academicUnitId == null
      ? await sequelize.query<{ academicUnitId: number | null }>(
        'SELECT academic_unit_id AS academicUnitId FROM departments WHERE id = :departmentId',
        { replacements: { departmentId: Number(requisition.departmentId ?? 0) }, type: QueryTypes.SELECT, transaction },
      )
      : [];
    const academicUnitId = requisition.academicUnitId == null
      ? Number(department?.academicUnitId ?? 0)
      : Number(requisition.academicUnitId);
    if (!academicUnitId) return { userId: null, error: 'The requisition has no academic unit, so its Dean cannot be resolved.' };
    const candidates = await sequelize.query<{ userId: number }>(
      `SELECT u.id AS userId FROM academic_units au
       JOIN users u ON u.id = au.head_user_id AND u.is_active = 1
       WHERE au.id = :academicUnitId AND au.head_user_id IS NOT NULL
       UNION
       SELECT e.user_id AS userId
       FROM hr_role_assignments a
       JOIN hr_employees e ON e.id = a.employee_id AND e.status = 'ACTIVE'
       JOIN users u ON u.id = e.user_id AND u.is_active = 1
       WHERE a.role_type = 'DEAN' AND a.scope_type = 'ACADEMIC_UNIT'
         AND a.scope_id = :academicUnitId AND a.status = 'ACTIVE'
         AND a.start_date <= :today AND (a.end_date IS NULL OR a.end_date >= :today)`,
      { replacements: { academicUnitId, today }, type: QueryTypes.SELECT, transaction },
    );
    return uniqueApprover(candidates.map((row) => Number(row.userId)), roleName, `academic unit ${academicUnitId}`);
  }
  const candidates = await sequelize.query<{ userId: number }>(
    `SELECT u.id AS userId FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE r.name = :roleName AND u.is_active = 1`,
    { replacements: { roleName, }, type: QueryTypes.SELECT, transaction },
  );
  return uniqueApprover(candidates.map((row) => Number(row.userId)), roleName, 'the configured approval scope');
}

export async function getRequisitionApprovalChain(requisition: any, transaction?: Transaction, useSnapshot = true): Promise<any[]> {
  if (useSnapshot && Array.isArray(requisition.approvalChainSnapshot) && requisition.approvalChainSnapshot.length) {
    return requisition.approvalChainSnapshot;
  }
  const scopeCandidates: Array<{ scopeType: string; scopeId: number | null }> = [
    { scopeType: 'DESIGNATION', scopeId: Number(requisition.designationId) },
    { scopeType: 'ACADEMIC_UNIT', scopeId: requisition.academicUnitId ? Number(requisition.academicUnitId) : null },
    { scopeType: 'DEPARTMENT', scopeId: requisition.departmentId ? Number(requisition.departmentId) : null },
  ];
  for (const candidate of scopeCandidates) {
    if (candidate.scopeId == null) continue;
    const rows = await HrRequisitionApprovalChain.findAll({
      where: { scopeType: candidate.scopeType, scopeId: candidate.scopeId, isActive: true },
      order: [['stageNo', 'ASC']],
      transaction,
    });
    if (rows.length) return rows.map((row) => row.toJSON());
  }
  const globalRows = await HrRequisitionApprovalChain.findAll({
    where: { scopeType: 'UNIVERSITY', scopeId: null, isActive: true },
    order: [['stageNo', 'ASC']],
    transaction,
  });
  if (globalRows.length) return globalRows.map((row) => row.toJSON());
  return [
    { stageNo: 1, roleName: 'DEPARTMENT_HEAD' },
    { stageNo: 2, roleName: 'DEAN' },
    { stageNo: 3, roleName: 'HR_MANAGER' },
  ];
}

export function assertApprovalChainStages(stages: Array<{ stageNo: number; roleName: string }>): void {
  const ordered = [...stages].sort((a, b) => Number(a.stageNo) - Number(b.stageNo));
  if (!ordered.length || ordered.some((stage, index) => Number(stage.stageNo) !== index + 1)) {
    throw new HrError('Approval stages must be numbered consecutively starting at 1', 400);
  }
  if (ordered.some((stage) => !String(stage.roleName).trim())) {
    throw new HrError('Every approval stage must have an approver role', 400);
  }
}

export interface RequisitionActor {
  id: number;
  roleName: string;
  scope: { level: 'ALL' | 'UNIT' | 'DEPARTMENT' | 'SELF'; academicUnitIds: number[]; departmentIds: number[]; officeIds: number[]; employeeId: number | null };
}

export function assertRequisitionStatus(req: any, allowed: string[], action: string): void {
  if (!allowed.includes(String(req.status))) throw new HrError(`Cannot ${action} requisition in ${req.status} status`, 409);
}

function assertRequisitionScope(req: any, actor: RequisitionActor): void {
  if (actor.scope.level === 'ALL') return;
  const targetDepartment = req.departmentId == null ? null : Number(req.departmentId);
  if (targetDepartment != null && actor.scope.departmentIds.includes(targetDepartment)) return;
  if (req.requestedBy != null && Number(req.requestedBy) === actor.id) return;
  throw new HrError('Requisition is outside your department scope', 403);
}

function currentApprovalStage(req: any, chain: any[], decisions: any[]): any {
  const stageNo = Number(req.currentApprovalStage);
  const stage = chain.find((item) => Number(item.stageNo) === stageNo)
    ?? chain.find((item) => !decisions.some((decision) => Number(decision.stageNo) === Number(item.stageNo)));
  if (!stage) throw new HrError('Requisition approval chain is already complete or misconfigured', 409);
  if (decisions.some((decision) => Number(decision.stageNo) === Number(stage.stageNo))) {
    throw new HrError('This approval stage has already been decided', 409);
  }
  return stage;
}

function assertApprovalAuthority(req: any, actor: RequisitionActor, stage: any): void {
  if (req.requestedBy && Number(req.requestedBy) === actor.id) {
    throw new HrError('Separation of duties: requester cannot decide their own requisition', 403);
  }
  if (canonicalHrRoleName(actor.roleName) !== canonicalHrRoleName(String(stage.roleName))) {
    throw new HrError(`Approval stage ${stage.stageNo} requires ${stage.roleName}`, 403);
  }
  if (!req.currentApproverUserId || Number(req.currentApproverUserId) !== actor.id
    || (stage.assignedUserId != null && Number(stage.assignedUserId) !== actor.id)) {
    throw new HrError('This approval stage is not assigned to your account', 403);
  }
  const target = {
    departmentId: req.departmentId == null ? null : Number(req.departmentId),
    academicUnitId: req.academicUnitId == null ? null : Number(req.academicUnitId),
    officeId: req.officeId == null ? null : Number(req.officeId),
  };
  if (!scopeAllows(actor.scope, target)) {
    throw new HrError('Approver is outside the requisition department scope', 403);
  }
}

function withStageAssignee(chain: any[], stageNo: number, userId: number | null): any[] {
  return chain.map((stage) => Number(stage.stageNo) === stageNo
    ? { ...stage, assignedUserId: userId }
    : stage);
}

async function notifyPendingApprover(req: any, stage: any, userId: number, transaction: Transaction): Promise<void> {
  const [context] = await sequelize.query<{ departmentName: string | null; designationName: string | null }>(
    `SELECT d.name AS departmentName, dg.title AS designationName
     FROM hr_requisitions r
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN hr_designations dg ON dg.id = r.designation_id
     WHERE r.id = :id`,
    { replacements: { id: Number(req.id) }, type: QueryTypes.SELECT, transaction },
  );
  const designation = context?.designationName ?? 'the requested position';
  const department = context?.departmentName ?? 'the requesting department';
  await createRequisitionNotification(
    req,
    'Staffing Requisition Pending Approval',
    `A new staffing requisition for ${designation} has been submitted by ${department} and requires your ${String(stage.roleName).replaceAll('_', ' ')} approval.`,
    transaction,
    userId,
    stage,
  );
}

export async function submitRequisition(id: number, actor: RequisitionActor): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['DRAFT'], 'submit');
    assertRequisitionScope(req, actor);
    if (req.requestedBy && actor.id !== Number(req.requestedBy) && actor.roleName !== 'HR_MANAGER' && actor.roleName !== 'SUPER_ADMIN') {
      throw new HrError('Only the requester or authorized HR staff can submit this requisition', 403);
    }
    if (!req.designationId || !req.positionId || !req.departmentId || !req.employmentType || !req.justification || Number(req.requestedPositions) < 1) {
      throw new HrError('Requisition is incomplete and cannot be submitted', 409);
    }
    const headcount = await validateRequisitionHeadcount(req.positionId as number, req.departmentId as number, Number(req.requestedPositions), t, Number(req.id));
    const chain = await getRequisitionApprovalChain(req, t, false);
    assertApprovalChainStages(chain);
    await validateRequisitionReferences(req.toJSON(), t);
    const currentStage = chain[0];
    const assignment = await resolveRequisitionApprover(req, currentStage, t);
    const selfApproval = assignment.userId != null && assignment.userId === Number(req.requestedBy);
    const assignmentError = selfApproval
      ? 'The configured approver is also the requisition requester. Assign a different approver to preserve separation of duties.'
      : assignment.error;
    const assignedUserId = assignmentError ? null : assignment.userId;
    const assignedChain = withStageAssignee(chain, Number(currentStage.stageNo), assignedUserId);
    await req.update({
      status: 'SUBMITTED',
      submittedBy: actor.id,
      submittedAt: new Date(),
      returnReason: null,
      staffingSnapshot: headcount.snapshot,
      staffingWarnings: headcount.warnings,
      currentApprovalStage: Number(chain[0].stageNo),
      currentApproverUserId: assignedUserId,
      approvalBlockReason: assignmentError,
      approvalCycle: Number(req.approvalCycle ?? 1),
      approvalChainSnapshot: assignedChain,
    }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_SUBMITTED', 'HrRequisition', Number(req.id), { status: 'SUBMITTED' }, t);
    if (assignedUserId) {
      await notifyPendingApprover(req, currentStage, assignedUserId, t);
    } else {
      await createRequisitionNotification(req, 'Staffing Requisition Approval Blocked', assignmentError ?? 'Approver configuration is incomplete.', t);
    }
    return req.toJSON();
  });
}

export async function approveRequisitionStage(id: number, actor: RequisitionActor, remarks?: string): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['SUBMITTED'], 'approve');
    const chain = await getRequisitionApprovalChain(req, t);
    assertApprovalChainStages(chain);
    const cycle = Number(req.approvalCycle ?? 1);
    const decisions = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: id, approvalCycle: cycle }, order: [['stageNo', 'ASC']], transaction: t, lock: t.LOCK.UPDATE });
    const currentStage = currentApprovalStage(req, chain, decisions);
    assertApprovalAuthority(req, actor, currentStage);
    const headcount = await validateRequisitionHeadcount(
      req.positionId == null ? null : Number(req.positionId),
      req.departmentId == null ? null : Number(req.departmentId),
      Number(req.requestedPositions),
      t,
      Number(req.id),
    );

    await HrRequisitionApprovalDecision.create({
      requisitionId: id,
      approvalCycle: cycle,
      stageNo: currentStage.stageNo,
      roleName: currentStage.roleName,
      approverId: actor.id,
      decision: 'APPROVED',
      remarks: remarks ?? null,
      decidedAt: new Date(),
    }, { transaction: t });

    const finalStage = Number(currentStage.stageNo) === Number(chain[chain.length - 1].stageNo);
    const currentIndex = chain.findIndex((stage) => Number(stage.stageNo) === Number(currentStage.stageNo));
    const nextStage = finalStage ? null : chain[currentIndex + 1];
    let updatedChain = chain;
    let nextApproverId: number | null = null;
    let assignmentError: string | null = null;
    if (nextStage) {
      const assignment = await resolveRequisitionApprover(req, nextStage, t);
      assignmentError = assignment.userId === Number(req.requestedBy)
        ? 'The configured next approver is also the requisition requester. Assign a different approver to preserve separation of duties.'
        : assignment.error;
      nextApproverId = assignmentError ? null : assignment.userId;
      updatedChain = withStageAssignee(chain, Number(nextStage.stageNo), nextApproverId);
    }
    await req.update({
      status: finalStage ? 'APPROVED' : 'SUBMITTED',
      currentApprovalStage: finalStage ? null : Number(chain[currentIndex + 1].stageNo),
      currentApproverUserId: nextApproverId,
      approvalBlockReason: assignmentError,
      approvalChainSnapshot: updatedChain,
      staffingSnapshot: headcount.snapshot,
      staffingWarnings: headcount.warnings,
      ...(finalStage ? { approvedBy: actor.id, approvedAt: new Date() } : {}),
    }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_APPROVED', 'HrRequisition', id, { stage: currentStage.stageNo, role: currentStage.roleName, final: finalStage, remarks: remarks ?? null }, t);
    if (finalStage) {
      await createRequisitionNotification(req, 'Staffing Requisition Approved', 'Your staffing requisition has completed all configured approval stages.', t);
    } else if (nextApproverId && nextStage) {
      await notifyPendingApprover(req, nextStage, nextApproverId, t);
    } else {
      await createRequisitionNotification(req, 'Staffing Requisition Approval Blocked', assignmentError ?? 'The next approver could not be resolved.', t);
    }
    return req.toJSON();
  });
}

export async function rejectRequisition(id: number, actor: RequisitionActor, reason: string): Promise<any> {
  if (!reason.trim()) throw new HrError('Rejection reason is required', 400);
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['SUBMITTED'], 'reject');
    const chain = await getRequisitionApprovalChain(req, t);
    assertApprovalChainStages(chain);
    const cycle = Number(req.approvalCycle ?? 1);
    const decisions = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: id, approvalCycle: cycle }, order: [['stageNo', 'ASC']], transaction: t, lock: t.LOCK.UPDATE });
    const stage = currentApprovalStage(req, chain, decisions);
    assertApprovalAuthority(req, actor, stage);
    await HrRequisitionApprovalDecision.create({ requisitionId: id, approvalCycle: cycle, stageNo: stage.stageNo, roleName: stage.roleName, approverId: actor.id, decision: 'REJECTED', remarks: reason, decidedAt: new Date() }, { transaction: t });
    await req.update({ status: 'REJECTED', rejectionReason: reason, currentApproverUserId: null, approvalBlockReason: null }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_REJECTED', 'HrRequisition', id, { stage: stage.stageNo, reason }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Rejected', `Your staffing requisition was rejected: ${reason}`, t);
    return req.toJSON();
  });
}

export async function returnRequisition(id: number, actor: RequisitionActor, remarks: string): Promise<any> {
  if (!remarks.trim()) throw new HrError('Correction remarks are required', 400);
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['SUBMITTED'], 'return');
    const chain = await getRequisitionApprovalChain(req, t);
    assertApprovalChainStages(chain);
    const cycle = Number(req.approvalCycle ?? 1);
    const decisions = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: id, approvalCycle: cycle }, order: [['stageNo', 'ASC']], transaction: t, lock: t.LOCK.UPDATE });
    const stage = currentApprovalStage(req, chain, decisions);
    assertApprovalAuthority(req, actor, stage);
    await HrRequisitionApprovalDecision.create({ requisitionId: id, approvalCycle: cycle, stageNo: stage.stageNo, roleName: stage.roleName, approverId: actor.id, decision: 'RETURNED', remarks, decidedAt: new Date() }, { transaction: t });
    await req.update({ status: 'NEEDS_CORRECTION', returnReason: remarks, currentApproverUserId: null, approvalBlockReason: null }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_RETURNED', 'HrRequisition', id, { stage: stage.stageNo, remarks }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Returned', `Your staffing requisition was returned for correction: ${remarks}`, t);
    return req.toJSON();
  });
}

export async function resubmitRequisition(id: number, actor: RequisitionActor): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['NEEDS_CORRECTION'], 'resubmit');
    assertRequisitionScope(req, actor);
    if (req.requestedBy && actor.id !== Number(req.requestedBy) && actor.roleName !== 'HR_MANAGER' && actor.roleName !== 'SUPER_ADMIN') throw new HrError('Only the requester or authorized HR staff can resubmit this requisition', 403);
    if (!req.designationId || !req.positionId || !req.departmentId || !req.employmentType || !req.justification || Number(req.requestedPositions) < 1) {
      throw new HrError('Requisition is incomplete and cannot be resubmitted', 409);
    }
    const headcount = await validateRequisitionHeadcount(req.positionId as number, req.departmentId as number, Number(req.requestedPositions), t, Number(req.id));
    await validateRequisitionReferences(req.toJSON(), t);
    const chain = await getRequisitionApprovalChain(req, t, false);
    assertApprovalChainStages(chain);
    const cycle = Number(req.approvalCycle ?? 1) + 1;
    const firstStage = chain[0];
    const assignment = await resolveRequisitionApprover(req, firstStage, t);
    const selfApproval = assignment.userId != null && assignment.userId === Number(req.requestedBy);
    const assignmentError = selfApproval
      ? 'The configured approver is also the requisition requester. Assign a different approver to preserve separation of duties.'
      : assignment.error;
    const assignedUserId = assignmentError ? null : assignment.userId;
    const assignedChain = withStageAssignee(chain, Number(firstStage.stageNo), assignedUserId);
    await req.update({
      status: 'SUBMITTED',
      submittedBy: actor.id,
      submittedAt: new Date(),
      returnReason: null,
      currentApprovalStage: Number(chain[0].stageNo),
      currentApproverUserId: assignedUserId,
      approvalBlockReason: assignmentError,
      approvalCycle: cycle,
      approvalChainSnapshot: assignedChain,
      staffingSnapshot: headcount.snapshot,
      staffingWarnings: headcount.warnings,
    }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_RESUBMITTED', 'HrRequisition', id, { status: 'SUBMITTED' }, t);
    if (assignedUserId) {
      await notifyPendingApprover(req, firstStage, assignedUserId, t);
    } else {
      await createRequisitionNotification(req, 'Staffing Requisition Approval Blocked', assignmentError ?? 'Approver configuration is incomplete.', t);
    }
    return req.toJSON();
  });
}

export async function cancelRequisition(id: number, actor: RequisitionActor, reason: string): Promise<any> {
  if (!reason.trim()) throw new HrError('Cancellation reason is required', 400);
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'OPEN'], 'cancel');
    assertRequisitionScope(req, actor);
    if (req.requestedBy && actor.id !== Number(req.requestedBy) && actor.roleName !== 'HR_MANAGER' && actor.roleName !== 'SUPER_ADMIN') throw new HrError('Only the requester or authorized HR staff can cancel this requisition', 403);
    await req.update({ status: 'CANCELLED', cancellationReason: reason, currentApproverUserId: null, approvalBlockReason: null }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_CANCELLED', 'HrRequisition', id, { reason }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Cancelled', `The staffing requisition was cancelled: ${reason}`, t);
    return req.toJSON();
  });
}

export async function openRequisition(id: number, actor: RequisitionActor): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['APPROVED'], 'open');
    assertRequisitionScope(req, actor);
    if (actor.roleName !== 'HR_MANAGER' && actor.roleName !== 'SUPER_ADMIN' && actor.roleName !== 'HR_OFFICER') throw new HrError('Only authorized HR staff can open an approved requisition', 403);
    const closingDate = String(req.applicationClosingDate ?? req.closesOn ?? '');
    if (!closingDate || closingDate < todayIso()) {
      throw new HrError('Set a future application closing date before opening a requisition', 409);
    }
    await req.update({ status: 'OPEN' }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_OPENED', 'HrRequisition', id, { status: 'OPEN' }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Opened', 'Your staffing requisition is now open for applications.', t);
    return req.toJSON();
  });
}

export async function closeRequisition(id: number, actor: RequisitionActor, reason?: string): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['OPEN'], 'close');
    assertRequisitionScope(req, actor);
    await req.update({ status: 'CLOSED', cancellationReason: reason ?? req.cancellationReason ?? null }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_CLOSED', 'HrRequisition', id, { reason: reason ?? null }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Closed', 'The staffing requisition has been closed.', t);
    return req.toJSON();
  });
}

export async function fillRequisition(id: number, actor: RequisitionActor): Promise<any> {
  return sequelize.transaction(async (t) => {
    const req = await HrRequisition.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Requisition not found', 404);
    assertRequisitionStatus(req, ['OPEN'], 'fill');
    assertRequisitionScope(req, actor);
    if (!req.positionId) throw new HrError('Cannot calculate fill status without an authorized position', 409);
    const hiredCount = await HrCandidate.count({
      where: { requisitionId: id, status: 'HIRED' },
      transaction: t,
    });
    if (hiredCount < Number(req.requestedPositions)) {
      throw new HrError(`Requisition is only ${hiredCount}/${req.requestedPositions} filled`, 409);
    }
    await req.update({ status: 'FILLED' }, { transaction: t });
    await audit(actor.id, 'HR_REQUISITION_FILLED', 'HrRequisition', id, { hiredCount, requestedPositions: req.requestedPositions }, t);
    await createRequisitionNotification(req, 'Staffing Requisition Filled', 'All authorized positions on the staffing requisition are filled.', t);
    return req.toJSON();
  });
}

export async function hireCandidate(
  candidateId: number,
  createAccount: boolean,
  actorUserId: number | null
): Promise<{ employee: any; tasks: any[] }> {
  return sequelize.transaction(async (t: Transaction) => {
    const candidate = await HrCandidate.findByPk(candidateId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!candidate) throw new HrError('Candidate not found', 404);
    if (candidate.status !== 'ONBOARDING' || candidate.hiredEmployeeId) {
      throw new HrError('Candidate must have an accepted offer, completed onboarding, and must not already be hired', 409);
    }

    const offer = await HrOffer.findOne({
      where: { candidateId, status: 'ACCEPTED' },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!offer) throw new HrError('Candidate must have an ACCEPTED offer before hiring', 409);
    if (String(offer.expiresOn) < todayIso()) throw new HrError('Accepted offer has expired and cannot be used for hiring', 409);
    const requiredTasks = await HrOnboardingTask.findAll({
      where: { candidateId, isRequired: true },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!requiredTasks.length || requiredTasks.some((task) => !['DONE', 'WAIVED'].includes(String(task.status)))) {
      throw new HrError('All required candidate onboarding tasks must be completed before employee creation', 409);
    }

    const requisition = await HrRequisition.findByPk(candidate.requisitionId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!requisition) throw new HrError('Requisition not found', 404);
    if (requisition.status !== 'OPEN') throw new HrError('Candidate can only be hired against an open requisition', 409);
    if (requisition.positionId) {
      const position = await HrPosition.findByPk(requisition.positionId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!position) throw new HrError('Authorized position not found', 404);
      const [appointmentCount] = await sequelize.query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM hr_appointments
         WHERE position_id = :positionId AND status IN ('APPROVED','ACTIVE')`,
        { replacements: { positionId: requisition.positionId }, type: QueryTypes.SELECT, transaction: t },
      );
      if (String(position.enforcementMode ?? 'STRICT') === 'STRICT'
        && Number(appointmentCount?.count ?? 0) >= Number(position.sanctionedHeadcount ?? 0)) {
        throw new HrError('Authorized position headcount has been reached', 409);
      }
    }

    const designation = await HrDesignation.findByPk(offer.designationId, { transaction: t });
    if (!designation) throw new HrError('Designation not found', 404);

    // 1. Create employee
    const empResult = await createEmployee(
      {
        firstName: candidate.firstName as string,
        lastName: candidate.lastName as string,
        cnic: candidate.cnic as string | null,
        personalEmail: candidate.email as string,
        personalPhone: candidate.phone as string | null,
        nationality: candidate.nationality as string,
        gender: (candidate.profile as any)?.gender ?? 'OTHER',
        maritalStatus: (candidate.profile as any)?.maritalStatus ?? 'SINGLE',
        category: designation.category as any,
        employmentType: requisition.employmentType as any,
        primaryDepartmentId: requisition.departmentId as number | null,
        primaryOfficeId: requisition.officeId as number | null,
        joiningDate: offer.startDate as string,
      },
      actorUserId,
      t
    );

    const employee = empResult.employee;

    // 2. Copy qualifications, experiences, publications from profile json
    const profile = (candidate.profile as any) ?? {};
    if (Array.isArray(profile.qualifications)) {
      for (const q of profile.qualifications) {
        await HrQualification.create(
          {
            employeeId: employee.id,
            level: q.level,
            degreeTitle: q.degreeTitle,
            fieldOfStudy: q.fieldOfStudy,
            institution: q.institution,
            endYear: q.endYear,
            division: q.division,
            cgpa: q.cgpa,
            disciplineGroup: q.disciplineGroup ?? 'ENGINEERING_IT_COMPUTING',
            country: q.country ?? 'PK',
            relevantToDiscipline: q.relevantToDiscipline ?? true,
            equivalenceRequired: q.equivalenceRequired ?? false,
            verificationStatus: 'PENDING',
          },
          { transaction: t }
        );
      }
    }

    if (Array.isArray(profile.experiences)) {
      for (const e of profile.experiences) {
        await HrExperience.create(
          {
            employeeId: employee.id,
            employer: e.employer,
            roleTitle: e.roleTitle,
            experienceType: e.experienceType ?? 'TEACHING',
            startDate: e.startDate,
            endDate: e.endDate ?? null,
          },
          { transaction: t }
        );
      }
    }

    if (Array.isArray(profile.publications)) {
      for (const p of profile.publications) {
        await HrPublication.create(
          {
            employeeId: employee.id,
            title: p.title,
            venue: p.venue,
            publicationYear: p.publicationYear,
            publicationType: p.publicationType ?? 'JOURNAL',
            authorshipPosition: p.authorshipPosition ?? 'FIRST',
          },
          { transaction: t }
        );
      }
    }

    // 3. Create and activate the employee appointment from the accepted offer.
    const existingAppointment = await HrAppointment.findOne({
      where: { employeeId: employee.id, positionId: requisition.positionId as number | null },
      transaction: t,
    });
    if (!existingAppointment) {
      await HrAppointment.create({
        employeeId: employee.id,
        positionId: requisition.positionId as number | null,
        designationId: offer.designationId as number,
        departmentId: requisition.departmentId as number | null,
        academicUnitId: requisition.academicUnitId as number | null,
        officeId: requisition.officeId as number | null,
        gradeId: offer.gradeId as number | null,
        employmentType: requisition.employmentType as string,
        startDate: offer.startDate as string,
        status: 'ACTIVE',
        workingPattern: 'FULL_TIME',
        weeklyHours: 40,
        isPrimary: true,
        createdBy: actorUserId,
        approvedBy: actorUserId,
        approvedAt: new Date(),
        eligibilityResult: { overall: 'PASS', source: 'RECRUITMENT_HIRE_ACCEPTED_OFFER' },
      }, { transaction: t });
    } else {
      await existingAppointment.update({
        status: 'ACTIVE',
        approvedBy: actorUserId,
        approvedAt: new Date(),
      }, { transaction: t });
    }

    const hiredEmployee = await HrEmployee.findByPk(employee.id, { transaction: t });
    if (hiredEmployee && hiredEmployee.status === 'ONBOARDING') {
      await hiredEmployee.update({ status: 'ACTIVE', updatedBy: actorUserId }, { transaction: t });
      await HrEmployeeStatusHistory.create({
        employeeId: Number(hiredEmployee.id),
        fromStatus: 'ONBOARDING',
        toStatus: 'ACTIVE',
        effectiveDate: offer.startDate as string,
        reason: 'Employee activated after accepted offer and completed recruitment onboarding.',
        changedBy: actorUserId,
      }, { transaction: t });
    }

    // 4. Link completed candidate onboarding tasks to the new employee
    for (const task of requiredTasks) {
      await task.update({ employeeId: employee.id }, { transaction: t });
    }

    // 5. Update Candidate status
    const previousStatus = String(candidate.status);
    await candidate.update(
      {
        status: 'HIRED',
        hiredEmployeeId: employee.id,
      },
      { transaction: t }
    );
    await HrCandidateStageHistory.create({
      candidateId,
      fromStatus: previousStatus,
      toStatus: 'HIRED',
      actorId: actorUserId,
      reason: 'Employee created after accepted offer and completed onboarding',
    }, { transaction: t });

    // 6. Check Requisition fill status
    const hiredCount = await HrCandidate.count({
      where: { requisitionId: requisition.id, status: 'HIRED' },
      transaction: t,
    });
    if (hiredCount >= Number(requisition.requestedPositions)) {
      await requisition.update({ status: 'FILLED' }, { transaction: t });
    }

    // 7. Optional Account Provisioning
    if (createAccount) {
      await provisionAccount(employee.id, undefined, actorUserId, t);
    }

    await audit(actorUserId, 'HR_CANDIDATE_HIRED', 'HrCandidate', candidate.id as number, { employeeId: employee.id }, t);

    await HrCandidateNotification.create({
      candidateId,
      eventType: 'EMPLOYEE_CREATED',
      recipientEmail: String(candidate.email),
      subject: 'Recruitment onboarding completed',
      message: 'Your recruitment onboarding is complete and an employee record has been created.',
      deliveryStatus: 'QUEUED',
    }, { transaction: t });

    return { employee, tasks: requiredTasks.map((task) => task.toJSON()) };
  });
}
