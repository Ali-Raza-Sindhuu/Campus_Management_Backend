import PDFDocument from 'pdfkit';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession, AdmissionStatusHistory } from '../../../../models/index.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import { AdmissionApplicationCorrectionRequest } from '../models/applicantApplications.js';
import { ApplicantAuthProfile, type ApplicantPersonalData } from '../models/applicantAuth.js';
import { AdmissionEnrollment, AdmissionOffer } from '../models/admissionWorkflow.js';
import { FeeChallan } from '../../student-records/models/admissionManagement.js';
import {
  generateAdmissionChallan,
  renderAdmissionChallanPdf,
  type AdmissionPaymentPurpose,
} from './admissionPaymentService.js';
import {
  acceptAdmissionOffer,
  declineAdmissionOffer,
  confirmSeatConfirmationFee,
  renderAdmissionOfferLetterPdf,
} from './admissionOfferService.js';
import { createGrievance, getGrievance, type GrievanceType } from './admissionGrievanceService.js';
import { enrollmentBlockers } from './admissionEnrollmentService.js';
import {
  createEnrollmentInvoice,
  previewEnrollmentInvoice,
} from './admissionEnrollmentFeeService.js';
import { createOrDedupeLead, type LeadInput } from './admissionLeadService.js';

export class ApplicantExperienceError extends Error {
  constructor(public status: number, message: string, public code = 'APPLICANT_REQUEST_FAILED', public errors: unknown[] = []) {
    super(message);
  }
}

export interface ApplicantNotificationPreferences {
  emailEnabled: boolean;
  inAppEnabled: boolean;
  smsEnabled: boolean;
  whatsappEnabled: boolean;
}

const defaultNotificationPreferences: ApplicantNotificationPreferences = {
  emailEnabled: true,
  inAppEnabled: true,
  smsEnabled: false,
  whatsappEnabled: false,
};

const timelineLabels: Record<string, string> = {
  APPLICANT_DRAFT_CREATED: 'Application draft created',
  STATUS_DRAFT: 'Application draft created',
  STATUS_SUBMITTED: 'Application submitted',
  STATUS_RESUBMITTED: 'Corrections resubmitted',
  STATUS_UNDER_REVIEW: 'Application is under review',
  STATUS_CORRECTION_REQUIRED: 'Application returned for correction',
  STATUS_VERIFIED: 'Application verified',
  STATUS_REJECTED: 'Application was not approved',
  STATUS_WITHDRAWN: 'Application withdrawn',
  STATUS_ENROLLED: 'Enrollment complete',
  OFFER_ISSUED: 'Admission offer issued',
  OFFER_ACCEPTED_PENDING_FEE: 'Admission offer accepted',
  OFFER_CONFIRMED: 'Seat confirmed',
  OFFER_DECLINED: 'Admission offer declined',
  OFFER_EXPIRED: 'Admission offer expired',
  OFFER_WITHDRAWN: 'Admission offer withdrawn',
  OFFER_PROMOTED_FROM_WAITLIST: 'Waitlist offer issued',
};

export function getApplicantNotificationPreferences(
  profileData: ApplicantPersonalData | null | undefined,
): ApplicantNotificationPreferences {
  const preferences = profileData?.notificationPreferences;
  return {
    emailEnabled: preferences?.emailEnabled ?? defaultNotificationPreferences.emailEnabled,
    inAppEnabled: preferences?.inAppEnabled ?? defaultNotificationPreferences.inAppEnabled,
    smsEnabled: preferences?.smsEnabled ?? defaultNotificationPreferences.smsEnabled,
    whatsappEnabled: preferences?.whatsappEnabled ?? defaultNotificationPreferences.whatsappEnabled,
  };
}

export function applicantSafeTimeline(events: Array<{ eventType: string; occurredAt: Date | string }>) {
  return events.flatMap((event) => {
    const label = timelineLabels[event.eventType];
    return label ? [{ eventType: event.eventType, label, occurredAt: event.occurredAt }] : [];
  });
}

