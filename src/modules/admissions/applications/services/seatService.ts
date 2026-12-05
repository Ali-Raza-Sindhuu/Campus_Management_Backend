import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { ProgramAdmissionSession } from '../../../../models/index.js';
import { AdmissionSeatAllocation, AdmissionSeatEvent, AdmissionWaitlistEntry, ProgramSeatQuota, type Row } from '../../student-records/models/admissionManagement.js';
import { todayIso } from './admissionContext.js';

/**
 * Seat management. A seat is HELD when an offer is issued, CONFIRMED at enrollment approval and RELEASED when the offer is
 * declined, expires, is withdrawn or the application is rejected/withdrawn. Legacy rows without an OPEN_MERIT quota retain
 * the implicit remainder; setup-created rows use the explicit OPEN_MERIT quota as their source.
 */
export const OPEN_QUOTA = 'OPEN_MERIT';
export class SeatUnavailableError extends Error { constructor(public quotaCode: string, public waitlistEnabled: boolean) { super(`No seat is available in the ${quotaCode} quota`); } }
export class SeatLedgerMismatchError extends Error {
  constructor(public offeringId: number, public quotaCode: string, public allocationCount: number, public ledgerCount: number) {
    super(`Seat ledger does not reconcile for offering ${offeringId}, quota ${quotaCode}: allocations=${allocationCount}, ledger=${ledgerCount}.`);
  }
}

export interface QuotaAvailability { quotaCode: string; reserved: number; used: number; available: number; released?: boolean }
export interface SeatAvailability { totalSeats: number; used: number; available: number; quotas: QuotaAvailability[]; open: QuotaAvailability }

export async function appendSeatEvent(input: {
  offeringId: number;
  quotaCode: string;
  eventType: 'OFFERED' | 'CONFIRMED' | 'RELEASED' | 'PROMOTED' | 'CONVERTED_TO_OPEN_MERIT' | 'DEFERRED_OUT' | 'DEFERRED_IN';
  seatDelta: number;
  eventKey: string;
  transaction: Transaction;
  applicationId?: number | null;
  allocationId?: number | null;
  offerId?: number | null;
  causedByEventId?: number | null;
  actorId?: number | null;
  quantity?: number;
  metadata?: Record<string, unknown> | null;
}): Promise<Row> {
  const existing = await AdmissionSeatEvent.findOne({
    where: { eventKey: input.eventKey },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (existing) return existing;
  return AdmissionSeatEvent.create({
    programAdmissionSessionId: input.offeringId,
    quotaCode: input.quotaCode,
    eventType: input.eventType,
    seatDelta: input.seatDelta,
    eventKey: input.eventKey,
    applicationId: input.applicationId ?? null,
    allocationId: input.allocationId ?? null,
    offerId: input.offerId ?? null,
    causedByEventId: input.causedByEventId ?? null,
    actorId: input.actorId ?? null,
    quantity: input.quantity ?? 1,
    metadata: input.metadata ?? null,
    createdAt: new Date(),
  }, { transaction: input.transaction });
}

export async function seatAvailability(offeringId: number, transaction?: Transaction, today: string = todayIso(), meritRound?: number): Promise<SeatAvailability> {
  const offering = await ProgramAdmissionSession.findByPk(offeringId, { transaction });
  if (!offering) throw new Error('Programme offering not found');
  const quotas = await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: offeringId }, transaction });
  const allocations = await AdmissionSeatAllocation.findAll({ where: { programAdmissionSessionId: offeringId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, attributes: ['quotaCode'], transaction });
  const ledgerRows = await sequelize.query<{ quotaCode: string; used: number | string }>(
    `SELECT quota_code AS quotaCode, COALESCE(SUM(seat_delta), 0) AS used
       FROM admission_seat_events
      WHERE program_admission_session_id = :offeringId
      GROUP BY quota_code`,
    { replacements: { offeringId }, type: QueryTypes.SELECT, transaction },
  );
  const allocationCounts = new Map<string, number>();
  for (const row of allocations) allocationCounts.set(row.quotaCode, (allocationCounts.get(row.quotaCode) ?? 0) + 1);
  const usedBy = new Map<string, number>(ledgerRows.map((row) => [row.quotaCode, Number(row.used)]));
  const quotaCodes = new Set([...allocationCounts.keys(), ...usedBy.keys()]);
  for (const code of quotaCodes) {
    const allocationCount = allocationCounts.get(code) ?? 0;
    const ledgerCount = usedBy.get(code) ?? 0;
    if (allocationCount !== ledgerCount) throw new SeatLedgerMismatchError(offeringId, code, allocationCount, ledgerCount);
  }
  const openQuota = quotas.find((quota) => quota.quotaCode === OPEN_QUOTA);
  const nonOpenQuotas = quotas.filter((quota) => quota.quotaCode !== OPEN_QUOTA);
  const reservedTotal = nonOpenQuotas.reduce((total, quota) => total + Number(quota.seats), 0);
  let released = 0;
  const quotaRows: QuotaAvailability[] = nonOpenQuotas.map((quota) => {
    const used = usedBy.get(quota.quotaCode) ?? 0; const reserved = Number(quota.seats);
    const releaseByDate = quota.releaseUnusedFrom != null && today >= String(quota.releaseUnusedFrom);
    const releaseByRound = meritRound != null && quota.releaseAfterRound != null && meritRound >= Number(quota.releaseAfterRound);
    const releasing = quota.unusedSeatsPolicy === 'RELEASE_TO_OPEN' && (releaseByDate || releaseByRound);
    if (releasing) released += Math.max(0, reserved - used);
    return { quotaCode: quota.quotaCode, reserved, used, released: Boolean(releasing), available: releasing ? 0 : Math.max(0, reserved - used) };
  });
  const usedOpen = usedBy.get(OPEN_QUOTA) ?? 0;
  const openCapacity = Math.max(0, (openQuota ? Number(openQuota.seats) : offering.availableSeats - reservedTotal) + released);
  const used = [...usedBy.values()].reduce((total, count) => total + count, 0);
  return { totalSeats: offering.availableSeats, used, available: Math.max(0, offering.availableSeats - used), quotas: quotaRows, open: { quotaCode: OPEN_QUOTA, reserved: openCapacity, used: usedOpen, available: Math.max(0, openCapacity - usedOpen) } };
}

