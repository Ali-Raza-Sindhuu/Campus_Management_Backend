import { Op, type Transaction } from 'sequelize';
import { AdmissionApplication, Curriculum, CurriculumVersion, StudentsUser } from '../../../../models/index.js';
import { AdmissionOffer, AdmissionOfferHistory } from '../models/admissionWorkflow.js';
import { AdmissionCondition, AdmissionSeatAllocation, AdmissionSettings, FeeChallan, FeeStructure, ScholarshipAward, StudentAdmissionRecord, StudentIdRegistry, type Row } from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { loadSettings, syncConditions } from './conditionService.js';
import { notifyApplication } from '../../notifications/services/admissionNotifications.js';
import { evaluateApplicationGate, GateError } from './gateService.js';
import { issueAssessment } from '../../fees/services/feeService.js';
import { issueLetter } from './letterService.js';
import { confirmSeat, holdSeat, nextWaitlisted, releaseSeat, removeFromWaitlist } from './seatService.js';
import { generateStudentNumber } from '../../student-identity/services/studentIdService.js';
import { assignAcademicGrouping } from '../../student-records/services/academicHandoverService.js';
import { StudentStatus, StudentStatusHistory } from '../../../../models/studentSIS.js';

export async function beforeOfferIssue(input: { applicationId: number; offerId?: number | null; expiresAt?: Date | null; actorId: number | null; transaction: Transaction }): Promise<{ expiresAt: Date; conditions: Row[]; letter: Row | null }> {
  const initial = await evaluateApplicationGate(input.applicationId, 'OFFER', input.transaction);
  if (!initial) throw new Error('Application not found');
  const conditions = initial.strict ? await syncConditions(input.applicationId, input.actorId, input.transaction) : [];
  const gate = initial.strict ? await evaluateApplicationGate(input.applicationId, 'OFFER', input.transaction) : initial;
  if (!gate) throw new Error('Application not found');
  if (gate.strict && gate.blockers.length) throw new GateError('Application is blocked from receiving an offer', gate.blockers);
  const settings = await loadSettings(input.transaction);
  const expiresAt = input.expiresAt ?? new Date(Date.now() + Number(settings.defaultOfferValidityDays) * 86_400_000);
  if (gate.strict) {
    const category = gate.context.application.admissionCategory || 'OPEN_MERIT';
    await holdSeat({ applicationId: input.applicationId, offeringId: gate.context.offering.id, quotaCode: category, offerId: input.offerId ?? null, transaction: input.transaction });
  }
  const pending = await AdmissionCondition.count({ where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING', 'SUBMITTED'] } }, transaction: input.transaction });
  const letter = await issueLetter({ applicationId: input.applicationId, type: pending ? 'CONDITIONAL_OFFER' : 'OFFER', actorId: input.actorId, extra: { expiresAt: expiresAt.toISOString() }, transaction: input.transaction });
  return { expiresAt, conditions, letter };
}

export async function onOfferAccepted(input: { applicationId: number; actorId: number | null; transaction: Transaction }): Promise<Row | null> {
  const gate = await evaluateApplicationGate(input.applicationId, 'ENROLLMENT', input.transaction);
  if (!gate) throw new Error('Application not found');
  const settings = await AdmissionSettings.findByPk(1, { transaction: input.transaction });
  if (settings?.oneAcceptancePerApplicant) {
    const current = gate.context.application;
    const applications = await AdmissionApplication.findAll({ where: { admissionSessionId: current.admissionSessionId }, transaction: input.transaction });
    const cnic = String(gate.context.profile.cnic ?? '').replace(/\D/g, '');
    const matches = applications.filter((candidate) => candidate.id !== current.id && ((current.admissionAccountId && candidate.admissionAccountId === current.admissionAccountId) || (cnic.length >= 8 && String((candidate.applicantProfile as Record<string, unknown> | null)?.cnic ?? '').replace(/\D/g, '') === cnic)));
    const otherOffers = matches.length ? await AdmissionOffer.findAll({ where: { applicationId: { [Op.in]: matches.map((item) => item.id) }, status: 'ISSUED' }, transaction: input.transaction, lock: input.transaction.LOCK.UPDATE }) : [];
    for (const offer of otherOffers) {
      await offer.update({ status: 'WITHDRAWN', respondedAt: new Date() }, { transaction: input.transaction });
      await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: 'ISSUED', newStatus: 'WITHDRAWN', changedBy: input.actorId, changedAt: new Date(), remarks: 'Applicant accepted another offer in this session' }, { transaction: input.transaction });
      await onOfferClosed({ applicationId: Number(offer.applicationId), reason: 'WITHDRAWN', transaction: input.transaction });
      const otherApplication = await AdmissionApplication.findByPk(offer.applicationId, { transaction: input.transaction });
      if (otherApplication) await notifyApplication(otherApplication, `offer-withdrawn:${offer.id}`, 'OFFER_WITHDRAWN', 'Admission offer withdrawn', 'Another offer in this admission session was accepted.', input.transaction);
    }
  }
  if (gate.strict) {
    const structures = await FeeStructure.findAll({ where: { programId: gate.context.program.id, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: new Date().toISOString().slice(0, 10) } }, transaction: input.transaction });
    const applicable = structures.some((item) => !item.effectiveUntil || String(item.effectiveUntil) >= new Date().toISOString().slice(0, 10));
    if (applicable) {
      const { buildAssessment } = await import('../../fees/services/feeService.js');
      try {
        const assessment = await buildAssessment({ applicationId: input.applicationId, actorId: input.actorId, transaction: input.transaction });
        const issued = await issueAssessment({ assessmentId: assessment.id, actorId: input.actorId, transaction: input.transaction });
        return issued.assessment;
      } catch (error) {
        if (!(error instanceof (await import('../../fees/services/feeService.js')).FeeError) || error.code !== 'NO_FEE_STRUCTURE') throw error;
        await audit(input.actorId, 'ADMISSION_FEE_STRUCTURE_MISSING', 'AdmissionApplication', input.applicationId, { programId: gate.context.program.id }, input.transaction);
      }
    } else {
      await audit(input.actorId, 'ADMISSION_FEE_STRUCTURE_MISSING', 'AdmissionApplication', input.applicationId, { programId: gate.context.program.id }, input.transaction);
    }
  }
  return null;
}