export function applicantSafeGrievance(record: Record<string, unknown>) {
  const comments = Array.isArray(record.comments) ? record.comments : [];
  const followups = Array.isArray(record.followups) ? record.followups : [];
  const parsedAttachments: unknown = typeof record.attachments === 'string'
    ? JSON.parse(record.attachments)
    : record.attachments;
  const rawAttachments = Array.isArray(parsedAttachments) ? parsedAttachments : [];
  return {
    id: record.id,
    applicationId: record.application_id ?? record.applicationId,
    type: record.type,
    description: record.description,
    attachments: rawAttachments.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const documentId = (entry as Record<string, unknown>).documentId;
      return typeof documentId === 'number' && Number.isSafeInteger(documentId) && documentId > 0
        ? [{ documentId }]
        : [];
    }),
    status: record.status,
    slaDueAt: record.sla_due_at ?? record.slaDueAt,
    decisionNote: record.decision_note ?? record.decisionNote ?? null,
    resolvedAt: record.resolved_at ?? record.resolvedAt ?? null,
    createdAt: record.created_at ?? record.createdAt,
    updatedAt: record.updated_at ?? record.updatedAt,
    comments: comments.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const comment = entry as Record<string, unknown>;
      if (comment.isInternal === true || comment.is_internal === 1 || comment.is_internal === true) return [];
      return [{ comment: comment.comment, createdAt: comment.createdAt ?? comment.created_at }];
    }),
    followups: followups.map((entry) => {
      const followup = entry as Record<string, unknown>;
      return {
        actionType: followup.actionType ?? followup.action_type,
        status: followup.status,
        createdAt: followup.createdAt ?? followup.created_at,
      };
    }),
  };
}

export async function requireOwnedApplication(applicationId: number, accountId: number) {
  const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: accountId } });
  if (!application) throw new ApplicantExperienceError(404, 'Application not found.', 'NOT_FOUND');
  return application;
}

