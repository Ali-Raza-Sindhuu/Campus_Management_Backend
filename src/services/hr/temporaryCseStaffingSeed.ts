import { Op, QueryTypes, type Transaction } from 'sequelize';
import { config } from '../../config/env.js';
import { hrSequelize, isHrmsDevelopmentDatabase, isLocalDevelopmentDatabase, getHrDatabaseName } from '../../db/hrConnection.js';
import { sequelize } from '../../db/connection.js';
import { AcademicUnit, Department } from '../../models/index.js';
import { HrEmployee, HrEmployeeStatusHistory } from '../../models/hr/employee.js';
import { HrAppointment } from '../../models/hr/appointments.js';
import { EmployeeNumberRegistry, HrDesignation, HrGrade, HrPosition } from '../../models/hr/foundation.js';
import { audit } from './audit.js';
import { getPositionHeadcountSnapshot } from './orgService.js';

const positionCode = 'POS-001';
const designationCode = 'AC-FAC-01';
const gradeCode = 'BPS-19';
const departmentCode = 'CSE';
const facultyCode = 'FIT';
const seedSource = 'temporary-cse-staffing-2026';
const appointmentStartDate = '2026-01-01';

type DemoEmployee = {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  fullName: string;
  officialEmail: string;
};

const demoEmployees: DemoEmployee[] = Array.from({ length: 10 }, (_, index) => {
  const sequence = String(index + 1).padStart(2, '0');
  return {
    employeeNumber: `EMP-DEMO-CSE-AP-${sequence}`,
    firstName: 'CSE Demo',
    lastName: `Faculty ${sequence}`,
    fullName: `CSE Demo Faculty ${sequence}`,
    officialEmail: `cse-demo-faculty-${sequence}@demo.invalid`,
  };
});

function assertValue(actual: unknown, expected: unknown, field: string, record: string): void {
  if (actual !== expected) {
    throw new Error(`Existing ${record} has conflicting ${field}; no staffing records were overwritten.`);
  }
}

async function assertConfiguredDatabase(): Promise<void> {
  if (
    config.database.name.toLowerCase() !== 'campus_management'
    || getHrDatabaseName().toLowerCase() !== 'campus_management'
    || !isHrmsDevelopmentDatabase
    || !isLocalDevelopmentDatabase()
    || hrSequelize !== sequelize
  ) {
    throw new Error('Temporary CSE staffing can only be seeded through the local development connection to campus_management.');
  }
  await hrSequelize.authenticate();
  const [database] = await hrSequelize.query<{ databaseName: string | null }>(
    'SELECT DATABASE() AS databaseName',
    { type: QueryTypes.SELECT },
  );
  if (database?.databaseName?.toLowerCase() !== 'campus_management') {
    throw new Error('The active Sequelize connection is not using campus_management; no staffing changes were made.');
  }
}

async function ensureGrade(transaction: Transaction): Promise<InstanceType<typeof HrGrade>> {
  let grade = await HrGrade.findOne({ where: { code: gradeCode }, transaction });
  if (!grade) {
    grade = await HrGrade.create({
      code: gradeCode,
      name: gradeCode,
      category: 'FACULTY',
      levelOrder: 19,
      isActive: true,
    }, { transaction });
    await audit(null, 'HR_TEMPORARY_DEMO_GRADE_CREATED', 'HrGrade', Number(grade.id), { code: gradeCode, source: seedSource }, transaction);
  } else {
    assertValue(grade.name, gradeCode, 'name', gradeCode);
    assertValue(grade.category, 'FACULTY', 'category', gradeCode);
    assertValue(Number(grade.levelOrder), 19, 'level order', gradeCode);
    assertValue(Boolean(grade.isActive), true, 'active status', gradeCode);
  }
  return grade;
}

async function ensureDesignation(
  gradeId: number,
  transaction: Transaction,
): Promise<InstanceType<typeof HrDesignation>> {
  let designation = await HrDesignation.findOne({ where: { code: designationCode }, transaction });
  if (!designation) {
    designation = await HrDesignation.create({
      code: designationCode,
      title: 'Assistant Professor',
      category: 'FACULTY',
      academicRank: 'ASSISTANT_PROFESSOR',
      defaultGradeId: gradeId,
      isTeaching: true,
      isActive: true,
    }, { transaction });
    await audit(null, 'HR_TEMPORARY_DEMO_DESIGNATION_CREATED', 'HrDesignation', Number(designation.id), { code: designationCode, source: seedSource }, transaction);
  } else {
    assertValue(designation.title, 'Assistant Professor', 'title', designationCode);
    assertValue(designation.category, 'FACULTY', 'category', designationCode);
    assertValue(designation.academicRank, 'ASSISTANT_PROFESSOR', 'academic rank', designationCode);
    assertValue(Number(designation.defaultGradeId), gradeId, 'default grade', designationCode);
    assertValue(Boolean(designation.isTeaching), true, 'teaching status', designationCode);
    assertValue(Boolean(designation.isActive), true, 'active status', designationCode);
  }
  return designation;
}

