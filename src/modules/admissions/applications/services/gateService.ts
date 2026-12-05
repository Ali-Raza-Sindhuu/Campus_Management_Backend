import type { Transaction } from 'sequelize';
import { AdmissionOffer } from '../models/admissionWorkflow.js';
import { AdmissionCondition, AdmissionEnglishProficiencyRecord, AdmissionSeatAllocation, CreditTransferRequest, InternationalApplicantDetails } from '../../student-records/models/admissionManagement.js';
import { ProgrammePathway } from '../../../academic/index.js';
import { Op } from 'sequelize';
import { evaluateGates, type Blocker, type GateFacts } from './admissionRules.js';
import { loadContext, todayIso, type AdmissionContext } from './admissionContext.js';
import { internationalFacts, loadSettings } from './conditionService.js';
import { openDuplicateCount } from './duplicateService.js';
import { enrollmentPaymentStatus, type EnrollmentPayment } from '../../fees/services/feeService.js';
import { englishTestIsCurrent } from './specialCasesPolicy.js';

/** Raised when a stage gate fails; controllers answer 409 with the blockers. */
export class GateError extends Error { constructor(message: string, public blockers: Blocker[], public status = 409) { super(message); } }

export interface GateEvaluation { context: AdmissionContext; strict: boolean; blockers: Blocker[]; payment: EnrollmentPayment; facts: GateFacts }

/**
 * Evaluates the OFFER or ENROLLMENT gate. Offerings that have not opted in to strict admission controls keep the
 * legacy behaviour (no extra blockers), so existing admission cycles are unaffected until an administrator enables them.
 */
export async function evaluateApplicationGate(applicationId: number, stage: 'OFFER' | 'ENROLLMENT', transaction?: Transaction): Promise<GateEvaluation | null> {
  const context = await loadContext(applicationId, transaction);
  if (!context) return null;
  const strict = Boolean(context.offering.strictAdmissionControls);
  const [settings, conditions, details, openFlags, acceptedOffer, seat, transfers, currentEnglishRecord] = await Promise.all([
    loadSettings(transaction), AdmissionCondition.findAll({ where: { applicationId }, transaction }), InternationalApplicantDetails.findOne({ where: { applicationId }, transaction }), openDuplicateCount(applicationId, transaction),
    AdmissionOffer.findOne({ where: { applicationId, status: { [Op.in]: ['ACCEPTED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED'] } }, transaction }), AdmissionSeatAllocation.findOne({ where: { applicationId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } }, transaction }),
    CreditTransferRequest.findOne({ where: { applicationId }, transaction }),
    context.application.applicantType === 'INTERNATIONAL'
      ? AdmissionEnglishProficiencyRecord.findOne({
        where: { applicationId, status: 'VERIFIED' },
        order: [['expiresAt', 'DESC'], ['id', 'DESC']],
        transaction,
      })
      : Promise.resolve(null),
  ]);
  const payment = await enrollmentPaymentStatus(applicationId, strict, transaction);
  const application = context.application;
  const entryNeedsPathway = application.entryType !== 'FRESH' || application.entrySemesterNumber > 1;
  const pathway = entryNeedsPathway ? await ProgrammePathway.findOne({ where: { toProgramId: context.program.id, isActive: true, pathwayType: { [Op.in]: ['ARTICULATION', 'LATERAL_ENTRY'] }, entrySemesterNumber: application.entrySemesterNumber }, transaction }) : null;
  const facts: GateFacts = {
    stage, today: todayIso(), applicantType: application.applicantType, openDuplicateFlags: openFlags,
    conditions: conditions.map((row) => ({ conditionType: row.conditionType, title: row.title, requiredBefore: row.requiredBefore, status: row.status, deadline: row.deadline ? String(row.deadline) : null })),
    international: internationalFacts(details), classesStartDate: context.classesStartDate, passportMinimumValidityMonths: Number(settings.passportMinimumValidityMonths),
    offerAccepted: Boolean(acceptedOffer), seatHeld: Boolean(seat), seatRequired: strict, feeRequired: strict, assessmentIssued: payment.assessmentIssued, enrollmentPaymentSatisfied: payment.satisfied, openOnlinePaymentVerification: payment.pendingVerification,
    creditTransferPending: Boolean(transfers && ['SUBMITTED', 'UNDER_REVIEW'].includes(transfers.status)), entryNeedsPathway, pathwayFound: Boolean(pathway),
  };
  const blockers = strict ? evaluateGates(facts) : [];
  const hasCurrentEnglishRecord = Boolean(
    currentEnglishRecord && englishTestIsCurrent(String(currentEnglishRecord.expiresAt), todayIso()),
  );
  if (strict && application.applicantType === 'INTERNATIONAL' && details?.englishTestType !== 'EXEMPT' && !hasCurrentEnglishRecord) {
    blockers.push({ code: 'ENGLISH_PROFICIENCY_EXPIRED_OR_UNVERIFIED', message: 'A current, reviewer-verified English proficiency record is required.' });
  }
  return { context, strict, blockers, payment, facts };
}
