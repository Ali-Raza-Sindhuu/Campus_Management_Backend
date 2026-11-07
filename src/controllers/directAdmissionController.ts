import { hash } from 'bcryptjs';
import type { Request, Response } from 'express';
import { Op, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { passwordPolicyMessage } from '../lib/passwordPolicy.js';
import { AdmissionAccount, AdmissionApplication, AdmissionFeeVoucher, AcademicRecord, ApplicationDocument, AdmissionStatusHistory, ProgramAdmissionSession, StudentsUser, StudentProfile, StudentGuardian, User, Role } from '../models/index.js';
import { AdmissionBankSettings, AdmissionEnrollment, AdmissionOffer, AdmissionOfferHistory, DirectAdmissionDecision, StudentAccountProvisioningHistory } from '../models/admissionWorkflow.js';
import { evaluateDirectAdmissionReadiness } from '../services/admissionReadiness.js';
import { notifyApplication } from '../services/admissionNotifications.js';

const idParam = (request: Request, key: string): number => Number(request.params[key]);
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const appProfile = (application: AdmissionApplication) => (application.applicantProfile ?? {}) as Record<string, unknown>;

async function readiness(applicationId: number, transaction?: Transaction) {
  const application = await AdmissionApplication.findByPk(applicationId, { include: [{ model: ProgramAdmissionSession, as: 'programAdmissionSession' }, { model: AcademicRecord, as: 'academicRecords' }, { model: ApplicationDocument, as: 'documents' }], transaction });
  if (!application) return null;
  const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
  const records = application.get('academicRecords') as AcademicRecord[];
  const documents = application.get('documents') as ApplicationDocument[];
  const result = evaluateDirectAdmissionReadiness({
    applicationStatus: application.applicationStatus,
    paymentStatus: application.paymentStatus,
    paymentTiming: offering.paymentTiming,
    offeringAvailable: offering.isAvailable,
    minimumPercentage: offering.minimumPercentage == null ? null : Number(offering.minimumPercentage),
    requiredQualifications: offering.requiredQualifications ?? [],
    academicRecords: records.map((record) => ({ qualificationLevel: String(record.get('qualificationLevel')), obtainedMarks: Number(record.get('obtainedMarks')), totalMarks: Number(record.get('totalMarks')) })),
    requiredDocuments: (offering.requiredDocuments ?? []).map((item) => ({ documentType: item.documentType, required: item.required, verificationStatus: documents.find((document) => document.documentType === item.documentType)?.verificationStatus ?? 'MISSING' })),
  });
  return { application, offering, result };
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
    const decision = await DirectAdmissionDecision.create({ applicationId: application.id, decision: input.data.decision, remarks: input.data.remarks ?? null, decidedBy: actorId(request), decidedAt: new Date() }, { transaction });
    await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus: application.applicationStatus, newStatus: application.applicationStatus, changedBy: actorId(request), remarks: `DIRECT_ADMISSION_${input.data.decision}${input.data.remarks ? `: ${input.data.remarks}` : ''}` }, { transaction });
    await notifyApplication(application, `direct-decision:${decision.id}`, `DIRECT_ADMISSION_${decision.decision}`, `Direct admission ${decision.decision.toLowerCase()}`, decision.remarks ?? 'Your direct admission decision has been recorded.', transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Direct admission decision recorded', data: { decision, readiness: result } });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function issueDirectAdmissionOffer(request: Request, response: Response): Promise<void> {
  const input = z.object({ expiresAt: z.string().datetime() }).strict().safeParse(request.body);
  if (!input.success || new Date(input.data.expiresAt) <= new Date()) { response.status(400).json({ success: false, message: 'A future offer expiry date is required', errors: input.success ? [] : input.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const review = await readiness(idParam(request, 'id'), transaction);
    if (!review) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
    const { application, result } = review;
    if (!result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Application is not currently ready for an offer', errors: result.blockers }); return; }
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: application.id }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (decision?.decision !== 'APPROVED') { await transaction.rollback(); response.status(409).json({ success: false, message: 'An approved direct admission decision is required before issuing an offer', errors: [] }); return; }
    const active = await AdmissionOffer.findOne({ where: { applicationId: application.id, status: { [Op.in]: ['ISSUED', 'ACCEPTED'] } }, transaction, lock: transaction.LOCK.UPDATE });
    if (active) { await transaction.rollback(); response.status(409).json({ success: false, message: 'An active offer already exists', errors: [] }); return; }
    const now = new Date();
    const offer = await AdmissionOffer.create({ applicationId: application.id, decisionSource: 'DIRECT_DECISION', status: 'ISSUED', expiresAt: new Date(input.data.expiresAt), issuedBy: actorId(request), issuedAt: now }, { transaction });
    await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus: null, newStatus: 'ISSUED', changedBy: actorId(request), changedAt: now, remarks: null }, { transaction });
    await notifyApplication(application, `offer-issued:${offer.id}`, 'OFFER_CREATED', 'Admission offer issued', `Respond to your offer by ${new Date(offer.expiresAt).toLocaleDateString()}.`, transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Admission offer issued', data: offer });
  } catch (error) { await transaction.rollback(); throw error; }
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
      await application.update({ applicationStatus: 'ACCEPTED' }, { transaction });
      await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'ACCEPTED', remarks: 'Applicant accepted direct-admission offer', changedBy: null }, { transaction });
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
    if (!['ISSUED', 'ACCEPTED'].includes(offer.status)) { await transaction.rollback(); response.status(409).json({ success: false, message: 'This offer cannot be withdrawn', errors: [] }); return; }
    const previousStatus = offer.status; const now = new Date();
    await offer.update({ status: 'WITHDRAWN' }, { transaction });
    await AdmissionOfferHistory.create({ offerId: offer.id, previousStatus, newStatus: 'WITHDRAWN', changedBy: actorId(request), changedAt: now, remarks: reason.data }, { transaction });
    await transaction.commit();
    response.json({ success: true, message: 'Offer withdrawn', data: offer });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function createEnrollmentRequest(request: Request, response: Response): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const offer = await AdmissionOffer.findOne({ where: { id: idParam(request, 'offerId'), status: 'ACCEPTED' }, include: [{ model: AdmissionApplication, as: 'application', where: { admissionAccountId: request.admissionAccount?.id } }], transaction, lock: transaction.LOCK.UPDATE });
    if (!offer) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Accepted offer not found', errors: [] }); return; }
    const review = await readiness(offer.applicationId, transaction);
    if (!review || !review.result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Enrollment conditions are not satisfied', errors: review?.result.blockers ?? [] }); return; }
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: offer.applicationId }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (decision?.decision !== 'APPROVED') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Approved direct admission decision is required', errors: [] }); return; }
    const [enrollment, created] = await AdmissionEnrollment.findOrCreate({ where: { applicationId: offer.applicationId }, defaults: { applicationId: offer.applicationId, offerId: offer.id, status: 'PENDING_APPROVAL' }, transaction });
    if (!created && enrollment.offerId !== offer.id) { await transaction.rollback(); response.status(409).json({ success: false, message: 'An enrollment request already exists', errors: [] }); return; }
    await transaction.commit();
    response.status(created ? 201 : 200).json({ success: true, message: created ? 'Enrollment submitted for review' : 'Enrollment request already exists', data: enrollment });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function listAdminEnrollments(_request: Request, response: Response): Promise<void> {
  response.json({ success: true, message: 'Enrollment requests retrieved', data: await AdmissionEnrollment.findAll({ include: [{ model: AdmissionApplication, as: 'application' }, { model: StudentAccountProvisioningHistory, as: 'provisioningHistory' }], order: [['createdAt', 'DESC']] }) });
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
    if (enrollment.status !== 'PENDING_APPROVAL') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Enrollment request is not pending approval', errors: [] }); return; }
    const review = await readiness(enrollment.applicationId, transaction);
    const acceptedOffer = await AdmissionOffer.findOne({ where: { id: enrollment.offerId, status: 'ACCEPTED', expiresAt: { [Op.gt]: new Date() } }, transaction, lock: transaction.LOCK.UPDATE });
    const decision = await DirectAdmissionDecision.findOne({ where: { applicationId: enrollment.applicationId }, order: [['decidedAt', 'DESC']], transaction, lock: transaction.LOCK.UPDATE });
    if (!acceptedOffer || decision?.decision !== 'APPROVED' || !review?.result.ready) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Accepted offer, approved decision, eligibility, verified documents, and payment are required', errors: review?.result.blockers ?? [] }); return; }
    const application = review.application;
    if (!application.admissionAccountId) { await transaction.rollback(); response.status(409).json({ success: false, message: 'Manual applicant account activation must be arranged before final student provisioning', errors: [] }); return; }
    const applicantAccount = await AdmissionAccount.findByPk(application.admissionAccountId, { transaction, lock: transaction.LOCK.UPDATE });
    const user = applicantAccount ? await User.findByPk(applicantAccount.userId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    const studentRole = await Role.findOne({ where: { name: 'STUDENT' }, transaction });
    if (!user || !studentRole || user.roleId !== studentRole.id) { await transaction.rollback(); response.status(409).json({ success: false, message: 'A valid isolated applicant identity and student role are required', errors: [] }); return; }
    const existing = await StudentsUser.findOne({ where: { userId: user.id }, transaction, lock: transaction.LOCK.UPDATE });
    if (existing) { await transaction.rollback(); response.status(409).json({ success: false, message: 'This account already has a student record', errors: [] }); return; }
    const studentNumber = `NB-${new Date().getFullYear()}-${String(user.id).padStart(6, '0')}`;
    await StudentsUser.create({ userId: user.id, studentNumber, accountStatus: 'PENDING_ACTIVATION' }, { transaction });
    const profile = appProfile(application);
    await StudentProfile.upsert({ userId: user.id, firstName: profile.firstName, middleName: profile.middleName, lastName: profile.lastName, fatherName: profile.fatherName, dateOfBirth: profile.dateOfBirth, cnic: profile.cnic, gender: profile.gender, nationality: profile.nationality, address: profile.address, permanentAddress: profile.permanentAddress, city: profile.city, stateProvince: profile.stateProvince, postalCode: profile.postalCode, country: profile.country }, { transaction });
    const guardian = (application.applicantGuardian ?? {}) as Record<string, unknown>;
    if (guardian.guardianName && guardian.relationship && guardian.phone) await StudentGuardian.findOrCreate({ where: { studentUserId: user.id }, defaults: { studentUserId: user.id, guardianName: String(guardian.guardianName), relationship: String(guardian.relationship), phone: String(guardian.phone), occupation: guardian.occupation ? String(guardian.occupation) : null, address: guardian.address ? String(guardian.address) : null }, transaction });
    const now = new Date();
    const enrollmentNumber = `ENR-${now.getFullYear()}-${String(enrollment.id).padStart(7, '0')}`;
    await enrollment.update({ status: 'PENDING_ACTIVATION', studentUserId: user.id, enrollmentNumber, approvedBy: actorId(request), approvedAt: now, provisioningError: null }, { transaction });
    await StudentAccountProvisioningHistory.create({ enrollmentId: enrollment.id, event: 'ACCOUNT_PROVISIONED_PENDING_ACTIVATION', details: `Student number ${studentNumber}; applicant must set separate student credentials`, changedBy: actorId(request), changedAt: now }, { transaction });
    await notifyApplication(application, `enrollment-approved:${enrollment.id}`, 'ENROLLMENT_APPROVED', 'Enrollment approved', 'Your student account is ready for activation.', transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Enrollment approved; student account is awaiting applicant activation', data: enrollment });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function activateStudentAccount(request: Request, response: Response): Promise<void> {
  const password = z.string().min(6, passwordPolicyMessage).regex(/[A-Z]/, passwordPolicyMessage).regex(/[^A-Za-z0-9\s]/, passwordPolicyMessage).safeParse(request.body?.password);
  const account = request.admissionAccount;
  if (!password.success || !account) { response.status(account ? 400 : 401).json({ success: false, message: 'A valid new student password is required', errors: password.success ? [] : password.error.issues }); return; }
  const transaction = await sequelize.transaction();
  try {
    const enrollment = await AdmissionEnrollment.findOne({ where: { studentUserId: account.userId, status: 'PENDING_ACTIVATION' }, transaction, lock: transaction.LOCK.UPDATE });
    if (!enrollment) { await transaction.rollback(); response.status(404).json({ success: false, message: 'No student account is awaiting activation', errors: [] }); return; }
    const user = await User.findByPk(account.userId, { transaction, lock: transaction.LOCK.UPDATE });
    const studentAccount = await StudentsUser.findOne({ where: { userId: account.userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!user || !studentAccount || studentAccount.accountStatus !== 'PENDING_ACTIVATION') { await transaction.rollback(); response.status(409).json({ success: false, message: 'Student account is not activatable', errors: [] }); return; }
    await user.update({ passwordHash: await hash(password.data, 12), isActive: true }, { transaction });
    await studentAccount.update({ accountStatus: 'ACTIVE' }, { transaction });
    await enrollment.update({ status: 'PROVISIONED', provisionedAt: new Date() }, { transaction });
    await StudentAccountProvisioningHistory.create({ enrollmentId: enrollment.id, event: 'ACCOUNT_ACTIVATED', details: 'Applicant set separate student portal credentials', changedBy: account.userId, changedAt: new Date() }, { transaction });
    const application = await AdmissionApplication.findByPk(enrollment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (application) { const previousStatus = application.applicationStatus; await application.update({ applicationStatus: 'ENROLLED' }, { transaction }); await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus, newStatus: 'ENROLLED', changedBy: account.userId, remarks: 'Student account activated after final enrollment approval' }, { transaction }); }
    if (application) await notifyApplication(application, `account-activated:${enrollment.id}`, 'STUDENT_ACCOUNT_ACTIVATED', 'Student account activated', 'Your student portal account is active.', transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student account activated with a separate password', data: { enrollmentNumber: enrollment.enrollmentNumber, studentNumber: studentAccount.studentNumber } });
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
