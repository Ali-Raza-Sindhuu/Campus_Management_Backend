export type AttendanceStatus =
  | 'PRESENT'
  | 'ABSENT'
  | 'LATE'
  | 'HALF_DAY'
  | 'ON_LEAVE'
  | 'HOLIDAY'
  | 'WEEKLY_OFF';

export interface ShiftDefinition {
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  graceMinutes: number;
  lateAfterMinutes: number;
  halfDayAfterMinutes: number;
}

function timeToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

export function determineAttendanceStatus(
  checkIn: string | null,
  checkOut: string | null,
  shift: ShiftDefinition
): { status: AttendanceStatus; workedMinutes: number; lateMinutes: number } {
  if (!checkIn) {
    return { status: 'ABSENT', workedMinutes: 0, lateMinutes: 0 };
  }

  const shiftStart = timeToMinutes(shift.startTime);
  const inMinutes = timeToMinutes(checkIn);
  const outMinutes = checkOut ? timeToMinutes(checkOut) : inMinutes;
  const workedMinutes = Math.max(0, outMinutes - inMinutes);

  const lateMinutes = Math.max(0, inMinutes - (shiftStart + shift.graceMinutes));

  let status: AttendanceStatus = 'PRESENT';
  if (inMinutes > shiftStart + shift.halfDayAfterMinutes) {
    status = 'HALF_DAY';
  } else if (inMinutes > shiftStart + shift.lateAfterMinutes) {
    status = 'LATE';
  }

  return { status, workedMinutes, lateMinutes };
}