async function ensurePosition(input: {
  designationId: number;
  departmentId: number;
  facultyId: number;
  gradeId: number;
}, transaction: Transaction): Promise<InstanceType<typeof HrPosition>> {
  const competingPositions = await HrPosition.findAll({
    where: { designationId: input.designationId, departmentId: input.departmentId },
    transaction,
  });
  if (competingPositions.some((position) => position.code !== positionCode)) {
    throw new Error('A different Assistant Professor position already exists for CSE; no duplicate position was created.');
  }

  let position = await HrPosition.findOne({ where: { code: positionCode }, transaction });
  if (!position) {
    position = await HrPosition.create({
      code: positionCode,
      designationId: input.designationId,
      departmentId: input.departmentId,
      academicUnitId: input.facultyId,
      gradeId: input.gradeId,
      sanctionedHeadcount: 12,
      status: 'APPROVED',
      enforcementMode: 'STRICT',
      effectiveFrom: appointmentStartDate,
      notes: 'Temporary fictional staffing scenario from the shared CMS demo data; not a real staffing authorization.',
    }, { transaction });
    await audit(null, 'HR_TEMPORARY_DEMO_POSITION_CREATED', 'HrPosition', Number(position.id), {
      code: positionCode,
      authorizedHeadcount: 12,
      enforcementMode: 'STRICT',
      source: seedSource,
    }, transaction);
  } else {
    assertValue(Number(position.designationId), input.designationId, 'designation', positionCode);
    assertValue(Number(position.departmentId), input.departmentId, 'department', positionCode);
    assertValue(Number(position.academicUnitId), input.facultyId, 'faculty', positionCode);
    assertValue(Number(position.gradeId), input.gradeId, 'grade', positionCode);
    assertValue(Number(position.sanctionedHeadcount), 12, 'authorized headcount', positionCode);
    assertValue(position.status, 'APPROVED', 'status', positionCode);
    assertValue(position.enforcementMode, 'STRICT', 'enforcement mode', positionCode);
  }
  return position;
}

async function ensureDemoEmployee(
  person: DemoEmployee,
  departmentId: number,
  transaction: Transaction,
): Promise<InstanceType<typeof HrEmployee>> {
  let employee = await HrEmployee.findOne({ where: { employeeNumber: person.employeeNumber }, transaction });
  const registry = await EmployeeNumberRegistry.findOne({ where: { employeeNumber: person.employeeNumber }, transaction });
  if (registry && (!employee || Number(registry.employeeId) !== Number(employee.id))) {
    throw new Error(`${person.employeeNumber} is already registered to another or missing employee.`);
  }

  if (!employee) {
    const conflictingEmail = await HrEmployee.findOne({ where: { officialEmail: person.officialEmail }, transaction });
    if (conflictingEmail) throw new Error(`${person.officialEmail} already belongs to another employee.`);
    employee = await HrEmployee.create({
      employeeNumber: person.employeeNumber,
      category: 'FACULTY',
      employmentType: 'PERMANENT',
      status: 'ACTIVE',
      firstName: person.firstName,
      lastName: person.lastName,
      fullName: person.fullName,
      nationality: 'PK',
      isForeignNational: false,
      gender: 'OTHER',
      maritalStatus: 'SINGLE',
      officialEmail: person.officialEmail,
      primaryDepartmentId: departmentId,
      joiningDate: appointmentStartDate,
    }, { transaction });
    await EmployeeNumberRegistry.create({
      employeeNumber: person.employeeNumber,
      employeeId: Number(employee.id),
      status: 'ASSIGNED',
      issuedAt: new Date(),
      issuedBy: null,
    }, { transaction });
    await HrEmployeeStatusHistory.create({
      employeeId: Number(employee.id),
      fromStatus: 'CANDIDATE',
      toStatus: 'ACTIVE',
      effectiveDate: appointmentStartDate,
      reason: `Temporary fictional CSE staffing fixture (${seedSource}); not a real employee record.`,
      changedBy: null,
    }, { transaction });
    await audit(null, 'HR_TEMPORARY_DEMO_EMPLOYEE_CREATED', 'HrEmployee', Number(employee.id), {
      employeeNumber: person.employeeNumber,
      source: seedSource,
    }, transaction);
  } else {
    assertValue(employee.firstName, person.firstName, 'first name', person.employeeNumber);
    assertValue(employee.lastName, person.lastName, 'last name', person.employeeNumber);
    assertValue(employee.fullName, person.fullName, 'full name', person.employeeNumber);
    assertValue(employee.officialEmail?.toLowerCase(), person.officialEmail, 'official email', person.employeeNumber);
    assertValue(employee.category, 'FACULTY', 'category', person.employeeNumber);
    assertValue(employee.employmentType, 'PERMANENT', 'employment type', person.employeeNumber);
    assertValue(employee.status, 'ACTIVE', 'status', person.employeeNumber);
    assertValue(Number(employee.primaryDepartmentId), departmentId, 'department assignment', person.employeeNumber);
    if (employee.userId != null) throw new Error(`${person.employeeNumber} unexpectedly has a login account; no records were changed.`);
  }
  return employee;
}

