import { createHash, randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import type { Request, Response } from 'express';
import { Op, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { passwordPolicyMessage } from '../../../../lib/passwordPolicy.js';
import { AdmissionAccount, AdmissionApplication, AdmissionFeeVoucher, AcademicRecord, ApplicationDocument, AdmissionStatusHistory, ProgramAdmissionSession, StudentsUser, StudentProfile, StudentGuardian, User, Role } from '../../../../models/index.js';
import { AdmissionActivationToken, AdmissionBankSettings, AdmissionEnrollment, AdmissionOffer, AdmissionOfferHistory, DirectAdmissionDecision, StudentAccountProvisioningHistory } from '../models/admissionWorkflow.js';
import { evaluateDirectAdmissionReadiness } from '../../student-records/services/admissionReadiness.js';
import { notifyApplication } from '../../notifications/services/admissionNotifications.js';
import { beforeOfferIssue, finalizeEnrollment, onOfferAccepted, onOfferClosed } from '../services/flowService.js';
import { GateError } from '../services/gateService.js';
import { AdmissionSettings, StudentAdmissionRecord } from '../../student-records/models/admissionManagement.js';
import { SeatUnavailableError } from '../services/seatService.js';
import { enrollmentPaymentStatus } from '../../fees/services/feeService.js';
import { config } from '../../../../config/env.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import { StudentActivationToken } from '../../../../models/studentSIS.js';
import { getStudentActivationSummary } from '../../student-records/services/activationSummary.js';
import { latestApplicationEligibility } from '../services/admissionEligibilityService.js';
import { createOfferLetterVersion, nextOfferNumber } from '../services/admissionOfferService.js';

const idParam = (request: Request, key: string): number => Number(request.params[key]);
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const appProfile = (application: AdmissionApplication) => (application.applicantProfile ?? {}) as Record<string, unknown>;
const activationTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

async function readiness(applicationId: number, transaction?: Transaction) {
  const application = await AdmissionApplication.findByPk(applicationId, { include: [{ model: ProgramAdmissionSession, as: 'programAdmissionSession' }, { model: AcademicRecord, as: 'academicRecords' }, { model: ApplicationDocument, as: 'documents' }], transaction });
  if (!application) return null;
  const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
  const documents = application.get('documents') as ApplicationDocument[];
  const eligibilityEvaluation = await latestApplicationEligibility(applicationId, transaction);
  const evaluationResult = eligibilityEvaluation?.snapshot as { result?: { rules?: Array<{ passed: boolean; message: string }> } } | undefined;
  const result = evaluateDirectAdmissionReadiness({
    applicationStatus: application.applicationStatus,
    paymentStatus: application.paymentStatus,
    paymentTiming: offering.paymentTiming,
    offeringAvailable: offering.isAvailable,
    eligibilityPassed: eligibilityEvaluation?.outcome === 'PASS',
    eligibilityMessages: evaluationResult?.result?.rules?.filter((rule) => !rule.passed).map((rule) => rule.message) ?? [],
    requiredDocuments: (offering.requiredDocuments ?? []).map((item) => ({ documentType: item.documentType, required: item.required, verificationStatus: documents.find((document) => document.documentType === item.documentType)?.verificationStatus ?? 'MISSING' })),
  });
  return { application, offering, result, eligibilityEvaluation };
}

export async function ensureEnrollmentRequestAfterPayment(applicationId: number, actor: number | null, transaction: Transaction): Promise<AdmissionEnrollment | null> {
  const payment = await enrollmentPaymentStatus(applicationId, true, transaction);
  if (!payment.satisfied) return null;
  const offer = await AdmissionOffer.findOne({ where: { applicationId, status: { [Op.in]: ['ACCEPTED', 'CONFIRMED'] } }, transaction, lock: transaction.LOCK.UPDATE });
  if (!offer) return null;
  const decision = await DirectAdmissionDecision.findOne({ where: { applicationId }, order: [['decidedAt', 'DESC']], transaction });
  if (offer.decisionSource === 'DIRECT_DECISION' && decision?.decision !== 'APPROVED') return null;
  const [enrollment] = await AdmissionEnrollment.findOrCreate({ where: { applicationId }, defaults: { applicationId, offerId: offer.id, status: 'PENDING_APPROVAL' }, transaction, lock: transaction.LOCK.UPDATE });
  await StudentAccountProvisioningHistory.findOrCreate({
    where: { enrollmentId: enrollment.id, event: 'PAYMENT_GATE_SATISFIED' },
    defaults: {
      enrollmentId: enrollment.id,
      event: 'PAYMENT_GATE_SATISFIED',
      details: 'Enrollment payment requirement satisfied; awaiting administrator approval before student provisioning.',
      changedBy: actor,
      changedAt: new Date(),
    },
    transaction,
  });
  return enrollment;
}

export async function decideDirectAdmission(request: Request, response: Response): Promise<void> {
  const input = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), remarks: z.string().trim().max(4000).optional() }).strict().safeParse(request.body);
  if (!input.success || (input.data.decision === 'REJECTED' && !input.data.remarks)) { response.status(400).json({ success: false, message: 'A rejection reason is required', errors: input.success ? [] : input.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const review = await readiness(idParam(request, 'id'), transaction);
    if (!review) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
    const { application, result } = review;
    if (!['VERIFIED', 'ELIGIBLE'].includes(application.applicationStatus)) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Verify the application before recording an admission decision', errors: [] }); return; }
    if (input.data.decision === 'APPROVED' && !result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'The application is not ready for direct admission approval', errors: result.blockers }); return; }
    const previousStatus = application.applicationStatus;
    const nextStatus = input.data.decision === 'APPROVED' ? 'SELECTED' : 'REJECTED';
    const decision = await DirectAdmissionDecision.create({ applicationId: application.id, decision: input.data.decision, remarks: input.data.remarks ?? null, decidedBy: actorId(request), decidedAt: new Date() }, { transaction });
    await application.update({ applicationStatus: nextStatus, updatedBy: actorId(request) }, { transaction });
    await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: nextStatus, changedBy: actorId(request), remarks: `DIRECT_ADMISSION_${input.data.decision}${input.data.remarks ? `: ${input.data.remarks}` : ''}` }, { transaction });
    await notifyApplication(application, `direct-decision:${decision.id}`, `DIRECT_ADMISSION_${decision.decision}`, `Direct admission ${decision.decision.toLowerCase()}`, decision.remarks ?? 'Your direct admission decision has been recorded.', transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Direct admission decision recorded', data: { decision, readiness: result } });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function issueDirectAdmissionOffer(request: Request, response: Response): Promise<void> {
  const input = z.object({ expiresAt: z.string().datetime().optional() }).strict().safeParse(request.body);
  if (!input.success || (input.data.expiresAt && new Date(input.data.expiresAt) <= new Date())) { response.status(400).json({ success: false, message: 'Offer expiry must be a future date', errors: input.success ? [] : input.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const review = await readiness(idParam(request, 'id'), transaction);
    if (!review) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
    const { application, result } = review;
    if (!result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Application is not currently ready for an offer', errors: result.blockers }); return; }
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: application.id }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (decision?.decision !== 'APPROVED') { await transaction.rollback(); response.status(409).json({ success: false, message: 'An approved direct admission decision is required before issuing an offer', errors: [] }); return; }
    const active = await AdmissionOffer.findOne({ where: { applicationId: application.id, status: { [Op.in]: ['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'] } }, transaction, lock: transaction.LOCK.UPDATE });
    if (active) { await transaction.rollback(); response.status(409).json({ success: false, message: 'An active offer already exists', errors: [] }); return; }
    const now = new Date();
    const settings = await AdmissionSettings.findByPk(1, { transaction });
    const expiresAt = input.data.expiresAt ? new Date(input.data.expiresAt) : new Date(now.getTime() + Number(settings?.defaultOfferValidityDays ?? 7) * 86_400_000);
    const offer = await AdmissionOffer.create({
      applicationId: application.id,
      offerNumber: await nextOfferNumber(application.admissionSessionId, transaction),
      decisionSource: 'DIRECT_DECISION',
      status: 'ISSUED',
      expiresAt,
      validUntil: expiresAt,
      programAdmissionSessionId: application.programAdmissionSessionId,
      quotaCode: application.admissionCategory || 'OPEN_MERIT',
      issuedBy: actorId(request),
      issuedAt: now,
    }, { transaction });
    const previousStatus = application.applicationStatus;
    await application.update({ applicationStatus: 'OFFERED', offerStage: 'OFFERED', offerId: offer.id, updatedBy: actorId(request) }, { transaction });
    await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'OFFERED', changedBy: actorId(request), remarks: 'Admission offer issued' }, { transaction });
    const flow = await beforeOfferIssue({ applicationId: application.id, offerId: offer.id, expiresAt, actorId: actorId(request), transaction });
    await offer.update({ expiresAt: flow.expiresAt, validUntil: flow.expiresAt }, { transaction });
    await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: null, newStatus: 'ISSUED', changedBy: actorId(request), changedAt: now, remarks: null }, { transaction });
    await notifyApplication(application, `offer-issued:${offer.id}`, 'OFFER_CREATED', 'Admission offer issued', `Respond to your offer by ${new Date(offer.expiresAt).toLocaleDateString()}.`, transaction);
    await createOfferLetterVersion(offer.id, actorId(request), transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Admission offer issued', data: { offer, conditions: flow.conditions } });
  } catch (error) { await transaction.rollback(); if (error instanceof GateError) { response.status(error.status).json({ success: false, message: error.message, errors: error.blockers }); return; } if (error instanceof SeatUnavailableError) { response.status(409).json({ success: false, message: error.message, errors: [{ waitlistEnabled: error.waitlistEnabled, quotaCode: error.quotaCode }] }); return; } throw error; }
}