export async function createApplicantPayment(
  applicationId: number,
  accountId: number,
  purpose: AdmissionPaymentPurpose,
  actorId: number | null,
  options: { selectedOptionalHeadIds?: number[]; installmentPlanId?: number | null } = {},
) {
  await requireOwnedApplication(applicationId, accountId);
  if (purpose === 'ENROLLMENT_FEE') {
    return createEnrollmentInvoice({
      applicationId,
      actorId,
      selectedOptionalHeadIds: options.selectedOptionalHeadIds,
      installmentPlanId: options.installmentPlanId,
    });
  }
  if (purpose === 'SEAT_CONFIRMATION') {
    const offer = await AdmissionOffer.findOne({ where: { applicationId, status: 'ACCEPTED_PENDING_FEE' } });
    if (!offer) throw new ApplicantExperienceError(409, 'An accepted offer awaiting its seat confirmation fee is required.', 'OFFER_NOT_AWAITING_FEE');
    const transaction = await sequelize.transaction();
    try {
      const lockedOffer = await AdmissionOffer.findByPk(offer.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!lockedOffer || lockedOffer.status !== 'ACCEPTED_PENDING_FEE') {
        throw new ApplicantExperienceError(409, 'The offer is no longer awaiting its seat confirmation fee.', 'OFFER_NOT_AWAITING_FEE');
      }
      const challan = await generateAdmissionChallan({ applicationId, purpose, actorId, transaction });
      await lockedOffer.update({ seatConfirmationFeeChallanId: Number(challan.id) }, { transaction });
      await transaction.commit();
      return challan;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
  return generateAdmissionChallan({ applicationId, purpose, actorId });
}

export async function previewApplicantEnrollmentInvoice(
  applicationId: number,
  accountId: number,
  options: { selectedOptionalHeadIds?: number[]; installmentPlanId?: number | null },
) {
  await requireOwnedApplication(applicationId, accountId);
  return previewEnrollmentInvoice({ applicationId, ...options });
}

export async function listApplicantPayments(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  const challans = await sequelize.query<Record<string, unknown>>(
    `SELECT id, challan_number AS challanNumber, challan_type AS purpose, currency,
            amount_due AS amountDue, amount_paid AS amountPaid, due_date AS dueDate,
            valid_until AS validUntil, status, issued_at AS issuedAt
       FROM fee_challans
      WHERE application_id=:applicationId
      ORDER BY issued_at DESC,id DESC`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
  const payments = await sequelize.query<Record<string, unknown>>(
    `SELECT payment.id, payment.challan_id AS challanId, payment.receipt_number AS receiptNumber,
            payment.amount, payment.currency, payment.method, payment.status, payment.paid_at AS paidAt,
            payment.reconciliation_status AS reconciliationStatus
       FROM fee_payments payment
      WHERE payment.application_id=:applicationId
      ORDER BY payment.created_at DESC,payment.id DESC`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
  return { challans, payments };
}

export async function getApplicantPayment(paymentId: number, accountId: number) {
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT payment.id,payment.challan_id AS challanId,payment.receipt_number AS receiptNumber,
            payment.amount,payment.currency,payment.method,payment.status,payment.paid_at AS paidAt,
            payment.reconciliation_status AS reconciliationStatus,
            challan.challan_number AS challanNumber,challan.challan_type AS purpose
       FROM fee_payments payment
       JOIN fee_challans challan ON challan.id=payment.challan_id
       JOIN admission_applications application ON application.id=payment.application_id
      WHERE payment.id=:paymentId AND application.admission_account_id=:accountId`,
    { replacements: { paymentId, accountId }, type: QueryTypes.SELECT },
  );
  if (!rows[0]) throw new ApplicantExperienceError(404, 'Payment not found.', 'NOT_FOUND');
  return rows[0];
}

export async function downloadApplicantChallan(challanId: number, accountId: number): Promise<Buffer> {
  const challan = await FeeChallan.findOne({ where: { id: challanId } });
  if (!challan || !challan.applicationId || !(await AdmissionApplication.findOne({
    where: { id: challan.applicationId, admissionAccountId: accountId },
    attributes: ['id'],
  }))) throw new ApplicantExperienceError(404, 'Challan not found.', 'NOT_FOUND');
  return renderAdmissionChallanPdf(challanId);
}

export async function downloadApplicantReceipt(paymentId: number, accountId: number): Promise<Buffer> {
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT payment.receipt_number AS receiptNumber,payment.amount,payment.currency,
            payment.method,payment.paid_at AS paidAt,challan.challan_number AS challanNumber,
            challan.challan_type AS purpose
       FROM fee_payments payment
       JOIN fee_challans challan ON challan.id=payment.challan_id
       JOIN admission_applications application ON application.id=payment.application_id
      WHERE payment.id=:paymentId AND payment.status='VERIFIED'
        AND application.admission_account_id=:accountId`,
    { replacements: { paymentId, accountId }, type: QueryTypes.SELECT },
  );
  const receipt = rows[0];
  if (!receipt) throw new ApplicantExperienceError(404, 'Receipt not found.', 'NOT_FOUND');
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    document.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.fontSize(18).text('Admission Payment Receipt', { align: 'center' });
    document.moveDown();
    document.fontSize(11).text(`Receipt: ${String(receipt.receiptNumber)}`);
    document.text(`Challan: ${String(receipt.challanNumber)}`);
    document.text(`Purpose: ${String(receipt.purpose)}`);
    document.text(`Amount: ${String(receipt.currency)} ${Number(receipt.amount).toFixed(2)}`);
    document.text(`Method: ${String(receipt.method)}`);
    document.text(`Paid at: ${String(receipt.paidAt ?? '')}`);
    document.end();
  });
}

export async function listApplicantOffers(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  return AdmissionOffer.findAll({
    where: { applicationId },
    attributes: ['id', 'offerNumber', 'status', 'programAdmissionSessionId', 'meritListEntryId', 'quotaCode', 'issuedAt', 'validUntil', 'acceptedAt', 'declinedReason'],
    order: [['issuedAt', 'DESC'], ['id', 'DESC']],
  });
}

async function requireOwnedOffer(offerId: number, accountId: number): Promise<AdmissionOffer> {
  const offer = await AdmissionOffer.findByPk(offerId);
  if (!offer || !(await AdmissionApplication.findOne({
    where: { id: offer.applicationId, admissionAccountId: accountId },
    attributes: ['id'],
  }))) throw new ApplicantExperienceError(404, 'Offer not found.', 'NOT_FOUND');
  return offer;
}

export async function getApplicantOffer(offerId: number, accountId: number) {
  const offer = await requireOwnedOffer(offerId, accountId);
  return {
    id: offer.id,
    offerNumber: offer.offerNumber,
    applicationId: offer.applicationId,
    status: offer.status,
    programAdmissionSessionId: offer.programAdmissionSessionId,
    quotaCode: offer.quotaCode,
    issuedAt: offer.issuedAt,
    validUntil: offer.validUntil,
    acceptedAt: offer.acceptedAt,
    declinedReason: offer.declinedReason,
  };
}

export async function applicantOfferLetter(offerId: number, accountId: number): Promise<Buffer> {
  await requireOwnedOffer(offerId, accountId);
  return renderAdmissionOfferLetterPdf(offerId);
}

export async function applicantAcceptOffer(offerId: number, accountId: number, actorId: number | null) {
  await requireOwnedOffer(offerId, accountId);
  return acceptAdmissionOffer(offerId, actorId);
}

export async function applicantConfirmSeatFee(offerId: number, accountId: number, actorId: number | null) {
  const offer = await requireOwnedOffer(offerId, accountId);
  if (!offer.seatConfirmationFeeChallanId) {
    throw new ApplicantExperienceError(409, 'Create a seat confirmation fee challan first.', 'SEAT_CONFIRMATION_CHALLAN_REQUIRED');
  }
  return confirmSeatConfirmationFee({
    offerId,
    challanId: offer.seatConfirmationFeeChallanId,
    actorId,
  });
}

export async function applicantDeclineOffer(offerId: number, accountId: number, actorId: number | null, reason: string) {
  await requireOwnedOffer(offerId, accountId);
  return declineAdmissionOffer(offerId, reason, actorId);
}

export async function applicantRollSlips(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  return sequelize.query<Record<string, unknown>>(
    `SELECT c.id AS candidateId,c.roll_number AS rollNumber,c.seat_number AS seatNumber,
            s.test_date AS testDate,s.start_time AS startTime,s.end_time AS endTime,s.shift,
            r.code AS roomCode,r.name AS roomName,b.name AS buildingName,t.name AS testName
       FROM admission_test_candidates c
       JOIN admission_test_sessions s ON s.id=c.session_id AND s.published_slips=1
       JOIN admission_entry_tests t ON t.id=c.test_id
       LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
       LEFT JOIN academic_rooms r ON r.id=vr.room_id
       LEFT JOIN academic_buildings b ON b.id=r.building_id
      WHERE c.application_id=:applicationId
      ORDER BY s.test_date,s.start_time,c.id`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
}

export async function applicantRollSlipPdf(applicationId: number, candidateId: number, accountId: number): Promise<Buffer> {
  await requireOwnedApplication(applicationId, accountId);
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT c.roll_number AS rollNumber,c.seat_number AS seatNumber,
            s.test_date AS testDate,s.start_time AS startTime,s.end_time AS endTime,
            s.shift,r.code AS roomCode,t.name AS testName,t.instructions,
            COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.fullName')),
                     JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.name')),'Candidate') AS name
       FROM admission_test_candidates c
       JOIN admission_test_sessions s ON s.id=c.session_id AND s.published_slips=1
       JOIN admission_entry_tests t ON t.id=c.test_id
       JOIN admission_applications a ON a.id=c.application_id
       LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
       LEFT JOIN academic_rooms r ON r.id=vr.room_id
      WHERE c.id=:candidateId AND c.application_id=:applicationId`,
    { replacements: { candidateId, applicationId }, type: QueryTypes.SELECT },
  );
  const slip = rows[0];
  if (!slip) throw new ApplicantExperienceError(404, 'Roll slip not found.', 'NOT_FOUND');
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    document.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.fontSize(20).text('Entry Test Roll Slip', { align: 'center' });
    document.moveDown();
    document.fontSize(12).text(`Name: ${String(slip.name)}`);
    document.text(`Roll Number: ${String(slip.rollNumber ?? '')}`);
    document.text(`Test: ${String(slip.testName)}`);
    document.text(`Date: ${String(slip.testDate)}  Time: ${String(slip.startTime)} - ${String(slip.endTime)}`);
    document.text(`Shift: ${String(slip.shift ?? '')}`);
    document.text(`Venue Room: ${String(slip.roomCode ?? '')}  Seat: ${String(slip.seatNumber ?? '')}`);
    document.moveDown();
    document.text(`Instructions:\n${String(slip.instructions ?? 'Follow invigilator instructions.')}`);
    document.end();
  });
}

export async function applicantTestResults(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  return sequelize.query<Record<string, unknown>>(
    `SELECT test.id AS testId,test.name AS testName,test.total_marks AS totalMarks,
            marks.marks_obtained AS marksObtained,marks.is_absent AS isAbsent,
            marks.status AS status
       FROM admission_test_candidates candidate
       JOIN admission_entry_tests test ON test.id=candidate.test_id AND test.results_published=1
       JOIN admission_test_marks marks ON marks.candidate_id=candidate.id
        AND marks.status IN ('VERIFIED','AMENDED')
      WHERE candidate.application_id=:applicationId
      ORDER BY test.id`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
}

export async function applicantMeritPosition(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT run.id AS runId,run.round_number AS roundNumber,entry.outcome,
            entry.rank_position AS rankPosition,entry.program_admission_session_id AS programOfferingId,
            entry.quota_code AS quotaCode,entry.merit_score AS meritScore
       FROM admission_merit_list_entries entry
       JOIN admission_merit_runs run ON run.id=entry.run_id AND run.status='PUBLISHED'
      WHERE entry.application_id=:applicationId
      ORDER BY run.round_number DESC,run.id DESC`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
  return rows;
}

export async function applicantEnrollmentStatus(applicationId: number, accountId: number) {
  await requireOwnedApplication(applicationId, accountId);
  const [enrollment, blockers] = await Promise.all([
    AdmissionEnrollment.findOne({
      where: { applicationId },
      attributes: ['status', 'enrollmentNumber', 'studentNumber', 'provisionedAt', 'undoWindowExpiresAt'],
    }),
    enrollmentBlockers(applicationId),
  ]);
  return {
    status: enrollment?.status ?? (blockers.length ? 'BLOCKED' : 'READY'),
    registrationNumber: enrollment?.studentNumber ?? enrollment?.enrollmentNumber ?? null,
    provisionedAt: enrollment?.provisionedAt ?? null,
    blockers: enrollment ? [] : blockers,
  };
}

export async function applicantTracking(applicationId: number, accountId: number) {
  const application = await requireOwnedApplication(applicationId, accountId);
  const [cycle, events, statusHistory, offers, correctionRequest] = await Promise.all([
    AdmissionSession.findByPk(application.admissionSessionId),
    AdmissionApplicationEvent.findAll({
      where: { applicationId },
      attributes: ['eventType', 'occurredAt'],
      order: [['occurredAt', 'ASC']],
    }),
    AdmissionStatusHistory.findAll({
      where: { applicationId },
      attributes: ['newStatus', 'changedAt'],
      order: [['changedAt', 'ASC']],
    }),
    AdmissionOffer.findAll({ where: { applicationId }, order: [['issuedAt', 'DESC']] }),
    AdmissionApplicationCorrectionRequest.findOne({
      where: { applicationId, status: 'OPEN' },
      attributes: ['deadlineAt'],
      order: [['createdAt', 'DESC']],
    }),
  ]);
  const eventTimeline = applicantSafeTimeline(events);
  const timeline = eventTimeline.length
    ? eventTimeline
    : statusHistory.map((entry) => ({
      eventType: 'APPLICATION_STATUS',
      label: `Application status: ${String(entry.get('newStatus')).toLowerCase().replace(/_/g, ' ')}`,
      occurredAt: entry.get('changedAt') as Date,
    }));
  const latestOffer = offers[0];
  const seatConfirmationChallan = latestOffer?.seatConfirmationFeeChallanId
    ? await FeeChallan.findByPk(latestOffer.seatConfirmationFeeChallanId)
    : null;
  const nextSteps: Array<{ action: string; deadline: Date | string | null }> = [];
  const status = String(application.applicationStatus ?? 'DRAFT').toUpperCase();
  if (status === 'DRAFT') {
    nextSteps.push({ action: 'Complete and submit your application', deadline: cycle?.lateCloseAt ?? cycle?.applicationCloseAt ?? null });
  } else if (status.includes('CORRECTION')) {
    nextSteps.push({ action: 'Submit the requested corrections', deadline: correctionRequest?.deadlineAt ?? null });
  } else if (latestOffer?.status === 'ISSUED') {
    nextSteps.push({ action: 'Accept or decline your admission offer', deadline: latestOffer.validUntil ?? latestOffer.expiresAt });
  } else if (latestOffer?.status === 'ACCEPTED_PENDING_FEE') {
    const paid = seatConfirmationChallan && ['PAID', 'WAIVED'].includes(String(seatConfirmationChallan.status));
    nextSteps.push({
      action: paid ? 'Confirm your seat' : 'Pay the seat confirmation fee',
      deadline: latestOffer.validUntil ?? latestOffer.expiresAt,
    });
  } else if (latestOffer?.status === 'CONFIRMED' || latestOffer?.status === 'ACCEPTED') {
    nextSteps.push({ action: 'Complete enrollment requirements', deadline: null });
  } else if (status === 'ENROLLED') {
    nextSteps.push({ action: 'Enrollment complete', deadline: null });
  } else {
    nextSteps.push({ action: 'Wait for the next admission status update', deadline: null });
  }
  return {
    applicationId: application.id,
    applicationNumber: application.applicationNumber,
    currentStage: latestOffer?.status ?? application.applicationStatus,
    nextSteps,
    timeline,
  };
}

export async function createApplicantGrievance(input: {
  applicationId: number;
  accountId: number;
  actorId: number | null;
  type: GrievanceType;
  description: string;
  documentIds: number[];
}) {
  await requireOwnedApplication(input.applicationId, input.accountId);
  if (input.documentIds.length) {
    const documents = await sequelize.query<{ id: number }>(
      `SELECT id FROM application_documents WHERE application_id=:applicationId AND id IN (:documentIds)`,
      { replacements: { applicationId: input.applicationId, documentIds: input.documentIds }, type: QueryTypes.SELECT },
    );
    if (documents.length !== new Set(input.documentIds).size) {
      throw new ApplicantExperienceError(422, 'One or more attachments do not belong to this application.', 'VALIDATION_FAILED');
    }
  }
  const created = await createGrievance({
    applicationId: input.applicationId,
    type: input.type,
    description: input.description,
    attachments: input.documentIds.map((documentId) => ({ documentId })),
    actorId: input.actorId,
  });
  const grievanceId = Number(created.id);
  return applicantSafeGrievance(await getGrievance(grievanceId, false));
}

export async function listApplicantGrievances(applicationId: number, accountId: number, page: number, pageSize: number) {
  await requireOwnedApplication(applicationId, accountId);
  const [items, totals] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `SELECT id,application_id AS applicationId,type,description,attachments,status,
              sla_due_at AS slaDueAt,decision_note AS decisionNote,resolved_at AS resolvedAt,
              created_at AS createdAt,updated_at AS updatedAt
         FROM admission_grievances
        WHERE application_id=:applicationId
        ORDER BY created_at DESC,id DESC LIMIT :limit OFFSET :offset`,
      { replacements: { applicationId, limit: pageSize, offset: (page - 1) * pageSize }, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      'SELECT COUNT(*) AS total FROM admission_grievances WHERE application_id=:applicationId',
      { replacements: { applicationId }, type: QueryTypes.SELECT },
    ),
  ]);
  return {
    items: items.map((item) => applicantSafeGrievance(item)),
    total: Number(totals[0]?.total ?? 0),
    page,
    pageSize,
  };
}

