import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import { AdmissionOffer, AdmissionOfferHistory } from '../models/admissionWorkflow.js';
import {
  AdmissionLetter,
  AdmissionCondition,
  AdmissionQuotaType,
  AdmissionSeatAllocation,
  AdmissionSeatEvent,
  AdmissionSettings,
  AdmissionWaitlistEntry,
  ProgramSeatQuota,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { evaluateApplicationGate } from './gateService.js';
import { syncConditions } from './conditionService.js';
import { issueLetter, renderAdmissionLetterPdf } from './letterService.js';
import { appendSeatEvent, OPEN_QUOTA, removeFromWaitlist, seatAvailability, holdSeat } from './seatService.js';
import { createOfferLetterVersion, nextOfferNumber } from './admissionOfferService.js';

const promotableApplicationStatuses = ['VERIFIED', 'ELIGIBLE', 'WAITLISTED'];
const activeOfferStatuses = ['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'];

export class AdmissionWaitlistError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

type EligibleEntry = {
  entry: Row;
  application: AdmissionApplication;
};

type PromotionItem = {
  entryId: number;
  applicationId: number;
  quotaCode: string;
  offerId?: number;
  offerNumber?: string;
};

async function lockOffering(offeringId: number, transaction: Transaction): Promise<ProgramAdmissionSession> {
  const offering = await ProgramAdmissionSession.findByPk(offeringId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!offering) throw new AdmissionWaitlistError(404, 'Program offering not found.');
  return offering;
}

async function recordQuotaConversions(
  offeringId: number,
  actorId: number | null,
  transaction: Transaction,
  meritRound?: number,
  releaseEventId?: number,
): Promise<void> {
  const availability = await seatAvailability(offeringId, transaction, undefined, meritRound);
  const quotas = await ProgramSeatQuota.findAll({
    where: { programAdmissionSessionId: offeringId, quotaCode: { [Op.ne]: OPEN_QUOTA } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  for (const quota of quotas) {
    const state = availability.quotas.find((item) => item.quotaCode === quota.quotaCode);
    if (!state?.released) continue;
    const priorEvents = await AdmissionSeatEvent.findAll({
      where: {
        programAdmissionSessionId: offeringId,
        quotaCode: quota.quotaCode,
        eventType: 'CONVERTED_TO_OPEN_MERIT',
      },
      attributes: ['quantity'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const convertedSoFar = priorEvents.reduce((total, event) => total + Number(event.quantity), 0);
    const convertedTotal = Math.max(0, Number(quota.seats) - state.used);
    const convertedSeats = convertedTotal - convertedSoFar;
    if (convertedSeats <= 0) continue;
    await appendSeatEvent({
      offeringId,
      quotaCode: quota.quotaCode,
      eventType: 'CONVERTED_TO_OPEN_MERIT',
      seatDelta: 0,
      quantity: convertedSeats,
      eventKey: `quota-conversion:${offeringId}:${quota.quotaCode}:total:${convertedTotal}`,
      causedByEventId: releaseEventId,
      actorId,
      transaction,
      metadata: {
        convertedSeats,
        convertedTotal,
        releaseUnusedFrom: quota.releaseUnusedFrom,
        releaseAfterRound: quota.releaseAfterRound,
        meritRound: meritRound ?? null,
      },
    });
    await audit(actorId, 'ADMISSION_SEATS_CONVERTED_TO_OPEN_MERIT', 'ProgramSeatQuota', quota.id, { offeringId, convertedSeats, meritRound: meritRound ?? null }, transaction);
  }
}

async function eligibleWaitlistEntries(
  offeringId: number,
  quotaCode: string,
  excluded: Set<number>,
  transaction: Transaction,
): Promise<{ eligible: EligibleEntry | null; skipped: Array<{ entryId: number; reason: string }> }> {
  const entries = await AdmissionWaitlistEntry.findAll({
    where: { programAdmissionSessionId: offeringId, quotaCode, status: 'ACTIVE' },
    order: [['rankPosition', 'ASC'], ['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const skipped: Array<{ entryId: number; reason: string }> = [];
  for (const entry of entries) {
    const applicationId = Number(entry.applicationId);
    if (excluded.has(applicationId)) continue;
    const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) {
      skipped.push({ entryId: Number(entry.id), reason: 'Application no longer exists.' });
      continue;
    }
    if (!promotableApplicationStatuses.includes(application.applicationStatus)) {
      skipped.push({ entryId: Number(entry.id), reason: `Application status ${application.applicationStatus} is not eligible for promotion.` });
      continue;
    }
    const activeOffer = await AdmissionOffer.findOne({
      where: { applicationId, status: { [Op.in]: activeOfferStatuses } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (activeOffer) {
      skipped.push({ entryId: Number(entry.id), reason: 'Application already has an active offer.' });
      continue;
    }
    const allocation = await AdmissionSeatAllocation.findOne({
      where: { applicationId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (allocation) {
      skipped.push({ entryId: Number(entry.id), reason: 'Application already holds or confirmed a seat.' });
      continue;
    }
    const gate = await evaluateApplicationGate(applicationId, 'OFFER', transaction);
    if (!gate || (gate.strict && gate.blockers.length)) {
      skipped.push({ entryId: Number(entry.id), reason: gate?.blockers.map((blocker) => blocker.message).join('; ') || 'Application is unavailable.' });
      continue;
    }
    return { eligible: { entry, application }, skipped };
  }
  return { eligible: null, skipped };
}

async function promoteEligibleEntry(input: {
  offering: ProgramAdmissionSession;
  candidate: EligibleEntry;
  quotaCode: string;
  actorId: number | null;
  reason: string;
  transaction: Transaction;
  eventKey: string;
  causedByEventId?: number | null;
}): Promise<PromotionItem> {
  const { offering, candidate, transaction } = input;
  const availability = await seatAvailability(Number(offering.id), transaction);
  const quotaState = input.quotaCode === OPEN_QUOTA
    ? availability.open
    : availability.quotas.find((quota) => quota.quotaCode === input.quotaCode);
  if (!quotaState || quotaState.available <= 0 || availability.available <= 0) {
    throw new AdmissionWaitlistError(409, 'No seat is available for this waitlist entry.', [{ quotaCode: input.quotaCode }]);
  }
  const initialGate = await evaluateApplicationGate(candidate.application.id, 'OFFER', transaction);
  if (!initialGate) throw new AdmissionWaitlistError(404, 'Application not found.');
  if (initialGate.strict) {
    await syncConditions(candidate.application.id, input.actorId, transaction);
    const refreshedGate = await evaluateApplicationGate(candidate.application.id, 'OFFER', transaction);
    if (!refreshedGate || refreshedGate.blockers.length) {
      throw new AdmissionWaitlistError(409, 'Application is blocked from receiving a waitlist offer.', refreshedGate?.blockers.map((blocker) => ({ code: blocker.code, message: blocker.message })) ?? []);
    }
  }

  const settings = await AdmissionSettings.findByPk(1, { transaction });
  const validityDays = Number(offering.offerValidityDays) || Number(settings?.defaultOfferValidityDays) || 7;
  const validUntil = new Date(Date.now() + validityDays * 86_400_000);
  const offer = await AdmissionOffer.create({
    applicationId: candidate.application.id,
    offerNumber: await nextOfferNumber(candidate.application.admissionSessionId, transaction),
    decisionSource: 'WAITLIST',
    status: 'ISSUED',
    expiresAt: validUntil,
    validUntil,
    programAdmissionSessionId: Number(offering.id),
    quotaCode: input.quotaCode,
    issuedBy: input.actorId,
    issuedAt: new Date(),
  }, { transaction });

  const allocation = await holdSeat({
    applicationId: candidate.application.id,
    offeringId: Number(offering.id),
    quotaCode: input.quotaCode,
    offerId: offer.id,
    transaction,
    eventType: 'PROMOTED',
    eventKey: `${input.eventKey}:offer:${offer.id}`,
    causedByEventId: input.causedByEventId,
    actorId: input.actorId,
  });
  if (allocation.quotaCode !== offer.quotaCode) {
    await offer.update({ quotaCode: allocation.quotaCode }, { transaction });
  }
  await AdmissionCondition.update(
    { offerId: offer.id },
    { where: { applicationId: candidate.application.id, offerId: null }, transaction },
  );
  const offerConditions = await AdmissionCondition.findAll({ where: { offerId: offer.id }, transaction });
  if (offerConditions.some((condition) => ['FAILED', 'EXPIRED'].includes(condition.status))) {
    throw new AdmissionWaitlistError(409, 'A waitlisted applicant has an expired or failed condition.');
  }
  const hasPendingConditions = offerConditions.some((condition) => ['PENDING', 'SUBMITTED'].includes(condition.status));
  await offer.update({ conditionStatus: hasPendingConditions ? 'CONDITIONAL' : offerConditions.length ? 'CONFIRMED' : 'NONE' }, { transaction });
  await AdmissionOfferHistory.create({
    offerId: offer.id,
    previousStatus: null,
    newStatus: 'ISSUED',
    changedBy: input.actorId,
    changedAt: new Date(),
    remarks: input.reason,
  }, { transaction });
  await candidate.application.update({ offerStage: 'OFFERED', offerId: offer.id }, { transaction });
  await AdmissionApplicationEvent.create({
    applicationId: candidate.application.id,
    eventType: 'OFFER_PROMOTED_FROM_WAITLIST',
    actorId: input.actorId,
    note: input.reason,
    reasonCode: 'WAITLIST_PROMOTION',
    metadata: { offerId: offer.id, entryId: candidate.entry.id, quotaCode: allocation.quotaCode },
    occurredAt: new Date(),
  }, { transaction });
  await removeFromWaitlist(candidate.application.id, 'PROMOTED', transaction, offer.id);
  await issueLetter({
    applicationId: candidate.application.id,
    type: hasPendingConditions ? 'CONDITIONAL_OFFER' : 'OFFER',
    actorId: input.actorId,
    extra: { expiresAt: validUntil.toISOString(), promotedFromWaitlist: true, offerNumber: offer.offerNumber },
    transaction,
    offerId: offer.id,
  });
  await createOfferLetterVersion(offer.id, input.actorId, transaction, true);
  await audit(input.actorId, 'ADMISSION_WAITLIST_PROMOTED', 'AdmissionApplication', candidate.application.id, {
    offerId: offer.id,
    entryId: candidate.entry.id,
    quotaCode: allocation.quotaCode,
    reason: input.reason,
  }, transaction);
  return {
    entryId: Number(candidate.entry.id),
    applicationId: candidate.application.id,
    quotaCode: allocation.quotaCode,
    offerId: offer.id,
    offerNumber: offer.offerNumber ?? undefined,
  };
}

async function pickForRelease(
  offeringId: number,
  releasedQuotaCode: string,
  excluded: Set<number>,
  transaction: Transaction,
): Promise<{ candidate: EligibleEntry; quotaCode: string; skipped: Array<{ entryId: number; reason: string }> } | null> {
  const availability = await seatAvailability(offeringId, transaction);
  if (availability.available <= 0) return null;
  const releasedQuota = availability.quotas.find((quota) => quota.quotaCode === releasedQuotaCode);
  const buckets: Array<{ code: string; available: number }> = [];
  if (releasedQuota && !releasedQuota.released && releasedQuota.available > 0) {
    buckets.push({ code: releasedQuotaCode, available: releasedQuota.available });
  }
  if (availability.open.available > 0) buckets.push({ code: OPEN_QUOTA, available: availability.open.available });
  const allSkipped: Array<{ entryId: number; reason: string }> = [];
  for (const bucket of buckets) {
    const result = await eligibleWaitlistEntries(offeringId, bucket.code, excluded, transaction);
    allSkipped.push(...result.skipped);
    if (result.eligible) return { candidate: result.eligible, quotaCode: bucket.code, skipped: allSkipped };
  }
  return null;
}

export async function promoteFromWaitlist(input: {
  offeringId: number;
  quotaCode: string;
  actorId: number | null;
  transaction: Transaction;
  releaseEventId?: number;
}): Promise<PromotionItem | null> {
  const offering = await lockOffering(input.offeringId, input.transaction);
  await recordQuotaConversions(input.offeringId, input.actorId, input.transaction, undefined, input.releaseEventId);
  if (input.releaseEventId) {
    const prior = await AdmissionSeatEvent.findOne({
      where: { causedByEventId: input.releaseEventId, eventType: 'PROMOTED' },
      transaction: input.transaction,
    });
    if (prior?.offerId) {
      const offer = await AdmissionOffer.findByPk(prior.offerId, { transaction: input.transaction });
      if (offer) {
        const entry = await AdmissionWaitlistEntry.findOne({ where: { promotedOfferId: offer.id }, transaction: input.transaction });
        return { entryId: Number(entry?.id ?? 0), applicationId: Number(offer.applicationId), quotaCode: prior.quotaCode, offerId: offer.id, offerNumber: offer.offerNumber ?? undefined };
      }
    }
  }
  const picked = await pickForRelease(input.offeringId, input.quotaCode, new Set(), input.transaction);
  if (!picked) return null;
  const eventKey = input.releaseEventId
    ? `promotion:release:${input.releaseEventId}`
    : `promotion:offer-close:${input.offeringId}:${picked.candidate.entry.id}:${Date.now()}`;
  return promoteEligibleEntry({
    offering,
    candidate: picked.candidate,
    quotaCode: picked.quotaCode,
    actorId: input.actorId,
    reason: input.releaseEventId ? `Promoted after seat release event ${input.releaseEventId}.` : 'Promoted from the waitlist after seat release.',
    transaction: input.transaction,
    eventKey,
    causedByEventId: input.releaseEventId,
  });
}

export async function promoteWaitlistEntry(input: {
  entryId: number;
  actorId: number | null;
  reason: string;
  transaction: Transaction;
}): Promise<PromotionItem> {
  if (!input.reason.trim()) throw new AdmissionWaitlistError(422, 'A reason is required for manual promotion.');
  const initial = await AdmissionWaitlistEntry.findByPk(input.entryId, { transaction: input.transaction });
  if (!initial) throw new AdmissionWaitlistError(404, 'Waitlist entry not found.');
  const offering = await lockOffering(Number(initial.programAdmissionSessionId), input.transaction);
  await ProgramSeatQuota.findAll({
    where: { programAdmissionSessionId: offering.id },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  const entry = await AdmissionWaitlistEntry.findByPk(input.entryId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!entry || entry.status !== 'ACTIVE') throw new AdmissionWaitlistError(409, 'Waitlist entry is not active.');
  const application = await AdmissionApplication.findByPk(entry.applicationId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionWaitlistError(404, 'Application not found.');
  if (!promotableApplicationStatuses.includes(application.applicationStatus)) {
    throw new AdmissionWaitlistError(409, 'The application is not in an eligible status for promotion.');
  }
  const activeOffer = await AdmissionOffer.findOne({
    where: { applicationId: application.id, status: { [Op.in]: activeOfferStatuses } },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (activeOffer) throw new AdmissionWaitlistError(409, 'The application already has an active offer.');
  const allocation = await AdmissionSeatAllocation.findOne({
    where: { applicationId: application.id, status: { [Op.in]: ['HELD', 'CONFIRMED'] } },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (allocation) throw new AdmissionWaitlistError(409, 'The application already holds or confirmed a seat.');
  const gate = await evaluateApplicationGate(application.id, 'OFFER', input.transaction);
  if (!gate || (gate.strict && gate.blockers.length)) {
    throw new AdmissionWaitlistError(409, 'The application does not currently pass the offer eligibility checks.', (gate?.blockers ?? []).map((blocker) => ({ code: blocker.code, message: blocker.message })));
  }
  await recordQuotaConversions(Number(offering.id), input.actorId, input.transaction);
  const availability = await seatAvailability(Number(offering.id), input.transaction);
  const quotaState = entry.quotaCode === OPEN_QUOTA ? availability.open : availability.quotas.find((quota) => quota.quotaCode === entry.quotaCode);
  const effectiveQuota = quotaState?.released ? OPEN_QUOTA : entry.quotaCode;
  return promoteEligibleEntry({
    offering,
    candidate: { entry, application },
    quotaCode: effectiveQuota,
    actorId: input.actorId,
    reason: input.reason.trim(),
    transaction: input.transaction,
    eventKey: `promotion:manual:${entry.id}`,
  });
}

export async function skipWaitlistEntry(input: {
  entryId: number;
  actorId: number | null;
  reason: string;
}): Promise<Row> {
  if (!input.reason.trim()) throw new AdmissionWaitlistError(422, 'A reason is required to skip a waitlist entry.');
  const transaction = await sequelize.transaction();
  try {
    const initial = await AdmissionWaitlistEntry.findByPk(input.entryId, { transaction });
    if (!initial) throw new AdmissionWaitlistError(404, 'Waitlist entry not found.');
    await lockOffering(Number(initial.programAdmissionSessionId), transaction);
    const entry = await AdmissionWaitlistEntry.findByPk(input.entryId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!entry || entry.status !== 'ACTIVE') throw new AdmissionWaitlistError(409, 'Waitlist entry is not active.');
    await removeFromWaitlist(entry.applicationId, 'SKIPPED', transaction);
    await entry.update({
      status: 'SKIPPED',
      remarks: [entry.remarks, `Skipped: ${input.reason.trim()}`].filter(Boolean).join('\n').slice(0, 500),
    }, { transaction });
    await AdmissionApplicationEvent.create({
      applicationId: entry.applicationId,
      eventType: 'WAITLIST_SKIPPED',
      actorId: input.actorId,
      note: input.reason.trim(),
      reasonCode: 'MANUAL_WAITLIST_SKIP',
      metadata: { entryId: entry.id },
      occurredAt: new Date(),
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_WAITLIST_SKIPPED', 'AdmissionWaitlistEntry', entry.id, { reason: input.reason.trim() }, transaction);
    await transaction.commit();
    return entry;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function runWaitlistPromotion(input: {
  offeringId: number;
  quotaCode?: string;
  actorId: number | null;
  dryRun: boolean;
  meritRound?: number;
}): Promise<{
  dryRun: boolean;
  promotions: PromotionItem[];
  skipped: Array<{ entryId: number; reason: string }>;
}> {
  const transaction = await sequelize.transaction();
  let committed = false;
  try {
    const offering = await lockOffering(input.offeringId, transaction);
    await ProgramSeatQuota.findAll({
      where: { programAdmissionSessionId: offering.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!input.dryRun) await recordQuotaConversions(input.offeringId, input.actorId, transaction, input.meritRound);

    const promotions: PromotionItem[] = [];
    const skipped: Array<{ entryId: number; reason: string }> = [];
    const skippedIds = new Set<number>();
    const collectSkipped = (items: Array<{ entryId: number; reason: string }>): void => {
      for (const item of items) {
        if (skippedIds.has(item.entryId)) continue;
        skippedIds.add(item.entryId);
        skipped.push(item);
      }
    };
    const excluded = new Set<number>();
    const simulatedUsed = new Map<string, number>();
    let safety = 0;
    while (safety < 1000) {
      safety += 1;
      const availability = await seatAvailability(input.offeringId, transaction, undefined, input.meritRound);
      if (availability.available <= [...simulatedUsed.values()].reduce((sum, value) => sum + value, 0)) break;
      const quotaTypes = await AdmissionQuotaType.findAll({ order: [['priority', 'ASC']], transaction });
      const priority = new Map(quotaTypes.map((quota) => [quota.code, Number(quota.priority)]));
      const buckets = [
        ...availability.quotas
          .filter((quota) => !input.quotaCode || quota.quotaCode === input.quotaCode)
          .filter((quota) => quota.available - (simulatedUsed.get(quota.quotaCode) ?? 0) > 0)
          .sort((left, right) => (priority.get(left.quotaCode) ?? 100) - (priority.get(right.quotaCode) ?? 100))
          .map((quota) => ({ code: quota.quotaCode, available: quota.available - (simulatedUsed.get(quota.quotaCode) ?? 0) })),
        ...((!input.quotaCode
          || input.quotaCode === OPEN_QUOTA
          || availability.quotas.some((quota) => quota.quotaCode === input.quotaCode && quota.released))
          && availability.open.available - (simulatedUsed.get(OPEN_QUOTA) ?? 0) > 0
          ? [{ code: OPEN_QUOTA, available: availability.open.available - (simulatedUsed.get(OPEN_QUOTA) ?? 0) }]
          : []),
      ];
      let advanced = false;
      for (const bucket of buckets) {
        const result = await eligibleWaitlistEntries(input.offeringId, bucket.code, excluded, transaction);
        collectSkipped(result.skipped);
        if (!result.eligible) continue;
        const candidate = result.eligible;
        excluded.add(candidate.application.id);
        if (input.dryRun) {
          promotions.push({ entryId: Number(candidate.entry.id), applicationId: candidate.application.id, quotaCode: bucket.code });
          simulatedUsed.set(bucket.code, (simulatedUsed.get(bucket.code) ?? 0) + 1);
        } else {
          const item = await promoteEligibleEntry({
            offering,
            candidate,
            quotaCode: bucket.code,
            actorId: input.actorId,
            reason: 'Promoted in an administrator-triggered waitlist run.',
            transaction,
            eventKey: `promotion:run:${input.offeringId}:${candidate.entry.id}`,
          });
          promotions.push(item);
        }
        advanced = true;
        break;
      }
      if (!advanced) break;
    }
    if (safety >= 1000) throw new AdmissionWaitlistError(409, 'Promotion run exceeded the safe candidate limit.');
    if (input.dryRun) {
      await transaction.rollback();
      committed = true;
    } else {
      await audit(input.actorId, 'ADMISSION_WAITLIST_PROMOTION_RUN', 'ProgramAdmissionSession', input.offeringId, { promoted: promotions.length }, transaction);
      await transaction.commit();
      committed = true;
    }
    return { dryRun: input.dryRun, promotions, skipped };
  } catch (error) {
    if (!committed) await transaction.rollback();
    throw error;
  }
}

export async function listAdmissionWaitlist(input: {
  offeringId: number;
  quotaCode?: string;
  status?: string;
  page: number;
  pageSize: number;
}): Promise<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }> {
  const conditions = ['entry.program_admission_session_id = :offeringId'];
  const replacements: Record<string, unknown> = {
    offeringId: input.offeringId,
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  };
  if (input.quotaCode) {
    conditions.push('entry.quota_code = :quotaCode');
    replacements.quotaCode = input.quotaCode;
  }
  if (input.status) {
    conditions.push('entry.status = :status');
    replacements.status = input.status;
  }
  const where = conditions.join(' AND ');
  const [items, totals] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `SELECT entry.id, entry.application_id AS applicationId, entry.program_admission_session_id AS offeringId,
              entry.quota_code AS quotaCode, entry.rank_position AS rankPosition, entry.merit_score AS meritScore,
              entry.status, entry.remarks, entry.added_by AS addedBy, entry.promoted_offer_id AS promotedOfferId,
              entry.merit_run_id AS meritRunId, entry.merit_list_entry_id AS meritListEntryId,
              application.application_number AS applicationNumber, application.application_status AS applicationStatus,
              applicant.name AS applicantName
         FROM admission_waitlist_entries entry
         JOIN admission_applications application ON application.id = entry.application_id
         LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
        WHERE ${where}
        ORDER BY entry.quota_code, entry.rank_position, entry.id
        LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM admission_waitlist_entries entry WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function listSeatLedger(input: {
  offeringId?: number;
  quotaCode?: string;
  eventType?: string;
  page: number;
  pageSize: number;
}): Promise<{ items: Row[]; total: number; page: number; pageSize: number }> {
  const where: Record<string, unknown> = {};
  if (input.offeringId) where.programAdmissionSessionId = input.offeringId;
  if (input.quotaCode) where.quotaCode = input.quotaCode;
  if (input.eventType) where.eventType = input.eventType;
  const { count, rows } = await AdmissionSeatEvent.findAndCountAll({
    where,
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { items: rows, total: count, page: input.page, pageSize: input.pageSize };
}

export async function reconcileSeatLedger(offeringId?: number): Promise<{
  items: Array<{ offeringId: number; quotaCode: string; allocationCount: number; ledgerCount: number; difference: number }>;
  hasDifferences: boolean;
}> {
  const items = await sequelize.query<{
    offeringId: number;
    quotaCode: string;
    allocationCount: number | string;
    ledgerCount: number | string;
  }>(
    `SELECT seat_scope.program_admission_session_id AS offeringId,
            seat_scope.quota_code AS quotaCode,
            COALESCE(allocations.allocation_count, 0) AS allocationCount,
            COALESCE(events.ledger_count, 0) AS ledgerCount
       FROM (
         SELECT program_admission_session_id, quota_code FROM admission_seat_allocations
         UNION
         SELECT program_admission_session_id, quota_code FROM admission_seat_events
       ) seat_scope
       LEFT JOIN (
         SELECT program_admission_session_id, quota_code, COUNT(*) AS allocation_count
           FROM admission_seat_allocations
          WHERE status IN ('HELD', 'CONFIRMED')
          GROUP BY program_admission_session_id, quota_code
       ) allocations
         ON allocations.program_admission_session_id = seat_scope.program_admission_session_id
        AND allocations.quota_code = seat_scope.quota_code
       LEFT JOIN (
         SELECT program_admission_session_id, quota_code, SUM(seat_delta) AS ledger_count
           FROM admission_seat_events
          GROUP BY program_admission_session_id, quota_code
       ) events
         ON events.program_admission_session_id = seat_scope.program_admission_session_id
        AND events.quota_code = seat_scope.quota_code
      ${offeringId ? 'WHERE seat_scope.program_admission_session_id = :offeringId' : ''}
      ORDER BY seat_scope.program_admission_session_id, seat_scope.quota_code`,
    { replacements: offeringId ? { offeringId } : {}, type: QueryTypes.SELECT },
  );
  const normalized = items.map((item) => {
    const allocationCount = Number(item.allocationCount);
    const ledgerCount = Number(item.ledgerCount);
    return { offeringId: Number(item.offeringId), quotaCode: item.quotaCode, allocationCount, ledgerCount, difference: allocationCount - ledgerCount };
  });
  return { items: normalized, hasDifferences: normalized.some((item) => item.difference !== 0) };
}

export async function generateRejectionLetters(input: {
  runId: number;
  actorId: number | null;
  page: number;
  pageSize: number;
  offeringId?: number;
}): Promise<{ items: Array<{ entryId: number; applicationId: number; letterId?: number; status: 'created' | 'existing' | 'failed'; error?: string }>; total: number }> {
  const transaction = await sequelize.transaction();
  try {
    const runs = await sequelize.query<{ id: number; status: string }>(
      'SELECT id, status FROM admission_merit_runs WHERE id = :runId FOR UPDATE',
      { replacements: { runId: input.runId }, type: QueryTypes.SELECT, transaction },
    );
    if (!runs[0]) throw new AdmissionWaitlistError(404, 'Merit run not found.');
    if (runs[0].status !== 'PUBLISHED') throw new AdmissionWaitlistError(409, 'Rejection letters can only be generated from the current published merit run.');
    const filters = ['entry.run_id = :runId', "entry.outcome = 'NOT_SELECTED'"];
    const replacements: Record<string, unknown> = {
      runId: input.runId,
      limit: input.pageSize,
      offset: (input.page - 1) * input.pageSize,
    };
    if (input.offeringId) {
      filters.push('entry.program_admission_session_id = :offeringId');
      replacements.offeringId = input.offeringId;
    }
    const where = filters.join(' AND ');
    const entries = await sequelize.query<{ id: number; applicationId: number; rankPosition: number | null }>(
      `SELECT entry.id, entry.application_id AS applicationId, entry.rank_position AS rankPosition
         FROM admission_merit_list_entries entry
        WHERE ${where}
        ORDER BY entry.id
        LIMIT :limit OFFSET :offset
        FOR UPDATE`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    const totals = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM admission_merit_list_entries entry WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    const items: Array<{ entryId: number; applicationId: number; letterId?: number; status: 'created' | 'existing' | 'failed'; error?: string }> = [];
    for (const entry of entries) {
      try {
        const eventKey = `merit-rejection:${entry.id}`;
        const existing = await AdmissionLetter.findOne({ where: { eventKey }, transaction, lock: transaction.LOCK.UPDATE });
        const letter = existing ?? await issueLetter({
          applicationId: entry.applicationId,
          type: 'REJECTION',
          actorId: input.actorId,
          extra: { runId: input.runId, meritListEntryId: entry.id, rankPosition: entry.rankPosition },
          transaction,
          eventKey,
          meritListEntryId: entry.id,
        });
        items.push({ entryId: entry.id, applicationId: entry.applicationId, letterId: Number(letter.id), status: existing ? 'existing' : 'created' });
      } catch (error) {
        items.push({
          entryId: entry.id,
          applicationId: entry.applicationId,
          status: 'failed',
          error: error instanceof Error ? error.message : 'Letter generation failed.',
        });
      }
    }
    await audit(input.actorId, 'ADMISSION_REJECTION_LETTERS_GENERATED', 'AdmissionMeritRun', input.runId, {
      count: items.filter((item) => item.status === 'created').length,
      page: input.page,
      pageSize: input.pageSize,
    }, transaction);
    await transaction.commit();
    return { items, total: Number(totals[0]?.total ?? 0) };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export { renderAdmissionLetterPdf };
