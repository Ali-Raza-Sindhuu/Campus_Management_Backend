import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/db/connection.js';
import { isConfiguredDatabaseTestAllowed } from './hrTestDatabase.js';
import { AcademicUnit, Department, Role } from '../src/models/index.js';
import { HrDesignation, HrGrade, HrPosition } from '../src/models/hr/foundation.js';
import { HrRoleAssignment } from '../src/models/hr/appointments.js';
import { HrEmployee } from '../src/models/hr/employee.js';
import { HrRequisition, HrRequisitionApprovalDecision } from '../src/models/hr/recruitment.js';
import { approveRequisitionStage, rejectRequisition, resubmitRequisition, returnRequisition, submitRequisition, type RequisitionActor } from '../src/services/hr/recruitmentService.js';
import { HrError } from '../src/services/hr/hrErrors.js';

const runKey = randomUUID().replaceAll('-', '');
const createdUserIds: number[] = [];
const createdEmployeeIds: number[] = [];
const createdPositionIds: number[] = [];
const createdRequisitionIds: number[] = [];
const createdUnitIds: number[] = [];
const createdDepartmentIds: number[] = [];
const createdDesignationIds: number[] = [];
const createdGradeIds: number[] = [];
const actors = new Map<string, RequisitionActor>();
let designationId: number;
let departmentId: number;
let academicUnitId: number;
let gradeId: number;
const configuredDatabaseTestAllowed = isConfiguredDatabaseTestAllowed();
const databaseTestDescribe = configuredDatabaseTestAllowed ? describe : describe.skip;

function scope() {
  return { level: 'ALL' as const, academicUnitIds: [], departmentIds: [], officeIds: [], employeeId: null };
}

async function createUser(roleName: string): Promise<number> {
  const role = await Role.findOne({ where: { name: roleName } });
  if (!role) throw new Error(`Test role ${roleName} is missing.`);
  const now = new Date();
  const [result] = await sequelize.query(
    `INSERT INTO users (name, email, password_hash, role_id, is_active, created_at, updated_at)
     VALUES (:name, :email, :passwordHash, :roleId, 1, :now, :now)`,
    {
      replacements: {
        name: `Fictional HR QA ${roleName}`,
        email: `hr-qa-${runKey}-${roleName.toLowerCase()}@example.invalid`,
        passwordHash: 'not-used-by-service-test',
        roleId: role.id,
        now,
      },
      type: QueryTypes.INSERT,
    }
  );
  const id = typeof result === 'number' ? result : Number((result as { insertId?: number }).insertId);
  createdUserIds.push(id);
  actors.set(roleName, { id, roleName, scope: scope() });
  if (roleName === 'DEPARTMENT_HEAD' || roleName === 'DEAN') {
    const employee = await HrEmployee.create({
      employeeNumber: `QA-${runKey.slice(0, 10)}-${roleName}`,
      userId: id,
      category: 'FACULTY',
      employmentType: 'PERMANENT',
      status: 'ACTIVE',
      firstName: 'Fictional',
      lastName: roleName,
      fullName: `Fictional ${roleName}`,
      gender: 'OTHER',
      maritalStatus: 'SINGLE',
      nationality: 'PK',
      primaryDepartmentId: departmentId,
    });
    const employeeId = Number(employee.id);
    createdEmployeeIds.push(employeeId);
    if (roleName === 'DEPARTMENT_HEAD') {
      await HrRoleAssignment.create({
        employeeId,
        roleType: 'HEAD_OF_DEPARTMENT',
        scopeType: 'DEPARTMENT',
        scopeId: departmentId,
        startDate: new Date().toISOString().slice(0, 10),
        status: 'ACTIVE',
      });
      await sequelize.query('UPDATE departments SET head_employee_id = :employeeId WHERE id = :departmentId', {
        replacements: { employeeId, departmentId },
      });
    } else {
      await HrRoleAssignment.create({
        employeeId,
        roleType: 'DEAN',
        scopeType: 'ACADEMIC_UNIT',
        scopeId: academicUnitId,
        startDate: new Date().toISOString().slice(0, 10),
        status: 'ACTIVE',
      });
      await sequelize.query('UPDATE academic_units SET head_user_id = :userId WHERE id = :academicUnitId', {
        replacements: { userId: id, academicUnitId },
      });
    }
  }
  return id;
}