export async function holdSeat(input: {
  applicationId: number;
  offeringId: number;
  quotaCode: string;
  offerId: number | null;
  transaction: Transaction;
  eventType?: 'OFFERED' | 'PROMOTED' | 'DEFERRED_IN';
  eventKey?: string;
  causedByEventId?: number | null;
  actorId?: number | null;
}): Promise<Row> {
  const { transaction } = input;
  const offering = await ProgramAdmissionSession.findByPk(input.offeringId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!offering) throw new Error('Programme offering not found');
  const existing = await AdmissionSeatAllocation.findOne({ where: { applicationId: input.applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing && existing.status !== 'RELEASED' && existing.programAdmissionSessionId === input.offeringId) { if (input.offerId) await existing.update({ sourceOfferId: input.offerId }, { transaction }); return existing; }
  if (input.quotaCode !== OPEN_QUOTA) {
    const quotaRow = await ProgramSeatQuota.findOne({
      where: { programAdmissionSessionId: input.offeringId, quotaCode: input.quotaCode },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!quotaRow) throw new Error(`Admission category ${input.quotaCode} is not configured for this offering`);
  }
  const availability = await seatAvailability(input.offeringId, transaction);
  let quotaCode = input.quotaCode;
  let quota = quotaCode === OPEN_QUOTA ? availability.open : availability.quotas.find((item) => item.quotaCode === quotaCode);
  if (!quota && quotaCode !== OPEN_QUOTA) throw new Error(`Admission category ${quotaCode} is not configured for this offering`);
  // After a quota's release date its unused seats belong to the open pool, so its applicants compete there.
  if (quota?.released) { quotaCode = OPEN_QUOTA; quota = availability.open; }
  if (!quota || availability.available <= 0 || quota.available <= 0) throw new SeatUnavailableError(input.quotaCode, offering.waitlistEnabled);
  const now = new Date();
  let allocation: Row;
  if (existing) {
    await existing.update({ programAdmissionSessionId: input.offeringId, quotaCode, status: 'HELD', sourceOfferId: input.offerId, heldAt: now, confirmedAt: null, releasedAt: null, releaseReason: null }, { transaction });
    allocation = existing;
  } else {
    allocation = await AdmissionSeatAllocation.create({ applicationId: input.applicationId, programAdmissionSessionId: input.offeringId, quotaCode, status: 'HELD', sourceOfferId: input.offerId, heldAt: now }, { transaction });
  }
  const eventType = input.eventType ?? 'OFFERED';
  await appendSeatEvent({
    offeringId: input.offeringId,
    quotaCode,
    applicationId: input.applicationId,
    allocationId: Number(allocation.id),
    offerId: input.offerId,
    eventType,
    seatDelta: 1,
    eventKey: input.eventKey ?? `allocation:${allocation.id}:${eventType.toLowerCase()}:${now.toISOString()}`,
    causedByEventId: input.causedByEventId,
    actorId: input.actorId,
    transaction,
    metadata: { source: eventType === 'PROMOTED' ? 'waitlist' : eventType === 'DEFERRED_IN' ? 'deferral' : 'offer' },
  });
  return allocation;
}

export async function confirmSeat(applicationId: number, transaction: Transaction, actorId: number | null = null): Promise<Row | null> {
  const row = await AdmissionSeatAllocation.findOne({ where: { applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  if (!row || row.status === 'RELEASED') return null;
  if (row.status === 'HELD') {
    const confirmedAt = new Date();
    await row.update({ status: 'CONFIRMED', confirmedAt }, { transaction });
    await appendSeatEvent({
      offeringId: row.programAdmissionSessionId,
      quotaCode: row.quotaCode,
      applicationId,
      allocationId: Number(row.id),
      offerId: row.sourceOfferId,
      eventType: 'CONFIRMED',
      seatDelta: 0,
      eventKey: `allocation:${row.id}:confirmed:${new Date(row.heldAt).toISOString()}`,
      actorId,
      transaction,
      metadata: { confirmedAt: confirmedAt.toISOString() },
    });
  }
  return row;
}

export async function releaseSeat(
  applicationId: number,
  reason: string,
  transaction: Transaction,
  actorId: number | null = null,
  options: { ledgerEventType?: 'RELEASED' | 'DEFERRED_OUT'; releaseReason?: 'DECLINED' | 'EXPIRED' | 'WITHDRAWN' | 'REJECTED' | 'CANCELLED' | 'REPLACED' | 'OTHER' | 'DEFERRED'; eventKey?: string } = {},
): Promise<{ offeringId: number; quotaCode: string; event: Row } | null> {
  const row = await AdmissionSeatAllocation.findOne({ where: { applicationId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, transaction, lock: transaction.LOCK.UPDATE });
  if (!row) return null;
  const releasedAt = new Date();
  await row.update({ status: 'RELEASED', releasedAt, releaseReason: options.releaseReason ?? reason }, { transaction });
  const event = await appendSeatEvent({
    offeringId: row.programAdmissionSessionId,
    quotaCode: row.quotaCode,
    applicationId,
    allocationId: Number(row.id),
    offerId: row.sourceOfferId,
    eventType: options.ledgerEventType ?? 'RELEASED',
    seatDelta: -1,
    eventKey: options.eventKey ?? `allocation:${row.id}:released:${new Date(row.heldAt).toISOString()}`,
    actorId,
    transaction,
    metadata: { reason, releasedAt: releasedAt.toISOString() },
  });
  return { offeringId: row.programAdmissionSessionId, quotaCode: row.quotaCode, event };
}

/** Appends an application to an explicitly enabled operational queue in first-come order. */
export async function addToWaitlist(input: { applicationId: number; offeringId: number; quotaCode: string; meritScore: number | null; addedBy: number | null; remarks?: string; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const existing = await AdmissionWaitlistEntry.findOne({ where: { applicationId: input.applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing && existing.status === 'ACTIVE') return existing;
  const active = await AdmissionWaitlistEntry.findAll({ where: { programAdmissionSessionId: input.offeringId, quotaCode: input.quotaCode, status: 'ACTIVE' }, order: [['rankPosition', 'ASC']], transaction });
  const position = active.length + 1;
  const values = { applicationId: input.applicationId, programAdmissionSessionId: input.offeringId, quotaCode: input.quotaCode, rankPosition: position, meritScore: input.meritScore, status: 'ACTIVE', addedBy: input.addedBy, promotedOfferId: null, meritRunId: null, meritListEntryId: null, remarks: input.remarks ?? null };
  if (existing) { await existing.update(values, { transaction }); return existing; }
  return AdmissionWaitlistEntry.create(values, { transaction });
}

export async function removeFromWaitlist(applicationId: number, status: 'REMOVED' | 'PROMOTED' | 'EXPIRED' | 'SKIPPED', transaction: Transaction, offerId: number | null = null): Promise<void> {
  const entry = await AdmissionWaitlistEntry.findOne({ where: { applicationId, status: 'ACTIVE' }, transaction, lock: transaction.LOCK.UPDATE });
  if (!entry) return;
  await entry.update({ status, promotedOfferId: offerId }, { transaction });
  const behind = await AdmissionWaitlistEntry.findAll({ where: { programAdmissionSessionId: entry.programAdmissionSessionId, quotaCode: entry.quotaCode, status: 'ACTIVE', rankPosition: { [Op.gt]: entry.rankPosition } }, transaction });
  for (const row of behind) await row.update({ rankPosition: row.rankPosition - 1 }, { transaction });
}

/** The next waitlisted application that could take a freed seat: the same quota first, then the open quota. */
export async function nextWaitlisted(offeringId: number, quotaCode: string, transaction: Transaction): Promise<Row | null> {
  const availability = await seatAvailability(offeringId, transaction);
  if (availability.available <= 0) return null;
  const candidates: string[] = [quotaCode]; if (quotaCode !== OPEN_QUOTA) candidates.push(OPEN_QUOTA);
  for (const code of candidates) {
    const room = code === OPEN_QUOTA ? availability.open.available : availability.quotas.find((quota) => quota.quotaCode === code)?.available ?? 0;
    if (room <= 0) continue;
    const entry = await AdmissionWaitlistEntry.findOne({ where: { programAdmissionSessionId: offeringId, quotaCode: code, status: 'ACTIVE' }, order: [['rankPosition', 'ASC']], transaction, lock: transaction.LOCK.UPDATE });
    if (entry) return entry;
  }
  return null;
}
