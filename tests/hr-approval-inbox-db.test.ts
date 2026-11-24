import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hrSequelize } from '../src/db/hrConnection.js';
import { isConfiguredDatabaseTestAllowed } from './hrTestDatabase.js';
import { AcademicUnit, Department, Role, User } from '../src/models/index.js';
import { HrRoleAssignment } from '../src/models/hr/appointments.js';
import { HrEmployee } from '../src/models/hr/employee.js';
import { HrGrade, HrDesignation, HrPosition } from '../src/models/hr/foundation.js';
import { HrNotification } from '../src/models/hr/reports.js';
import { listNotifications, markNotificationRead } from '../src/services/hr/reportsService.js';
import { getPermissionsForRole } from '../src/services/hr/permissionService.js';
import { resolveScope } from '../src/services/hr/scope.js';
import { HrRequisition, HrRequisitionApprovalDecision } from '../src/models/hr/recruitment.js';
import {
  approveRequisitionStage,
  getRequisitionApprovalInboxItem,
  listRequisitionApprovalInbox,
  rejectRequisition,
  resubmitRequisition,
  submitRequisition,
  returnRequisition,
  type RequisitionActor,
} from '../src/services/hr/recruitmentService.js';

const configuredDatabaseTestAllowed = isConfiguredDatabaseTestAllowed();
const testSuite = configuredDatabaseTestAllowed ? describe : describe.skip;
const key = randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
const createdUserIds: number[] = [];
const createdEmployeeIds: number[] = [];
const createdRequisitionIds: number[] = [];
const createdNotificationIds: number[] = [];
const createdPositionIds: number[] = [];
const createdDepartmentIds: number[] = [];
const createdUnitIds: number[] = [];
const createdDesignationIds: number[] = [];
const createdGradeIds: number[] = [];
let unit: InstanceType<typeof AcademicUnit>;
let department: InstanceType<typeof Department>;
let unassignedDepartment: InstanceType<typeof Department>;
let designation: InstanceType<typeof HrDesignation>;
let grade: InstanceType<typeof HrGrade>;
let position: InstanceType<typeof HrPosition>;
let unassignedPosition: InstanceType<typeof HrPosition>;
let requester: InstanceType<typeof User>;
let hod: InstanceType<typeof User>;
let dean: InstanceType<typeof User>;
let hrManager: InstanceType<typeof User>;
let unrelatedHod: InstanceType<typeof User>;
let requesterEmployeeId: number;
let hodEmployeeId: number;
let deanEmployeeId: number;

async function createUser(name: string, roleName: string) {
  const role = await Role.findOne({ where: { name: roleName } });
  if (!role) throw new Error(`Required role ${roleName} is missing from the configured database.`);
  const user = await User.create({
    name,
    email: `${roleName.toLowerCase()}-${name.toLowerCase().replaceAll(' ', '-')}-${key}@example.invalid`,
    passwordHash: 'fictional-test-only-hash',
    roleId: Number(role.id),
    isActive: true,
  });
  createdUserIds.push(Number(user.id));
  return user;
}

async function findOrCreateHrManager() {
  const role = await Role.findOne({ where: { name: 'HR_MANAGER' } });
  if (!role) throw new Error('Required role HR_MANAGER is missing from the configured database.');
  const activeManagers = await User.findAll({ where: { roleId: Number(role.id), isActive: true } });
  if (activeManagers.length > 1) {
    throw new Error('Approval inbox tests require one active HR_MANAGER to avoid ambiguous global routing.');
  }
  return activeManagers[0] ?? createUser('QA HR Manager', 'HR_MANAGER');
}

async function createEmployee(userId: number, label: string, departmentId: number) {
  const employee = await HrEmployee.create({
    employeeNumber: `QA-${key}-${label}`,
    userId,
    category: 'FACULTY',
    employmentType: 'PERMANENT',
    status: 'ACTIVE',
    firstName: 'Fictional',
    lastName: label,
    fullName: `Fictional ${label}`,
    gender: 'OTHER',
    maritalStatus: 'SINGLE',
    nationality: 'PK',
    primaryDepartmentId: departmentId,
  });
  createdEmployeeIds.push(Number(employee.id));
  return Number(employee.id);
}

function actor(user: InstanceType<typeof User>, roleName: string, employeeId: number | null, scope: RequisitionActor['scope']): RequisitionActor {
  return { id: Number(user.id), roleName, scope: { ...scope, employeeId } };
}

