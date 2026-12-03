import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HrAppointment, HrProbation, HrLetter, HrRoleAssignment } from '../models/appointments.js';
import { HrEmployee } from '../../people/models/employee.js';
import { HrPosition, HrDesignation } from '../../people/models/foundation.js';
import { evaluateEmployeeEligibility } from '../../recruitment/services/eligibilityService.js';
import { getFilledCount } from '../../people/services/orgService.js';
import { changeEmployeeStatus } from '../../people/services/employeeService.js';
import { loadSettings } from '../../access/services/settingsService.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

export async function createAppointment(
  input: {
    employeeId: number;
    positionId?: number | null;
    designationId: number;
    departmentId?: number | null;
    academicUnitId?: number | null;
    officeId?: number | null;
    gradeId?: number | null;
    employmentType: string;
    startDate: string;
    endDate?: string | null;
    probationEndDate?: string | null;
    reportingManagerEmployeeId?: number | null;
    workingPattern?: 'FULL_TIME' | 'PART_TIME' | 'HOURLY';
    weeklyHours?: number | null;
    isPrimary?: boolean;
  },
  actorUserId: number | null,
  transaction?: Transaction
): Promise<any> {
  const create = async (t: Transaction) => {
    const designation = await HrDesignation.findByPk(input.designationId, { transaction: t });
    if (!designation) throw new HrError('Designation not found', 404);

    let eligibilityResult: any = null;
    if (designation.academicRank) {
      try {
        const evalRes = await evaluateEmployeeEligibility(input.employeeId, designation.academicRank as string, 'GENERAL', t);
        eligibilityResult = evalRes.result;
      } catch (error) {
        if (!(error instanceof HrError) || error.status !== 404) throw error;
      }
    }

    if (input.positionId) {
      const position = await HrPosition.findByPk(input.positionId, { transaction: t, lock: t.LOCK.UPDATE });
      if (position) {
        const filled = await getFilledCount(position.id as number, t);
        if (filled >= Number(position.sanctionedHeadcount ?? 0) && position.enforcementMode === 'STRICT') {
          throw new HrError(`Position ${position.code} is already fully filled (${filled}/${position.sanctionedHeadcount})`, 409);
        }
      }
    }

    const appointment = await HrAppointment.create({
      ...input,
      status: 'DRAFT',
      createdBy: actorUserId,
      eligibilityResult,
    }, { transaction: t });

    await audit(actorUserId, 'HR_APPOINTMENT_CREATED', 'HrAppointment', appointment.id as number, { employeeId: input.employeeId }, t);

    return appointment.toJSON();
  };
  return transaction ? create(transaction) : sequelize.transaction(create);
}

export async function approveAppointment(
  appointmentId: number,
  actorUserId: number | null,
  overrideReason?: string
): Promise<any> {
  return sequelize.transaction(async (t: Transaction) => {
    const apt = await HrAppointment.findByPk(appointmentId, { transaction: t });
    if (!apt) throw new HrError('Appointment not found', 404);

    if (apt.status !== 'DRAFT' && apt.status !== 'PENDING_APPROVAL') {
      throw new HrError(`Cannot approve appointment in status ${apt.status}`, 409);
    }

    // Separation of duties
    const settings = await loadSettings(t);
    if (!settings.allowSelfApproval && apt.createdBy && apt.createdBy === actorUserId) {
      throw new HrError('Approver must be different from the creator (separation of duties)', 403);
    }

    // Check position strict headcount limit
    if (apt.positionId) {
      const position = await HrPosition.findByPk(apt.positionId, { transaction: t });
      if (position) {
        const filled = await getFilledCount(position.id as number, t);
        if (filled >= (position.sanctionedHeadcount as number) && (position as any).enforcementMode === 'STRICT') {
          throw new HrError(`Cannot approve: position ${position.code} headcount exceeded`, 409);
        }
      }
    }

    // Check strict eligibility if failed
    if (apt.eligibilityResult && (apt.eligibilityResult as any).overall === 'FAIL') {
      if (!apt.overrideId && !overrideReason) {
        throw new HrError('Eligibility evaluation failed for academic rank. Override required to approve.', 409);
      }
    }

    await apt.update(
      {
        status: 'ACTIVE',
        approvedBy: actorUserId,
        approvedAt: new Date(),
      },
      { transaction: t }
    );

    // Side effect: Activate employee status
    const employee = await HrEmployee.findByPk(apt.employeeId, { transaction: t });
    if (employee && employee.status === 'ONBOARDING') {
      await changeEmployeeStatus(employee.id as number, 'ACTIVE', apt.startDate as string, 'Appointment approved & activated', actorUserId, t);
    }

    // Create probation record if probation period exists
    if (apt.probationEndDate) {
      await HrProbation.create(
        {
          appointmentId: apt.id,
          startDate: apt.startDate,
          endDate: apt.probationEndDate,
          status: 'RUNNING',
        },
        { transaction: t }
      );
    }

    // Issue initial appointment letter snapshot
    const letterNumber = `LTR-APT-${apt.id}-${Date.now().toString().slice(-4)}`;
    await HrLetter.create(
      {
        employeeId: apt.employeeId,
        letterType: 'APPOINTMENT',
        letterNumber,
        subject: 'Appointment Letter',
        bodyHtml: `<h1>Appointment Letter</h1><p>Dear ${employee?.fullName ?? 'Employee'}, you have been appointed to position.</p>`,
        data: { appointmentId: apt.id, startDate: apt.startDate },
        status: 'ISSUED',
        issuedBy: actorUserId,
        issuedAt: new Date(),
      },
      { transaction: t }
    );

    await audit(actorUserId, 'HR_APPOINTMENT_APPROVED', 'HrAppointment', apt.id as number, { employeeId: apt.employeeId }, t);

    return apt.toJSON();
  });
}

export async function syncRoleAssignment(
  assignmentId: number,
  _actorUserId: number | null
): Promise<void> {
  const assignment = await HrRoleAssignment.findByPk(assignmentId);
  if (!assignment) return;

  const { roleType, scopeType, scopeId, employeeId, status } = assignment;

  if (roleType === 'HEAD_OF_DEPARTMENT' && scopeType === 'DEPARTMENT' && scopeId) {
    const headEmployeeId = status === 'ACTIVE' ? employeeId : null;
    await sequelize.query(
      'UPDATE departments SET head_employee_id = :headEmployeeId, updated_at = NOW() WHERE id = :deptId',
      { replacements: { headEmployeeId, deptId: scopeId }, type: QueryTypes.UPDATE }
    );
  }

  if (roleType === 'DEAN' && scopeType === 'ACADEMIC_UNIT' && scopeId) {
    const emp = await HrEmployee.findByPk(employeeId as number);
    const headUserId = status === 'ACTIVE' ? emp?.userId ?? null : null;
    await sequelize.query(
      'UPDATE academic_units SET head_user_id = :headUserId, updated_at = NOW() WHERE id = :unitId',
      { replacements: { headUserId, unitId: scopeId }, type: QueryTypes.UPDATE }
    );
  }
}