export async function getApplicantGrievance(grievanceId: number, accountId: number) {
  const rows = await sequelize.query<{ id: number }>(
    `SELECT grievance.id
       FROM admission_grievances grievance
       JOIN admission_applications application ON application.id=grievance.application_id
      WHERE grievance.id=:grievanceId AND application.admission_account_id=:accountId`,
    { replacements: { grievanceId, accountId }, type: QueryTypes.SELECT },
  );
  if (!rows[0]) throw new ApplicantExperienceError(404, 'Grievance not found.', 'NOT_FOUND');
  return applicantSafeGrievance(await getGrievance(grievanceId, false));
}

export async function applicantNotificationPreferences(accountId: number) {
  const profile = await ApplicantAuthProfile.findByPk(accountId);
  if (!profile) throw new ApplicantExperienceError(404, 'Applicant profile not found.', 'NOT_FOUND');
  return getApplicantNotificationPreferences(profile.profileData);
}

export async function updateApplicantNotificationPreferences(
  accountId: number,
  patch: Partial<ApplicantNotificationPreferences>,
) {
  const profile = await ApplicantAuthProfile.findByPk(accountId);
  if (!profile) throw new ApplicantExperienceError(404, 'Applicant profile not found.', 'NOT_FOUND');
  const profileData = profile.profileData ?? {};
  const notificationPreferences = {
    ...getApplicantNotificationPreferences(profileData),
    ...patch,
  };
  await profile.update({ profileData: { ...profileData, notificationPreferences } });
  return notificationPreferences;
}

