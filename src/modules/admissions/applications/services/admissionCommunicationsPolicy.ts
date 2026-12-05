export function withinQuietHours(input: {
  now: Date;
  start: string | null;
  end: string | null;
  timeZone: string;
}): boolean {
  if (!input.start || !input.end) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: input.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(input.now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  const current = hour * 60 + minute;
  const [startHour, startMinute] = input.start.split(':').map(Number);
  const [endHour, endMinute] = input.end.split(':').map(Number);
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  if (start === end) return true;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

export function nextOutsideQuietHours(input: {
  now: Date;
  start: string | null;
  end: string | null;
  timeZone: string;
}): Date {
  const next = new Date(input.now);
  for (let minute = 0; minute <= 24 * 60; minute += 1) {
    if (!withinQuietHours({ ...input, now: next })) return next;
    next.setTime(next.getTime() + 60_000);
  }
  throw new Error('Unable to find the end of the configured quiet-hours interval.');
}

export function communicationAllowed(input: {
  essential: boolean;
  optedIn: boolean;
}): boolean {
  return input.essential || input.optedIn;
}

export function communicationRetryAt(now: Date, attempts: number): Date {
  const delayMinutes = Math.min(60, 2 ** Math.max(0, attempts));
  return new Date(now.getTime() + delayMinutes * 60_000);
}

export function appointmentHasCapacity(capacity: number, bookedCount: number): boolean {
  return Number.isInteger(capacity) && capacity > 0 && bookedCount < capacity;
}

export function retentionEligible(input: {
  status: string;
  statusChangedAt: Date;
  now: Date;
  retentionDays: number;
}): boolean {
  if (!['REJECTED', 'WITHDRAWN'].includes(input.status) || input.retentionDays < 0) return false;
  return input.statusChangedAt.getTime() + input.retentionDays * 86_400_000 <= input.now.getTime();
}

export function referralCode(value: string): string {
  return value.trim().toUpperCase();
}

export function retentionAccountIds(accountIds: number[], limit = 500): number[] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Retention account limit must be a positive integer.');
  return [...new Set(accountIds)].sort((left, right) => left - right).slice(0, limit);
}