export async function onOfferClosed(input: { applicationId: number; reason: 'DECLINED' | 'EXPIRED' | 'WITHDRAWN' | 'REJECTED' | 'CANCELLED'; transaction: Transaction }): Promise<void> {
  const released = await releaseSeat(input.applicationId, input.reason, input.transaction);
  await FeeChallan.update({ status: 'CANCELLED', cancelledReason: `Offer ${input.reason.toLowerCase()}` }, { where: { applicationId: input.applicationId, status: { [Op.in]: ['UNPAID', 'OVERDUE'] } }, transaction: input.transaction });
  if (!released) return;
  const entry = await nextWaitlisted(released.offeringId, released.quotaCode, input.transaction);
  if (entry) await promoteWaitlistEntry(Number(entry.id), null, input.transaction);
}

export async function promoteWaitlistEntry(entryId: number, actorId: number | null, transaction: Transaction): Promise<Row | null> {
  const { AdmissionWaitlistEntry } = await import('../../student-records/models/admissionManagement.js');
  const entry = await AdmissionWaitlistEntry.findByPk(entryId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!entry || entry.status !== 'ACTIVE') return null;
  const application = await AdmissionApplication.findByPk(entry.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) { await removeFromWaitlist(Number(entry.applicationId), 'REMOVED', transaction); return null; }
  const offer = await AdmissionOffer.create({ applicationId: application.id, decisionSource: 'WAITLIST', status: 'ISSUED', expiresAt: new Date(Date.now() + 7 * 86_400_000), issuedBy: actorId, issuedAt: new Date() }, { transaction });
  await holdSeat({ applicationId: application.id, offeringId: entry.programAdmissionSessionId, quotaCode: entry.quotaCode, offerId: offer.id, transaction });
  await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: null, newStatus: 'ISSUED', changedBy: actorId, changedAt: new Date(), remarks: 'Promoted from waitlist' }, { transaction });
  await application.update({ applicationStatus: 'ELIGIBLE' }, { transaction });
  await removeFromWaitlist(application.id, 'PROMOTED', transaction, offer.id);
  await issueLetter({ applicationId: application.id, type: 'OFFER', actorId, extra: { expiresAt: offer.expiresAt.toISOString(), promotedFromWaitlist: true }, transaction });
  await audit(actorId, 'ADMISSION_WAITLIST_PROMOTED', 'AdmissionApplication', application.id, { offerId: offer.id }, transaction);
  return offer;
}

