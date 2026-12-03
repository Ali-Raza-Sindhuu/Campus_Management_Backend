import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrLeaveType,
  HrLeavePolicy,
  HrLeaveRequest,
  HrHoliday,
  HrShift,
  HrAttendance,
  HrEmployeeShift,
  HrAttendanceRegularization,
} from '../models/attendance.js';
import { HrEmployee } from '../../people/models/employee.js';
import { Op, QueryTypes } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { applyForLeave, approveLeaveRequest, getEmployeeLeaveBalance } from '../services/leaveService.js';
import { determineAttendanceStatus } from '../services/attendanceEngine.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';

// ---- LEAVE TYPES & POLICIES ----
export async function listLeaveTypesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrLeaveType.findAll({ order: [['name', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createLeaveTypeHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(120),
      isPaid: z.boolean().optional(),
      requiresDocument: z.boolean().optional(),
      genderRestriction: z.enum(['ANY', 'FEMALE', 'MALE']).optional(),
      allowsHalfDay: z.boolean().optional(),
      maxConsecutiveDays: z.number().int().positive().optional(),
      countsWeekends: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const type = await HrLeaveType.create(data);
  created(response, 'Leave type created', type.toJSON());
}

export async function listLeavePoliciesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrLeavePolicy.findAll({ order: [['effectiveFrom', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

// ---- LEAVE BALANCES & REQUESTS ----
export async function getLeaveBalanceHandler(request: Request, response: Response): Promise<void> {
  const employeeId = Number(request.query.employeeId);
  const leaveTypeId = Number(request.query.leaveTypeId);
  if (!employeeId || !leaveTypeId) {
    throw new HrError('employeeId and leaveTypeId are required', 400);
  }

  const balance = await getEmployeeLeaveBalance(employeeId, leaveTypeId);
  ok(response, 'OK', { employeeId, leaveTypeId, balance });
}

export async function listLeaveRequestsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await HrLeaveRequest.findAll({ where, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createLeaveRequestHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      leaveTypeId: z.number().int().positive(),
      startDate: z.string().date(),
      endDate: z.string().date(),
      halfDayPart: z.enum(['NONE', 'FIRST_HALF', 'SECOND_HALF']).optional(),
      reason: z.string().min(3),
      substituteEmployeeId: z.number().int().positive().nullable().optional(),
    }).strict(),
    request.body
  );

  const result = await applyForLeave(data, request.authenticatedUser?.id ?? null);
  created(response, 'Leave request submitted', result);
}

export async function approveLeaveRequestHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const result = await approveLeaveRequest(id, request.authenticatedUser?.id ?? null);
  ok(response, 'Leave request approved', result);
}

// ---- HOLIDAYS & SHIFTS ----
export async function listHolidaysHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrHoliday.findAll({ order: [['holidayDate', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createHolidayHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      holidayDate: z.string().date(),
      name: z.string().min(1).max(150),
      holidayType: z.enum(['PUBLIC', 'UNIVERSITY', 'RELIGIOUS']).optional(),
      appliesTo: z.enum(['ALL', 'FACULTY', 'STAFF']).optional(),
    }).strict(),
    request.body
  );

  const holiday = await HrHoliday.create(data);
  created(response, 'Holiday created', holiday.toJSON());
}

export async function listShiftsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrShift.findAll();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createShiftHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(120),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      graceMinutes: z.number().int().min(0).optional(),
      lateAfterMinutes: z.number().int().min(0).optional(),
      halfDayAfterMinutes: z.number().int().min(0).optional(),
      weeklyOff: z.array(z.number().int().min(1).max(7)).optional(),
    }).strict(),
    request.body
  );

  const shift = await HrShift.create(data);
  created(response, 'Shift created', shift.toJSON());
}

