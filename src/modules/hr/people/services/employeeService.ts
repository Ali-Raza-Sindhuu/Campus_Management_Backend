import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HrEmployee, HrEmployeeCondition, HrEmployeeStatusHistory, HrForeignDetails } from '../models/employee.js';
import { generateEmployeeNumber } from './employeeNumberService.js';
import { validateTransition, type EmployeeStatus } from './employeeStatusEngine.js';
import { normalizeCnic } from '../../access/services/privacy.js';
import { generateForeignConditions } from '../../recruitment/services/foreignConditionsEngine.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { todayIso } from './dates.js';

export interface CreateEmployeeInput {
  firstName: string;
  middleName?: string | null;
  lastName: string;
  fatherOrHusbandName?: string | null;
  category: 'FACULTY' | 'ADMINISTRATIVE' | 'TECHNICAL' | 'SUPPORT' | 'MANAGEMENT';
  employmentType?: 'PERMANENT' | 'TENURE_TRACK' | 'CONTRACT' | 'VISITING' | 'ADJUNCT' | 'PART_TIME' | 'PROBATION' | 'INTERN';
  gender?: 'MALE' | 'FEMALE' | 'OTHER' | null;
  dateOfBirth?: string | null;
  nationality?: string;
  isForeignNational?: boolean;
  cnic?: string | null;
  passportNumber?: string | null;
  maritalStatus?: 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED' | null;
  bloodGroup?: string | null;
  personalEmail?: string | null;
  personalPhone?: string | null;
  officialEmail?: string | null;
  primaryDepartmentId?: number | null;
  primaryOfficeId?: number | null;
  reportingManagerEmployeeId?: number | null;
  joiningDate?: string | null;
  employeeTypeId?: number | null;
  designationId?: number | null;
  orgUnitId?: number | null;
  canTeach?: boolean;
  canAdvise?: boolean;
  canSupervise?: boolean;
  canServeOnCommittees?: boolean;
  subjectAreas?: string[] | null;
  notes?: string | null;
}

export async function assertReportingManagerChain(employeeId: number | null | undefined, managerId: number | null | undefined, transaction?: Transaction): Promise<void> {
  if (!managerId) return;
  if (employeeId && employeeId === managerId) throw new HrError('An employee cannot report to themselves', 422);
  const seen = new Set<number>(); let current = managerId;
  while (current) { if (seen.has(current)) throw new HrError('Reporting line cycle detected', 409); seen.add(current); const [row] = await sequelize.query<{ id: number; reporting_manager_employee_id: number | null }>('SELECT id,reporting_manager_employee_id FROM hr_employees WHERE id=:id', { replacements: { id: current }, type: QueryTypes.SELECT, transaction }); if (!row) throw new HrError('Reporting manager not found', 404); if (employeeId && Number(row.id) === employeeId) throw new HrError('Reporting line cycle detected', 409); current = row.reporting_manager_employee_id ? Number(row.reporting_manager_employee_id) : 0; }
}