/** Finalize the student number/record after the controller has created StudentsUser in this transaction. */
export async function finalizeEnrollment(input: { applicationId: number; enrollment: Row; student: StudentsUser; actorId: number | null; transaction: Transaction }): Promise<{ studentNumber: string; rollNumber: string; record: Row }> {
  const gate = await evaluateApplicationGate(input.applicationId, 'ENROLLMENT', input.transaction);
  if (!gate) throw new Error('Application not found');
  if (gate.strict && gate.blockers.length) throw new GateError('Application is blocked from enrollment', gate.blockers);
  if (gate.strict) await confirmSeat(input.applicationId, input.transaction);
  const offeringCurriculumVersionId = Number(gate.context.offering.get('curriculumVersionId') ?? 0);
  const curriculum = await Curriculum.findOne({ where: { programId: gate.context.program.id, isActive: true }, transaction: input.transaction });
  if (!curriculum) throw new Error('An active curriculum is required before enrollment approval');
  const effectiveDate = gate.context.intakeSemester?.startDate ?? new Date().toISOString().slice(0, 10);
  const publishedVersions = await CurriculumVersion.findAll({
    where: {
      curriculumId: curriculum.id,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: effectiveDate },
      [Op.and]: [
        { [Op.or]: [{ effectiveAdmissionSessionId: gate.context.session.id }, { effectiveAdmissionSessionId: null }] },
        { [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: effectiveDate } }] },
      ],
    },
    order: [['effectiveFrom', 'DESC']],
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  const curriculumVersion = offeringCurriculumVersionId
    ? publishedVersions.find((item) => Number(item.id) === offeringCurriculumVersionId)
    : publishedVersions.find((item) => Number(item.effectiveAdmissionSessionId ?? 0) === gate.context.session.id)
      ?? publishedVersions[0];
  if (!curriculumVersion) throw new Error('No published curriculum version is effective for this intake');

  const studentId = await generateStudentNumber(gate.context, input.actorId, input.transaction, 'STUDENT_ID');
  const rollId = await generateStudentNumber(gate.context, input.actorId, input.transaction, 'ROLL_NUMBER');
  const studentNumber = studentId.studentNumber;
  const rollNumber = rollId.studentNumber;
  const registryIds = await StudentIdRegistry.findAll({
    where: { applicationId: input.applicationId, identifierType: { [Op.in]: ['STUDENT_ID', 'ROLL_NUMBER'] }, status: 'ASSIGNED' },
    transaction: input.transaction,
  });
  for (const registry of registryIds) await registry.update({ userId: input.student.userId }, { transaction: input.transaction });
  await input.student.update({ studentNumber, rollNumber }, { transaction: input.transaction });
  const allocation = await AdmissionSeatAllocation.findOne({ where: { applicationId: input.applicationId }, transaction: input.transaction });
  const issuedAssessment = await (await import('../../student-records/models/admissionManagement.js')).FeeAssessment.findOne({ where: { applicationId: input.applicationId, status: 'ISSUED' }, order: [['version', 'DESC']], transaction: input.transaction });
  const application = gate.context.application;
  const record = await StudentAdmissionRecord.create({ studentUserId: input.student.userId, applicationId: input.applicationId, enrollmentId: input.enrollment.id, studentNumber, rollNumber, programId: gate.context.program.id, departmentId: gate.context.program.departmentId, degreeId: gate.context.program.degreeId, curriculumVersionId: curriculumVersion.id, cohortId: null, admissionSessionId: gate.context.session.id, entrySemesterId: gate.context.session.intakeSemesterId ?? null, entrySemesterNumber: application.entrySemesterNumber ?? 1, applicantType: application.applicantType, admissionCategory: application.admissionCategory, quotaCode: allocation?.quotaCode ?? null, feeAssessmentId: issuedAssessment?.id ?? null, scholarshipAwardIds: [], admissionDate: new Date().toISOString().slice(0, 10), status: 'ACTIVE' }, { transaction: input.transaction });
  await assignAcademicGrouping({ record, enrollmentId: input.enrollment.id, actorId: input.actorId, transaction: input.transaction });
  await StudentStatus.create({ studentUserId: input.student.userId, status: 'ACTIVE', reason: 'Enrollment approved', version: 0, changedBy: input.actorId }, { transaction: input.transaction });
  await StudentStatusHistory.create({ studentUserId: input.student.userId, previousStatus: null, newStatus: 'ACTIVE', reason: 'Enrollment approved', changedBy: input.actorId, changedAt: new Date() }, { transaction: input.transaction });
  const awards = await ScholarshipAward.findAll({ where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE'] } }, transaction: input.transaction });
  for (const award of awards) await award.update({ studentUserId: input.student.userId, status: 'ACTIVE' }, { transaction: input.transaction });
  await record.update({ scholarshipAwardIds: awards.map((award) => award.id) }, { transaction: input.transaction });
  await issueLetter({ applicationId: input.applicationId, type: 'ADMISSION_CONFIRMATION', actorId: input.actorId, extra: { studentNumber }, transaction: input.transaction });
  if (application.applicantType === 'INTERNATIONAL') await issueLetter({ applicationId: input.applicationId, type: 'VISA_SUPPORT', actorId: input.actorId, extra: { studentNumber }, transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_STUDENT_NUMBER_ISSUED', 'StudentAdmissionRecord', record.id, { studentNumber, rollNumber, registryIds: registryIds.map((row) => row.id) }, input.transaction);
  return { studentNumber, rollNumber, record };
}

export async function maintenanceRun(transaction: Transaction): Promise<{ expiredOffers: number; expiredConditions: number; refreshedChallans: number; promoted: number }> {
  const now = new Date();
  const expired = await AdmissionOffer.findAll({ where: { status: 'ISSUED', expiresAt: { [Op.lt]: now } }, transaction, lock: transaction.LOCK.UPDATE });
  let promoted = 0;
  for (const offer of expired) { await offer.update({ status: 'EXPIRED', respondedAt: now }, { transaction }); await onOfferClosed({ applicationId: Number(offer.applicationId), reason: 'EXPIRED', transaction }); }
  const conditions = await (await import('./conditionService.js')).expireOverdueConditions(transaction);
  const refreshed = await (await import('../../fees/services/feeService.js')).refreshChallans(new Date().toISOString().slice(0, 10), transaction);
  for (const offer of expired) if (await AdmissionOffer.count({ where: { applicationId: offer.applicationId, decisionSource: 'WAITLIST', status: 'ISSUED' }, transaction })) promoted += 1;
  return { expiredOffers: expired.length, expiredConditions: conditions.length, refreshedChallans: refreshed.overdue + refreshed.lateFeesUpdated, promoted };
}
