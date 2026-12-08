import { A, define } from '../../people/models/define.js';

export const HrLeaveType = define('HrLeaveType', 'hr_leave_types', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(120, false),
  isPaid: A.bool(true),
  requiresDocument: A.bool(false),
  genderRestriction: A.en(['ANY', 'FEMALE', 'MALE'], false, 'ANY'),
  allowsHalfDay: A.bool(true),
  maxConsecutiveDays: A.uint(),
  countsWeekends: A.bool(false),
  isActive: A.bool(true),
});

export const HrLeavePolicy = define('HrLeavePolicy', 'hr_leave_policies', {
  id: A.id,
  leaveTypeId: A.uint(false),
  employeeCategory: A.str(40),
  employmentType: A.str(40),
  entitlementDays: A.dec('entitlementDays', 5, 2, false),
  accrualMethod: A.en(['ANNUAL_GRANT', 'MONTHLY', 'NONE'], false, 'ANNUAL_GRANT'),
  accrualPerPeriod: A.dec('accrualPerPeriod', 5, 2),
  carryForwardMax: A.dec('carryForwardMax', 5, 2),
  carryForwardExpiryMonths: A.uint(),
  encashable: A.bool(false),
  encashmentMaxDays: A.dec('encashmentMaxDays', 5, 2),
  minNoticeDays: A.uint(),
  probationAllowed: A.bool(false),
  approvalSteps: A.json('approvalSteps'),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
});

export const HrLeaveLedger = define('HrLeaveLedger', 'hr_leave_ledger', {
  id: A.id,
  employeeId: A.uint(false),
  leaveTypeId: A.uint(false),
  entryType: A.en(['ACCRUAL', 'USAGE', 'ADJUSTMENT', 'CARRY_FORWARD', 'EXPIRY', 'ENCASHMENT', 'REVERSAL']),
  days: A.dec('days', 6, 2, false),
  periodYear: A.uint(false),
  effectiveDate: A.date(false),
  referenceType: A.str(60),
  referenceId: A.uint(),
  notes: A.text(),
  createdBy: A.uint(),
});
export const HrLeaveBalance = define('HrLeaveBalance', 'hr_leave_balances', {
  id: A.id,
  employeeId: A.uint(false),
  leaveTypeId: A.uint(false),
  balanceDays: A.dec('balanceDays', 10, 2, false, 0),
});

export const HrLeaveRequest = define('HrLeaveRequest', 'hr_leave_requests', {
  id: A.id,
  employeeId: A.uint(false),
  leaveTypeId: A.uint(false),
  startDate: A.date(false),
  endDate: A.date(false),
  halfDayPart: A.en(['NONE', 'FIRST_HALF', 'SECOND_HALF'], false, 'NONE'),
  days: A.dec('days', 5, 2, false),
  reason: A.text(false),
  documentId: A.uint(),
  status: A.en(['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'RECALLED'], false, 'DRAFT'),
  currentStep: A.uint(false, 1),
  substituteEmployeeId: A.uint(),
  teachingConflict: A.json('teachingConflict'),
});

export const HrLeaveApproval = define('HrLeaveApproval', 'hr_leave_approvals', {
  id: A.id,
  requestId: A.uint(false),
  step: A.uint(false, 1),
  approverUserId: A.uint(false),
  decision: A.en(['APPROVED', 'REJECTED']),
  notes: A.text(),
  decidedAt: A.dt(false),
});

export const HrHoliday = define('HrHoliday', 'hr_holidays', {
  id: A.id,
  holidayDate: A.date(false),
  name: A.str(150, false),
  holidayType: A.en(['PUBLIC', 'UNIVERSITY', 'RELIGIOUS'], false, 'PUBLIC'),
  appliesTo: A.en(['ALL', 'FACULTY', 'STAFF'], false, 'ALL'),
});

export const HrShift = define('HrShift', 'hr_shifts', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(120, false),
  startTime: A.str(10, false),
  endTime: A.str(10, false),
  graceMinutes: A.uint(false, 15),
  lateAfterMinutes: A.uint(false, 30),
  halfDayAfterMinutes: A.uint(false, 120),
  weeklyOff: A.json('weeklyOff'),
});

export const HrEmployeeShift = define('HrEmployeeShift', 'hr_employee_shifts', {
  id: A.id,
  employeeId: A.uint(false),
  shiftId: A.uint(false),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
});

export const HrAttendance = define('HrAttendance', 'hr_attendance', {
  id: A.id,
  employeeId: A.uint(false),
  attendanceDate: A.date(false),
  checkIn: A.str(10),
  checkOut: A.str(10),
  status: A.en(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'ON_LEAVE', 'HOLIDAY', 'WEEKLY_OFF'], false, 'PRESENT'),
  source: A.en(['MANUAL', 'IMPORT'], false, 'MANUAL'),
  workedMinutes: A.uint(false, 0),
  lateMinutes: A.uint(false, 0),
  leaveRequestId: A.uint(),
  remarks: A.str(255),
});

export const HrAttendanceImport = define('HrAttendanceImport', 'hr_attendance_imports', {
  id: A.id,
  fileName: A.str(255, false),
  totalRows: A.uint(false, 0),
  acceptedRows: A.uint(false, 0),
  rejectedRows: A.uint(false, 0),
  rejected: A.json('rejected'),
  status: A.en(['COMPLETED', 'FAILED'], false, 'COMPLETED'),
  importedBy: A.uint(),
});
export const HrAttendanceImportRow = define('HrAttendanceImportRow', 'hr_attendance_import_rows', { id: A.id, importId: A.uint(false), rowNumber: A.uint(false), employeeId: A.uint(), attendanceDate: A.str(10), status: A.str(20), checkIn: A.str(10), checkOut: A.str(10), errors: A.json('errors'), resultStatus: A.en(['VALID', 'INVALID', 'IMPORTED'], false, 'VALID') });

export const HrAttendanceRegularization = define('HrAttendanceRegularization', 'hr_attendance_regularizations', {
  id: A.id,
  employeeId: A.uint(false),
  attendanceDate: A.date(false),
  requestedCheckIn: A.str(10),
  requestedCheckOut: A.str(10),
  reason: A.text(false),
  status: A.en(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'),
  decidedBy: A.uint(),
});

export const HrTeachingAttendance = define('HrTeachingAttendance', 'hr_teaching_attendance', {
  id: A.id,
  sectionInstructorId: A.uint(false),
  sessionDate: A.date(false),
  held: A.bool(true),
  makeupForDate: A.date(),
  durationMinutes: A.uint(false, 90),
  recordedBy: A.uint(),
  notes: A.text(),
});
