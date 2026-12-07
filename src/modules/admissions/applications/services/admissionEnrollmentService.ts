import { createHash, randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import {
  AdmissionAccount,
  AdmissionApplication,
  AdmissionStatusHistory,
  ApplicationDocument,
  ProgramAdmissionSession,
  Role,
  StudentGuardian,
  StudentProfile,
  StudentsUser,
  User,
} from '../../../../models/index.js';
import { ProgrammeCohort, ProgrammeCohortSection } from '../../../academic/structure/models/academicStructure.js';
import { StudentCourseRegistration } from '../../../academic/registration/models/studentRegistration.js';
import {
  AdmissionDeferral,
  AdmissionSettings,
  ApplicantFeeCredit,
  FeeChallan,
  StudentAdmissionRecord,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { AdmissionEnrollment, AdmissionOffer } from '../models/admissionWorkflow.js';
import { finalizeEnrollment, onOfferClosed } from './flowService.js';
import { copyAdmissionEducation } from '../../student-records/services/studentEducationService.js';
import { linkVerifiedAdmissionDocuments } from '../../student-records/services/studentDocumentService.js';
import { enrollmentPaymentStatus } from '../../fees/services/feeService.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { config } from '../../../../config/env.js';
import { ensureAndLockFinanceAccount } from '../../../finance/ledger/services/ledgerService.js';

export class AdmissionEnrollmentError extends Error {
  constructor(public status: number, message: string, public blockers: string[] = []) {
    super(message);
  }
}

export interface EnrollmentBlocker { code: string; message: string }

export async function previewEnrollmentAllocation(applicationId: number, transaction?: Transaction): Promise<{
  cohort: Row | null;
  section: Row | null;
  rule: 'FILL_IN_ORDER' | 'BALANCE';
}> {
  const run = async (tx: Transaction): Promise<{ cohort: Row | null; section: Row | null; rule: 'FILL_IN_ORDER' | 'BALANCE' }> => {
    const application = await AdmissionApplication.findByPk(applicationId, { transaction: tx });
    if (!application) throw new AdmissionEnrollmentError(404, 'Application not found.');
    const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction: tx });
    if (!offering) throw new AdmissionEnrollmentError(404, 'Program offering not found.');
    const curriculumVersionId = Number(offering.curriculumVersionId ?? 0);
    const cohort = await ProgrammeCohort.findOne({
      where: {
        programId: offering.programId,
        admissionSessionId: application.admissionSessionId,
        ...(curriculumVersionId ? { curriculumVersionId } : {}),
        status: 'ACTIVE',
      },
      transaction: tx,
      order: [['id', 'ASC']],
    });
    if (!cohort) return { cohort: null, section: null, rule: 'FILL_IN_ORDER' };
    const settings = await AdmissionSettings.findByPk(1, { transaction: tx });
    const rule = settings?.sectionAllocationRule === 'BALANCE' ? 'BALANCE' : 'FILL_IN_ORDER';
    const sections = await ProgrammeCohortSection.findAll({
      where: { cohortId: cohort.id, status: 'OPEN' },
      order: [['sectionCode', 'ASC']],
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    let selected: Row | null = null;
    let selectedCount = Number.POSITIVE_INFINITY;
    for (const section of sections) {
      const count = await StudentAdmissionRecord.count({
        where: { sectionId: section.id, status: { [Op.ne]: 'WITHDRAWN' } },
        transaction: tx,
      });
      if (count < Number(section.capacity) && (rule === 'FILL_IN_ORDER' ? count === count : count < selectedCount)) {
        if (rule === 'FILL_IN_ORDER') {
          selected = section;
          break;
        }
        selected = section;
        selectedCount = count;
      }
    }
    return { cohort, section: selected, rule };
  };
  if (transaction) return run(transaction);
  const tx = await sequelize.transaction();
  try {
    const result = await run(tx);
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

export async function enrollmentBlockers(applicationId: number, transaction?: Transaction): Promise<EnrollmentBlocker[]> {
  const run = async (tx: Transaction): Promise<EnrollmentBlocker[]> => {
    const blockers: EnrollmentBlocker[] = [];
    const application = await AdmissionApplication.findByPk(applicationId, { transaction: tx });
    if (!application) return [{ code: 'APPLICATION_NOT_FOUND', message: 'Application not found.' }];
    const existing = await AdmissionEnrollment.findOne({ where: { applicationId }, transaction: tx });
    if (existing && ['PENDING_ACTIVATION', 'PROVISIONED'].includes(existing.status)) {
      return [];
    }
    const offer = await AdmissionOffer.findOne({
      where: { applicationId, status: { [Op.in]: ['CONFIRMED', 'ACCEPTED'] } },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!offer) blockers.push({ code: 'CONFIRMED_OFFER_REQUIRED', message: 'A confirmed offer is required.' });

    const fee = await enrollmentPaymentStatus(applicationId, true, tx);
    const approvedDeferral = await AdmissionDeferral.findOne({
      where: { applicationId, status: 'APPROVED', expiresAt: { [Op.or]: [{ [Op.gt]: new Date() }, { [Op.is]: null }] } },
      transaction: tx,
    });
    if (!fee.satisfied && !approvedDeferral) blockers.push({ code: 'ENROLLMENT_FEE_NOT_SATISFIED', message: 'Enrollment fee threshold is not satisfied and no active deferral exists.' });

    const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction: tx });
    if (!offering?.isAvailable) blockers.push({ code: 'OFFERING_CLOSED', message: 'The program offering is closed.' });
    const cycle = await (await import('../../../../models/index.js')).AdmissionSession.findByPk(application.admissionSessionId, { transaction: tx });
    if (!cycle || !['ACTIVE', 'OPEN', 'ENROLLMENT', 'PUBLISHED'].includes(String(cycle.status).toUpperCase())) {
      blockers.push({ code: 'CYCLE_NOT_IN_ENROLLMENT_STAGE', message: 'The admission cycle is not in the enrollment stage.' });
    }
    const documents = await ApplicationDocument.findAll({ where: { applicationId }, transaction: tx });
    const required = ((offering?.requiredDocuments ?? []) as Array<{ documentType: string; required: boolean }>).filter((item) => item.required);
    const missing = required.filter((item) => !documents.some((document) => document.documentType === item.documentType && document.verificationStatus === 'VERIFIED'));
    if (missing.length) blockers.push({ code: 'DOCUMENTS_NOT_ACCEPTED', message: `Required documents are not accepted: ${missing.map((item) => item.documentType).join(', ')}` });

    if (offering) {
      const allocation = await previewEnrollmentAllocation(applicationId, tx);
      if (!allocation.cohort) blockers.push({ code: 'MISSING_BATCH', message: 'No active batch exists for the program, intake and curriculum.' });
      else if (!allocation.section) blockers.push({ code: 'NO_SECTION_CAPACITY', message: 'No open batch section has available capacity.' });
    }
    return blockers;
  };
  if (transaction) return run(transaction);
  const tx = await sequelize.transaction();
  try {
    const result = await run(tx);
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}

export async function enrollApplicant(applicationId: number, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const existing = await AdmissionEnrollment.findOne({
      where: { applicationId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing && ['PENDING_ACTIVATION', 'PROVISIONED'].includes(existing.status) && existing.studentUserId) {
      return existing;
    }

    const blockers = await enrollmentBlockers(applicationId, transaction);
    if (blockers.length) throw new AdmissionEnrollmentError(409, 'Enrollment preconditions are not satisfied.', blockers.map((blocker) => blocker.code));

    const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new AdmissionEnrollmentError(404, 'Application not found.');
    const offer = await AdmissionOffer.findOne({
      where: { applicationId, status: { [Op.in]: ['CONFIRMED', 'ACCEPTED'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!offer) throw new AdmissionEnrollmentError(409, 'Confirmed offer not found.');

    let enrollment = existing;
    if (!enrollment) {
      enrollment = await AdmissionEnrollment.create({
        applicationId,
        offerId: offer.id,
        status: 'PENDING_APPROVAL',
      }, { transaction });
    }

    if (!application.admissionAccountId) throw new AdmissionEnrollmentError(409, 'The applicant is not linked to an applicant account.');
    const applicantAccount = await AdmissionAccount.findByPk(application.admissionAccountId, { transaction, lock: transaction.LOCK.UPDATE });
    const user = applicantAccount ? await User.findByPk(applicantAccount.userId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    const studentRole = await Role.findOne({ where: { name: 'STUDENT' }, transaction });
    if (!user || !studentRole || user.roleId !== studentRole.id) throw new AdmissionEnrollmentError(409, 'A valid applicant identity and student role are required.');

    const student = await StudentsUser.findOne({ where: { userId: user.id }, transaction, lock: transaction.LOCK.UPDATE })
      ?? await StudentsUser.create({ userId: user.id, accountStatus: 'PENDING_ACTIVATION' }, { transaction });

    const finalized = await finalizeEnrollment({
      applicationId,
      enrollment,
      student,
      actorId,
      transaction,
    });
    await copyAdmissionEducation({ studentUserId: user.id, applicationId, actorId, transaction });
    await linkVerifiedAdmissionDocuments({ studentUserId: user.id, applicationId, actorId, transaction });

    if (!config.studentEmailDomain.trim()) throw new AdmissionEnrollmentError(503, 'Student email domain is not configured.');
    const universityEmail = `${finalized.studentNumber.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@${config.studentEmailDomain}`;
    await user.update({
      email: universityEmail,
      passwordHash: await hash(randomBytes(32).toString('base64url'), 12),
      isActive: false,
      mustChangePassword: true,
    }, { transaction });
    await student.update({ universityEmail }, { transaction });

    const rawToken = randomBytes(32).toString('hex');
    await (await import('../../../../models/studentSIS.js')).StudentActivationToken.create({
      studentUserId: user.id,
      tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      createdBy: actorId,
    }, { transaction });

    await queueAdmissionEmail({
      eventKey: `student-credentials:${enrollment.id}`,
      recipient: universityEmail,
      subject: 'Your university student account',
      body: `Your university email ID is ${universityEmail}. Use the secure activation link to set your password: ${config.frontendOrigin}/student/activate-account?token=${rawToken}.`,
      transaction,
    });

    const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
    await StudentProfile.upsert({
      userId: user.id,
      firstName: profile.firstName ?? null,
      middleName: profile.middleName ?? null,
      lastName: profile.lastName ?? null,
      fatherName: profile.fatherName ?? null,
      dateOfBirth: profile.dateOfBirth ?? null,
      cnic: profile.cnic ?? null,
      gender: profile.gender ?? null,
      nationality: profile.nationality ?? null,
      address: profile.address ?? null,
      permanentAddress: profile.permanentAddress ?? null,
      city: profile.city ?? null,
      stateProvince: profile.stateProvince ?? null,
      postalCode: profile.postalCode ?? null,
      country: profile.country ?? null,
    }, { transaction });
    const guardian = (application.applicantGuardian ?? {}) as Record<string, unknown>;
    if (guardian.guardianName && guardian.relationship && guardian.phone) {
      await StudentGuardian.findOrCreate({
        where: { studentUserId: user.id },
        defaults: {
          studentUserId: user.id,
          guardianName: String(guardian.guardianName),
          relationship: String(guardian.relationship),
          phone: String(guardian.phone),
          occupation: guardian.occupation ? String(guardian.occupation) : null,
          address: guardian.address ? String(guardian.address) : null,
        },
        transaction,
      });
    }

    await ensureAndLockFinanceAccount(user.id, transaction, 'PKR');
    const credits = await ApplicantFeeCredit.findAll({
      where: { applicationId, status: 'AVAILABLE' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    for (const credit of credits) {
      await credit.update({ studentUserId: user.id }, { transaction });
    }
    const { handoverAwardAtEnrollment } = await import('../../scholarships/services/scholarshipRenewalService.js');
    await handoverAwardAtEnrollment({
      applicationId: application.id,
      studentUserId: user.id,
      actorId,
      transaction,
    });

    const settings = await AdmissionSettings.findByPk(1, { transaction });
    const undoDays = Number(settings?.enrollmentUndoWindowDays ?? 7);
    const now = new Date();
    await enrollment.update({
      status: 'PENDING_ACTIVATION',
      studentUserId: user.id,
      enrollmentNumber: `ENR-${now.getUTCFullYear()}-${String(enrollment.id).padStart(7, '0')}`,
      approvedBy: actorId,
      approvedAt: now,
      undoWindowExpiresAt: new Date(now.getTime() + undoDays * 86_400_000),
      provisioningError: null,
      studentNumber: finalized.studentNumber,
    }, { transaction });

    await AdmissionStatusHistory.create({
      applicationId,
      previousStatus: application.applicationStatus,
      newStatus: 'ENROLLED',
      changedBy: actorId,
      remarks: 'Applicant provisioned as a student.',
    }, { transaction });
    await application.update({ applicationStatus: 'ENROLLED', studentUserId: user.id, offerStage: 'CONFIRMED', offerId: offer.id }, { transaction });
    await audit(actorId, 'ADMISSION_APPLICANT_ENROLLED', 'AdmissionEnrollment', enrollment.id, {
      applicationId,
      studentUserId: user.id,
      studentNumber: finalized.studentNumber,
    }, transaction);
    return enrollment;
  });
}

export async function undoEnrollment(applicationId: number, reason: string, actorId: number | null): Promise<Row> {
  if (!reason.trim()) throw new AdmissionEnrollmentError(422, 'An undo reason is required.');
  return sequelize.transaction(async (transaction) => {
    const enrollment = await AdmissionEnrollment.findOne({
      where: { applicationId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!enrollment) throw new AdmissionEnrollmentError(404, 'Enrollment not found.');
    if (!enrollment.undoWindowExpiresAt || new Date(enrollment.undoWindowExpiresAt).getTime() < Date.now()) {
      throw new AdmissionEnrollmentError(409, 'The enrollment undo window has expired.');
    }
    if (!enrollment.studentUserId) throw new AdmissionEnrollmentError(409, 'No student account exists to undo.');
    const registrations = await StudentCourseRegistration.count({
      where: { studentUserId: enrollment.studentUserId, status: { [Op.in]: ['REGISTERED', 'WAITLISTED', 'COMPLETED', 'FAILED'] } },
      transaction,
    });
    if (registrations > 0) throw new AdmissionEnrollmentError(409, 'Enrollment cannot be undone after course registration.');
    const paid = await FeeChallan.count({
      where: { applicationId, status: 'PAID', challanType: { [Op.in]: ['ENROLLMENT', 'INSTALLMENT', 'OTHER'] } },
      transaction,
    });
    if (paid > 0) throw new AdmissionEnrollmentError(409, 'Enrollment cannot be undone after payments beyond carried credits.');

    await (await import('../../../../models/studentSIS.js')).StudentStatus.update(
      { status: 'WITHDRAWN' },
      { where: { studentUserId: enrollment.studentUserId }, transaction },
    );
    await StudentAdmissionRecord.update(
      { status: 'WITHDRAWN' },
      { where: { applicationId }, transaction },
    );
    await onOfferClosed({ applicationId, reason: 'WITHDRAWN', actorId, transaction, offerId: enrollment.offerId });
    await AdmissionStatusHistory.create({
      applicationId,
      previousStatus: 'ENROLLED',
      newStatus: 'WITHDRAWN',
      changedBy: actorId,
      remarks: `Enrollment undone: ${reason.trim()}`,
    }, { transaction });
    await AdmissionApplication.update(
      { applicationStatus: 'WITHDRAWN', offerStage: 'WITHDRAWN' },
      { where: { id: applicationId }, transaction },
    );
    await enrollment.update({
      status: 'REJECTED',
      rejectionReason: reason.trim(),
      rejectedBy: actorId,
      rejectedAt: new Date(),
    }, { transaction });
    await audit(actorId, 'ADMISSION_ENROLLMENT_UNDONE', 'AdmissionEnrollment', enrollment.id, { reason: reason.trim() }, transaction);
    return enrollment;
  });
}
