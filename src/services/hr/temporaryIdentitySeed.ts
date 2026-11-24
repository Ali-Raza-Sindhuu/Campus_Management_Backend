import { QueryTypes, type Transaction } from 'sequelize';
import { config } from '../../config/env.js';
import { hrSequelize, isHrmsDevelopmentDatabase, isLocalDevelopmentDatabase, getHrDatabaseName } from '../../db/hrConnection.js';
import { sequelize } from '../../db/connection.js';
import { AcademicUnit, Department, Role, User } from '../../models/index.js';
import { HrEmployee, HrEmployeeStatusHistory } from '../../models/hr/employee.js';
import { HrRoleAssignment } from '../../models/hr/appointments.js';
import { EmployeeNumberRegistry, OrgOffice } from '../../models/hr/foundation.js';
import { audit } from './audit.js';
import { provisionAccount } from './accountService.js';

type TemporaryIdentity = {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  roleName: 'DEPARTMENT_HEAD' | 'DEAN' | 'HR_MANAGER';
  category: 'FACULTY' | 'MANAGEMENT';
  departmentCode?: string;
  officeCode?: string;
};

const temporaryIdentities: TemporaryIdentity[] = [
  { employeeNumber: 'EMP-HR-1201', firstName: 'Kamran', lastName: 'Siddiqui', fullName: 'Dr. Kamran Siddiqui', email: 'emp-hr-1201@demo.invalid', roleName: 'DEPARTMENT_HEAD', category: 'FACULTY', departmentCode: 'CSE' },
  { employeeNumber: 'EMP-HR-1202', firstName: 'Imran', lastName: 'Shahzad', fullName: 'Dr. Imran Shahzad', email: 'emp-hr-1202@demo.invalid', roleName: 'DEAN', category: 'FACULTY' },
  { employeeNumber: 'EMP-HR-1204', firstName: 'Usama', lastName: 'Ahmed', fullName: 'Usama Ahmed', email: 'emp-hr-1204@demo.invalid', roleName: 'HR_MANAGER', category: 'MANAGEMENT', officeCode: 'DEMO-CENTRAL-HR' },
];

export type SeededTemporaryIdentity = {
  employeeNumber: string;
  fullName: string;
  email: string;
  roleName: TemporaryIdentity['roleName'];
  employeeId: number;
  userId: number;
  createdEmployee: boolean;
  createdAccount: boolean;
  temporaryPassword?: string;
};

async function assertConfiguredDatabase(): Promise<void> {
  if (
    config.database.name.toLowerCase() !== 'campus_management'
    || getHrDatabaseName().toLowerCase() !== 'campus_management'
    || !isHrmsDevelopmentDatabase
    || !isLocalDevelopmentDatabase()
    || hrSequelize !== sequelize
  ) {
    throw new Error('Temporary HRMS identities may only be seeded through the local development connection to the configured campus_management database.');
  }
  await hrSequelize.authenticate();
  const [database] = await hrSequelize.query<{ databaseName: string | null }>(
    'SELECT DATABASE() AS databaseName',
    { type: QueryTypes.SELECT },
  );
  if (database?.databaseName?.toLowerCase() !== 'campus_management') {
    throw new Error('The active Sequelize connection is not using campus_management; no seed changes were made.');
  }
}

function assertExpected<T>(actual: T, expected: T, field: string, employeeNumber: string): void {
  if (actual !== expected) {
    throw new Error(`Existing ${employeeNumber} has conflicting ${field}; no identity data was overwritten.`);
  }
}

async function ensureRoleAssignment(
  employeeId: number,
  roleName: 'DEPARTMENT_HEAD' | 'DEAN',
  scopeType: 'DEPARTMENT' | 'ACADEMIC_UNIT',
  scopeId: number,
  transaction: Transaction,
): Promise<void> {
  const existing = await HrRoleAssignment.findAll({
    where: { roleType: roleName === 'DEPARTMENT_HEAD' ? 'HEAD_OF_DEPARTMENT' : 'DEAN', scopeType, scopeId, status: 'ACTIVE' },
    transaction,
  });
  if (existing.some((assignment) => Number(assignment.employeeId) !== employeeId)) {
    throw new Error(`An active ${roleName} assignment already exists for scope ${scopeType}:${scopeId}.`);
  }
  if (existing.length === 0) {
    await HrRoleAssignment.create({
      employeeId,
      roleType: roleName === 'DEPARTMENT_HEAD' ? 'HEAD_OF_DEPARTMENT' : 'DEAN',
      scopeType,
      scopeId,
      startDate: new Date().toISOString().slice(0, 10),
      status: 'ACTIVE',
    }, { transaction });
  }
}

