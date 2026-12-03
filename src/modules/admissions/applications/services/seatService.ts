import { Op, type Transaction } from 'sequelize';
import { ProgramAdmissionSession } from '../../../../models/index.js';
import { AdmissionSeatAllocation, AdmissionWaitlistEntry, ProgramSeatQuota, type Row } from '../../student-records/models/admissionManagement.js';
import { todayIso } from './admissionContext.js';

/**
 * Seat management. A seat is HELD when an offer is issued, CONFIRMED at enrollment approval and RELEASED when the offer is
 * declined, expires, is withdrawn or the application is rejected/withdrawn. OPEN_MERIT is the implicit quota: total seats
 * minus the seats reserved for other quotas, plus unused reserved seats once a quota's release date has passed.
 */
export const OPEN_QUOTA = 'OPEN_MERIT';
export class SeatUnavailableError extends Error { constructor(public quotaCode: string, public waitlistEnabled: boolean) { super(`No seat is available in the ${quotaCode} quota`); } }

export interface QuotaAvailability { quotaCode: string; reserved: number; used: number; available: number; released?: boolean }
export interface SeatAvailability { totalSeats: number; used: number; available: number; quotas: QuotaAvailability[]; open: QuotaAvailability }

export async function seatAvailability(offeringId: number, transaction?: Transaction, today: string = todayIso()): Promise<SeatAvailability> {
  const offering = await ProgramAdmissionSession.findByPk(offeringId, { transaction });
  if (!offering) throw new Error('Programme offering not found');
  const quotas = await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: offeringId }, transaction });
  const allocations = await AdmissionSeatAllocation.findAll({ where: { programAdmissionSessionId: offeringId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, attributes: ['quotaCode'], transaction });
  const usedBy = new Map<string, number>(); for (const row of allocations) usedBy.set(row.quotaCode, (usedBy.get(row.quotaCode) ?? 0) + 1);
  const reservedTotal = quotas.reduce((total, quota) => total + Number(quota.seats), 0);
  let released = 0;
  const quotaRows: QuotaAvailability[] = quotas.map((quota) => {
    const used = usedBy.get(quota.quotaCode) ?? 0; const reserved = Number(quota.seats);
    const releasing = quota.unusedSeatsPolicy === 'RELEASE_TO_OPEN' && quota.releaseUnusedFrom && today >= String(quota.releaseUnusedFrom);
    if (releasing) released += Math.max(0, reserved - used);
    return { quotaCode: quota.quotaCode, reserved, used, released: Boolean(releasing), available: releasing ? 0 : Math.max(0, reserved - used) };
  });
  const usedOpen = usedBy.get(OPEN_QUOTA) ?? 0;
  const openCapacity = Math.max(0, offering.availableSeats - reservedTotal + released);
  const used = allocations.length;
  return { totalSeats: offering.availableSeats, used, available: Math.max(0, offering.availableSeats - used), quotas: quotaRows, open: { quotaCode: OPEN_QUOTA, reserved: openCapacity, used: usedOpen, available: Math.max(0, openCapacity - usedOpen) } };
}

export async function holdSeat(input: { applicationId: number; offeringId: number; quotaCode: string; offerId: number | null; transaction: Transaction }): Promise<Row> {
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
  if (existing) { await existing.update({ programAdmissionSessionId: input.offeringId, quotaCode, status: 'HELD', sourceOfferId: input.offerId, heldAt: now, confirmedAt: null, releasedAt: null, releaseReason: null }, { transaction }); return existing; }
  return AdmissionSeatAllocation.create({ applicationId: input.applicationId, programAdmissionSessionId: input.offeringId, quotaCode, status: 'HELD', sourceOfferId: input.offerId, heldAt: now }, { transaction });
}

export async function confirmSeat(applicationId: number, transaction: Transaction): Promise<Row | null> {
  const row = await AdmissionSeatAllocation.findOne({ where: { applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  if (!row || row.status === 'RELEASED') return null;
  if (row.status === 'HELD') await row.update({ status: 'CONFIRMED', confirmedAt: new Date() }, { transaction });
  return row;
}

export async function releaseSeat(applicationId: number, reason: string, transaction: Transaction): Promise<{ offeringId: number; quotaCode: string } | null> {
  const row = await AdmissionSeatAllocation.findOne({ where: { applicationId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, transaction, lock: transaction.LOCK.UPDATE });
  if (!row) return null;
  await row.update({ status: 'RELEASED', releasedAt: new Date(), releaseReason: reason }, { transaction });
  return { offeringId: row.programAdmissionSessionId, quotaCode: row.quotaCode };
}

/** Appends an application to an explicitly enabled operational queue in first-come order. */
export async function addToWaitlist(input: { applicationId: number; offeringId: number; quotaCode: string; meritScore: number | null; addedBy: number | null; remarks?: string; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const existing = await AdmissionWaitlistEntry.findOne({ where: { applicationId: input.applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing && existing.status === 'ACTIVE') return existing;
  const active = await AdmissionWaitlistEntry.findAll({ where: { programAdmissionSessionId: input.offeringId, quotaCode: input.quotaCode, status: 'ACTIVE' }, order: [['rankPosition', 'ASC']], transaction });
  const position = active.length + 1;
  const values = { applicationId: input.applicationId, programAdmissionSessionId: input.offeringId, quotaCode: input.quotaCode, rankPosition: position, meritScore: input.meritScore, status: 'ACTIVE', addedBy: input.addedBy, promotedOfferId: null, remarks: input.remarks ?? null };
  if (existing) { await existing.update(values, { transaction }); return existing; }
  return AdmissionWaitlistEntry.create(values, { transaction });
}

export async function removeFromWaitlist(applicationId: number, status: 'REMOVED' | 'PROMOTED' | 'EXPIRED', transaction: Transaction, offerId: number | null = null): Promise<void> {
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