export async function listStudentOffers(request: Request, response: Response): Promise<void> {
  const account = request.admissionAccount;
  if (!account) { response.status(401).json({ success: false, message: 'Applicant authentication required', errors: [] }); return; }
  const offers = await AdmissionOffer.findAll({ include: [{ model: AdmissionApplication, as: 'application', where: { admissionAccountId: account.id }, include: [{ model: ProgramAdmissionSession, as: 'programAdmissionSession' }, { model: AdmissionFeeVoucher, as: 'voucher' }] }, { model: AdmissionOfferHistory, as: 'history' }], order: [['issuedAt', 'DESC']] });
  response.json({ success: true, message: 'Admission offers retrieved', data: offers });
}

export async function respondToOffer(request: Request, response: Response): Promise<void> {
  const input = z.object({ action: z.enum(['ACCEPT', 'DECLINE']) }).strict().safeParse(request.body);
  if (!input.success || !request.admissionAccount) { response.status(request.admissionAccount ? 400 : 401).json({ success: false, message: 'Invalid offer response', errors: input.success ? [] : input.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(idParam(request, 'offerId'), { transaction, lock: transaction.LOCK.UPDATE, include: [{ model: AdmissionApplication, as: 'application', where: { admissionAccountId: request.admissionAccount.id } }] });
    if (!offer) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Offer not found', errors: [] }); return; }
    if (offer.status !== 'ISSUED') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Offer is no longer awaiting a response', errors: [] }); return; }
    const now = new Date();
    if (offer.expiresAt <= now) {
      await offer.update({ status: 'EXPIRED', respondedAt: now }, { transaction });
      await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: 'ISSUED', newStatus: 'EXPIRED', changedAt: now, remarks: 'Expired before applicant response' }, { transaction });
      await onOfferClosed({ applicationId: offer.applicationId, reason: 'EXPIRED', transaction, offerId: offer.id, actorId: actorId(request) });
      await transaction.commit();
      response.status(409).json({ success: false, message: 'This offer has expired', errors: [] });
      return;
    }
    const status = input.data.action === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
    await offer.update({ status, respondedAt: now }, { transaction });
    await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: 'ISSUED', newStatus: status, changedAt: now, remarks: null }, { transaction });
    const application = await AdmissionApplication.findByPk(offer.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (application) await notifyApplication(application, `offer-response:${offer.id}:${status}`, `OFFER_${status}`, `Admission offer ${status.toLowerCase()}`, `Your admission offer was ${status.toLowerCase()}.`, transaction);
    if (application && status === 'ACCEPTED') {
      const previousStatus = application.applicationStatus;
      await application.update({ applicationStatus: 'ACCEPTED', offerStage: 'CONFIRMED', offerId: offer.id }, { transaction });
      await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'ACCEPTED', remarks: 'Applicant accepted direct-admission offer', changedBy: null }, { transaction });
      await onOfferAccepted({ applicationId: application.id, actorId: null, transaction });
    }
    if (application && status === 'DECLINED') {
      await application.update({ offerStage: 'DECLINED', offerId: offer.id }, { transaction });
      await onOfferClosed({ applicationId: application.id, reason: 'DECLINED', transaction, offerId: offer.id, actorId: actorId(request) });
    }
    await transaction.commit();
    response.json({ success: true, message: `Offer ${status.toLowerCase()}`, data: offer });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function listAdminOffers(_request: Request, response: Response): Promise<void> {
  response.json({ success: true, message: 'Admission offers retrieved', data: await AdmissionOffer.findAll({ include: [{ model: AdmissionApplication, as: 'application' }, { model: AdmissionOfferHistory, as: 'history' }], order: [['issuedAt', 'DESC']] }) });
}

