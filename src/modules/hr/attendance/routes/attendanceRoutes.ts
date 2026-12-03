import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listLeaveTypesHandler,
  createLeaveTypeHandler,
  listLeavePoliciesHandler,
  getLeaveBalanceHandler,
  listLeaveRequestsHandler,
  createLeaveRequestHandler,
  approveLeaveRequestHandler,
  listHolidaysHandler,
  createHolidayHandler,
  listShiftsHandler,
  createShiftHandler,
  recordAttendanceHandler,
  listAttendanceHandler,
  listRegularizationsHandler,
  createRegularizationHandler,
  decideRegularizationHandler,
} from '../controllers/attendanceController.js';

const router = Router();

// Leave Types & Policies
router.get('/admin/hr/leave/types', requireAuth, enforcePasswordChange, requirePermission('hr.leave.config'), listLeaveTypesHandler);
router.post('/admin/hr/leave/types', requireAuth, enforcePasswordChange, requirePermission('hr.leave.config'), createLeaveTypeHandler);
router.get('/admin/hr/leave/policies', requireAuth, enforcePasswordChange, requirePermission('hr.leave.config'), listLeavePoliciesHandler);

// Leave Balances & Requests
router.get('/admin/hr/leave/balance', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getLeaveBalanceHandler);
router.get('/admin/hr/leave/requests', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listLeaveRequestsHandler);
router.post('/admin/hr/leave/requests', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), createLeaveRequestHandler);
router.post('/admin/hr/leave/requests/:id/approve', requireAuth, enforcePasswordChange, requirePermission('hr.leave.approve.hr'), approveLeaveRequestHandler);

// Holidays & Shifts
router.get('/admin/hr/holidays', requireAuth, enforcePasswordChange, requirePermission('hr.holiday.manage'), listHolidaysHandler);
router.post('/admin/hr/holidays', requireAuth, enforcePasswordChange, requirePermission('hr.holiday.manage'), createHolidayHandler);
router.get('/admin/hr/shifts', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.manage'), listShiftsHandler);
router.post('/admin/hr/shifts', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.manage'), createShiftHandler);

// Attendance
router.post('/admin/hr/attendance/record', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.manage'), recordAttendanceHandler);
router.get('/admin/hr/attendance', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.read'), listAttendanceHandler);
router.get('/admin/hr/attendance/regularizations', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.read'), listRegularizationsHandler);
router.post('/admin/hr/attendance/regularizations', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.manage'), createRegularizationHandler);
router.post('/admin/hr/attendance/regularizations/:id/decision', requireAuth, enforcePasswordChange, requirePermission('hr.attendance.manage'), decideRegularizationHandler);

export default router;