async function ensureAppointment(input: {
  employeeId: number;
  positionId: number;
  designationId: number;
  departmentId: number;
  facultyId: number;
  gradeId: number;
  employeeNumber: string;
}, transaction: Transaction): Promise<InstanceType<typeof HrAppointment>> {
  const existing = await HrAppointment.findAll({
    where: { employeeId: input.employeeId, positionId: input.positionId },
    transaction,
  });
  if (existing.length > 1) throw new Error(`${input.employeeNumber} has duplicate appointments for ${positionCode}.`);
  if (existing.length === 1) {
    const appointment = existing[0]!;
    assertValue(appointment.status, 'ACTIVE', 'appointment status', input.employeeNumber);
    assertValue(appointment.employmentType, 'PERMANENT', 'appointment employment type', input.employeeNumber);
    assertValue(Number(appointment.designationId), input.designationId, 'appointment designation', input.employeeNumber);
    assertValue(Number(appointment.departmentId), input.departmentId, 'appointment department', input.employeeNumber);
    assertValue(Number(appointment.academicUnitId), input.facultyId, 'appointment faculty', input.employeeNumber);
    assertValue(Number(appointment.gradeId), input.gradeId, 'appointment grade', input.employeeNumber);
    return appointment;
  }

  const otherAppointments = await HrAppointment.findAll({
    where: { employeeId: input.employeeId, status: { [Op.notIn]: ['ENDED', 'CANCELLED'] } },
    transaction,
  });
  if (otherAppointments.length) {
    throw new Error(`${input.employeeNumber} already has another non-ended appointment; no duplicate appointment was created.`);
  }

  const appointment = await HrAppointment.create({
    employeeId: input.employeeId,
    positionId: input.positionId,
    designationId: input.designationId,
    departmentId: input.departmentId,
    academicUnitId: input.facultyId,
    gradeId: input.gradeId,
    employmentType: 'PERMANENT',
    startDate: appointmentStartDate,
    status: 'ACTIVE',
    workingPattern: 'FULL_TIME',
    weeklyHours: 40,
    isPrimary: true,
    createdBy: null,
    approvedBy: null,
    approvedAt: null,
    eligibilityResult: {
      temporaryDemo: true,
      source: seedSource,
      note: 'Fictional headcount fixture; this is not a real qualification evaluation or appointment approval.',
    },
  }, { transaction });
  await audit(null, 'HR_TEMPORARY_DEMO_APPOINTMENT_CREATED', 'HrAppointment', Number(appointment.id), {
    employeeNumber: input.employeeNumber,
    positionCode,
    source: seedSource,
  }, transaction);
  return appointment;
}

export async function seedTemporaryCseStaffing(): Promise<{
  databaseName: string;
  positionId: number;
  positionCode: string;
  departmentId: number;
  facultyId: number;
  designationId: number;
  gradeId: number;
  authorizedHeadcount: number;
  filledCount: number;
  reservedCount: number;
  availableHeadcount: number;
  employees: Array<{ id: number; employeeNumber: string; appointmentId: number }>;
}> {
  await assertConfiguredDatabase();
  return sequelize.transaction(async (transaction) => {
    const department = await Department.findOne({ where: { code: departmentCode, isActive: true }, transaction });
    const faculty = await AcademicUnit.findOne({ where: { code: facultyCode, isActive: true }, transaction });
    if (!department || !faculty || Number(department.academicUnitId) !== Number(faculty.id)) {
      throw new Error('The active CSE→FIT organization relationship is missing or inconsistent; no staffing data was created.');
    }

    const grade = await ensureGrade(transaction);
    const designation = await ensureDesignation(Number(grade.id), transaction);
    const position = await ensurePosition({
      designationId: Number(designation.id),
      departmentId: Number(department.id),
      facultyId: Number(faculty.id),
      gradeId: Number(grade.id),
    }, transaction);
    const employees: Array<{ id: number; employeeNumber: string; appointmentId: number }> = [];
    for (const person of demoEmployees) {
      const employee = await ensureDemoEmployee(person, Number(department.id), transaction);
      const appointment = await ensureAppointment({
        employeeId: Number(employee.id),
        positionId: Number(position.id),
        designationId: Number(designation.id),
        departmentId: Number(department.id),
        facultyId: Number(faculty.id),
        gradeId: Number(grade.id),
        employeeNumber: person.employeeNumber,
      }, transaction);
      employees.push({
        id: Number(employee.id),
        employeeNumber: person.employeeNumber,
        appointmentId: Number(appointment.id),
      });
    }

    const headcount = await getPositionHeadcountSnapshot(
      Number(position.id),
      Number(position.sanctionedHeadcount),
      transaction,
    );
    if (headcount.filledCount !== demoEmployees.length) {
      throw new Error(`Expected ${demoEmployees.length} active demo appointments for ${positionCode}; found ${headcount.filledCount}.`);
    }
    return {
      databaseName: 'campus_management',
      positionId: Number(position.id),
      positionCode,
      departmentId: Number(department.id),
      facultyId: Number(faculty.id),
      designationId: Number(designation.id),
      gradeId: Number(grade.id),
      ...headcount,
      employees,
    };
  });
}
