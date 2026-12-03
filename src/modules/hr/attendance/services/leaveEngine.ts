import { eachDay, isoWeekday } from '../../people/services/dates.js';

export interface LeaveLedgerEntry {
  entryType: 'ACCRUAL' | 'USAGE' | 'ADJUSTMENT' | 'CARRY_FORWARD' | 'EXPIRY' | 'ENCASHMENT' | 'REVERSAL';
  days: number;
}

export function calculateLeaveBalance(entries: LeaveLedgerEntry[]): number {
  return entries.reduce((total, entry) => {
    switch (entry.entryType) {
      case 'ACCRUAL':
      case 'CARRY_FORWARD':
      case 'REVERSAL':
        return total + Number(entry.days);
      case 'USAGE':
      case 'EXPIRY':
      case 'ENCASHMENT':
        return total - Math.abs(Number(entry.days));
      case 'ADJUSTMENT':
        return total + Number(entry.days); // signed
      default:
        return total;
    }
  }, 0);
}

export function calculateWorkingDays(
  startDate: string,
  endDate: string,
  holidayDates: Set<string>,
  weeklyOffDays: number[] = [6, 7] // 6 = Saturday, 7 = Sunday
): number {
  const days = eachDay(startDate, endDate);
  let count = 0;
  for (const day of days) {
    const weekday = isoWeekday(day);
    if (!weeklyOffDays.includes(weekday) && !holidayDates.has(day)) {
      count += 1;
    }
  }
  return count;
}