export async function withdrawOffer(request: Request, response: Response): Promise<void> {
  const reason = z.string().trim().min(1).max(2000).safeParse(request.body?.reason);
  if (!reason.success) { response.status(400).json({ success: false, message: 'A withdrawal reason is required', errors: reason.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findByPk(idParam(request, 'offerId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Offer not found', errors: [] }); return; }
    if (!['ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED'].includes(offer.status)) { await transaction.rollback(); response.status(409).json({ success: false, message: 'This offer cannot be withdrawn', errors: [] }); return; }
    const previousStatus = offer.status; const now = new Date();
    await offer.update({ status: 'WITHDRAWN' }, { transaction });
    await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus, newStatus: 'WITHDRAWN', changedBy: actorId(request), changedAt: now, remarks: reason.data }, { transaction });
    const application = await AdmissionApplication.findByPk(offer.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (application) await application.update({ offerStage: 'WITHDRAWN', offerId: offer.id }, { transaction });
    await onOfferClosed({ applicationId: offer.applicationId, reason: 'WITHDRAWN', transaction, offerId: offer.id, actorId: actorId(request) });
    await transaction.commit();
    response.json({ success: true, message: 'Offer withdrawn', data: offer });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function createEnrollmentRequest(request: Request, response: Response): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findOne({ where: { id: idParam(request, 'offerId'), status: { [Op.in]: ['ACCEPTED', 'CONFIRMED'] } }, include: [{ model: AdmissionApplication, as: 'application', where: { admissionAccountId: request.admissionAccount?.id } }], transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Accepted offer not found', errors: [] }); return; }
    const review = await readiness(offer.applicationId, transaction);
    if (!review || !review.result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Enrollment conditions are not satisfied', errors: review?.result.blockers ?? [] }); return; }
    const gate = await (await import('../services/gateService.js')).evaluateApplicationGate(offer.applicationId, 'ENROLLMENT', transaction);
    if (gate?.strict && gate.blockers.length) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Enrollment conditions are not satisfied', errors: gate.blockers }); return; }
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: offer.applicationId }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (decision?.decision !== 'APPROVED') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Approved direct admission decision is required', errors: [] }); return; }
    const [enrollment, created] = await AdmissionEnrollment.findOrCreate({ where: { applicationId: offer.applicationId }, defaults: { applicationId: offer.applicationId, offerId: offer.id, status: 'PENDING_APPROVAL' }, transaction });
    if (!created && enrollment.offerId !== offer.id) { await transaction.rollback(); response.status(409).json({ success: false, message: 'An enrollment request already exists', errors: [] }); return; }
    await transaction.commit();
    response.status(created ? 201 : 200).json({ success: true, message: created ? 'Enrollment submitted for review' : 'Enrollment request already exists', data: enrollment });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function listAdminEnrollments(_request: Request, response: Response): Promise<void> {
  const enrollments = await AdmissionEnrollment.findAll({ include: [{ model: AdmissionApplication, as: 'application' }, { model: StudentAccountProvisioningHistory, as: 'provisioningHistory' }], order: [['createdAt', 'DESC']] });
  const data = await Promise.all(enrollments.map(async (enrollment) => ({
    ...enrollment.toJSON(),
    activation: enrollment.studentUserId
      ? await getStudentActivationSummary(enrollment.studentUserId, enrollment.id)
      : { tokenIssued: false, tokenExpiresAt: null, emailStatus: 'NOT_CONFIGURED' as const, activatedAt: null },
  })));
  response.json({ success: true, message: 'Enrollment requests retrieved', data });
}

export async function getStudentEnrollment(request: Request, response: Response): Promise<void> {
  const account = request.admissionAccount;
  if (!account) { response.status(401).json({ success: false, message: 'Applicant authentication required', errors: [] }); return; }
  const application = await AdmissionApplication.findOne({ where: { admissionAccountId: account.id }, attributes: ['id'], order: [['createdAt', 'DESC']] });
  const enrollment = application ? await AdmissionEnrollment.findOne({ where: { applicationId: application.id } }) : null;
  response.json({ success: true, message: 'Enrollment status retrieved', data: enrollment });
}

export async function approveEnrollment(request: Request, response: Response): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const enrollment = await AdmissionEnrollment.findByPk(idParam(request, 'enrollmentId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!enrollment) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Enrollment request not found', errors: [] }); return; }
    if (enrollment.status !== 'PENDING_APPROVAL') {
      if (['PENDING_ACTIVATION', 'PROVISIONED'].includes(enrollment.status) && enrollment.studentUserId) {
        const student = await StudentsUser.findOne({ where: { userId: enrollment.studentUserId }, transaction });
        const finalized = await StudentAdmissionRecord.findOne({ where: { enrollmentId: enrollment.id }, transaction });
        const activation = await getStudentActivationSummary(enrollment.studentUserId, enrollment.id, transaction);
        await transaction.rollback();
        if (student && finalized) {
          response.json({ success: true, message: 'Enrollment was already approved', data: { enrollment, studentNumber: student.studentNumber, rollNumber: student.rollNumber, universityEmail: student.universityEmail, admissionRecord: finalized, activation } });
          return;
        }
      } else {
        await transaction.rollback();
      }
      response.status(409).json({ success: false, message: 'Enrollment request is not pending approval', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(enrollment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Admission application not found', errors: [] }); return; }
    const review = await readiness(enrollment.applicationId, transaction);
    const acceptedOffer = await AdmissionOffer.findOne({ where: { id: enrollment.offerId, status: { [Op.in]: ['ACCEPTED', 'CONFIRMED'] }, expiresAt: { [Op.gt]: new Date() } }, transaction, lock: transaction.LOCK.UPDATE });
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: enrollment.applicationId }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (!acceptedOffer || decision?.decision !== 'APPROVED' || !review?.result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Accepted offer, approved decision, eligibility, verified documents, and payment are required', errors: review?.result.blockers ?? [] }); return; }
    if (!application.admissionAccountId) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Manual applicant account activation must be arranged before final student provisioning', errors: [] }); return; }
    const applicantAccount = await AdmissionAccount.findByPk(application.admissionAccountId, { transaction, lock: transaction.LOCK.UPDATE });
    const user = applicantAccount ? await User.findByPk(applicantAccount.userId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    const studentRole = await Role.findOne({ where: { name: 'STUDENT' }, transaction });
    if (!user || !studentRole || user.roleId !== studentRole.id) { await transaction.rollback(); response.status(409).json({ success: false, message: 'A valid isolated applicant identity and student role are required', errors: [] }); return; }
    const existing = await StudentsUser.findOne({ where: { userId: user.id }, transaction, lock: transaction.LOCK.UPDATE });
    if (existing) { await transaction.rollback(); response.status(409).json({ success: false, message: 'This account already has a student record', errors: [] }); return; }
    const student = await StudentsUser.create({ userId: user.id, studentNumber: null, accountStatus: 'PENDING_ACTIVATION' }, { transaction });
    const finalized = await finalizeEnrollment({ applicationId: application.id, enrollment, student, actorId: actorId(request), transaction });
    const studentNumber = finalized.studentNumber;
    if (!config.studentEmailDomain.trim()) { await transaction.rollback(); response.status(503).json({ success: false, message: 'Student email provisioning is not configured. Set STUDENT_EMAIL_DOMAIN.', errors: [] }); return; }
    const universityEmail = `${studentNumber.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@${config.studentEmailDomain}`;
    const temporaryPassword = randomBytes(32).toString('base64url');
    await user.update({ email: universityEmail, passwordHash: await hash(temporaryPassword, 12), isActive: false, mustChangePassword: true }, { transaction });
    await student.update({ universityEmail }, { transaction });
    const rawToken = randomBytes(32).toString('hex');
    const activationExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    await StudentActivationToken.create({ studentUserId: user.id, tokenHash: activationTokenHash(rawToken), expiresAt: activationExpiresAt, createdBy: actorId(request) }, { transaction });
    await queueAdmissionEmail({ eventKey: `student-credentials:${enrollment.id}`, recipient: universityEmail, subject: 'Your university student account', body: `Your university email ID is ${universityEmail}. Use the secure activation link to set your password: ${config.frontendOrigin}/student/activate-account?token=${rawToken}. This link expires in 48 hours.`, transaction });
    const profile = appProfile(application);
    await StudentProfile.upsert({ userId: user.id, firstName: profile.firstName, middleName: profile.middleName, lastName: profile.lastName, fatherName: profile.fatherName, dateOfBirth: profile.dateOfBirth, cnic: profile.cnic, gender: profile.gender, nationality: profile.nationality, address: profile.address, permanentAddress: profile.permanentAddress, city: profile.city, stateProvince: profile.stateProvince, postalCode: profile.postalCode, country: profile.country }, { transaction });
    const guardian = (application.applicantGuardian ?? {}) as Record<string, unknown>;
    if (guardian.guardianName && guardian.relationship && guardian.phone) await StudentGuardian.findOrCreate({ where: { studentUserId: user.id }, defaults: { studentUserId: user.id, guardianName: String(guardian.guardianName), relationship: String(guardian.relationship), phone: String(guardian.phone), occupation: guardian.occupation ? String(guardian.occupation) : null, address: guardian.address ? String(guardian.address) : null }, transaction });
    const now = new Date();
    const enrollmentNumber = `ENR-${now.getFullYear()}-${String(enrollment.id).padStart(7, '0')}`;
    await enrollment.update({ status: 'PENDING_ACTIVATION', studentUserId: user.id, enrollmentNumber, approvedBy: actorId(request), approvedAt: now, provisioningError: null }, { transaction });
    await StudentAccountProvisioningHistory.create({ enrollmentId: enrollment.id, event: 'ACCOUNT_PROVISIONED_PENDING_ACTIVATION', details: `Student number ${studentNumber}; roll number ${finalized.rollNumber}; university email ${universityEmail}; password stored as a hash`, changedBy: actorId(request), changedAt: now }, { transaction });
    await notifyApplication(application, `enrollment-approved:${enrollment.id}`, 'ENROLLMENT_APPROVED', 'Enrollment approved', 'Your student account is ready for activation.', transaction);
    const activation = await getStudentActivationSummary(user.id, enrollment.id, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Enrollment approved; student account activation details were queued for email delivery', data: { enrollment, studentNumber, rollNumber: finalized.rollNumber, universityEmail, admissionRecord: finalized.record, activation } });
  } catch (error) {
    await transaction.rollback();
    if (error instanceof GateError) { response.status(error.status).json({ success: false, message: error.message, errors: error.blockers }); return; }
    if (error instanceof Error && /No published (student ID|roll number) format|No published curriculum version/.test(error.message)) { response.status(409).json({ success: false, message: error.message, errors: [] }); return; }
    throw error;
  }
}

export async function rejectEnrollment(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'A rejection reason is required', errors: parsed.error.issues }); return; }

  const transaction = await sequelize.transaction();
  try {
    const enrollment = await AdmissionEnrollment.findByPk(idParam(request, 'enrollmentId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!enrollment) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Enrollment request not found', errors: [] }); return; }
    if (enrollment.status !== 'PENDING_APPROVAL') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Enrollment request is not pending approval', errors: [] }); return; }

    const application = await AdmissionApplication.findByPk(enrollment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    const now = new Date();
    await enrollment.update({ status: 'REJECTED', rejectionReason: parsed.data.reason, rejectedBy: actorId(request), rejectedAt: now }, { transaction });
    await StudentAccountProvisioningHistory.create({ enrollmentId: enrollment.id, event: 'ENROLLMENT_REJECTED', details: `Enrollment rejected: ${parsed.data.reason}`, changedBy: actorId(request), changedAt: now }, { transaction });

    if (application) {
      const previousStatus = application.applicationStatus;
      await application.update({ applicationStatus: 'REJECTED' }, { transaction });
      await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'REJECTED', remarks: `Enrollment rejected: ${parsed.data.reason}`, changedBy: actorId(request), changedAt: now }, { transaction });
      await notifyApplication(application, `enrollment-rejected:${enrollment.id}`, 'ENROLLMENT_REJECTED', 'Enrollment rejected', parsed.data.reason, transaction);
      await onOfferClosed({ applicationId: application.id, reason: 'REJECTED', transaction });
    }

    await transaction.commit();
    response.json({ success: true, message: 'Enrollment rejected', data: enrollment });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function activateStudentAccount(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    token: z.string().trim().min(32).max(128),
    password: z.string().min(6, passwordPolicyMessage).regex(/[A-Z]/, passwordPolicyMessage).regex(/[^A-Za-z0-9\s]/, passwordPolicyMessage),
    passwordConfirmation: z.string(),
  }).strict().refine((value) => value.password === value.passwordConfirmation, { path: ['passwordConfirmation'], message: 'Passwords do not match' }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'A valid activation token and student password are required', errors: parsed.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const activation = await StudentActivationToken.findOne({ where: { tokenHash: activationTokenHash(parsed.data.token) }, transaction, lock: transaction.LOCK.UPDATE });
    if (!activation || activation.usedAt || activation.expiresAt <= new Date()) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Activation token is invalid, expired, or already used', errors: [] }); return; }
    const enrollment = await AdmissionEnrollment.findOne({ where: { studentUserId: activation.studentUserId, status: 'PENDING_ACTIVATION' }, transaction, lock: transaction.LOCK.UPDATE });
    if (!enrollment) { await transaction.rollback(); response.status(404).json({ success: false, message: 'No student account is awaiting activation', errors: [] }); return; }
    const user = await User.findByPk(activation.studentUserId, { transaction, lock: transaction.LOCK.UPDATE });
    const studentAccount = await StudentsUser.findOne({ where: { userId: activation.studentUserId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!user || !studentAccount || studentAccount.accountStatus !== 'PENDING_ACTIVATION') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Student account is not activatable', errors: [] }); return; }
    await user.update({ passwordHash: await hash(parsed.data.password, 12), isActive: true, mustChangePassword: true, passwordChangedAt: new Date() }, { transaction });
    await studentAccount.update({ accountStatus: 'ACTIVE' }, { transaction });
    await activation.update({ usedAt: new Date() }, { transaction });
    await enrollment.update({ status: 'PROVISIONED', provisionedAt: new Date() }, { transaction });
    await StudentAccountProvisioningHistory.create({ enrollmentId: enrollment.id, event: 'ACCOUNT_ACTIVATED', details: 'Student used a single-use activation token to set credentials', changedBy: user.id, changedAt: new Date() }, { transaction });
    const application = await AdmissionApplication.findByPk(enrollment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (application) { const previousStatus = application.applicationStatus; await application.update({ applicationStatus: 'ENROLLED' }, { transaction }); await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'ENROLLED', changedBy: user.id, remarks: 'Student account activated after final enrollment approval' }, { transaction }); }
    if (application) await notifyApplication(application, `account-activated:${enrollment.id}`, 'STUDENT_ACCOUNT_ACTIVATED', 'Student account activated', 'Your student portal account is active.', transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student account activated; a password change is required after sign-in', data: { enrollmentNumber: enrollment.enrollmentNumber, studentNumber: studentAccount.studentNumber, rollNumber: studentAccount.rollNumber } });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function createManualApplicantActivation(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ email: z.string().trim().email().optional() }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'A valid applicant email is required', errors: parsed.error.issues }); return; }

  const transaction = await sequelize.transaction();
  try {
    const application = await AdmissionApplication.findByPk(idParam(request, 'id'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!application || application.applicationSource !== 'MANUAL') { await transaction.rollback(); response.status(404).json({ success: false, message: 'Manual application not found', errors: [] }); return; }
    if (application.admissionAccountId) { await transaction.rollback(); response.status(409).json({ success: false, message: 'This application is already linked to an applicant account', errors: [] }); return; }

    const profile = appProfile(application);
    const email = (parsed.data.email ?? (typeof profile.email === 'string' ? profile.email : '')).trim().toLowerCase();
    if (!email) { await transaction.rollback(); response.status(400).json({ success: false, message: 'An applicant email is required before activation can be arranged', errors: [] }); return; }
    const name = [profile.firstName, profile.middleName, profile.lastName].filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' ').trim();
    if (!name) { await transaction.rollback(); response.status(400).json({ success: false, message: 'Applicant name is required before activation can be arranged', errors: [] }); return; }
    const existingUser = await User.findOne({ where: { email }, transaction, lock: transaction.LOCK.UPDATE });
    if (existingUser) { await transaction.rollback(); response.status(409).json({ success: false, message: 'An account already exists for this email. Link it through an approved identity process.', errors: [] }); return; }

    const studentRole = await Role.findOne({ where: { name: 'STUDENT' }, transaction });
    if (!studentRole) { await transaction.rollback(); response.status(500).json({ success: false, message: 'Student role is not configured', errors: [] }); return; }
    const shadowPassword = randomBytes(48).toString('hex');
    const user = await User.create({ name, email, phone: typeof profile.phone === 'string' ? profile.phone : null, passwordHash: await hash(shadowPassword, 12), roleId: studentRole.id, isActive: true }, { transaction });
    const account = await AdmissionAccount.create({ userId: user.id, name, email, phone: typeof profile.phone === 'string' ? profile.phone : null, passwordHash: await hash(randomBytes(48).toString('hex'), 12), accountStatus: 'PENDING_ACTIVATION' }, { transaction });
    const rawToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    await AdmissionActivationToken.create({ applicationId: application.id, admissionAccountId: account.id, tokenHash: activationTokenHash(rawToken), expiresAt, createdBy: actorId(request) }, { transaction });
    await queueAdmissionEmail({ eventKey: `applicant-activation:${application.id}`, recipient: email, subject: 'Activate your university application account', body: `Use this secure activation link within 48 hours: ${config.frontendOrigin}/admission/activate-manual-applicant?token=${rawToken}`, transaction });
    await application.update({ admissionAccountId: account.id, updatedBy: actorId(request) }, { transaction });
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Manual applicant activation invitation queued for email delivery', data: { applicationId: application.id, email, expiresAt } });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function activateManualApplicant(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ token: z.string().trim().min(32).max(128), password: z.string().min(6, passwordPolicyMessage).regex(/[A-Z]/, passwordPolicyMessage).regex(/[^A-Za-z0-9\s]/, passwordPolicyMessage), passwordConfirmation: z.string() }).strict().refine((value) => value.password === value.passwordConfirmation, { path: ['passwordConfirmation'], message: 'Passwords do not match' }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'Invalid activation details', errors: parsed.error.issues }); return; }

  const transaction = await sequelize.transaction();
  try {
    const activation = await AdmissionActivationToken.findOne({ where: { tokenHash: activationTokenHash(parsed.data.token) }, transaction, lock: transaction.LOCK.UPDATE });
    if (!activation || activation.usedAt || activation.expiresAt <= new Date()) { await transaction.rollback(); response.status(400).json({ success: false, message: 'This activation link is invalid or expired', errors: [] }); return; }
    const application = await AdmissionApplication.findByPk(activation.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    const account = await AdmissionAccount.findByPk(activation.admissionAccountId, { transaction, lock: transaction.LOCK.UPDATE });
    const user = account ? await User.findByPk(account.userId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    if (!application || application.admissionAccountId !== account?.id || !account || !user) { await transaction.rollback(); response.status(400).json({ success: false, message: 'This activation link is no longer valid', errors: [] }); return; }
    const student = await StudentsUser.findOne({ where: { userId: user.id }, transaction, lock: transaction.LOCK.UPDATE });
    const enrollment = student
      ? await AdmissionEnrollment.findOne({
          where: { applicationId: application.id, studentUserId: user.id, status: 'PENDING_ACTIVATION' },
          transaction,
          lock: transaction.LOCK.UPDATE,
        })
      : null;
    if (student && !enrollment) {
      await transaction.rollback();
      response.status(409).json({ success: false, message: 'The student enrollment is not awaiting activation', errors: [] });
      return;
    }
    await user.update({ passwordHash: await hash(parsed.data.password, 12), isActive: true }, { transaction });
    await account.update({ passwordHash: await hash(parsed.data.password, 12), accountStatus: 'ACTIVE' }, { transaction });
    if (student) await student.update({ accountStatus: 'ACTIVE' }, { transaction });
    if (enrollment) {
      const now = new Date();
      await enrollment.update({ status: 'PROVISIONED', provisionedAt: now }, { transaction });
      await StudentAccountProvisioningHistory.findOrCreate({
        where: { enrollmentId: enrollment.id, event: 'ACCOUNT_ACTIVATED' },
        defaults: {
          enrollmentId: enrollment.id,
          event: 'ACCOUNT_ACTIVATED',
          details: 'Student activated the provisioned account using the secure invitation link.',
          changedBy: user.id,
          changedAt: now,
        },
        transaction,
      });
    }
    await activation.update({ usedAt: new Date() }, { transaction });
    await transaction.commit();
    response.json({
      success: true,
      message: student
        ? 'Student account activated. You can now sign in to the student portal.'
        : 'Applicant account activated. You can now sign in and continue the application.',
      data: { applicationId: application.id, email: student?.universityEmail ?? account.email },
    });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function getBankInstructions(_request: Request, response: Response): Promise<void> {
  const settings = await AdmissionBankSettings.findByPk(1, { attributes: { exclude: ['updatedBy'] } });
  if (!settings) { response.status(404).json({ success: false, message: 'Bank payment instructions have not been configured', errors: [] }); return; }
  response.json({ success: true, message: 'Bank payment instructions retrieved', data: settings });
}

export async function updateBankInstructions(request: Request, response: Response): Promise<void> {
  const input = z.object({ bankName: z.string().trim().min(2).max(150), accountTitle: z.string().trim().min(2).max(180), accountNumber: z.string().trim().min(4).max(80), iban: z.string().trim().max(50).nullable().optional(), instructions: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!input.success) { response.status(400).json({ success: false, message: 'Invalid bank payment instructions', errors: input.error.issues }); return; }
  const settings = await AdmissionBankSettings.upsert({ id: 1, ...input.data, updatedBy: actorId(request) });
  response.json({ success: true, message: 'Bank payment instructions updated', data: settings[0] });
}