const requesterScope: RequisitionActor['scope'] = { level: 'ALL', academicUnitIds: [], departmentIds: [], officeIds: [], employeeId: null };
let requesterActor: RequisitionActor;
let hodActor: RequisitionActor;
let deanActor: RequisitionActor;
let hrManagerActor: RequisitionActor;
let unrelatedHodActor: RequisitionActor;

async function createDraft(targetDepartmentId: number, targetPositionId: number) {
  const requisition = await HrRequisition.create({
    requisitionNumber: `REQ-QA-${key}-${createdRequisitionIds.length + 1}`,
    designationId: Number(designation.id),
    gradeId: Number(grade.id),
    positionId: targetPositionId,
    departmentId: targetDepartmentId,
    academicUnitId: Number(unit.id),
    requestedPositions: 1,
    employmentType: 'TENURE_TRACK',
    justification: 'Fictional QA request for role-routed approval.',
    requestedBy: Number(requester.id),
    status: 'DRAFT',
  });
  createdRequisitionIds.push(Number(requisition.id));
  return requisition;
}

testSuite('Recruitment approval inbox database workflow', () => {
  beforeAll(async () => {
    if (!configuredDatabaseTestAllowed) throw new Error('Approval inbox tests require CMS_ENABLE_DB_TESTS=true and the configured local non-production database.');
    await hrSequelize.authenticate();

    unit = await AcademicUnit.create({ code: `QA-${key}-FAC`, name: `Fictional ${key} Faculty`, unitType: 'FACULTY', isActive: true });
    createdUnitIds.push(Number(unit.id));
    department = await Department.create({ name: `Fictional ${key} Computer Science`, code: `QA-${key}-CS`, academicUnitId: Number(unit.id), isActive: true });
    createdDepartmentIds.push(Number(department.id));
    unassignedDepartment = await Department.create({ name: `Fictional ${key} Unassigned Unit`, code: `QA-${key}-UNASSIGNED`, academicUnitId: Number(unit.id), isActive: true });
    createdDepartmentIds.push(Number(unassignedDepartment.id));
    designation = await HrDesignation.create({
      code: `QA-${key}-AP`,
      title: `Fictional ${key} Assistant Professor`,
      category: 'FACULTY',
      academicRank: 'ASSISTANT_PROFESSOR',
      isTeaching: true,
      isActive: true,
    });
    createdDesignationIds.push(Number(designation.id));
    grade = await HrGrade.create({
      code: `QA-${key}-GRADE`,
      name: `Fictional ${key} Grade`,
      category: 'FACULTY',
      levelOrder: 18,
      isActive: true,
    });
    createdGradeIds.push(Number(grade.id));

    position = await HrPosition.create({
      code: `QA-${key}-POS`,
      designationId: Number(designation.id),
      departmentId: Number(department.id),
      academicUnitId: Number(unit.id),
      gradeId: Number(grade.id),
      sanctionedHeadcount: 3,
      status: 'APPROVED',
      effectiveFrom: '2020-01-01',
    });
    createdPositionIds.push(Number(position.id));
    unassignedPosition = await HrPosition.create({
      code: `QA-${key}-NOP`,
      designationId: Number(designation.id),
      departmentId: Number(unassignedDepartment.id),
      academicUnitId: Number(unit.id),
      gradeId: Number(grade.id),
      sanctionedHeadcount: 3,
      status: 'APPROVED',
      effectiveFrom: '2020-01-01',
    });
    createdPositionIds.push(Number(unassignedPosition.id));

    requester = await createUser('QA Requester', 'HR_OFFICER');
    hod = await createUser('QA Department Head', 'DEPARTMENT_HEAD');
    dean = await createUser('QA Dean', 'FACULTY_DEAN');
    unrelatedHod = await createUser('QA Unassigned Head', 'DEPARTMENT_HEAD');
    hrManager = await findOrCreateHrManager();

    requesterEmployeeId = await createEmployee(Number(requester.id), 'Requester', Number(department.id));
    hodEmployeeId = await createEmployee(Number(hod.id), 'Head', Number(department.id));
    deanEmployeeId = await createEmployee(Number(dean.id), 'Dean', Number(department.id));
    await department.update({ headEmployeeId: hodEmployeeId });
    await unit.update({ headUserId: Number(dean.id) });
    await HrRoleAssignment.create({
      employeeId: hodEmployeeId,
      roleType: 'HEAD_OF_DEPARTMENT',
      scopeType: 'DEPARTMENT',
      scopeId: Number(department.id),
      startDate: new Date().toISOString().slice(0, 10),
      status: 'ACTIVE',
    });
    expect((await resolveScope(Number(hod.id), 'DEPARTMENT_HEAD')).departmentIds).toContain(Number(department.id));
    await HrRoleAssignment.create({
      employeeId: deanEmployeeId,
      roleType: 'DEAN',
      scopeType: 'ACADEMIC_UNIT',
      scopeId: Number(unit.id),
      startDate: new Date().toISOString().slice(0, 10),
      status: 'ACTIVE',
    });
    expect((await resolveScope(Number(dean.id), 'FACULTY_DEAN')).academicUnitIds).toContain(Number(unit.id));
    expect(await getPermissionsForRole('FACULTY_DEAN')).toContain('hr.recruitment.requisition.approve');

    requesterActor = actor(requester, 'HR_OFFICER', requesterEmployeeId, requesterScope);
    hodActor = actor(hod, 'DEPARTMENT_HEAD', hodEmployeeId, { level: 'DEPARTMENT', academicUnitIds: [], departmentIds: [Number(department.id)], officeIds: [], employeeId: hodEmployeeId });
    deanActor = actor(dean, 'FACULTY_DEAN', deanEmployeeId, { level: 'UNIT', academicUnitIds: [Number(unit.id)], departmentIds: [Number(department.id)], officeIds: [], employeeId: deanEmployeeId });
    hrManagerActor = actor(hrManager, 'HR_MANAGER', null, requesterScope);
    unrelatedHodActor = actor(unrelatedHod, 'DEPARTMENT_HEAD', null, { level: 'DEPARTMENT', academicUnitIds: [], departmentIds: [Number(department.id)], officeIds: [], employeeId: null });
  });

  afterAll(async () => {
    if (createdDepartmentIds.length) {
      await Department.update({ headEmployeeId: null }, { where: { id: createdDepartmentIds } });
    }
    if (createdUnitIds.length) {
      await AcademicUnit.update({ headUserId: null }, { where: { id: createdUnitIds } });
    }
    if (createdRequisitionIds.length) {
      const notifications = await HrNotification.findAll({ where: { entityType: 'HR_REQUISITION', entityId: createdRequisitionIds }, attributes: ['id'] });
      createdNotificationIds.push(...notifications.map((item) => Number(item.id)));
      await HrNotification.destroy({ where: { id: createdNotificationIds } });
      await HrRequisitionApprovalDecision.destroy({ where: { requisitionId: createdRequisitionIds } });
      await hrSequelize.query('DELETE FROM audit_logs WHERE entity_type = :entityType AND entity_id IN (:ids)', {
        replacements: { entityType: 'HrRequisition', ids: createdRequisitionIds.map(String) },
      });
      await HrRequisition.destroy({ where: { id: createdRequisitionIds } });
    }
    if (createdPositionIds.length) await HrPosition.destroy({ where: { id: createdPositionIds } });
    if (createdEmployeeIds.length) {
      await HrRoleAssignment.destroy({ where: { employeeId: createdEmployeeIds } });
      await HrEmployee.destroy({ where: { id: createdEmployeeIds } });
    }
    if (createdDepartmentIds.length) await Department.destroy({ where: { id: createdDepartmentIds } });
    if (createdUnitIds.length) await AcademicUnit.destroy({ where: { id: createdUnitIds } });
    if (createdDesignationIds.length) await HrDesignation.destroy({ where: { id: createdDesignationIds } });
    if (createdGradeIds.length) await HrGrade.destroy({ where: { id: createdGradeIds } });
    if (createdUserIds.length) {
      await hrSequelize.query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { replacements: { ids: createdUserIds } });
      await User.destroy({ where: { id: createdUserIds } });
    }
  });

  it('routes HOD, Dean, then HR Manager, records decisions and targets in-app notifications to each approver', async () => {
    const requisition = await createDraft(Number(department.id), Number(position.id));
    const submitted = await submitRequisition(Number(requisition.id), requesterActor);
    expect(submitted.currentApproverUserId).toBe(Number(hod.id));
    expect(submitted.approvalBlockReason).toBeNull();

    const pending = await listRequisitionApprovalInbox(hodActor, { tab: 'PENDING', limit: 25, offset: 0 });
    expect(pending.items.map((item) => item.id)).toContain(Number(requisition.id));
    const inboxRow = pending.items.find((item) => item.id === Number(requisition.id));
    expect(inboxRow?.departmentName).toBe(department.name);
    expect(inboxRow?.designationName).toBe(designation.title);
    expect(inboxRow?.positionName).toBe(position.code);
    expect(inboxRow?.headcountSummary.authorizedPositions).toBe(3);
    expect((await listRequisitionApprovalInbox(unrelatedHodActor, { tab: 'PENDING', limit: 25, offset: 0 })).items).toHaveLength(0);
    await expect(getRequisitionApprovalInboxItem(Number(requisition.id), unrelatedHodActor)).rejects.toThrow(/not assigned/i);

    const notifications = await HrNotification.findAll({ where: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id) } });
    expect(notifications).toHaveLength(1);
    expect(Number(notifications[0].userId)).toBe(Number(hod.id));

    const hodResult = await approveRequisitionStage(Number(requisition.id), hodActor);
    expect(hodResult.currentApproverUserId).toBe(Number(dean.id));
    expect(Number((await HrNotification.findOne({ where: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id), userId: dean.id } }))?.userId)).toBe(Number(dean.id));

    const deanResult = await approveRequisitionStage(Number(requisition.id), deanActor);
    expect(deanResult.currentApproverUserId).toBe(Number(hrManager.id));
    expect(Number((await HrNotification.findOne({ where: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id), userId: hrManager.id } }))?.userId)).toBe(Number(hrManager.id));

    const finalResult = await approveRequisitionStage(Number(requisition.id), hrManagerActor);
    expect(finalResult.status).toBe('APPROVED');
    expect(finalResult.currentApproverUserId).toBeNull();
    const decisions = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: Number(requisition.id) }, order: [['stageNo', 'ASC']] });
    expect(decisions.map((decision) => Number(decision.approverId))).toEqual([Number(hod.id), Number(dean.id), Number(hrManager.id)]);
    expect((await HrNotification.findAll({ where: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id) } }))
      .map((item) => Number(item.userId)).sort((left, right) => left - right)).toEqual([
      Number(hod.id), Number(dean.id), Number(hrManager.id), Number(requester.id),
    ].sort((left, right) => left - right));
    const hodNotifications = await listNotifications({ userId: Number(hod.id) });
    const pendingNotification = hodNotifications.find((item) => Number(item.entityId) === Number(requisition.id));
    expect(pendingNotification).toBeDefined();
    await markNotificationRead(Number(pendingNotification?.id), Number(hod.id));
    await expect(markNotificationRead(Number(pendingNotification?.id), Number(requester.id))).rejects.toThrow(/not found/i);
  });

  it('persists a blocked routing error instead of skipping a missing HOD assignment', async () => {
    const requisition = await createDraft(Number(unassignedDepartment.id), Number(unassignedPosition.id));
    const submitted = await submitRequisition(Number(requisition.id), requesterActor);
    expect(submitted.status).toBe('SUBMITTED');
    expect(submitted.currentApproverUserId).toBeNull();
    expect(String(submitted.approvalBlockReason)).toMatch(/no active department head/i);
    expect(await HrNotification.count({ where: { entityType: 'HR_REQUISITION', entityId: Number(requisition.id), userId: hod.id } })).toBe(0);
  });

  it('preserves returned history on resubmission and prevents empty rejection reasons and duplicate decisions', async () => {
    const requisition = await createDraft(Number(department.id), Number(position.id));
    await submitRequisition(Number(requisition.id), requesterActor);
    await expect(rejectRequisition(Number(requisition.id), hodActor, '')).rejects.toThrow(/reason is required/i);
    const returned = await returnRequisition(Number(requisition.id), hodActor, 'Please clarify the academic workload requirement.');
    expect(returned.status).toBe('NEEDS_CORRECTION');

    const resubmitted = await resubmitRequisition(Number(requisition.id), requesterActor);
    expect(resubmitted.approvalCycle).toBe(2);
    expect(resubmitted.currentApproverUserId).toBe(Number(hod.id));
    await approveRequisitionStage(Number(requisition.id), hodActor);
    await expect(approveRequisitionStage(Number(requisition.id), hodActor)).rejects.toThrow();

    const history = await HrRequisitionApprovalDecision.findAll({ where: { requisitionId: Number(requisition.id) }, order: [['approvalCycle', 'ASC']] });
    expect(history.map((decision) => [Number(decision.approvalCycle), decision.decision])).toEqual([[1, 'RETURNED'], [2, 'APPROVED']]);
  });

  it('blocks self-approval when the requester is also the configured department head', async () => {
    const requisition = await createDraft(Number(department.id), Number(position.id));
    await requisition.update({ requestedBy: Number(hod.id) });
    const submitted = await submitRequisition(Number(requisition.id), hodActor);
    expect(submitted.currentApproverUserId).toBeNull();
    expect(String(submitted.approvalBlockReason)).toMatch(/requester/i);
    await expect(approveRequisitionStage(Number(requisition.id), hodActor)).rejects.toThrow(/separation of duties/i);
  });
});