export async function createEmployee(
  input: CreateEmployeeInput,
  actorUserId: number | null,
  transaction?: Transaction
): Promise<{ employee: any; warnings: string[] }> {
  const warnings: string[] = [];
  const normalizedCnic = input.cnic ? normalizeCnic(input.cnic) : null;

  await assertReportingManagerChain(null, input.reportingManagerEmployeeId, transaction);

  if (input.cnic && !normalizedCnic) {
    throw new HrError('Invalid CNIC format. Expected 13 digits.', 400);
  }

  // Check duplicate active CNIC
  if (normalizedCnic) {
    const [existing] = await sequelize.query<{ id: number; employee_number: string }>(
      'SELECT id, employee_number FROM hr_employees WHERE cnic_active_key = :cnic LIMIT 1',
      { replacements: { cnic: normalizedCnic }, type: QueryTypes.SELECT, transaction }
    );
    if (existing) {
      throw new HrError(`An active employee with CNIC already exists (${existing.employee_number})`, 409);
    }

    // Check admission applicants/students advisory warning
    const hasStudentRecords = await sequelize.getQueryInterface().tableExists('student_admission_records');
    if (hasStudentRecords) {
      const [studentRecord] = await sequelize.query<{ id: number }>(
        'SELECT id FROM student_admission_records WHERE cnic = :cnic LIMIT 1',
        { replacements: { cnic: normalizedCnic }, type: QueryTypes.SELECT, transaction }
      );
      if (studentRecord) {
        warnings.push('A student admission record with this CNIC already exists in the system.');
      }
    }
  }

  const create = async (t: Transaction) => {
    // Generate employee number
    let deptCode: string | null = null;
    if (input.primaryDepartmentId) {
      const [dept] = await sequelize.query<{ code: string }>(
        'SELECT code FROM departments WHERE id = :id',
        { replacements: { id: input.primaryDepartmentId }, type: QueryTypes.SELECT, transaction: t }
      );
      deptCode = dept?.code ?? null;
    }

    const { employeeNumber } = await generateEmployeeNumber(
      {
        category: input.category,
        departmentCode: deptCode,
        date: input.joiningDate ?? todayIso(),
        issuedBy: actorUserId,
      },
      t
    );

    const fullName = [input.firstName, input.middleName, input.lastName].filter(Boolean).join(' ').trim();
    const isForeign = input.isForeignNational ?? (input.nationality && input.nationality !== 'PK');

    const employee = await HrEmployee.create(
      {
        employeeNumber,
        category: input.category,
        employmentType: input.employmentType ?? 'CONTRACT',
        status: 'ONBOARDING',
        firstName: input.firstName,
        middleName: input.middleName ?? null,
        lastName: input.lastName,
        fullName,
        fatherOrHusbandName: input.fatherOrHusbandName ?? null,
        gender: input.gender ?? null,
        dateOfBirth: input.dateOfBirth ?? null,
        nationality: input.nationality ?? 'PK',
        isForeignNational: !!isForeign,
        cnic: normalizedCnic,
        cnicActiveKey: normalizedCnic,
        passportNumber: input.passportNumber ?? null,
        maritalStatus: input.maritalStatus ?? null,
        bloodGroup: input.bloodGroup ?? null,
        personalEmail: input.personalEmail ?? null,
        personalPhone: input.personalPhone ?? null,
        officialEmail: input.officialEmail ?? null,
        primaryDepartmentId: input.primaryDepartmentId ?? null,
        primaryOfficeId: input.primaryOfficeId ?? null,
        reportingManagerEmployeeId: input.reportingManagerEmployeeId ?? null,
        joiningDate: input.joiningDate ?? null,
        employeeTypeId: input.employeeTypeId ?? null,
        designationId: input.designationId ?? null,
        orgUnitId: input.orgUnitId ?? input.primaryOfficeId ?? null,
        canTeach: input.canTeach ?? false,
        canAdvise: input.canAdvise ?? false,
        canSupervise: input.canSupervise ?? false,
        canServeOnCommittees: input.canServeOnCommittees ?? false,
        subjectAreas: input.subjectAreas ?? null,
        notes: input.notes ?? null,
        createdBy: actorUserId,
        updatedBy: actorUserId,
      },
      { transaction: t }
    );

    // Initial status history
    await HrEmployeeStatusHistory.create(
      {
        employeeId: employee.id,
        fromStatus: 'CANDIDATE',
        toStatus: 'ONBOARDING',
        effectiveDate: todayIso(),
        reason: 'Initial creation',
        changedBy: actorUserId,
      },
      { transaction: t }
    );

    // Foreign national auto conditions
    if (isForeign) {
      await HrForeignDetails.create(
        {
          employeeId: employee.id,
          passportNumber: input.passportNumber ?? null,
        },
        { transaction: t }
      );

      const conditions = generateForeignConditions(input.joiningDate);
      for (const cond of conditions) {
        await HrEmployeeCondition.create(
          {
            employeeId: employee.id,
            conditionType: cond.conditionType,
            title: cond.title,
            requiredBefore: cond.requiredBefore,
            deadline: cond.deadline,
            status: 'PENDING',
            autoGenerated: true,
          },
          { transaction: t }
        );
      }
    }

    await audit(actorUserId, 'HR_EMPLOYEE_CREATED', 'HrEmployee', employee.id as number, { employeeNumber, category: input.category }, t);

    return { employee: employee.toJSON(), warnings };
  };
  return transaction ? create(transaction) : sequelize.transaction(create);
}

