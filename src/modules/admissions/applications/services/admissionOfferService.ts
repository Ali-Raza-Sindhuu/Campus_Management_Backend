import PDFDocument from 'pdfkit';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionOffer,
  AdmissionOfferHistory,
  AdmissionOfferLetterVersion,
} from '../models/admissionWorkflow.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import { AdmissionCondition, FeeChallan, ScholarshipAward, ScholarshipScheme } from '../../student-records/models/admissionManagement.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import { confirmSeat, SeatUnavailableError } from './seatService.js';
import { GateError } from './gateService.js';

type OfferCandidate = {
  entryId: number;
  runId: number;
  cycleId: number;
  applicationId: number;
  applicationNumber: string | null;
  applicationStatus: string;
  offeringId: number;
  quotaCode: string | null;
  rankPosition: number | null;
  meritScore: number | string | null;
  applicantName: string | null;
  email: string | null;
  programName: string;
  cycleName: string;
  offerId: number | null;
  offerStatus: string | null;
};

type OfferListRow = {
  id: number;
  offerNumber: string;
  applicationId: number;
  applicationNumber: string | null;
  applicantName: string | null;
  programName: string | null;
  cycleId: number;
  cycleName: string;
  offeringId: number | null;
  quotaCode: string | null;
  status: string;
  issuedAt: Date | string;
  validUntil: Date | string | null;
  acceptedAt: Date | string | null;
  declinedReason: string | null;
};

type LetterData = {
  applicantName: string;
  applicationNumber: string;
  offerNumber: string;
  programName: string;
  cycleName: string;
  quotaCode: string;
  validUntil: string;
  feeInstructions: string;
  instructions: string;
  scholarshipText?: string;
};

export class AdmissionOfferError extends Error {
  constructor(
    public status: number,
    message: string,
    public errors: Array<Record<string, unknown>> = [],
  ) {
    super(message);
  }
}

const activeOfferStatuses = ['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'];
const issuedOfferStatuses = ['ISSUED', 'ACCEPTED_PENDING_FEE'];

async function selectRows<T extends object>(
  sql: string,
  replacements: Record<string, unknown>,
  transaction?: Transaction,
): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
}

function asDate(value: Date | string | null): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] as string);
}

function renderOfferHtml(data: LetterData, letterNumber: string): string {
  return `<div class="admission-offer">
    <p>${escapeHtml(new Date().toISOString().slice(0, 10))} · Ref ${escapeHtml(letterNumber)}</p>
    <p>Dear ${escapeHtml(data.applicantName)},</p>
    <p>We are pleased to offer you admission to <strong>${escapeHtml(data.programName)}</strong>
    for ${escapeHtml(data.cycleName)}.</p>
    <p>Offer number: <strong>${escapeHtml(data.offerNumber)}</strong></p>
    <p>Quota: ${escapeHtml(data.quotaCode)}</p>
    <p>Respond by: <strong>${escapeHtml(data.validUntil)}</strong></p>
    <p>${escapeHtml(data.feeInstructions)}</p>
    <p>${escapeHtml(data.instructions)}</p>
    ${data.scholarshipText ? `<p>Scholarship award: ${escapeHtml(data.scholarshipText)}</p>` : ''}
    <p>Admissions Office</p>
  </div>`;
}