export async function seedTemporaryHrmsIdentities(): Promise<SeededTemporaryIdentity[]> {
  await assertConfiguredDatabase();
  return sequelize.transaction(async (transaction) => {
    const department = await Department.findOne({ where: { code: 'CSE', isActive: true }, transaction });
    const faculty = await AcademicUnit.findOne({ where: { code: 'FIT', isActive: true }, transaction });
    if (!department || !faculty || Number(department.academicUnitId) !== Number(faculty.id)) {
      throw new Error('The active CSE department and FIT faculty relationship is missing or inconsistent; no identity records were created.');
    }

    let centralHrOffice: InstanceType<typeof OrgOffice> | null = null;
    const hrManagerIdentity = temporaryIdentities.find((identity) => identity.roleName === 'HR_MANAGER');
    if (!hrManagerIdentity?.officeCode) throw new Error('The temporary HR Manager office code is not configured.');
    centralHrOffice = await OrgOffice.findOne({ where: { code: hrManagerIdentity.officeCode }, transaction });
    if (centralHrOffice) {
      assertExpected(centralHrOffice.name, 'Central HR', 'office name', hrManagerIdentity.employeeNumber);
      if (!centralHrOffice.isActive) throw new Error('The existing demo Central HR office is inactive; it was not changed.');
    } else {
      centralHrOffice = await OrgOffice.create({
        code: hrManagerIdentity.officeCode,
        name: 'Central HR',
        officeType: 'ADMINISTRATIVE',
        isActive: true,
      }, { transaction });
      await audit(null, 'HR_TEMPORARY_DEMO_OFFICE_CREATED', 'OrgOffice', Number(centralHrOffice.id), { code: hrManagerIdentity.officeCode }, transaction);
    }

    const results: SeededTemporaryIdentity[] = [];
    for (const identity of temporaryIdentities) {
      const expectedDepartmentId = identity.departmentCode ? Number(department.id) : null;
      const expectedOfficeId = identity.officeCode ? Number(centralHrOffice.id) : null;
      let employee = await HrEmployee.findOne({ where: { employeeNumber: identity.employeeNumber }, transaction });
      let createdEmployee = false;

      const registry = await EmployeeNumberRegistry.findOne({ where: { employeeNumber: identity.employeeNumber }, transaction });
      if (registry && employee && Number(registry.employeeId) !== Number(employee.id)) {
        throw new Error(`Employee number ${identity.employeeNumber} is registered to a different employee; no records were changed.`);
      }
      if (registry && !employee) {
        throw new Error(`Employee number ${identity.employeeNumber} is already reserved in the registry; no records were changed.`);
      }

      if (!employee) {
        const conflictingEmail = await User.findOne({ where: { email: identity.email }, transaction });
        if (conflictingEmail) {
          throw new Error(`Email ${identity.email} is already attached to another user; no records were changed.`);
        }
        employee = await HrEmployee.create({
          employeeNumber: identity.employeeNumber,
          category: identity.category,
          employmentType: 'CONTRACT',
          status: 'ACTIVE',
          firstName: identity.firstName,
          lastName: identity.lastName,
          fullName: identity.fullName,
          gender: 'MALE',
          maritalStatus: 'SINGLE',
          officialEmail: identity.email,
          primaryDepartmentId: expectedDepartmentId,
          primaryOfficeId: expectedOfficeId,
        }, { transaction });
        createdEmployee = true;
        await HrEmployeeStatusHistory.create({
          employeeId: Number(employee.id),
          fromStatus: 'CANDIDATE',
          toStatus: 'ACTIVE',
          effectiveDate: new Date().toISOString().slice(0, 10),
          reason: 'Temporary fictional HRMS identity for recruitment workflow development verification.',
          changedBy: null,
        }, { transaction });
        await EmployeeNumberRegistry.create({
          employeeNumber: identity.employeeNumber,
          employeeId: Number(employee.id),
          status: 'ASSIGNED',
          issuedAt: new Date(),
          issuedBy: null,
        }, { transaction });
        await audit(null, 'HR_TEMPORARY_DEMO_EMPLOYEE_CREATED', 'HrEmployee', Number(employee.id), { employeeNumber: identity.employeeNumber }, transaction);
      } else {
        assertExpected(employee.firstName, identity.firstName, 'first name', identity.employeeNumber);
        assertExpected(employee.lastName, identity.lastName, 'last name', identity.employeeNumber);
        assertExpected(employee.fullName, identity.fullName, 'full name', identity.employeeNumber);
        assertExpected(employee.officialEmail?.toLowerCase(), identity.email, 'official email', identity.employeeNumber);
        assertExpected(employee.category, identity.category, 'category', identity.employeeNumber);
        assertExpected(employee.status, 'ACTIVE', 'status', identity.employeeNumber);
        assertExpected(employee.primaryDepartmentId == null ? null : Number(employee.primaryDepartmentId), expectedDepartmentId, 'department assignment', identity.employeeNumber);
        assertExpected(employee.primaryOfficeId == null ? null : Number(employee.primaryOfficeId), expectedOfficeId, 'office assignment', identity.employeeNumber);
      }

      const role = await Role.findOne({ where: { name: identity.roleName }, transaction });
      if (!role) throw new Error(`Required canonical role ${identity.roleName} does not exist.`);

      let userId = employee.userId == null ? null : Number(employee.userId);
      let createdAccount = false;
      let temporaryPassword: string | undefined;
      if (userId !== null) {
        const user = await User.findByPk(userId, { transaction });
        if (!user) throw new Error(`${identity.employeeNumber} references a missing user account.`);
        assertExpected(user.name, identity.fullName, 'account name', identity.employeeNumber);
        assertExpected(user.email?.toLowerCase(), identity.email, 'account email', identity.employeeNumber);
        assertExpected(Number(user.roleId), Number(role.id), 'account role', identity.employeeNumber);
        assertExpected(Boolean(user.isActive), true, 'account activation', identity.employeeNumber);
      } else {
        const conflictingEmail = await User.findOne({ where: { email: identity.email }, transaction });
        if (conflictingEmail) throw new Error(`Email ${identity.email} is already linked to another user.`);
        if (identity.roleName === 'HR_MANAGER') {
          const otherActiveManager = await User.findOne({ where: { roleId: Number(role.id), isActive: true }, transaction });
          if (otherActiveManager) throw new Error('A different active HR_MANAGER account already exists; the requested identity was not added as a duplicate.');
        }
        const account = await provisionAccount(Number(employee.id), identity.roleName, null, transaction);
        userId = account.user.id;
        temporaryPassword = account.temporaryPassword;
        createdAccount = true;
      }

      if (identity.roleName === 'DEPARTMENT_HEAD') {
        if (department.headEmployeeId != null && Number(department.headEmployeeId) !== Number(employee.id)) {
          throw new Error('The CSE department already points to a different HOD; its organization record was not overwritten.');
        }
        if (department.headName && department.headName !== identity.fullName) {
          throw new Error('The CSE department has a conflicting head name; its organization record was not overwritten.');
        }
        if (department.headEmployeeId == null || department.headName !== identity.fullName) {
          await department.update({ headEmployeeId: Number(employee.id), headName: identity.fullName }, { transaction });
        }
        await ensureRoleAssignment(Number(employee.id), identity.roleName, 'DEPARTMENT', Number(department.id), transaction);
      } else if (identity.roleName === 'DEAN') {
        if (faculty.headUserId != null && Number(faculty.headUserId) !== userId) {
          throw new Error('The FIT faculty already points to a different Dean; its organization record was not overwritten.');
        }
        if (faculty.headName && faculty.headName !== identity.fullName) {
          if (faculty.headUserId != null || faculty.headName !== 'Dr. Ahmed Raza') {
            throw new Error('The FIT faculty has a conflicting Dean name; its organization record was not overwritten.');
          }
          const legacyEmployee = await HrEmployee.findOne({ where: { fullName: faculty.headName }, transaction });
          const legacyUser = await User.findOne({ where: { name: faculty.headName }, transaction });
          if (legacyEmployee || legacyUser) {
            throw new Error('The existing FIT Dean display name has a linked employee or user record and was not overwritten.');
          }
        }
        if (faculty.headUserId == null || faculty.headName !== identity.fullName) {
          const previousHeadName = faculty.headName;
          await faculty.update({ headUserId: userId, headName: identity.fullName }, { transaction });
          await audit(null, 'HR_TEMPORARY_DEMO_ORG_ASSIGNMENT_SET', 'AcademicUnit', Number(faculty.id), {
            role: identity.roleName,
            previousHeadName,
            userId,
          }, transaction);
        }
        await ensureRoleAssignment(Number(employee.id), identity.roleName, 'ACADEMIC_UNIT', Number(faculty.id), transaction);
      } else {
        if (centralHrOffice.headUserId != null && Number(centralHrOffice.headUserId) !== userId) {
          throw new Error('The demo Central HR office already points to a different head; its organization record was not overwritten.');
        }
        if (centralHrOffice.headUserId == null) {
          await centralHrOffice.update({ headUserId: userId }, { transaction });
        }
      }

      if (createdAccount) {
        await audit(null, 'HR_TEMPORARY_DEMO_ROLE_ASSIGNED', 'User', userId, { employeeNumber: identity.employeeNumber, role: identity.roleName }, transaction);
      }
      results.push({
        employeeNumber: identity.employeeNumber,
        fullName: identity.fullName,
        email: identity.email,
        roleName: identity.roleName,
        employeeId: Number(employee.id),
        userId: Number(userId),
        createdEmployee,
        createdAccount,
        ...(temporaryPassword ? { temporaryPassword } : {}),
      });
    }

    return results;
  });
}
