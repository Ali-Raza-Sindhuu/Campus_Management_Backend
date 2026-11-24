import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import { hrSequelize } from '../src/db/hrConnection.js';
import { isConfiguredDatabaseTestAllowed } from './hrTestDatabase.js';
import { AcademicUnit, Department, Role, User } from '../src/models/index.js';
import { HrEmployee } from '../src/models/hr/employee.js';
import { HrRoleAssignment } from '../src/models/hr/appointments.js';
import { EmployeeNumberRegistry, HrDesignation, HrGrade, HrPosition } from '../src/models/hr/foundation.js';
import { HrNotification } from '../src/models/hr/reports.js';
import { HrRequisition, HrRequisitionApprovalDecision } from '../src/models/hr/recruitment.js';
import { AuthSession } from '../src/models/index.js';
import { resetAccountPassword } from '../src/services/hr/accountService.js';
import { seedTemporaryHrmsIdentities, type SeededTemporaryIdentity } from '../src/services/hr/temporaryIdentitySeed.js';
import { QueryTypes } from 'sequelize';

const databaseTestsAllowed = isConfiguredDatabaseTestAllowed();
const testSuite = databaseTestsAllowed ? describe : describe.skip;
const key = randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
const createdUserIds: number[] = [];
const createdRequisitionIds: number[] = [];
let approverAgents: Array<ReturnType<typeof request.agent>> = [];
let seededIdentities: SeededTemporaryIdentity[] = [];
let requisitionRequesterAgent: ReturnType<typeof request.agent> | undefined;
let department: InstanceType<typeof Department>;
let faculty: InstanceType<typeof AcademicUnit>;
let designation: InstanceType<typeof HrDesignation>;
let grade: InstanceType<typeof HrGrade>;
let position: InstanceType<typeof HrPosition>;
let requester: InstanceType<typeof User>;
let requesterPassword = '';

type AuthenticatedApprover = {
  identity: SeededTemporaryIdentity;
  agent: ReturnType<typeof request.agent>;
  scope: { level: string; departmentIds: number[]; academicUnitIds: number[] };
};

async function authenticateApprover(identity: SeededTemporaryIdentity): Promise<AuthenticatedApprover> {
  const password = identity.temporaryPassword
    ?? (await resetAccountPassword(identity.employeeId, null)).temporaryPassword;
  const agent = request.agent(app);
  const login = await agent.post('/api/staff/login').send({ email: identity.email, password }).expect(200);
  expect(login.body.data.role).toBe(identity.roleName);
  expect(login.body.data.mustChangePassword).toBe(true);

  const nextPassword = `Workflow-${randomBytes(20).toString('hex')}`;
  await agent.post('/api/staff/change-password')
    .send({ currentPassword: password, newPassword: nextPassword })
    .expect(200);
  const profile = await agent.get('/api/staff/me').expect(200);
  expect(profile.body.data.mustChangePassword).toBe(false);
  expect(profile.body.data.permissions).toContain('hr.recruitment.requisition.approve');
  return { identity, agent, scope: profile.body.data.scope };
}

