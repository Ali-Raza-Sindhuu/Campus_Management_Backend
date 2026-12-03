import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import {
  HrLeaveType,
  HrLeaveLedger,
  HrLeaveBalance,
  HrLeaveRequest,
  HrHoliday,
} from '../models/attendance.js';
import { calculateLeaveBalance, calculateWorkingDays } from './leaveEngine.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { todayIso } from '../../people/services/dates.js';

export async function getEmployeeLeaveBalance(
  employeeId: number,
  leaveTypeId: number
): Promise<number> {
  const entries = await HrLeaveLedger.findAll({
    where: { employeeId, leaveTypeId },
  });

  return calculateLeaveBalance(
    entries.map((e) => ({
      entryType: e.entryType as any,
      days: Number(e.days),
    }))
  );
}

export async function applyForLeave(
  input: {
    employeeId: number;
    leaveTypeId: number;
    startDate: string;
    endDate: string;
    halfDayPart?: 'NONE' | 'FIRST_HALF' | 'SECOND_HALF';
    reason: string;
    substituteEmployeeId?: number | null;
  },
  _actorUserId: number | null
): Promise<any> {
  const leaveType = await HrLeaveType.findByPk(input.leaveTypeId);
  if (!leaveType) throw new HrError('Leave type not found', 404);

  // Calculate working days
  const holidays = await HrHoliday.findAll();
  const holidaySet = new Set(holidays.map((h) => h.holidayDate as string));
  let days = calculateWorkingDays(input.startDate, input.endDate, holidaySet);

  if (input.halfDayPart && input.halfDayPart !== 'NONE') {
    if (!leaveType.allowsHalfDay) {
      throw new HrError('Half day is not permitted for this leave type', 400);
    }
    days = 0.5;
  }

  // Check balance if paid
  if (leaveType.isPaid) {
    const currentBalance = await getEmployeeLeaveBalance(input.employeeId, input.leaveTypeId);
    if (currentBalance < days) {
      throw new HrError(`Insufficient leave balance. Available: ${currentBalance} days, Requested: ${days} days`, 409);
    }
  }

  // Check teaching conflicts
  let teachingConflict: any = null;
  const hasInstructors = await sequelize.getQueryInterface().tableExists('section_instructors');
  if (hasInstructors) {
    const rows = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM section_instructors
       WHERE employee_id = :empId AND status = 'CONFIRMED'`,
      { replacements: { empId: input.employeeId }, type: QueryTypes.SELECT }
    ).catch(() => [{ count: 0 }]);
    const row = rows[0];

    if (Number(row?.count ?? 0) > 0) {
      teachingConflict = { hasTeachingDuties: true, note: 'Employee has active course sections in this term' };
    }
  }

  const request = await HrLeaveRequest.create({
    employeeId: input.employeeId,
    leaveTypeId: input.leaveTypeId,
    startDate: input.startDate,
    endDate: input.endDate,
    halfDayPart: input.halfDayPart ?? 'NONE',
    days,
    reason: input.reason,
    substituteEmployeeId: input.substituteEmployeeId ?? null,
    status: 'SUBMITTED',
    currentStep: 1,
    teachingConflict,
  });
  await audit(_actorUserId, 'HR_LEAVE_SUBMITTED', 'HrLeaveRequest', request.id as number, { employeeId: input.employeeId, days }, undefined);

  return request.toJSON();
}

export async function approveLeaveRequest(
  requestId: number,
  actorUserId: number | null
): Promise<any> {
  return sequelize.transaction(async (t: Transaction) => {
    const req = await HrLeaveRequest.findByPk(requestId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!req) throw new HrError('Leave request not found', 404);

    if (req.status !== 'SUBMITTED') {
      throw new HrError(`Cannot approve leave request in status ${req.status}`, 409);
    }

    const [balance] = await HrLeaveBalance.findOrCreate({
      where: { employeeId: req.employeeId, leaveTypeId: req.leaveTypeId },
      defaults: { employeeId: req.employeeId, leaveTypeId: req.leaveTypeId, balanceDays: await getEmployeeLeaveBalance(req.employeeId, req.leaveTypeId) },
      transaction: t,
    });
    await balance.reload({ transaction: t, lock: t.LOCK.UPDATE });
    if (Number(balance.balanceDays) < Number(req.days)) throw new HrError(`Insufficient leave balance. Available: ${balance.balanceDays} days`, 409);
    await req.update({ status: 'APPROVED' }, { transaction: t });

    // Append to ledger (USAGE)
    const currentYear = new Date().getFullYear();
    await HrLeaveLedger.create(
      {
        employeeId: req.employeeId,
        leaveTypeId: req.leaveTypeId,
        entryType: 'USAGE',
        days: -Math.abs(Number(req.days)),
        periodYear: currentYear,
        effectiveDate: todayIso(),
        referenceType: 'HR_LEAVE_REQUEST',
        referenceId: req.id,
        notes: `Approved leave request #${req.id}`,
        createdBy: actorUserId,
      },
      { transaction: t }
    );
    await balance.update({ balanceDays: Number(balance.balanceDays) - Number(req.days) }, { transaction: t });

    await audit(actorUserId, 'HR_LEAVE_APPROVED', 'HrLeaveRequest', req.id as number, { employeeId: req.employeeId, days: req.days }, t);

    return req.toJSON();
  });
}