// ---- ATTENDANCE LOGGING ----
export async function recordAttendanceHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      attendanceDate: z.string().date(),
      checkIn: z.string().optional(),
      checkOut: z.string().optional(),
      remarks: z.string().optional(),
    }).strict(),
    request.body
  );

  const employee = await HrEmployee.findByPk(data.employeeId);
  if (!employee) throw new HrError('Employee not found', 404);
  if (['SEPARATED', 'RETIRED', 'ARCHIVED'].includes(String(employee.status))) throw new HrError('Attendance cannot be recorded for an inactive employee', 409);
  const locked = await sequelize.query<{ id: number }>(`SELECT r.id FROM hr_payroll_runs r JOIN hr_payroll_periods p ON p.id = r.period_id WHERE r.status IN ('LOCKED','PAID') AND p.period_start <= :attendanceDate AND p.period_end >= :attendanceDate LIMIT 1`, { replacements: { attendanceDate: data.attendanceDate }, type: QueryTypes.SELECT });
  if (locked[0]) throw new HrError('Attendance edits are rejected after the payroll period is locked', 409);
  const shiftAssignment = await HrEmployeeShift.findOne({ where: { employeeId: data.employeeId, effectiveFrom: { [Op.lte]: data.attendanceDate }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: data.attendanceDate } }] }, order: [['effectiveFrom', 'DESC']] });
  const shift = shiftAssignment ? await HrShift.findByPk(shiftAssignment.shiftId) : null;
  const statusRes = determineAttendanceStatus(data.checkIn ?? null, data.checkOut ?? null, {
    startTime: shift?.startTime ?? '09:00',
    endTime: shift?.endTime ?? '17:00',
    graceMinutes: shift?.graceMinutes ?? 15,
    lateAfterMinutes: shift?.lateAfterMinutes ?? 30,
    halfDayAfterMinutes: shift?.halfDayAfterMinutes ?? 120,
  });

  const [row] = await HrAttendance.findOrBuild({
    where: { employeeId: data.employeeId, attendanceDate: data.attendanceDate },
  });

  await row.update({
    checkIn: data.checkIn ?? null,
    checkOut: data.checkOut ?? null,
    status: statusRes.status,
    workedMinutes: statusRes.workedMinutes,
    lateMinutes: statusRes.lateMinutes,
    remarks: data.remarks ?? null,
    source: 'MANUAL',
  });

  ok(response, 'Attendance recorded', row.toJSON());
}

export async function listAttendanceHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await HrAttendance.findAll({ where, order: [['attendanceDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function listRegularizationsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const rows = await HrAttendanceRegularization.findAll({
    where: employeeId ? { employeeId } : {},
    order: [['attendanceDate', 'DESC']],
  });
  ok(response, 'Attendance regularization requests retrieved', rows.map((row) => row.toJSON()));
}

export async function createRegularizationHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    employeeId: z.number().int().positive(),
    attendanceDate: z.string().date(),
    requestedCheckIn: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    requestedCheckOut: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
    reason: z.string().trim().min(3).max(2000),
  }).strict(), request.body);
  const transaction = await sequelize.transaction();
  let row: Awaited<ReturnType<typeof HrAttendanceRegularization.create>>;
  try {
    const employee = await HrEmployee.findByPk(data.employeeId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!employee) throw new HrError('Employee not found', 404);
    const existing = await HrAttendanceRegularization.findOne({
      where: { employeeId: data.employeeId, attendanceDate: data.attendanceDate, status: 'PENDING' },
      transaction,
    });
    if (existing) throw new HrError('A pending regularization request already exists for this employee and date', 409);
    row = await HrAttendanceRegularization.create({ ...data, status: 'PENDING' }, { transaction });
    await audit(request.authenticatedUser?.id ?? null, 'HR_ATTENDANCE_REGULARIZATION_REQUESTED', 'HrAttendanceRegularization', row.id as number, { employeeId: data.employeeId, attendanceDate: data.attendanceDate }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  created(response, 'Attendance regularization submitted', row.toJSON());
}

export async function decideRegularizationHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { decision } = parseBody(z.object({ decision: z.enum(['APPROVED', 'REJECTED']) }).strict(), request.body);
  const transaction = await sequelize.transaction();
  try {
    const row = await HrAttendanceRegularization.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new HrError('Regularization request not found', 404);
    if (row.status !== 'PENDING') throw new HrError('Regularization request has already been decided', 409);
    if (decision === 'APPROVED') {
      const employeeId = Number(row.employeeId);
      const checkIn = row.requestedCheckIn as string | null;
      const checkOut = row.requestedCheckOut as string | null;
      const result = determineAttendanceStatus(checkIn, checkOut, { startTime: '09:00', endTime: '17:00', graceMinutes: 15, lateAfterMinutes: 30, halfDayAfterMinutes: 120 });
      const [attendance] = await HrAttendance.findOrBuild({
        where: { employeeId, attendanceDate: row.attendanceDate as string },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      await attendance.update({
        checkIn,
        checkOut,
        status: result.status,
        workedMinutes: result.workedMinutes,
        lateMinutes: result.lateMinutes,
        remarks: `Regularization ${id} approved`,
        source: 'MANUAL',
      }, { transaction });
    }
    await row.update({ status: decision, decidedBy: request.authenticatedUser?.id ?? null }, { transaction });
    await audit(request.authenticatedUser?.id ?? null, 'HR_ATTENDANCE_REGULARIZATION_DECIDED', 'HrAttendanceRegularization', id, { decision }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  const decidedRow = await HrAttendanceRegularization.findByPk(id);
  if (!decidedRow) throw new HrError('Regularization request disappeared after its decision', 500);
  ok(response, `Attendance regularization ${decision.toLowerCase()}`, decidedRow.toJSON());
}