testSuite('temporary HRMS identities use the configured Recruitment workflow', () => {
  beforeAll(async () => {
    if (!databaseTestsAllowed) {
      throw new Error('This test requires CMS_ENABLE_DB_TESTS=true and the existing local development database.');
    }

    await hrSequelize.authenticate();
    seededIdentities = await seedTemporaryHrmsIdentities();
    const repeatedSeed = await seedTemporaryHrmsIdentities();
    expect(repeatedSeed.map((identity) => [identity.employeeNumber, identity.employeeId, identity.userId]))
      .toEqual(seededIdentities.map((identity) => [identity.employeeNumber, identity.employeeId, identity.userId]));
    expect(repeatedSeed.every((identity) => !identity.createdEmployee && !identity.createdAccount)).toBe(true);
    const departmentHead = seededIdentities.find((identity) => identity.roleName === 'DEPARTMENT_HEAD');
    const dean = seededIdentities.find((identity) => identity.roleName === 'DEAN');
    const hrManager = seededIdentities.find((identity) => identity.roleName === 'HR_MANAGER');
    if (!departmentHead || !dean || !hrManager) throw new Error('The temporary approver seed did not return all three requested identities.');

    const headAccount = await authenticateApprover(departmentHead);
    const deanAccount = await authenticateApprover(dean);
    const managerAccount = await authenticateApprover(hrManager);
    approverAgents = [headAccount.agent, deanAccount.agent, managerAccount.agent];

    department = await Department.findOne({ where: { code: 'CSE', isActive: true } }) as InstanceType<typeof Department>;
    faculty = await AcademicUnit.findOne({ where: { code: 'FIT', isActive: true } }) as InstanceType<typeof AcademicUnit>;
    if (!department || !faculty) throw new Error('The active CSE/FIT organizational records are required for this workflow test.');
    expect(headAccount.scope.departmentIds).toContain(Number(department.id));
    expect(headAccount.scope.departmentIds).toEqual([Number(department.id)]);
    expect(deanAccount.scope.academicUnitIds).toContain(Number(faculty.id));
    const facultyDepartments = await Department.findAll({
      where: { academicUnitId: Number(faculty.id), isActive: true },
      attributes: ['id'],
    });
    expect(deanAccount.scope.departmentIds.slice().sort((left, right) => left - right))
      .toEqual(facultyDepartments.map((row) => Number(row.id)).sort((left, right) => left - right));
    expect(managerAccount.scope.level).toBe('ALL');

    const role = await Role.findOne({ where: { name: 'HR_OFFICER' } });
    if (!role) throw new Error('The configured HR_OFFICER requester role does not exist.');
    requesterPassword = `Requester-${randomBytes(24).toString('hex')}`;
    requester = await User.create({
      name: `Temporary Workflow Requester ${key}`,
      email: `workflow-requester-${key.toLowerCase()}@example.invalid`,
      phone: null,
      passwordHash: await hash(requesterPassword, 12),
      roleId: Number(role.id),
      isActive: true,
    });
    createdUserIds.push(Number(requester.id));
    requisitionRequesterAgent = request.agent(app);
    await requisitionRequesterAgent.post('/api/staff/login')
      .send({ email: requester.email, password: requesterPassword })
      .expect(200);

    const today = new Date().toISOString().slice(0, 10);
    designation = await HrDesignation.create({
      code: `DEMO-${key}-AP`,
      title: `Temporary Demo Assistant Professor ${key}`,
      category: 'FACULTY',
      academicRank: 'ASSISTANT_PROFESSOR',
      isTeaching: true,
      isActive: true,
    });
    grade = await HrGrade.create({
      code: `DEMO-${key}-GRADE`,
      name: `Temporary Demo Grade ${key}`,
      category: 'FACULTY',
      levelOrder: 18,
      isActive: true,
    });
    position = await HrPosition.create({
      code: `DEMO-${key}-POSITION`,
      designationId: Number(designation.id),
      departmentId: Number(department.id),
      academicUnitId: Number(faculty.id),
      gradeId: Number(grade.id),
      sanctionedHeadcount: 1,
      status: 'APPROVED',
      enforcementMode: 'STRICT',
      effectiveFrom: today,
      notes: 'Temporary fictional test fixture; removed after authenticated workflow verification.',
    });
  });

  afterAll(async () => {
    if (requisitionRequesterAgent) await requisitionRequesterAgent.post('/api/staff/logout').send({});
    for (const agent of approverAgents) await agent.post('/api/staff/logout').send({});

    if (createdRequisitionIds.length) {
      await HrNotification.destroy({ where: { entityType: 'HR_REQUISITION', entityId: createdRequisitionIds } });
      await HrRequisitionApprovalDecision.destroy({ where: { requisitionId: createdRequisitionIds } });
      await hrSequelize.query(
        'DELETE FROM audit_logs WHERE entity_type = :entityType AND entity_id IN (:ids)',
        { replacements: { entityType: 'HrRequisition', ids: createdRequisitionIds.map(String) } },
      );
      await HrRequisition.destroy({ where: { id: createdRequisitionIds } });
    }

    if (position) await HrPosition.destroy({ where: { id: Number(position.id) } });
    if (designation) await HrDesignation.destroy({ where: { id: Number(designation.id) } });
    if (grade) await HrGrade.destroy({ where: { id: Number(grade.id) } });

    if (createdUserIds.length) {
      await AuthSession.destroy({ where: { userId: createdUserIds } });
      await hrSequelize.query('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { replacements: { ids: createdUserIds } });
      await User.destroy({ where: { id: createdUserIds } });
    }

    for (const identity of seededIdentities) {
      await resetAccountPassword(identity.employeeId, null);
    }
  });

  it('authenticates each real approver and routes a test requisition HOD → Dean → HR Manager', async () => {
    const head = seededIdentities.find((identity) => identity.roleName === 'DEPARTMENT_HEAD');
    const dean = seededIdentities.find((identity) => identity.roleName === 'DEAN');
    const hrManager = seededIdentities.find((identity) => identity.roleName === 'HR_MANAGER');
    if (!head || !dean || !hrManager || !requisitionRequesterAgent || !requester || !position) {
      throw new Error('The test setup did not initialize all required workflow records.');
    }
    const headAgent = approverAgents[0];
    const deanAgent = approverAgents[1];
    const managerAgent = approverAgents[2];
    if (!headAgent || !deanAgent || !managerAgent) throw new Error('Authenticated approver sessions are missing.');

    const created = await requisitionRequesterAgent.post('/api/admin/hr/recruitment/requisitions')
      .send({
        designationId: Number(designation.id),
        gradeId: Number(grade.id),
        positionId: Number(position.id),
        departmentId: Number(department.id),
        academicUnitId: Number(faculty.id),
        requestedPositions: 1,
        employmentType: 'PERMANENT',
        requiredQualification: 'Temporary fictional test qualification.',
        requiredExperience: 'Temporary fictional test experience.',
        requiredSkills: 'Temporary fictional test skills.',
        vacancyRequirements: 'Temporary test requisition only; not for publication.',
        jobResponsibilities: 'Verify the existing authenticated approval workflow.',
        justification: 'Temporary fictional requisition created only for workflow verification.',
      })
      .expect(201);
    const requisitionId = Number(created.body.data.id);
    const requisitionNumber = String(created.body.data.requisitionNumber);
    createdRequisitionIds.push(requisitionId);

    await requisitionRequesterAgent.post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/submit`)
      .send({})
      .expect(200);
    let requisition = await HrRequisition.findByPk(requisitionId);
    expect(requisition?.status).toBe('SUBMITTED');
    expect(Number(requisition?.currentApproverUserId)).toBe(head.userId);

    const unauthorizedApproval = await requisitionRequesterAgent
      .post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/approve`)
      .send({});
    expect(unauthorizedApproval.status).toBe(403);

    const missingRejectReason = await headAgent
      .post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/reject`)
      .send({});
    expect(missingRejectReason.status).toBe(400);
    const missingReturnComments = await headAgent
      .post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/return`)
      .send({});
    expect(missingReturnComments.status).toBe(400);

    const headInbox = await headAgent.get('/api/admin/hr/recruitment/approval-inbox?tab=PENDING').expect(200);
    const headItem = headInbox.body.data.items.find((item: { id: number }) => Number(item.id) === requisitionId);
    expect(headItem?.requisitionNumber).toBe(requisitionNumber);
    expect(headItem?.departmentName).toContain('Computer Science');
    expect(headItem?.designationName).toBe(designation.title);
    expect(headItem?.positionName).toBe(position.code);
    await headAgent.get(`/api/admin/hr/recruitment/approval-inbox/${requisitionId}`).expect(200);

    await headAgent.post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/approve`).send({}).expect(200);
    const duplicateHeadDecision = await headAgent
      .post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/approve`)
      .send({});
    expect([403, 409]).toContain(duplicateHeadDecision.status);
    requisition = await HrRequisition.findByPk(requisitionId);
    expect(Number(requisition?.currentApproverUserId)).toBe(dean.userId);

    const deanInbox = await deanAgent.get('/api/admin/hr/recruitment/approval-inbox?tab=PENDING').expect(200);
    expect(deanInbox.body.data.items.some((item: { id: number }) => Number(item.id) === requisitionId)).toBe(true);
    await deanAgent.get(`/api/admin/hr/recruitment/approval-inbox/${requisitionId}`).expect(200);
    await deanAgent.post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/approve`).send({}).expect(200);
    requisition = await HrRequisition.findByPk(requisitionId);
    expect(Number(requisition?.currentApproverUserId)).toBe(hrManager.userId);

    const managerInbox = await managerAgent.get('/api/admin/hr/recruitment/approval-inbox?tab=PENDING').expect(200);
    expect(managerInbox.body.data.items.some((item: { id: number }) => Number(item.id) === requisitionId)).toBe(true);
    await managerAgent.get(`/api/admin/hr/recruitment/approval-inbox/${requisitionId}`).expect(200);
    await managerAgent.post(`/api/admin/hr/recruitment/requisitions/${requisitionId}/approve`).send({}).expect(200);

    requisition = await HrRequisition.findByPk(requisitionId);
    expect(requisition?.status).toBe('APPROVED');
    expect(requisition?.currentApproverUserId).toBeNull();
    const decisions = await HrRequisitionApprovalDecision.findAll({
      where: { requisitionId },
      order: [['stageNo', 'ASC']],
    });
    expect(decisions.map((decision) => Number(decision.approverId))).toEqual([head.userId, dean.userId, hrManager.userId]);
    expect(decisions.map((decision) => decision.decision)).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);

    const notifications = await HrNotification.findAll({
      where: { entityType: 'HR_REQUISITION', entityId: requisitionId },
    });
    const notifiedUserIds = new Set(notifications.map((notification) => Number(notification.userId)));
    expect(notifiedUserIds.has(head.userId)).toBe(true);
    expect(notifiedUserIds.has(dean.userId)).toBe(true);
    expect(notifiedUserIds.has(hrManager.userId)).toBe(true);

    const approvals = await hrSequelize.query<{ actor_user_id: number; action: string }>(
      'SELECT actor_user_id, action FROM audit_logs WHERE entity_type = :entityType AND entity_id = :entityId AND action = :action ORDER BY id',
      {
        replacements: { entityType: 'HrRequisition', entityId: String(requisitionId), action: 'HR_REQUISITION_APPROVED' },
        type: QueryTypes.SELECT,
      },
    );
    expect(approvals.map((approval) => Number(approval.actor_user_id))).toEqual([head.userId, dean.userId, hrManager.userId]);
    expect(await HrEmployee.count({ where: { employeeNumber: ['EMP-HR-1201', 'EMP-HR-1202', 'EMP-HR-1204'] } })).toBe(3);
    expect(await EmployeeNumberRegistry.count({ where: { employeeNumber: ['EMP-HR-1201', 'EMP-HR-1202', 'EMP-HR-1204'] } })).toBe(3);
    expect(await HrRoleAssignment.count({ where: { employeeId: [head.employeeId, dean.employeeId], status: 'ACTIVE' } })).toBeGreaterThanOrEqual(2);
  });
});