export async function submitPublicApplicantInquiry(input: LeadInput) {
  await createOrDedupeLead(input);
  return { received: true };
}

export async function publicPublishedResults(applicationNumber: string, dateOfBirth: string) {
  const application = await AdmissionApplication.findOne({
    where: { applicationNumber },
    attributes: ['id', 'admissionAccountId', 'applicantProfile'],
  });
  if (!application) throw new ApplicantExperienceError(404, 'Results not found.', 'NOT_FOUND');
  const applicationProfile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  let storedDate = typeof applicationProfile.dateOfBirth === 'string' ? applicationProfile.dateOfBirth.slice(0, 10) : null;
  if (application.admissionAccountId) {
    const profile = await ApplicantAuthProfile.findByPk(application.admissionAccountId);
    const accountDate = profile?.profileData?.dateOfBirth;
    if (typeof accountDate === 'string') storedDate = accountDate.slice(0, 10);
  }
  if (!storedDate || storedDate !== dateOfBirth) {
    throw new ApplicantExperienceError(404, 'Results not found.', 'NOT_FOUND');
  }
  const [testResults, merit] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `SELECT test.name AS testName,test.total_marks AS totalMarks,
              marks.marks_obtained AS marksObtained,marks.is_absent AS isAbsent
         FROM admission_test_candidates candidate
         JOIN admission_entry_tests test ON test.id=candidate.test_id AND test.results_published=1
         JOIN admission_test_marks marks ON marks.candidate_id=candidate.id
          AND marks.status IN ('VERIFIED','AMENDED')
        WHERE candidate.application_id=:applicationId
        ORDER BY test.id`,
      { replacements: { applicationId: application.id }, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT run.round_number AS roundNumber,entry.outcome,entry.rank_position AS rankPosition,
              entry.program_admission_session_id AS programOfferingId,entry.quota_code AS quotaCode,
              entry.merit_score AS meritScore
         FROM admission_merit_list_entries entry
         JOIN admission_merit_runs run ON run.id=entry.run_id AND run.status='PUBLISHED'
        WHERE entry.application_id=:applicationId
        ORDER BY run.round_number DESC,run.id DESC`,
      { replacements: { applicationId: application.id }, type: QueryTypes.SELECT },
    ),
  ]);
  return { testResults, merit };
}