async function loadSelectedEntries(
  runId: number,
  page: number,
  pageSize: number,
  transaction?: Transaction,
): Promise<{ runStatus: string; total: number; items: OfferCandidate[] }> {
  const runs = await selectRows<{ status: string }>(
    'SELECT status FROM admission_merit_runs WHERE id = :runId',
    { runId },
    transaction,
  );
  const run = runs[0];
  if (!run) throw new AdmissionOfferError(404, 'Merit run not found.');
  if (run.status !== 'PUBLISHED') throw new AdmissionOfferError(409, 'Offers can only be generated from a published merit run.');

  const countRows = await selectRows<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM admission_merit_list_entries entry
      WHERE entry.run_id = :runId AND entry.outcome = 'SELECTED'`,
    { runId },
    transaction,
  );
  const items = await selectRows<OfferCandidate>(
    `SELECT entry.id AS entryId, entry.run_id AS runId, run.cycle_id AS cycleId,
            entry.application_id AS applicationId, application.application_number AS applicationNumber,
            application.application_status AS applicationStatus,
            entry.program_admission_session_id AS offeringId, entry.quota_code AS quotaCode,
            entry.rank_position AS rankPosition, entry.merit_score AS meritScore,
            applicant.name AS applicantName, COALESCE(applicant.email, account.email) AS email,
            program.name AS programName, cycle.name AS cycleName,
            existing.id AS offerId, existing.status AS offerStatus
       FROM admission_merit_list_entries entry
       JOIN admission_merit_runs run ON run.id = entry.run_id
       JOIN admission_sessions cycle ON cycle.id = run.cycle_id
       JOIN admission_applications application ON application.id = entry.application_id
       LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
       LEFT JOIN admission_accounts account ON account.id = application.admission_account_id
       JOIN program_admission_sessions offering ON offering.id = entry.program_admission_session_id
       JOIN programs program ON program.id = offering.program_id
       LEFT JOIN admission_offers existing ON existing.merit_list_entry_id = entry.id
      WHERE entry.run_id = :runId AND entry.outcome = 'SELECTED'
      ORDER BY entry.rank_position, entry.id
      LIMIT :limit OFFSET :offset`,
    { runId, limit: pageSize, offset: (page - 1) * pageSize },
    transaction,
  );
  return { runStatus: run.status, total: Number(countRows[0]?.total ?? 0), items };
}

export async function nextOfferNumber(cycleId: number, transaction: Transaction): Promise<string> {
  const cycles = await selectRows<{ code: string }>(
    'SELECT code FROM admission_sessions WHERE id = :cycleId FOR UPDATE',
    { cycleId },
    transaction,
  );
  const cycleCode = cycles[0]?.code;
  if (!cycleCode) throw new AdmissionOfferError(404, 'Admission cycle not found.');

  await sequelize.query(
    `INSERT IGNORE INTO admission_offer_sequences (cycle_id, last_value, updated_at)
     VALUES (:cycleId, 0, NOW())`,
    { replacements: { cycleId }, type: QueryTypes.INSERT, transaction },
  );
  const sequenceRows = await selectRows<{ lastValue: number }>(
    'SELECT last_value AS lastValue FROM admission_offer_sequences WHERE cycle_id = :cycleId FOR UPDATE',
    { cycleId },
    transaction,
  );
  const nextValue = Number(sequenceRows[0]?.lastValue ?? 0) + 1;
  if (!Number.isSafeInteger(nextValue) || nextValue > 4_294_967_295) {
    throw new AdmissionOfferError(409, 'Offer number sequence is exhausted for this cycle.');
  }
  await sequelize.query(
    'UPDATE admission_offer_sequences SET last_value = :nextValue, updated_at = NOW() WHERE cycle_id = :cycleId',
    { replacements: { cycleId, nextValue }, type: QueryTypes.UPDATE, transaction },
  );
  return `OFR-${cycleCode}-${String(nextValue).padStart(6, '0')}`;
}

async function loadLetterData(offerId: number, transaction: Transaction): Promise<LetterData & { email: string | null }> {
  const rows = await selectRows<{
    applicantName: string | null;
    email: string | null;
    applicationNumber: string | null;
    offerNumber: string | null;
    programName: string;
    cycleName: string;
    quotaCode: string | null;
    validUntil: Date | string | null;
    feeAmount: number | string | null;
    feeCurrency: string | null;
  }>(
    `SELECT COALESCE(applicant.name,
                     JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.fullName')),
                     CONCAT_WS(' ', JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.firstName')),
                                    JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile, '$.lastName'))),
                     account.name, 'Applicant') AS applicantName,
            COALESCE(applicant.email, account.email) AS email,
            application.application_number AS applicationNumber,
            offer.offer_number AS offerNumber, program.name AS programName, cycle.name AS cycleName,
            offer.quota_code AS quotaCode, offer.valid_until AS validUntil,
            challan.amount_due AS feeAmount, challan.currency AS feeCurrency
       FROM admission_offers offer
       JOIN admission_applications application ON application.id = offer.application_id
       JOIN admission_sessions cycle ON cycle.id = application.admission_session_id
       JOIN program_admission_sessions offering
         ON offering.id = COALESCE(offer.program_admission_session_id, application.program_admission_session_id)
       JOIN programs program ON program.id = offering.program_id
       LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
       LEFT JOIN admission_accounts account ON account.id = application.admission_account_id
       LEFT JOIN fee_challans challan ON challan.id = offer.seat_confirmation_fee_challan_id
      WHERE offer.id = :offerId
      FOR UPDATE`,
    { offerId },
    transaction,
  );
  const row = rows[0];
  if (!row) throw new AdmissionOfferError(404, 'Offer not found.');
  const validUntil = asDate(row.validUntil);
  const feeInstructions = row.feeAmount == null
    ? 'Seat confirmation fee details will be provided in the official fee challan.'
    : `Seat confirmation fee: ${row.feeCurrency ?? 'PKR'} ${Number(row.feeAmount).toFixed(2)}.`;
  return {
    applicantName: row.applicantName?.trim() || 'Applicant',
    applicationNumber: row.applicationNumber ?? '',
    offerNumber: row.offerNumber ?? '',
    programName: row.programName,
    cycleName: row.cycleName,
    quotaCode: row.quotaCode ?? 'OPEN_MERIT',
    validUntil: validUntil?.toISOString() ?? '',
    feeInstructions,
    instructions: 'Accept or decline this offer through the official admissions portal before the deadline.',
    email: row.email,
  };
}

export async function createOfferLetterVersion(
  offerId: number,
  actorId: number | null,
  transaction: Transaction,
  sendEmail = false,
): Promise<AdmissionOfferLetterVersion> {
  const offer = await AdmissionOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
  const data = await loadLetterData(offerId, transaction);
  const awards = await ScholarshipAward.findAll({
    where: { applicationId: offer.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
    include: [{ model: ScholarshipScheme, as: 'scheme' }],
    transaction,
  });
  const scholarshipText = awards.map((award) => {
    const scheme = award.get('scheme') as { name?: string } | undefined;
    const benefit = award.benefitType === 'FIXED_AMOUNT'
      ? `${award.currency} ${Number(award.benefitAmount ?? 0).toFixed(2)}`
      : `${award.benefitType === 'FULL' ? 100 : Number(award.benefitPercent ?? 0).toFixed(2)}%`;
    return `${scheme?.name ?? 'Scholarship'}: ${benefit}`;
  }).join('; ');
  const previous = await AdmissionOfferLetterVersion.max('version', { where: { offerId }, transaction });
  const version = Number(previous ?? 0) + 1;
  const letterNumber = `OFL-${offer.offerNumber ?? `LEGACY-${offer.id}`}-V${version}`;
  const letterData: LetterData = {
    applicantName: data.applicantName,
    applicationNumber: data.applicationNumber,
    offerNumber: data.offerNumber,
    programName: data.programName,
    cycleName: data.cycleName,
    quotaCode: data.quotaCode,
    validUntil: data.validUntil,
    feeInstructions: data.feeInstructions,
    instructions: data.instructions,
    scholarshipText: scholarshipText || undefined,
  };
  const bodyHtml = renderOfferHtml(letterData, letterNumber);
  const letter = await AdmissionOfferLetterVersion.create({
    offerId,
    version,
    letterNumber,
    templateVersion: 'MINIMAL_V1',
    letterData,
    bodyHtml,
    createdBy: actorId,
    createdAt: new Date(),
  }, { transaction });

  if (sendEmail) {
    if (!data.email?.trim()) throw new AdmissionOfferError(409, 'Applicant email is unavailable; the offer letter was not queued.');
    await queueAdmissionEmail({
      eventKey: `admission-offer-letter:${offerId}:${version}`,
      recipient: data.email,
      subject: `Admission offer ${offer.offerNumber ?? ''} - ${data.programName}`,
      body: `Offer ${offer.offerNumber ?? ''} is available in the admissions portal. Respond by ${data.validUntil}. Letter ${letterNumber}.`,
      transaction,
    });
  }
  return letter;
}

export async function previewOfferGeneration(runId: number, page = 1, pageSize = 100): Promise<{
  totalSelected: number;
  page: number;
  pageSize: number;
  existingOffers: number;
  eligibleNow: number;
  byProgramAndQuota: Array<{
    offeringId: number;
    programName: string;
    quotaCode: string;
    selected: number;
    alreadyIssued: number;
    availableSeats: number;
    issuable: number;
  }>;
}> {
  const selected = await loadSelectedEntries(runId, page, pageSize);
  const counts = new Map<string, {
    offeringId: number;
    programName: string;
    quotaCode: string;
    selected: number;
    alreadyIssued: number;
    verifiedWithoutOffer: number;
  }>();
  const offeringIds = [...new Set(selected.items.map((row) => row.offeringId))];
  const availabilityByOffering = new Map<number, Map<string, number>>();
  const { seatAvailability } = await import('./seatService.js');
  for (const offeringId of offeringIds) {
    const availability = await seatAvailability(offeringId);
    availabilityByOffering.set(offeringId, new Map([
      ...availability.quotas.map((quota) => [quota.quotaCode, quota.available] as const),
      [availability.open.quotaCode, availability.open.available],
    ]));
  }
  let existingOffers = 0;
  for (const row of selected.items) {
    const quotaCode = row.quotaCode ?? 'OPEN_MERIT';
    const key = `${row.offeringId}:${quotaCode}`;
    const group = counts.get(key) ?? {
      offeringId: row.offeringId,
      programName: row.programName,
      quotaCode,
      selected: 0,
      alreadyIssued: 0,
      verifiedWithoutOffer: 0,
    };
    group.selected += 1;
    if (row.offerId) {
      existingOffers += 1;
      group.alreadyIssued += 1;
    } else if (row.applicationStatus === 'VERIFIED') {
      group.verifiedWithoutOffer += 1;
    }
    counts.set(key, group);
  }
  const byProgramAndQuota = [...counts.values()].map((group) => {
    const availableSeats = availabilityByOffering.get(group.offeringId)?.get(group.quotaCode) ?? 0;
    const issuable = Math.min(group.verifiedWithoutOffer, availableSeats);
    return {
      offeringId: group.offeringId,
      programName: group.programName,
      quotaCode: group.quotaCode,
      selected: group.selected,
      alreadyIssued: group.alreadyIssued,
      availableSeats,
      issuable,
    };
  });
  return {
    totalSelected: selected.total,
    page,
    pageSize,
    existingOffers,
    eligibleNow: byProgramAndQuota.reduce((total, group) => total + group.issuable, 0),
    byProgramAndQuota,
  };
}

async function issueOneOffer(entryId: number, actorId: number | null): Promise<{ offerId: number; offerNumber: string }> {
  const transaction = await sequelize.transaction();
  try {
    const rows = await selectRows<{
      runId: number; runStatus: string; cycleId: number; applicationId: number; applicationStatus: string;
      offeringId: number; quotaCode: string | null;
    }>(
      `SELECT entry.run_id AS runId, run.status AS runStatus, run.cycle_id AS cycleId,
              entry.application_id AS applicationId, application.application_status AS applicationStatus,
              entry.program_admission_session_id AS offeringId, entry.quota_code AS quotaCode
         FROM admission_merit_list_entries entry
         JOIN admission_merit_runs run ON run.id = entry.run_id
         JOIN admission_applications application ON application.id = entry.application_id
        WHERE entry.id = :entryId AND entry.outcome = 'SELECTED'
        FOR UPDATE`,
      { entryId },
      transaction,
    );
    const row = rows[0];
    if (!row) throw new AdmissionOfferError(404, 'Selected merit-list entry not found.');
    if (row.runStatus !== 'PUBLISHED') throw new AdmissionOfferError(409, 'The merit run is no longer published.');
    const application = await AdmissionApplication.findByPk(row.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new AdmissionOfferError(404, 'Application not found.');
    if (application.applicationStatus !== 'VERIFIED') {
      throw new AdmissionOfferError(409, 'Only verified applications can receive merit-list offers.', [{ applicationId: row.applicationId }]);
    }
    const existing = await AdmissionOffer.findOne({
      where: { applicationId: row.applicationId, status: { [Op.in]: activeOfferStatuses } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw new AdmissionOfferError(409, 'The application already has an active offer.', [{ offerId: existing.id }]);
    const entryOffer = await AdmissionOffer.findOne({
      where: { meritListEntryId: entryId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (entryOffer) throw new AdmissionOfferError(409, 'An offer was already generated for this merit-list entry.', [{ offerId: entryOffer.id }]);

    const offering = await ProgramAdmissionSession.findByPk(row.offeringId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offering) throw new AdmissionOfferError(404, 'Program offering not found.');
    const now = new Date();
    const validUntil = new Date(now.getTime() + Number(offering.offerValidityDays || 7) * 86_400_000);
    const offerNumber = await nextOfferNumber(row.cycleId, transaction);
    const offer = await AdmissionOffer.create({
      applicationId: row.applicationId,
      offerNumber,
      decisionSource: 'MERIT_LIST',
      status: 'ISSUED',
      expiresAt: validUntil,
      validUntil,
      programAdmissionSessionId: row.offeringId,
      meritListEntryId: entryId,
      quotaCode: row.quotaCode ?? 'OPEN_MERIT',
      issuedBy: actorId,
      issuedAt: now,
    }, { transaction });
    try {
      const { beforeOfferIssue } = await import('./flowService.js');
      const flow = await beforeOfferIssue({
        applicationId: row.applicationId,
        offerId: offer.id,
        expiresAt: validUntil,
        quotaCode: row.quotaCode ?? 'OPEN_MERIT',
        forceSeatHold: true,
        actorId,
        transaction,
      });
      await offer.update({ expiresAt: flow.expiresAt, validUntil: flow.expiresAt }, { transaction });
    } catch (error) {
      if (error instanceof GateError) {
        throw new AdmissionOfferError(error.status, error.message, error.blockers.map((blocker) => ({
          code: blocker.code,
          message: blocker.message,
        })));
      }
      if (error instanceof SeatUnavailableError) {
        throw new AdmissionOfferError(409, error.message, [{ quotaCode: error.quotaCode, waitlistEnabled: error.waitlistEnabled }]);
      }
      throw error;
    }
    await application.update({ offerStage: 'OFFERED', offerId: offer.id }, { transaction });
    await AdmissionOfferHistory.create({
      offerId: offer.id,
      previousStatus: null,
      newStatus: 'ISSUED',
      changedBy: actorId,
      changedAt: now,
      remarks: `Generated from merit run ${row.runId}.`,
    }, { transaction });
    await AdmissionApplicationEvent.create({
      applicationId: application.id,
      eventType: 'OFFER_ISSUED',
      actorId,
      note: `Offer ${offerNumber} issued from merit run ${row.runId}.`,
      reasonCode: null,
      metadata: { offerId: offer.id, offerNumber, meritRunId: row.runId },
      occurredAt: now,
    }, { transaction });
    await createOfferLetterVersion(offer.id, actorId, transaction, true);
    await audit(actorId, 'ADMISSION_OFFER_ISSUED', 'AdmissionOffer', offer.id, { meritRunId: row.runId, entryId, offerNumber }, transaction);
    await transaction.commit();
    return { offerId: offer.id, offerNumber };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function generateOffersFromMeritRun(input: {
  runId: number;
  page?: number;
  pageSize?: number;
  actorId: number | null;
}): Promise<{ attempted: number; issued: number; failed: number; results: Array<Record<string, unknown>> }> {
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 50;
  const selected = await loadSelectedEntries(input.runId, page, pageSize);
  const results: Array<Record<string, unknown>> = [];
  for (const row of selected.items) {
    try {
      const offer = await issueOneOffer(row.entryId, input.actorId);
      results.push({ entryId: row.entryId, applicationId: row.applicationId, success: true, ...offer });
    } catch (error) {
      if (error instanceof AdmissionOfferError) {
        results.push({ entryId: row.entryId, applicationId: row.applicationId, success: false, status: error.status, message: error.message, errors: error.errors });
      } else {
        throw error;
      }
    }
  }
  const issued = results.filter((result) => result.success).length;
  return { attempted: results.length, issued, failed: results.length - issued, results };
}

function offerFilters(input: {
  cycleId?: number;
  programOfferingId?: number;
  status?: string;
  quotaCode?: string;
  search?: string;
}): { where: string; replacements: Record<string, unknown> } {
  const clauses: string[] = [];
  const replacements: Record<string, unknown> = {};
  if (input.cycleId) { clauses.push('application.admission_session_id = :cycleId'); replacements.cycleId = input.cycleId; }
  if (input.programOfferingId) { clauses.push('offer.program_admission_session_id = :programOfferingId'); replacements.programOfferingId = input.programOfferingId; }
  if (input.status) { clauses.push('offer.status = :status'); replacements.status = input.status; }
  if (input.quotaCode) { clauses.push('offer.quota_code = :quotaCode'); replacements.quotaCode = input.quotaCode; }
  if (input.search) {
    clauses.push('(offer.offer_number LIKE :search OR application.application_number LIKE :search OR applicant.name LIKE :search)');
    replacements.search = `%${input.search}%`;
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', replacements };
}

export async function listAdmissionOffers(input: {
  cycleId?: number;
  programOfferingId?: number;
  status?: string;
  quotaCode?: string;
  search?: string;
  page: number;
  pageSize: number;
}): Promise<{ items: OfferListRow[]; total: number; page: number; pageSize: number }> {
  const filters = offerFilters(input);
  const [items, totals] = await Promise.all([
    selectRows<OfferListRow>(
      `SELECT offer.id, offer.offer_number AS offerNumber, offer.application_id AS applicationId,
              application.application_number AS applicationNumber, applicant.name AS applicantName,
              program.name AS programName, application.admission_session_id AS cycleId,
              cycle.name AS cycleName, offer.program_admission_session_id AS offeringId,
              offer.quota_code AS quotaCode, offer.status, offer.issued_at AS issuedAt,
              offer.valid_until AS validUntil, offer.accepted_at AS acceptedAt,
              offer.declined_reason AS declinedReason
         FROM admission_offers offer
         JOIN admission_applications application ON application.id = offer.application_id
         JOIN admission_sessions cycle ON cycle.id = application.admission_session_id
         LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
         LEFT JOIN program_admission_sessions offering ON offering.id = offer.program_admission_session_id
         LEFT JOIN programs program ON program.id = offering.program_id
         ${filters.where}
        ORDER BY offer.issued_at DESC, offer.id DESC
        LIMIT :limit OFFSET :offset`,
      { ...filters.replacements, limit: input.pageSize, offset: (input.page - 1) * input.pageSize },
    ),
    selectRows<{ total: number }>(
      `SELECT COUNT(*) AS total
         FROM admission_offers offer
         JOIN admission_applications application ON application.id = offer.application_id
         LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
         ${filters.where}`,
      filters.replacements,
    ),
  ]);
  return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function getAdmissionOffer(offerId: number): Promise<{
  offer: OfferListRow & Record<string, unknown>;
  history: AdmissionOfferHistory[];
  letterVersions: AdmissionOfferLetterVersion[];
}> {
  const offer = await AdmissionOffer.findByPk(offerId);
  if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
  const [history, letterVersions] = await Promise.all([
    AdmissionOfferHistory.findAll({ where: { offerId }, order: [['changedAt', 'ASC'], ['id', 'ASC']] }),
    AdmissionOfferLetterVersion.findAll({ where: { offerId }, order: [['version', 'DESC']] }),
  ]);
  const detail = await selectRows<OfferListRow>(
    `SELECT offer.id, offer.offer_number AS offerNumber, offer.application_id AS applicationId,
            application.application_number AS applicationNumber, applicant.name AS applicantName,
            program.name AS programName, application.admission_session_id AS cycleId,
            cycle.name AS cycleName, offer.program_admission_session_id AS offeringId,
            offer.quota_code AS quotaCode, offer.status, offer.issued_at AS issuedAt,
            offer.valid_until AS validUntil, offer.accepted_at AS acceptedAt,
            offer.declined_reason AS declinedReason
       FROM admission_offers offer
       JOIN admission_applications application ON application.id = offer.application_id
       JOIN admission_sessions cycle ON cycle.id = application.admission_session_id
       LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
       LEFT JOIN program_admission_sessions offering ON offering.id = offer.program_admission_session_id
       LEFT JOIN programs program ON program.id = offering.program_id
      WHERE offer.id = :offerId`,
    { offerId },
  );
  if (!detail[0]) throw new AdmissionOfferError(404, 'Offer not found.');
  return { offer: { ...detail[0], ...offer.get() }, history, letterVersions };
}

export async function offerSummary(): Promise<Array<{ status: string; count: number }>> {
  return selectRows<{ status: string; count: number }>(
    'SELECT status, COUNT(*) AS count FROM admission_offers GROUP BY status ORDER BY status',
    {},
  );
}

export async function listExpiringOffers(days: number): Promise<OfferListRow[]> {
  const endDate = new Date(Date.now() + days * 86_400_000);
  return selectRows<OfferListRow>(
    `SELECT offer.id, offer.offer_number AS offerNumber, offer.application_id AS applicationId,
            application.application_number AS applicationNumber, applicant.name AS applicantName,
            program.name AS programName, application.admission_session_id AS cycleId,
            cycle.name AS cycleName, offer.program_admission_session_id AS offeringId,
            offer.quota_code AS quotaCode, offer.status, offer.issued_at AS issuedAt,
            offer.valid_until AS validUntil, offer.accepted_at AS acceptedAt,
            offer.declined_reason AS declinedReason
       FROM admission_offers offer
       JOIN admission_applications application ON application.id = offer.application_id
       JOIN admission_sessions cycle ON cycle.id = application.admission_session_id
       LEFT JOIN admission_applicants applicant ON applicant.id = application.applicant_id
       LEFT JOIN program_admission_sessions offering ON offering.id = offer.program_admission_session_id
       LEFT JOIN programs program ON program.id = offering.program_id
      WHERE offer.status IN ('ISSUED', 'ACCEPTED_PENDING_FEE')
        AND offer.valid_until > NOW()
        AND offer.valid_until <= :endDate
      ORDER BY offer.valid_until, offer.id`,
    { endDate },
  );
}

async function appendOfferEvent(
  applicationId: number,
  offerId: number,
  status: string,
  actorId: number | null,
  note: string,
  transaction: Transaction,
): Promise<void> {
  await AdmissionApplicationEvent.create({
    applicationId,
    eventType: `OFFER_${status}`,
    actorId,
    note,
    reasonCode: null,
    metadata: { offerId, status },
    occurredAt: new Date(),
  }, { transaction });
}

async function saveOfferTransition(input: {
  offer: AdmissionOffer;
  status: string;
  actorId: number | null;
  note: string;
  transaction: Transaction;
  declinedReason?: string | null;
}): Promise<void> {
  const previousStatus = input.offer.status;
  const now = new Date();
  const respondedAt = input.status === 'CONFIRMED'
    ? input.offer.respondedAt
    : ['DECLINED', 'EXPIRED', 'WITHDRAWN', 'ACCEPTED_PENDING_FEE'].includes(input.status)
      ? now
      : input.offer.respondedAt;
  await input.offer.update({
    status: input.status,
    respondedAt,
    acceptedAt: input.status === 'ACCEPTED_PENDING_FEE' && !input.offer.acceptedAt ? now : input.offer.acceptedAt,
    declinedReason: input.declinedReason ?? input.offer.declinedReason,
  }, { transaction: input.transaction });
  await AdmissionOfferHistory.create({
    offerId: input.offer.id,
    previousStatus,
    newStatus: input.status,
    changedBy: input.actorId,
    changedAt: now,
    remarks: input.note,
  }, { transaction: input.transaction });
  const application = await AdmissionApplication.findByPk(input.offer.applicationId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (application) {
    const offerStage = input.status === 'ISSUED' ? 'OFFERED' : input.status;
    await application.update({ offerStage, offerId: input.offer.id }, { transaction: input.transaction });
    await appendOfferEvent(application.id, input.offer.id, input.status, input.actorId, input.note, input.transaction);
  }
}

async function expireOfferInTransaction(
  offer: AdmissionOffer,
  actorId: number | null,
  transaction: Transaction,
  note: string,
): Promise<void> {
  await saveOfferTransition({ offer, status: 'EXPIRED', actorId, note, transaction });
  const { onOfferClosed } = await import('./flowService.js');
  await onOfferClosed({ applicationId: offer.applicationId, reason: 'EXPIRED', transaction, offerId: offer.id, actorId });
  await audit(actorId, 'ADMISSION_OFFER_EXPIRED', 'AdmissionOffer', offer.id, { offerNumber: offer.offerNumber }, transaction);
}

export async function lapseConditionalOffer(
  offerId: number,
  actorId: number | null,
  transaction: Transaction,
  note: string,
): Promise<void> {
  const offer = await AdmissionOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
  if (!['ISSUED', 'ACCEPTED_PENDING_FEE', 'ACCEPTED', 'CONFIRMED'].includes(offer.status)) return;
  await offer.update({ conditionStatus: 'REVOKED' }, { transaction });
  await expireOfferInTransaction(offer, actorId, transaction, note);
  const application = await AdmissionApplication.findByPk(offer.applicationId, { transaction });
  if (application) {
    const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
    await notifyApplication(
      application,
      `offer-condition-lapsed:${offer.id}`,
      'OFFER_CONDITION_LAPSED',
      'Conditional offer revoked',
      'A required offer condition was not met by its deadline. The offer has been revoked and the seat released.',
      transaction,
    );
  }
}

export async function sweepExpiredOffers(transaction?: Transaction): Promise<{ expired: number }> {
  const ownTransaction = transaction ?? await sequelize.transaction();
  const ownsTransaction = !transaction;
  try {
    const expired = await AdmissionOffer.findAll({
      where: { status: { [Op.in]: issuedOfferStatuses }, validUntil: { [Op.lte]: new Date() } },
      order: [['validUntil', 'ASC'], ['id', 'ASC']],
      transaction: ownTransaction,
      lock: ownTransaction.LOCK.UPDATE,
    });
    for (const offer of expired) {
      await expireOfferInTransaction(offer, null, ownTransaction, 'Offer expired at its deadline.');
    }
    if (ownsTransaction) await ownTransaction.commit();
    return { expired: expired.length };
  } catch (error) {
    if (ownsTransaction) await ownTransaction.rollback();
    throw error;
  }
}

export async function acceptAdmissionOffer(offerId: number, actorId: number | null = null): Promise<AdmissionOffer> {
  const transaction = await sequelize.transaction();
  let committed = false;
  try {
    const offer = await AdmissionOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (offer.status !== 'ISSUED') throw new AdmissionOfferError(409, 'Offer is no longer awaiting a response.');
    if (offer.conditionStatus === 'CONDITIONAL') {
      const unresolved = await AdmissionCondition.findAll({
        where: { offerId: offer.id, status: { [Op.in]: ['PENDING', 'SUBMITTED'] } },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!unresolved.length || unresolved.some((condition) => condition.conditionType !== 'RECONFIRMATION')) {
        throw new AdmissionOfferError(409, 'All offer conditions must be verified before accepting.');
      }
      for (const condition of unresolved) {
        await condition.update({
          status: 'VERIFIED',
          resolvedAt: new Date(),
          resolutionNotes: 'Applicant reconfirmed the deferred offer by accepting it.',
        }, { transaction });
      }
      await offer.update({ conditionStatus: 'CONFIRMED' }, { transaction });
    }
    const deadline = asDate(offer.validUntil ?? offer.expiresAt);
    if (!deadline || deadline <= new Date()) {
      await expireOfferInTransaction(offer, actorId, transaction, 'Offer expired before applicant response.');
      await transaction.commit();
      committed = true;
      throw new AdmissionOfferError(409, 'Offer has expired.');
    }
    await saveOfferTransition({
      offer,
      status: 'ACCEPTED_PENDING_FEE',
      actorId,
      note: 'Applicant accepted; awaiting seat confirmation fee.',
      transaction,
    });
    await (await import('./admissionDeferralService.js')).completeDeferralForOffer(offer.id, transaction);
    const { onOfferAccepted } = await import('./flowService.js');
    await onOfferAccepted({ applicationId: offer.applicationId, actorId, transaction });
    const application = await AdmissionApplication.findByPk(offer.applicationId, { transaction });
    if (application) {
      const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
      await notifyApplication(application, `offer-response:${offer.id}:ACCEPTED_PENDING_FEE`, 'OFFER_ACCEPTED_PENDING_FEE', 'Offer accepted', 'Your acceptance is recorded. Complete the seat confirmation fee to confirm your seat.', transaction);
    }
    await audit(actorId, 'ADMISSION_OFFER_ACCEPTED_PENDING_FEE', 'AdmissionOffer', offer.id, { offerNumber: offer.offerNumber }, transaction);
    await transaction.commit();
    committed = true;
    return offer;
  } catch (error) {
    if (!committed) await transaction.rollback();
    throw error;
  }
}

export async function declineAdmissionOffer(
  offerId: number,
  reason: string,
  actorId: number | null = null,
): Promise<AdmissionOffer> {
  if (!reason.trim()) throw new AdmissionOfferError(422, 'A decline reason is required.');
  const transaction = await sequelize.transaction();
  let committed = false;
  try {
    const offer = await AdmissionOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (offer.status !== 'ISSUED') throw new AdmissionOfferError(409, 'Offer is no longer awaiting a response.');
    const deadline = asDate(offer.validUntil ?? offer.expiresAt);
    if (!deadline || deadline <= new Date()) {
      await expireOfferInTransaction(offer, actorId, transaction, 'Offer expired before applicant response.');
      await transaction.commit();
      committed = true;
      throw new AdmissionOfferError(409, 'Offer has expired.');
    }
    await saveOfferTransition({ offer, status: 'DECLINED', actorId, note: reason.trim(), declinedReason: reason.trim(), transaction });
    const { onOfferClosed } = await import('./flowService.js');
    await onOfferClosed({ applicationId: offer.applicationId, reason: 'DECLINED', transaction, offerId: offer.id, actorId });
    await audit(actorId, 'ADMISSION_OFFER_DECLINED', 'AdmissionOffer', offer.id, { reason: reason.trim() }, transaction);
    await transaction.commit();
    committed = true;
    return offer;
  } catch (error) {
    if (!committed) await transaction.rollback();
    throw error;
  }
}

export async function extendAdmissionOffer(input: {
  offerId: number;
  validUntil: Date;
  reason: string;
  actorId: number | null;
}): Promise<AdmissionOffer> {
  if (!input.reason.trim()) throw new AdmissionOfferError(422, 'A deadline extension reason is required.');
  if (input.validUntil <= new Date()) throw new AdmissionOfferError(422, 'The new deadline must be in the future.');
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(input.offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (!issuedOfferStatuses.includes(offer.status)) throw new AdmissionOfferError(409, 'Only an unconfirmed offer can be extended.');
    if (input.validUntil <= (asDate(offer.validUntil ?? offer.expiresAt) ?? new Date())) {
      throw new AdmissionOfferError(422, 'The new deadline must be later than the current deadline.');
    }
    const previousDeadline = offer.validUntil ?? offer.expiresAt;
    await offer.update({ validUntil: input.validUntil, expiresAt: input.validUntil }, { transaction });
    await AdmissionOfferHistory.create({
      offerId: offer.id,
      previousStatus: offer.status,
      newStatus: offer.status,
      changedBy: input.actorId,
      changedAt: new Date(),
      remarks: `Deadline extended from ${new Date(previousDeadline).toISOString()} to ${input.validUntil.toISOString()}: ${input.reason.trim()}`,
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_OFFER_DEADLINE_EXTENDED', 'AdmissionOffer', offer.id, { previousDeadline, validUntil: input.validUntil, reason: input.reason.trim() }, transaction);
    await createOfferLetterVersion(offer.id, input.actorId, transaction, true);
    await transaction.commit();
    return offer;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function withdrawAdmissionOffer(input: { offerId: number; reason: string; actorId: number | null }): Promise<AdmissionOffer> {
  if (!input.reason.trim()) throw new AdmissionOfferError(422, 'A withdrawal reason is required.');
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(input.offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (!activeOfferStatuses.includes(offer.status)) throw new AdmissionOfferError(409, 'Offer is no longer active.');
    const enrollments = await selectRows<{ id: number }>(
      'SELECT id FROM admission_enrollments WHERE offer_id = :offerId LIMIT 1 FOR UPDATE',
      { offerId: offer.id },
      transaction,
    );
    if (enrollments.length) throw new AdmissionOfferError(409, 'An offer linked to an enrollment cannot be withdrawn.');
    await saveOfferTransition({ offer, status: 'WITHDRAWN', actorId: input.actorId, note: input.reason.trim(), transaction });
    const { onOfferClosed } = await import('./flowService.js');
    await onOfferClosed({ applicationId: offer.applicationId, reason: 'WITHDRAWN', transaction, offerId: offer.id, actorId: input.actorId });
    await audit(input.actorId, 'ADMISSION_OFFER_WITHDRAWN', 'AdmissionOffer', offer.id, { reason: input.reason.trim() }, transaction);
    await transaction.commit();
    return offer;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function resendAdmissionOfferLetter(offerId: number, actorId: number | null): Promise<AdmissionOfferLetterVersion> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (!activeOfferStatuses.includes(offer.status)) throw new AdmissionOfferError(409, 'Only an active offer letter can be resent.');
    const letter = await createOfferLetterVersion(offerId, actorId, transaction, true);
    await audit(actorId, 'ADMISSION_OFFER_LETTER_RESENT', 'AdmissionOffer', offerId, { letterVersion: letter.version }, transaction);
    await transaction.commit();
    return letter;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function confirmSeatConfirmationFee(input: {
  offerId: number;
  challanId: number;
  actorId: number | null;
}): Promise<AdmissionOffer> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(input.offerId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) throw new AdmissionOfferError(404, 'Offer not found.');
    if (offer.status !== 'ACCEPTED_PENDING_FEE') throw new AdmissionOfferError(409, 'Offer is not awaiting a seat confirmation fee.');
    const challan = await FeeChallan.findByPk(input.challanId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!challan || Number(challan.applicationId) !== offer.applicationId) throw new AdmissionOfferError(404, 'Seat confirmation fee challan not found for this application.');
    if (challan.challanType !== 'SEAT_CONFIRMATION') throw new AdmissionOfferError(409, 'The linked challan is not a seat confirmation fee.');
    if (!['PAID', 'WAIVED'].includes(String(challan.status))) throw new AdmissionOfferError(409, 'Seat confirmation fee is not paid or waived.');
    await offer.update({ seatConfirmationFeeChallanId: challan.id }, { transaction });
    await saveOfferTransition({ offer, status: 'CONFIRMED', actorId: input.actorId, note: 'Seat confirmation fee paid or waived.', transaction });
    await confirmSeat(offer.applicationId, transaction, input.actorId);
    await audit(input.actorId, 'ADMISSION_OFFER_CONFIRMED', 'AdmissionOffer', offer.id, { challanId: challan.id }, transaction);
    await transaction.commit();
    return offer;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function renderAdmissionOfferLetterPdf(offerId: number, version?: number): Promise<Buffer> {
  const letter = version == null
    ? await AdmissionOfferLetterVersion.findOne({ where: { offerId }, order: [['version', 'DESC']] })
    : await AdmissionOfferLetterVersion.findOne({ where: { offerId, version } });
  if (!letter) throw new AdmissionOfferError(404, 'Offer letter version not found.');
  const data = letter.letterData as LetterData;
  const document = new PDFDocument({ size: 'A4', margin: 56 });
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    document.once('error', reject);
    document.once('end', () => resolve(Buffer.concat(chunks)));
    document.fillColor('#172033').font('Helvetica-Bold').fontSize(18).text('Admission Offer');
    document.moveDown(0.5).font('Helvetica').fontSize(10).text(`Letter number: ${letter.letterNumber}`);
    document.text(`Date: ${new Date(letter.createdAt).toISOString().slice(0, 10)}`);
    document.moveDown(1).fontSize(11).text(`Dear ${data.applicantName},`);
    document.moveDown(0.6).text(`We are pleased to offer you admission to ${data.programName} for ${data.cycleName}.`);
    document.moveDown(0.8).font('Helvetica-Bold').text(`Offer number: ${data.offerNumber}`);
    document.font('Helvetica').text(`Application number: ${data.applicationNumber || 'N/A'}`);
    document.text(`Quota: ${data.quotaCode}`);
    document.text(`Respond by: ${data.validUntil || 'See applicant portal'}`);
    document.moveDown(0.8).text(data.feeInstructions);
    if (data.scholarshipText) {
      document.moveDown(0.4).text(`Scholarship award: ${data.scholarshipText}`);
    }
    document.moveDown(0.5).text(data.instructions, { width: 480 });
    document.moveDown(1.5).text('Admissions Office');
    document.end();
  });
}