export async function changeEmployeeStatus(
  employeeId: number,
  newStatus: EmployeeStatus,
  effectiveDate: string,
  reason: string | null,
  actorUserId: number | null,
  transaction?: Transaction
): Promise<any> {
  const change = async (t: Transaction) => {
    const employee = await HrEmployee.findByPk(employeeId, { transaction: t });
    if (!employee) throw new HrError('Employee not found', 404);

    const currentStatus = employee.status as EmployeeStatus;
    const check = validateTransition(currentStatus, newStatus);
    if (!check.allowed) {
      throw new HrError(check.reason ?? 'Invalid status transition', 409);
    }

    const updates: Record<string, any> = {
      status: newStatus,
      updatedBy: actorUserId,
    };

    // If changing to separated/retired/archived, clear cnic_active_key and deactivate login user
    if (['SUSPENDED', 'NOTICE', 'SEPARATED', 'RETIRED', 'ARCHIVED'].includes(newStatus)) {
      updates.cnicActiveKey = null;
      if (employee.userId) {
        await sequelize.query('UPDATE users SET is_active = 0 WHERE id = :userId', {
          replacements: { userId: employee.userId },
          type: QueryTypes.UPDATE,
          transaction: t,
        });
        await sequelize.query('DELETE FROM auth_sessions WHERE user_id = :userId', {
          replacements: { userId: employee.userId },
          type: QueryTypes.DELETE,
          transaction: t,
        });
        await sequelize.query("UPDATE teachers_user SET account_status = 'INACTIVE' WHERE employee_id = :employeeId", { replacements: { employeeId }, type: QueryTypes.UPDATE, transaction: t });
      }
    } else if (newStatus === 'ACTIVE') {
      // Re-assert active key if CNIC exists
      if (employee.cnic) {
        updates.cnicActiveKey = employee.cnic;
      }
      if (employee.userId) {
        await sequelize.query('UPDATE users SET is_active = 1 WHERE id = :userId', {
          replacements: { userId: employee.userId },
          type: QueryTypes.UPDATE,
          transaction: t,
        });
        await sequelize.query("UPDATE teachers_user SET account_status = 'ACTIVE' WHERE employee_id = :employeeId", { replacements: { employeeId }, type: QueryTypes.UPDATE, transaction: t });
      }
    }

    await employee.update(updates, { transaction: t });

    await HrEmployeeStatusHistory.create(
      {
        employeeId: employee.id,
        fromStatus: currentStatus,
        toStatus: newStatus,
        effectiveDate,
        reason,
        changedBy: actorUserId,
      },
      { transaction: t }
    );

    await audit(actorUserId, 'HR_EMPLOYEE_STATUS_CHANGED', 'HrEmployee', employee.id as number, { from: currentStatus, to: newStatus, effectiveDate, reason }, t);

    return employee.toJSON();
  };
  return transaction ? change(transaction) : sequelize.transaction(change);
}

export async function rehireEmployee(
  previousEmployeeId: number,
  input: CreateEmployeeInput,
  actorUserId: number | null
): Promise<{ employee: any; warnings: string[] }> {
  const previous = await HrEmployee.findByPk(previousEmployeeId);
  if (!previous) throw new HrError('Previous employee record not found', 404);
  if (!['SEPARATED', 'RETIRED', 'ARCHIVED'].includes(previous.status as string)) {
    throw new HrError('Cannot rehire an employee who is not separated or retired', 409);
  }

  const result = await createEmployee(input, actorUserId);
  await HrEmployee.update(
    { previousEmployeeId },
    { where: { id: result.employee.id } }
  );
  result.employee.previousEmployeeId = previousEmployeeId;
  return result;
}