async function createPosition(codeSuffix: string, sanctionedHeadcount: number, enforcementMode: 'STRICT' | 'ADVISORY') {
  const position = await HrPosition.create({
    code: `QA-${runKey.slice(0, 8)}-${codeSuffix}`,
    designationId,
    departmentId,
    academicUnitId,
    sanctionedHeadcount,
    enforcementMode,
    status: 'APPROVED',
    effectiveFrom: '2026-01-01',
  });
  createdPositionIds.push(Number(position.id));
  return position;
}

async function createRequisition(positionId: number, requestedPositions: number) {
  const requester = actors.get('STAFF');
  if (!requester) throw new Error('Fictional requester was not initialized.');
  const requisition = await HrRequisition.create({
    requisitionNumber: `QA-${runKey}-${createdRequisitionIds.length + 1}`,
    designationId,
    positionId,
    departmentId,
    academicUnitId,
    requestedPositions,
    employmentType: 'PERMANENT',
    justification: 'Fictional integration-test requisition.',
    requestedBy: requester.id,
    status: 'DRAFT',
  });
  createdRequisitionIds.push(Number(requisition.id));
  return requisition;
}

databaseTestDescribe('Recruitment database-backed workflow', () => {
  beforeAll(async () => {
    if (!configuredDatabaseTestAllowed) throw new Error('Recruitment integration tests require CMS_ENABLE_DB_TESTS=true and the configured local non-production database.');
    await sequelize.authenticate();
    const unit = await AcademicUnit.create({
      code: `QA-${runKey.slice(0, 10)}-FAC`,
      name: `Fictional ${runKey.slice(0, 10)} Faculty`,
      unitType: 'FACULTY',
      isActive: true,
    });
    academicUnitId = Number(unit.id);
    createdUnitIds.push(academicUnitId);
    const department = await Department.create({
      name: `Fictional ${runKey.slice(0, 10)} Department`,
      code: `QA-${runKey.slice(0, 10)}-DEPT`,
      academicUnitId,
      isActive: true,
    });
    departmentId = Number(department.id);
    createdDepartmentIds.push(departmentId);
    const grade = await HrGrade.create({
      code: `QA-${runKey.slice(0, 10)}-GRADE`,
      name: `Fictional ${runKey.slice(0, 10)} Grade`,
      category: 'FACULTY',
      levelOrder: 18,
      isActive: true,
    });
    gradeId = Number(grade.id);
    createdGradeIds.push(gradeId);
    const designation = await HrDesignation.create({
      code: `QA-${runKey.slice(0, 10)}-AP`,
      title: `Fictional ${runKey.slice(0, 10)} Assistant Professor`,
      category: 'FACULTY',
      academicRank: 'ASSISTANT_PROFESSOR',
      defaultGradeId: gradeId,
      isTeaching: true,
      isActive: true,
    });
    designationId = Number(designation.id);
    createdDesignationIds.push(designationId);
    await Promise.all(['STAFF', 'DEPARTMENT_HEAD', 'DEAN', 'HR_MANAGER'].map(createUser));
  });

  afterAll(async () => {
    if (createdDepartmentIds.length) {
      await sequelize.query('UPDATE departments SET head_employee_id = NULL WHERE id IN (:ids)', {
        replacements: { ids: createdDepartmentIds },
        type: QueryTypes.UPDATE,
      });
    }
    if (createdUnitIds.length) {
      await sequelize.query('UPDATE academic_units SET head_user_id = NULL WHERE id IN (:ids)', {
        replacements: { ids: createdUnitIds },
        type: QueryTypes.UPDATE,
      });
    }
    if (createdEmployeeIds.length) {
      await HrRoleAssignment.destroy({ where: { employeeId: createdEmployeeIds } });
      await HrEmployee.destroy({ where: { id: createdEmployeeIds } });
    }
    if (createdRequisitionIds.length) {
      await sequelize.query('DELETE FROM audit_logs WHERE entity_type = :entityType AND entity_id IN (:ids)', {
        replacements: { entityType: 'HrRequisition', ids: createdRequisitionIds.map(String) },
        type: QueryTypes.DELETE,
      });
      for (const id of createdRequisitionIds) {
        await sequelize.query('DELETE FROM hr_notifications WHERE entity_type = :entityType AND entity_id = :entityId', {
          replacements: { entityType: 'HR_REQUISITION', entityId: id },
          type: QueryTypes.DELETE,
        });
      }
      await HrRequisition.destroy({ where: { id: createdRequisitionIds } });
    }
    if (createdPositionIds.length) await HrPosition.destroy({ where: { id: createdPositionIds } });
    if (createdDepartmentIds.length) await Department.destroy({ where: { id: createdDepartmentIds } });
    if (createdUnitIds.length) await AcademicUnit.destroy({ where: { id: createdUnitIds } });
    if (createdDesignationIds.length) await HrDesignation.destroy({ where: { id: createdDesignationIds } });
    if (createdGradeIds.length) await HrGrade.destroy({ where: { id: createdGradeIds } });
    if (createdUserIds.length) {
      await sequelize.query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { replacements: { ids: createdUserIds }, type: QueryTypes.DELETE });
      await sequelize.query('DELETE FROM users WHERE id IN (:ids)', { replacements: { ids: createdUserIds }, type: QueryTypes.DELETE });
    }
  });

  it('preserves decision history when a returned requisition is resubmitted and approved again', async () => {
    const position = await createPosition('CYCLE', 10, 'STRICT');
    const requisition = await createRequisition(Number(position.id), 1);
    const requester = actors.get('STAFF')!;
    await expect(rejectRequisition(Number(requisition.id), actors.get('DEPARTMENT_HEAD')!, '')).rejects.toMatchObject({ status: 400 });
    await submitRequisition(Number(requisition.id), requester);
    await expect(approveRequisitionStage(Number(requisition.id), requester)).rejects.toMatchObject({ status: 403 });
    await expect(approveRequisitionStage(Number(requisition.id), actors.get('DEAN')!)).rejects.toMatchObject({ status: 403 });
    await approveRequisitionStage(Number(requisition.id), actors.get('DEPARTMENT_HEAD')!);
    await returnRequisition(Number(requisition.id), actors.get('DEAN')!, 'Please correct the staffing justification.');
    await resubmitRequisition(Number(requisition.id), requester);
    await approveRequisitionStage(Number(requisition.id), actors.get('DEPARTMENT_HEAD')!);
    await approveRequisitionStage(Number(requisition.id), actors.get('DEAN')!);
    const result = await approveRequisitionStage(Number(requisition.id), actors.get('HR_MANAGER')!);

    expect(result.status).toBe('APPROVED');
    expect(result.approvalCycle).toBe(2);
    const history = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: requisition.id }, order: [['approvalCycle', 'ASC'], ['stageNo', 'ASC']] });
    expect(history).toHaveLength(5);
    expect(history.map((decision) => decision.approvalCycle)).toEqual([1, 1, 2, 2, 2]);
    expect(history.some((decision) => decision.decision === 'RETURNED')).toBe(true);
    const [auditCount] = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = :entityType AND entity_id = :entityId',
      { replacements: { entityType: 'HrRequisition', entityId: String(requisition.id) }, type: QueryTypes.SELECT }
    );
    const [notificationCount] = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM hr_notifications WHERE entity_type = :entityType AND entity_id = :entityId',
      { replacements: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id) }, type: QueryTypes.SELECT }
    );
    expect(Number(auditCount.count)).toBeGreaterThan(0);
    expect(Number(notificationCount.count)).toBeGreaterThan(0);
  });

  it('grants configured department heads the permission required by the default approval stage', async () => {
    const [row] = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id
       JOIN system_permissions p ON p.id = rp.permission_id
       WHERE r.name = 'DEPARTMENT_HEAD' AND p.code = 'hr.recruitment.requisition.approve'`,
      { type: QueryTypes.SELECT }
    );
    expect(Number(row.count)).toBe(1);
  });

  it('blocks strict excess headcount but permits advisory excess with recorded warnings', async () => {
    const strictPosition = await createPosition('STRICT', 1, 'STRICT');
    const strictRequisition = await createRequisition(Number(strictPosition.id), 2);
    await expect(submitRequisition(Number(strictRequisition.id), actors.get('STAFF')!)).rejects.toMatchObject({ status: 409 });

    const advisoryPosition = await createPosition('ADVISORY', 1, 'ADVISORY');
    const advisoryRequisition = await createRequisition(Number(advisoryPosition.id), 2);
    const result = await submitRequisition(Number(advisoryRequisition.id), actors.get('STAFF')!);
    expect(result.status).toBe('SUBMITTED');
    expect(result.staffingWarnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'AUTHORIZED_HEADCOUNT', severity: 'WARNING' }),
    ]));
  });

  it('serializes competing strict submissions against the same authorized headcount', async () => {
    const position = await createPosition('RACE', 2, 'STRICT');
    const first = await createRequisition(Number(position.id), 2);
    const second = await createRequisition(Number(position.id), 2);
    const results = await Promise.allSettled([
      submitRequisition(Number(first.id), actors.get('STAFF')!),
      submitRequisition(Number(second.id), actors.get('STAFF')!),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status === 'rejected') expect(rejected.reason).toBeInstanceOf(HrError);
  });
});
