export type OfferConditionStatus = 'NONE' | 'CONDITIONAL' | 'CONFIRMED' | 'REVOKED';

export function offerConditionStatus(statuses: string[]): OfferConditionStatus {
  if (!statuses.length) return 'NONE';
  if (statuses.some((status) => status === 'FAILED' || status === 'EXPIRED')) return 'REVOKED';
  if (statuses.some((status) => status === 'PENDING' || status === 'SUBMITTED')) return 'CONDITIONAL';
  return 'CONFIRMED';
}

export function deferralRequestIsAllowed(input: {
  requestDeadline: string | null;
  today: string;
  requestCount: number;
  maximumRequests: number;
  acceptedOffer: boolean;
}): { allowed: boolean; reason?: string } {
  if (!input.requestDeadline || input.requestDeadline < input.today) return { allowed: false, reason: 'The deferral request deadline is absent or has passed.' };
  if (input.requestCount >= input.maximumRequests) return { allowed: false, reason: 'The maximum number of deferral requests for this cycle has been reached.' };
  if (!input.acceptedOffer) return { allowed: false, reason: 'An accepted offer is required before requesting a deferral.' };
  return { allowed: true };
}

export function deferralFitsWindow(sourceStart: string, targetStart: string, maximumMonths: number): boolean {
  const source = new Date(`${sourceStart}T00:00:00.000Z`);
  const target = new Date(`${targetStart}T00:00:00.000Z`);
  if (!Number.isFinite(source.getTime()) || !Number.isFinite(target.getTime()) || target <= source || maximumMonths < 1) return false;
  const day = source.getUTCDate();
  source.setUTCDate(1);
  source.setUTCMonth(source.getUTCMonth() + maximumMonths);
  const lastDay = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + 1, 0)).getUTCDate();
  source.setUTCDate(Math.min(day, lastDay));
  return target <= source;
}

export function refereeInvitationState(input: {
  status: 'PENDING' | 'SUBMITTED' | 'EXPIRED';
  expiresAt: Date;
  now: Date;
}): 'PENDING' | 'SUBMITTED' | 'EXPIRED' {
  if (input.status === 'SUBMITTED' || input.status === 'EXPIRED') return input.status;
  return input.expiresAt <= input.now ? 'EXPIRED' : 'PENDING';
}

export function refereeReminderDue(input: {
  status: 'PENDING' | 'SUBMITTED' | 'EXPIRED';
  expiresAt: Date;
  now: Date;
  windowMs: number;
}): boolean {
  return input.status === 'PENDING'
    && input.expiresAt > input.now
    && input.expiresAt.getTime() <= input.now.getTime() + input.windowMs;
}

export function deferralSeatLedgerEvents(deferralId: number) {
  return {
    source: { eventType: 'DEFERRED_OUT' as const, seatDelta: -1 as const, eventKey: `deferral:${deferralId}:seat-out` },
    target: { eventType: 'DEFERRED_IN' as const, seatDelta: 1 as const, eventKey: `deferral:${deferralId}:seat-in` },
  };
}
