import { Op, type Transaction } from 'sequelize';
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config } from '../../../../config/env.js';
import {
  AcademicRecord,
  AdmissionApplication,
  AdmissionSession,
  AdmissionAccount,
  ApplicationDocument,
  Program,
  ProgramAdmissionSession,
} from '../../../../models/index.js';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplicant, AdmissionApplicationEvent, AdmissionApplicationPreference } from '../models/admissionApplications.js';
import { AdmissionDocumentChecklistItem, AdmissionDocumentType } from '../models/admissionDocuments.js';
import { AdmissionApplicationCorrectionRequest, AdmissionApplicationDraftVersion } from '../models/applicantApplications.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionApplicationError,
  applicationCompleteness,
  replacePreferences,
  transitionApplication,
} from './admissionApplicationService.js';
import { AdmissionEligibilityError, evaluateApplicationEligibility, previewApplicantEligibility } from './admissionEligibilityService.js';
import { AdmissionDocumentError, reuploadDocument } from './admissionDocumentScrutinyService.js';
import { previewAdmissionApplicationFee } from './admissionPaymentService.js';
import { resolveReferralPartnerId } from './admissionReferralService.js';

type JsonRecord = Record<string, unknown>;

export class ApplicantApplicationError extends Error {
  constructor(public status: number, public code: string, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

function dateOnlyEnd(value: string): Date {
  return new Date(`${value}T23:59:59.999Z`);
}

function dateOnlyStart(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function cycleApplicationWindow(cycle: Pick<AdmissionSession, 'applicationOpenAt' | 'applicationCloseAt' | 'lateCloseAt' | 'applicationStartDate' | 'applicationEndDate' | 'status' | 'isActive'>, now = new Date()) {
  const opensAt = cycle.applicationOpenAt ?? dateOnlyStart(cycle.applicationStartDate);
  const closesAt = cycle.applicationCloseAt ?? dateOnlyEnd(cycle.applicationEndDate);
  const lateClosesAt = cycle.lateCloseAt ?? closesAt;
  const open = cycle.isActive && cycle.status === 'OPEN' && now >= opensAt && now <= lateClosesAt;
  return { open, opensAt, closesAt, lateClosesAt, late: now > closesAt };
}

export function assertApplicantVersion(expectedVersion: number, currentVersion: number): void {
  if (currentVersion !== expectedVersion) {
    throw new ApplicantApplicationError(409, 'VERSION_CONFLICT', 'The application changed since it was loaded.', [
      { field: 'version', message: 'Reload the latest application before saving.', currentVersion },
    ]);
  }
}

export function assertApplicantCorrectionScope(
  allowedFields: string[],
  checklistItemIds: number[],
  fields: string[],
  checklistItemId?: number,
): void {
  if (fields.some((field) => !allowedFields.includes(field) && !allowedFields.includes(field.split('.')[0]))) {
    throw new ApplicantApplicationError(403, 'CORRECTION_SCOPE', 'The requested field is not open for correction.');
  }
  if (checklistItemId != null && !checklistItemIds.includes(checklistItemId)) {
    throw new ApplicantApplicationError(403, 'CORRECTION_SCOPE', 'This document is not open for correction.');
  }
}

export function assertApplicantEditableState(input: {
  status: string;
  cycleOpen: boolean;
  correctionDeadlineAt: Date | null;
  now: Date;
}): void {
  if (input.status === 'DRAFT') {
    if (!input.cycleOpen) throw new ApplicantApplicationError(409, 'CYCLE_CLOSED', 'The application editing window is closed.');
    return;
  }
  if (input.status !== 'NEEDS_CORRECTION') {
    throw new ApplicantApplicationError(409, 'APPLICATION_READ_ONLY', 'This application is read only.');
  }
  if (!input.correctionDeadlineAt || input.correctionDeadlineAt <= input.now) {
    throw new ApplicantApplicationError(409, 'CORRECTION_CLOSED', 'There is no active correction request for this application.');
  }
}

export function collectApplicantSubmissionErrors(input: {
  profile: JsonRecord;
  guardian: JsonRecord;
  declarationAccepted: boolean;
  educationRecordCount: number;
  preferenceCount: number;
  cycleOpen: boolean;
  requiredChecklist: Array<{ id: number; documentType: string | null }>;
  requiredDocumentTypes: string[];
  documents: Array<{ checklistItemId: number | null; documentType: string; verificationStatus: string; scanStatus: string }>;
  feeRequired: boolean;
  paymentStatus: string;
}): Array<Record<string, unknown>> {
  const errors: Array<Record<string, unknown>> = [];
  if (!input.cycleOpen) errors.push({ field: 'cycle', message: 'The application cycle is closed.' });
  if (!input.declarationAccepted) errors.push({ field: 'declarationAccepted', message: 'Accept the declaration before submitting.' });
  for (const field of ['fullName', 'dateOfBirth', 'nationality', 'address']) {
    if (!input.profile[field]) errors.push({ field: `applicantProfile.${field}`, message: 'This field is required.' });
  }
  for (const field of ['guardianName', 'phone']) {
    if (!input.guardian[field]) errors.push({ field: `applicantGuardian.${field}`, message: 'This field is required.' });
  }
  if (!input.educationRecordCount) errors.push({ field: 'educationRecords', message: 'Add at least one education record.' });
  if (!input.preferenceCount) errors.push({ field: 'programPreferences', message: 'Add at least one program preference.' });
  const usableDocuments = input.documents.filter((document) =>
    !['REJECTED', 'CORRECTION_REQUIRED'].includes(document.verificationStatus) && document.scanStatus !== 'INFECTED');
  for (const item of input.requiredChecklist) {
    if (!usableDocuments.some((document) => document.checklistItemId === item.id)) {
      errors.push({ field: 'documents', checklistItemId: item.id, documentType: item.documentType, message: 'Upload this required document.' });
    }
  }
  for (const documentType of new Set(input.requiredDocumentTypes)) {
    if (!usableDocuments.some((document) => document.documentType === documentType)) {
      errors.push({ field: 'documents', documentType, message: 'Upload this required document.' });
    }
  }
  if (input.feeRequired && !['PAID', 'WAIVED'].includes(input.paymentStatus)) {
    errors.push({ field: 'paymentStatus', message: 'Pay the required application fee before submitting.' });
  }
  return errors;
}

async function ownedApplication(applicationId: number, accountId: number, transaction: Transaction, lock = true) {
  const application = await AdmissionApplication.findOne({
    where: { id: applicationId, admissionAccountId: accountId },
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!application) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Application not found.');
  return application;
}

async function currentVersion(applicationId: number, transaction: Transaction, lock = true) {
  let version = await AdmissionApplicationDraftVersion.findByPk(applicationId, {
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!version) {
    version = await AdmissionApplicationDraftVersion.create({ applicationId, version: 1, updatedAt: new Date() }, { transaction });
  }
  return version;
}

async function checkVersion(applicationId: number, expectedVersion: number, transaction: Transaction) {
  const current = await currentVersion(applicationId, transaction);
  assertApplicantVersion(expectedVersion, current.version);
  return current;
}

async function bumpVersion(
  application: AdmissionApplication,
  version: AdmissionApplicationDraftVersion,
  actorId: number | null,
  transaction: Transaction,
) {
  const nextVersion = version.version + 1;
  await version.update({ version: nextVersion, updatedAt: new Date() }, { transaction });
  await application.update({ updatedBy: actorId }, { transaction });
  return nextVersion;
}

async function applicantFor(accountId: number, transaction?: Transaction) {
  return AdmissionApplicant.findOne({ where: { admissionAccountId: accountId, isMerged: false }, transaction });
}

async function ensureEditable(
  application: AdmissionApplication,
  now: Date,
  transaction: Transaction,
  fields: string[] = [],
  checklistItemId?: number,
) {
  const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!cycle) throw new ApplicantApplicationError(409, 'CYCLE_UNAVAILABLE', 'The application cycle is unavailable.');

  if (application.applicationStatus === 'DRAFT') {
    assertApplicantEditableState({ status: application.applicationStatus, cycleOpen: cycleApplicationWindow(cycle, now).open, correctionDeadlineAt: null, now });
    return;
  }
  const correction = await AdmissionApplicationCorrectionRequest.findOne({
    where: { applicationId: application.id, status: 'OPEN' },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  assertApplicantEditableState({
    status: application.applicationStatus,
    cycleOpen: false,
    correctionDeadlineAt: correction?.deadlineAt ?? null,
    now,
  });
  if (!correction) throw new ApplicantApplicationError(409, 'CORRECTION_CLOSED', 'There is no active correction request for this application.');
  assertApplicantCorrectionScope(correction.allowedFields, correction.checklistItemIds, fields, checklistItemId);
}

function profileFromApplicant(applicant: AdmissionApplicant | null): JsonRecord {
  if (!applicant) return {};
  return {
    fullName: applicant.name,
    nationalIdNumber: applicant.nationalIdNumber,
    dateOfBirth: applicant.dateOfBirth,
    gender: applicant.gender,
    nationality: applicant.nationality,
    address: applicant.address,
    guardianName: applicant.guardianName,
    guardianPhone: applicant.guardianPhone,
  };
}

function eligibilityFacts(profile: JsonRecord, records: AcademicRecord[]) {
  return {
    dateOfBirth: typeof profile.dateOfBirth === 'string' ? profile.dateOfBirth : null,
    academicRecords: records.map((record) => ({
      qualificationLevel: String(record.get('qualificationLevel') ?? ''),
      passingYear: record.get('passingYear') == null ? null : Number(record.get('passingYear')),
      percentage: record.get('percentage') == null ? null : Number(record.get('percentage')),
      obtainedMarks: record.get('obtainedMarks') == null ? null : Number(record.get('obtainedMarks')),
      totalMarks: record.get('totalMarks') == null ? null : Number(record.get('totalMarks')),
      cgpa: record.get('cgpa') == null ? null : Number(record.get('cgpa')),
      subjects: Array.isArray(record.get('subjects')) ? record.get('subjects') as string[] : [],
    })),
    entryTests: [],
  };
}

export async function listApplicantApplications(accountId: number) {
  const applications = await AdmissionApplication.findAll({
    where: { admissionAccountId: accountId },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
  });
  const versions = applications.length
    ? await AdmissionApplicationDraftVersion.findAll({ where: { applicationId: { [Op.in]: applications.map((application) => application.id) } } })
    : [];
  const versionsByApplication = new Map(versions.map((version) => [version.applicationId, version.version]));
  return applications.map((application) => {
    return {
      id: application.id,
      applicationNumber: application.applicationNumber,
      cycleId: application.admissionSessionId,
      programOfferingId: application.programAdmissionSessionId,
      status: application.applicationStatus,
      version: versionsByApplication.get(application.id) ?? 1,
      updatedAt: application.get('updatedAt'),
    };
  });
}

export async function listOpenApplicantCycles(now = new Date()) {
  const cycles = await AdmissionSession.findAll({ where: { status: 'OPEN', isActive: true }, order: [['applicationOpenAt', 'ASC'], ['id', 'ASC']] });
  const acceptingCycles = cycles
    .filter((cycle) => cycleApplicationWindow(cycle, now).open)
    .map((cycle) => {
      const window = cycleApplicationWindow(cycle, now);
      return {
        id: cycle.id,
        code: cycle.code,
        name: cycle.name,
        academicYear: cycle.academicYear,
        sessionType: cycle.sessionType,
        opensAt: window.opensAt,
        closesAt: window.closesAt,
        lateClosesAt: window.lateClosesAt,
        acceptingLateApplications: window.late,
        programs: [] as Array<Record<string, unknown>>,
      };
    });
  if (!acceptingCycles.length) return acceptingCycles;
  const offerings = await ProgramAdmissionSession.findAll({
    where: { admissionSessionId: { [Op.in]: acceptingCycles.map((cycle) => cycle.id) }, isAvailable: true },
    include: [{ model: Program, as: 'program', attributes: ['id', 'code', 'name', 'shortName'], where: { isActive: true, isPublic: true } }],
    order: [['id', 'ASC']],
  });
  const cyclesById = new Map(acceptingCycles.map((cycle) => [cycle.id, cycle]));
  for (const offering of offerings) {
    cyclesById.get(offering.admissionSessionId)?.programs.push({
      id: offering.id,
      program: offering.get('program'),
      applicationFee: offering.applicationFee,
      currency: offering.applicationFeeCurrency,
    });
  }
  return acceptingCycles;
}

export async function applicantFormDefinition(accountId: number, cycleId: number, now = new Date()) {
  const cycle = await AdmissionSession.findByPk(cycleId);
  if (!cycle || cycle.status !== 'OPEN' || !cycle.isActive) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Application cycle not found.');
  const window = cycleApplicationWindow(cycle, now);
  const existing = await AdmissionApplication.findOne({ where: { admissionAccountId: accountId, admissionSessionId: cycleId }, order: [['id', 'DESC']] });
  const applicant = await applicantFor(accountId);
  const profile = existing?.applicantProfile ?? profileFromApplicant(applicant);
  const records = existing ? await AcademicRecord.findAll({ where: { applicationId: existing.id }, order: [['id', 'ASC']] }) : [];
  const preferenceIds = existing
    ? (await AdmissionApplicationPreference.findAll({ where: { applicationId: existing.id }, attributes: ['programAdmissionSessionId'] }))
      .map((preference) => preference.programAdmissionSessionId)
    : [];
  const checklistProgramIds = preferenceIds.length ? preferenceIds : existing ? [existing.programAdmissionSessionId] : [];
  const offerings = await ProgramAdmissionSession.findAll({
    where: { admissionSessionId: cycleId, isAvailable: true },
    include: [{ model: Program, as: 'program', attributes: ['id', 'code', 'name', 'shortName'], where: { isActive: true, isPublic: true } }],
    order: [['id', 'ASC']],
  });
  const checklist = await AdmissionDocumentChecklistItem.findAll({
    where: {
      cycleId,
      [Op.or]: [{ programAdmissionSessionId: null }, ...(checklistProgramIds.length
        ? [{ programAdmissionSessionId: { [Op.in]: checklistProgramIds } }]
        : [])],
    },
    include: [{ model: AdmissionDocumentType, as: 'documentType', attributes: ['id', 'code', 'name'] }],
    order: [['displayOrder', 'ASC'], ['id', 'ASC']],
  });
  const facts = eligibilityFacts(profile, records);
  const programs = await Promise.all(offerings.map(async (offering) => {
    const [eligibility, fee] = await Promise.all([
      previewApplicantEligibility(cycleId, offering.programId, facts),
      previewAdmissionApplicationFee(offering.id, now),
    ]);
    return {
      id: offering.id,
      program: offering.get('program'),
      applicationFee: fee,
      eligibility,
    };
  }));
  return {
    cycle: {
      id: cycle.id,
      name: cycle.name,
      status: cycle.status,
      opensAt: window.opensAt,
      closesAt: window.closesAt,
      lateClosesAt: window.lateClosesAt,
      acceptingLateApplications: window.late,
      maxProgramPreferences: cycle.maxProgramPreferences,
      requireApplicationFeeOnSubmit: cycle.requireApplicationFeeOnSubmit,
    },
    sections: [
      { key: 'personal', requiredFields: ['fullName', 'dateOfBirth', 'nationality', 'address'] },
      { key: 'guardian', requiredFields: ['guardianName', 'phone'] },
      { key: 'educationRecords', requiredFields: ['qualificationLevel', 'institutionName', 'passingYear'] },
      { key: 'programPreferences', requiredFields: ['programOfferingIds'] },
      { key: 'documents', requiredFields: checklist.filter((item) => item.isRequired).map((item) => item.id) },
      { key: 'declaration', requiredFields: ['accepted'] },
    ],
    programs,
    documentChecklist: checklist.map((item) => ({
      id: item.id,
      documentType: item.get('documentType'),
      required: item.isRequired,
      allowedMimeTypes: item.allowedMimeTypes,
      maximumSizeBytes: item.maximumSizeBytes,
      instructions: item.instructions,
    })),
    application: existing ? {
      id: existing.id,
      status: existing.applicationStatus,
      version: (await AdmissionApplicationDraftVersion.findByPk(existing.id))?.version ?? 1,
    } : null,
  };
}

export async function createApplicantDraft(input: {
  accountId: number;
  cycleId: number;
  programOfferingId: number;
  referralCode?: string | null;
  now?: Date;
}) {
  return sequelize.transaction(async (transaction) => {
    const referralPartnerId = await resolveReferralPartnerId(input.referralCode, transaction);
    const cycle = await AdmissionSession.findByPk(input.cycleId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!cycle || !cycleApplicationWindow(cycle, input.now).open) {
      throw new ApplicantApplicationError(409, 'CYCLE_CLOSED', 'This application cycle is not accepting applications.');
    }
    const offering = await ProgramAdmissionSession.findOne({
      where: { id: input.programOfferingId, admissionSessionId: cycle.id, isAvailable: true },
      include: [{ model: Program, as: 'program', where: { isActive: true, isPublic: true } }],
      transaction,
    });
    if (!offering) throw new ApplicantApplicationError(422, 'INVALID_PROGRAM', 'Select a currently available program in this cycle.');
    const existing = await AdmissionApplication.findOne({
      where: { admissionAccountId: input.accountId, admissionSessionId: cycle.id },
      order: [['id', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) {
      if (referralPartnerId && !existing.referralPartnerId) {
        await existing.update({ referralPartnerId }, { transaction });
      }
      const version = await currentVersion(existing.id, transaction, false);
      return { id: existing.id, status: existing.applicationStatus, version: version.version, created: false };
    }
    const account = await AdmissionAccount.findByPk(input.accountId, { transaction });
    if (!account) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Applicant account not found.');
    const applicant = await applicantFor(input.accountId, transaction);
    const application = await AdmissionApplication.create({
      admissionAccountId: input.accountId,
      applicantId: applicant?.id ?? null,
      admissionSessionId: cycle.id,
      programAdmissionSessionId: offering.id,
      applicationSource: 'ONLINE',
      applicantProfile: profileFromApplicant(applicant),
      applicantGuardian: {
        ...(applicant?.guardianDetails ?? {}),
        guardianName: applicant?.guardianName ?? null,
        phone: applicant?.guardianPhone ?? null,
      },
      applicationStatus: 'DRAFT',
      referralPartnerId,
      createdBy: account.userId,
      updatedBy: account.userId,
    }, { transaction });
    await AdmissionApplicationPreference.create({
      applicationId: application.id,
      programAdmissionSessionId: offering.id,
      preferenceRank: 1,
      eligibilitySnapshot: null,
    }, { transaction });
    const version = await AdmissionApplicationDraftVersion.create({ applicationId: application.id, version: 1, updatedAt: new Date() }, { transaction });
    await AdmissionApplicationEvent.create({
      applicationId: application.id,
      eventType: 'APPLICANT_DRAFT_CREATED',
      actorId: account.userId,
      note: null,
      reasonCode: null,
      metadata: { cycleId: cycle.id, programOfferingId: offering.id },
      occurredAt: new Date(),
    }, { transaction });
    return { id: application.id, status: application.applicationStatus, version: version.version, created: true };
  });
}

export async function getApplicantApplication(applicationId: number, accountId: number) {
  const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: accountId } });
  if (!application) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Application not found.');
  const [version, records, documents, preferences, correction] = await Promise.all([
    AdmissionApplicationDraftVersion.findByPk(application.id),
    AcademicRecord.findAll({ where: { applicationId: application.id }, order: [['id', 'ASC']] }),
    ApplicationDocument.findAll({
      where: { applicationId: application.id, isActive: true },
      attributes: ['id', 'documentType', 'checklistItemId', 'version', 'mimeType', 'fileSize', 'verificationStatus', 'scanStatus', 'uploadedAt'],
      order: [['uploadedAt', 'DESC']],
    }),
    AdmissionApplicationPreference.findAll({ where: { applicationId: application.id }, order: [['preferenceRank', 'ASC']] }),
    AdmissionApplicationCorrectionRequest.findOne({ where: { applicationId: application.id, status: 'OPEN' }, order: [['id', 'DESC']] }),
  ]);
  return {
    application: {
      id: application.id,
      applicationNumber: application.applicationNumber,
      cycleId: application.admissionSessionId,
      programOfferingId: application.programAdmissionSessionId,
      status: application.applicationStatus,
      paymentStatus: application.paymentStatus,
      applicantProfile: application.applicantProfile,
      applicantGuardian: application.applicantGuardian,
      declarationAccepted: application.declarationAccepted,
      submittedAt: application.submittedAt,
      version: version?.version ?? 1,
    },
    educationRecords: records,
    documents,
    programPreferences: preferences.map((item) => ({ programOfferingId: item.programAdmissionSessionId, rank: item.preferenceRank, eligibilitySnapshot: item.eligibilitySnapshot })),
    correction: correction ? {
      reason: correction.reason,
      allowedFields: correction.allowedFields,
      checklistItemIds: correction.checklistItemIds,
      deadlineAt: correction.deadlineAt,
    } : null,
  };
}

export async function saveApplicantDraftSection(input: {
  applicationId: number;
  accountId: number;
  expectedVersion: number;
  section: 'personal' | 'guardian' | 'declaration';
  data: JsonRecord;
  actorId: number | null;
  now?: Date;
}) {
  const transaction = await sequelize.transaction();
  try {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    const version = await checkVersion(application.id, input.expectedVersion, transaction);
    const allowed = input.section === 'personal'
      ? new Set(['fullName', 'firstName', 'middleName', 'dateOfBirth', 'gender', 'nationality', 'address', 'city', 'province', 'country', 'postalCode'])
      : input.section === 'guardian'
        ? new Set(['guardianName', 'relationship', 'phone', 'occupation', 'address'])
        : new Set(['accepted']);
    const fields = Object.keys(input.data);
    if (!fields.length || fields.some((field) => !allowed.has(field))) {
      throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'Invalid application section fields.', fields.filter((field) => !allowed.has(field)).map((field) => ({ field, message: 'This field cannot be edited in this section.' })));
    }
    const correctionFields = fields.map((field) => `${input.section}.${field}`);
    await ensureEditable(application, input.now ?? new Date(), transaction, correctionFields);
    if (input.section === 'declaration') {
      if (input.data.accepted !== true) throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'The declaration must be accepted.', [{ field: 'accepted', message: 'Accept the declaration to continue.' }]);
      await application.update({ declarationAccepted: true, declarationAcceptedAt: new Date() }, { transaction });
    } else {
      const target = input.section === 'personal' ? 'applicantProfile' : 'applicantGuardian';
      const current = (application.get(target) as JsonRecord | null) ?? {};
      await application.update({ [target]: { ...current, ...input.data } }, { transaction });
    }
    await application.reload({ transaction });
    const completeness = await applicationCompleteness(application, transaction);
    await application.update({ completenessPercent: completeness }, { transaction });
    const nextVersion = await bumpVersion(application, version, input.actorId, transaction);
    await transaction.commit();
    return { version: nextVersion, completenessPercent: completeness };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function saveApplicantPreferences(input: {
  applicationId: number;
  accountId: number;
  expectedVersion: number;
  actorId: number | null;
  programOfferingIds: number[];
  now?: Date;
}) {
  return sequelize.transaction(async (transaction) => {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    const version = await checkVersion(application.id, input.expectedVersion, transaction);
    await ensureEditable(application, input.now ?? new Date(), transaction, ['programPreferences']);
    if (!input.programOfferingIds.length) throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'At least one program preference is required.', [{ field: 'programOfferingIds', message: 'Add at least one program preference.' }]);
    await replacePreferences(application.id, input.programOfferingIds, input.actorId, transaction);
    const available = await ProgramAdmissionSession.findAll({
      where: { id: { [Op.in]: input.programOfferingIds }, admissionSessionId: application.admissionSessionId, isAvailable: true },
      include: [{ model: Program, as: 'program', where: { isActive: true, isPublic: true } }],
      transaction,
    });
    if (available.length !== input.programOfferingIds.length) {
      throw new ApplicantApplicationError(422, 'INVALID_PROGRAM', 'Preferences must be public, available programs in this cycle.', [
        { field: 'programOfferingIds', message: 'Remove unavailable or unpublished programs.' },
      ]);
    }
    await application.update({ programAdmissionSessionId: input.programOfferingIds[0] }, { transaction });
    const nextVersion = await bumpVersion(application, version, input.actorId, transaction);
    return { version: nextVersion, programOfferingIds: input.programOfferingIds };
  });
}

export async function mutateApplicantEducation(input: {
  applicationId: number;
  accountId: number;
  expectedVersion: number;
  actorId: number | null;
  action: 'create' | 'update' | 'delete';
  recordId?: number;
  data?: JsonRecord;
  now?: Date;
}) {
  return sequelize.transaction(async (transaction) => {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    const version = await checkVersion(application.id, input.expectedVersion, transaction);
    await ensureEditable(application, input.now ?? new Date(), transaction, ['educationRecords']);
    if (input.action === 'create') {
      await AcademicRecord.create({ applicationId: application.id, ...(input.data ?? {}) }, { transaction });
    } else {
      const record = await AcademicRecord.findOne({ where: { id: input.recordId, applicationId: application.id }, transaction, lock: transaction.LOCK.UPDATE });
      if (!record) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Education record not found.');
      if (input.action === 'delete') await record.destroy({ transaction });
      else await record.update(input.data ?? {}, { transaction });
    }
    const nextVersion = await bumpVersion(application, version, input.actorId, transaction);
    return { version: nextVersion, educationRecords: await AcademicRecord.findAll({ where: { applicationId: application.id }, transaction, order: [['id', 'ASC']] }) };
  });
}

export async function uploadApplicantDocument(input: {
  applicationId: number;
  accountId: number;
  expectedVersion: number;
  checklistItemId: number;
  file: { buffer: Buffer; originalname: string; mimetype: string; size: number };
  actorId: number | null;
  now?: Date;
}) {
  const transaction = await sequelize.transaction();
  let uploadedFilePath: string | null = null;
  try {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    const version = await checkVersion(application.id, input.expectedVersion, transaction);
    await ensureEditable(application, input.now ?? new Date(), transaction, [], input.checklistItemId);
    const item = await AdmissionDocumentChecklistItem.findByPk(input.checklistItemId, { transaction });
    const preference = item?.programAdmissionSessionId == null
      ? null
      : await AdmissionApplicationPreference.findOne({
        where: { applicationId: application.id, programAdmissionSessionId: item.programAdmissionSessionId },
        transaction,
      });
    if (!item || item.cycleId !== application.admissionSessionId || (item.programAdmissionSessionId != null && !preference)) {
      throw new ApplicantApplicationError(422, 'INVALID_CHECKLIST_ITEM', 'This document is not on the application checklist.');
    }
    const type = await AdmissionDocumentType.findByPk(item.documentTypeId, { transaction });
    if (!type) throw new ApplicantApplicationError(409, 'DOCUMENT_TYPE_UNAVAILABLE', 'The checklist document type is unavailable.');
    const document = await reuploadDocument({
      applicationId: application.id,
      documentType: type.code,
      checklistItemId: item.id,
      file: input.file,
      actorId: input.actorId,
      transaction,
    });
    uploadedFilePath = resolve(config.uploads.directory, document.filePath);
    const nextVersion = await bumpVersion(application, version, input.actorId, transaction);
    await transaction.commit();
    return {
      id: document.id,
      checklistItemId: document.checklistItemId,
      documentType: document.documentType,
      version: document.version,
      verificationStatus: document.verificationStatus,
      scanStatus: document.scanStatus,
      applicationVersion: nextVersion,
    };
  } catch (error) {
    await transaction.rollback();
    if (uploadedFilePath) {
      try {
        await unlink(uploadedFilePath);
      } catch (cleanupError) {
        if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
          throw new AggregateError([error, cleanupError], 'The uploaded file could not be removed after the application update failed.');
        }
      }
    }
    throw error;
  }
}

async function submissionErrors(application: AdmissionApplication, cycle: AdmissionSession, transaction: Transaction, now: Date) {
  const [records, preferences] = await Promise.all([
    AcademicRecord.findAll({ where: { applicationId: application.id }, transaction }),
    AdmissionApplicationPreference.findAll({ where: { applicationId: application.id }, transaction }),
  ]);
  const offeringIds = preferences.map((preference) => preference.programAdmissionSessionId);
  const offerings = await ProgramAdmissionSession.findAll({ where: { id: { [Op.in]: offeringIds }, admissionSessionId: cycle.id }, transaction });
  const checklist = await AdmissionDocumentChecklistItem.findAll({
    where: {
      cycleId: cycle.id,
      isRequired: true,
      [Op.or]: [
        { programAdmissionSessionId: null },
        { programAdmissionSessionId: { [Op.in]: offeringIds } },
      ],
    },
    transaction,
  });
  const documentTypes = checklist.length
    ? await AdmissionDocumentType.findAll({ where: { id: { [Op.in]: checklist.map((item) => item.documentTypeId) } }, transaction })
    : [];
  const typesById = new Map(documentTypes.map((type) => [type.id, type.code]));
  const documents = await ApplicationDocument.findAll({ where: { applicationId: application.id, isActive: true }, transaction });
  const requiredDocumentTypes = new Set(offerings.flatMap((item) =>
    (item.requiredDocuments ?? []).filter((document) => document.required).map((document) => document.documentType)));
  const requiredChecklist = checklist.map((item) => ({
    id: item.id,
    documentType: typesById.get(item.documentTypeId) ?? null,
  }));
  for (const item of requiredChecklist) {
    if (item.documentType) requiredDocumentTypes.add(item.documentType);
  }
  const errors = collectApplicantSubmissionErrors({
    profile: application.applicantProfile ?? {},
    guardian: application.applicantGuardian ?? {},
    declarationAccepted: application.declarationAccepted,
    educationRecordCount: records.length,
    preferenceCount: preferences.length,
    cycleOpen: cycleApplicationWindow(cycle, now).open,
    requiredChecklist,
    requiredDocumentTypes: [...requiredDocumentTypes],
    documents: documents.map((document) => ({
      checklistItemId: document.checklistItemId,
      documentType: document.documentType,
      verificationStatus: document.verificationStatus,
      scanStatus: document.scanStatus,
    })),
    feeRequired: cycle.requireApplicationFeeOnSubmit || offerings.some((item) => item.paymentTiming === 'BEFORE_SUBMISSION'),
    paymentStatus: application.paymentStatus,
  });
  return { errors, preferences };
}

export async function submitApplicantApplication(input: {
  applicationId: number;
  accountId: number;
  expectedVersion: number;
  actorId: number | null;
  now?: Date;
}) {
  return sequelize.transaction(async (transaction) => {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    const version = await checkVersion(application.id, input.expectedVersion, transaction);
    const now = input.now ?? new Date();
    const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!cycle) throw new ApplicantApplicationError(409, 'CYCLE_UNAVAILABLE', 'The application cycle is unavailable.');
    if (application.applicationStatus !== 'DRAFT' && application.applicationStatus !== 'NEEDS_CORRECTION') {
      throw new ApplicantApplicationError(409, 'APPLICATION_READ_ONLY', 'This application cannot be submitted in its current state.');
    }
    if (application.applicationStatus === 'NEEDS_CORRECTION') {
      await ensureEditable(application, now, transaction, []);
    }
    const validation = await submissionErrors(application, cycle, transaction, now);
    const eligibilitySnapshots: JsonRecord[] = [];
    for (const preference of validation.preferences) {
      try {
        const evaluation = await evaluateApplicationEligibility(application.id, input.actorId, transaction, preference.programAdmissionSessionId);
        eligibilitySnapshots.push(evaluation.snapshot as JsonRecord);
      } catch (error) {
        if (!(error instanceof AdmissionEligibilityError)) throw error;
        validation.errors.push({ field: 'programPreferences', programOfferingId: preference.programAdmissionSessionId, message: error.message });
      }
    }
    if (validation.errors.length) {
      throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'The application has validation errors.', validation.errors);
    }
    await application.update({ eligibilitySnapshots: { submittedAt: now.toISOString(), preferences: eligibilitySnapshots } }, { transaction });
    const target = application.applicationStatus === 'NEEDS_CORRECTION' ? 'RESUBMITTED' : 'SUBMIT';
    const submitted = await transitionApplication({ id: application.id, target, actorId: input.actorId, transaction, note: target === 'RESUBMITTED' ? 'Applicant resubmitted corrected application.' : undefined });
    if (target === 'RESUBMITTED') {
      const correction = await AdmissionApplicationCorrectionRequest.findOne({
        where: { applicationId: application.id, status: 'OPEN' },
        order: [['id', 'DESC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (correction) await correction.update({ status: 'RESUBMITTED', resolvedAt: now }, { transaction });
    }
    const nextVersion = await bumpVersion(submitted, version, input.actorId, transaction);
    return { id: submitted.id, applicationNumber: submitted.applicationNumber, status: submitted.applicationStatus, version: nextVersion };
  });
}

export async function withdrawApplicantApplication(input: { applicationId: number; accountId: number; actorId: number | null }) {
  return sequelize.transaction(async (transaction) => {
    const application = await ownedApplication(input.applicationId, input.accountId, transaction);
    if (['VERIFIED', 'REJECTED', 'WITHDRAWN', 'ENROLLED'].includes(application.applicationStatus)) {
      throw new ApplicantApplicationError(409, 'WITHDRAWAL_NOT_ALLOWED', 'This application can no longer be withdrawn.');
    }
    const result = await transitionApplication({
      id: application.id,
      target: 'WITHDRAWN',
      actorId: input.actorId,
      transaction,
      note: 'Withdrawn by applicant.',
    });
    return { id: result.id, status: result.applicationStatus };
  });
}

export async function createCorrectionRequest(input: {
  applicationId: number;
  actorId: number | null;
  reason: string;
  allowedFields: string[];
  checklistItemIds: number[];
  deadlineAt: Date;
}, existingTransaction?: Transaction) {
  const create = async (transaction: Transaction) => {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new ApplicantApplicationError(404, 'NOT_FOUND', 'Application not found.');
    if (application.applicationStatus !== 'NEEDS_CORRECTION') {
      throw new ApplicantApplicationError(409, 'INVALID_STATE', 'Return the application for correction before creating a correction scope.');
    }
    if (input.deadlineAt <= new Date()) throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'Correction deadline must be in the future.', [{ field: 'deadlineAt', message: 'Choose a future deadline.' }]);
    if (!input.allowedFields.length && !input.checklistItemIds.length) {
      throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'At least one field or document must be open for correction.');
    }
    const validFields = new Set(['personal', 'guardian', 'declaration', 'educationRecords', 'programPreferences']);
    if (input.allowedFields.some((field) => !validFields.has(field) && !/^(personal|guardian)\.[A-Za-z]+$/.test(field))) {
      throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'Correction scope contains unsupported fields.', [{ field: 'allowedFields', message: 'Only application form sections and fields can be reopened.' }]);
    }
    if (input.checklistItemIds.length) {
      const items = await AdmissionDocumentChecklistItem.findAll({
        where: { id: { [Op.in]: input.checklistItemIds }, cycleId: application.admissionSessionId },
        transaction,
      });
      const preferenceIds = (await AdmissionApplicationPreference.findAll({
        where: { applicationId: application.id },
        attributes: ['programAdmissionSessionId'],
        transaction,
      })).map((preference) => preference.programAdmissionSessionId);
      if (items.length !== new Set(input.checklistItemIds).size || items.some((item) => item.programAdmissionSessionId != null && !preferenceIds.includes(item.programAdmissionSessionId))) {
        throw new ApplicantApplicationError(422, 'VALIDATION_FAILED', 'Correction scope contains a document outside this application checklist.');
      }
    }
    const active = await AdmissionApplicationCorrectionRequest.findOne({ where: { applicationId: application.id, status: 'OPEN' }, transaction, lock: transaction.LOCK.UPDATE });
    if (active) throw new ApplicantApplicationError(409, 'CORRECTION_ALREADY_OPEN', 'An active correction request already exists.');
    const correction = await AdmissionApplicationCorrectionRequest.create({
      applicationId: application.id,
      requestedBy: input.actorId,
      reason: input.reason,
      allowedFields: input.allowedFields,
      checklistItemIds: input.checklistItemIds,
      deadlineAt: input.deadlineAt,
      status: 'OPEN',
      createdAt: new Date(),
      resolvedAt: null,
    }, { transaction });
    await AdmissionApplicationEvent.create({
      applicationId: application.id,
      eventType: 'CORRECTION_SCOPE_CREATED',
      actorId: input.actorId,
      note: input.reason,
      reasonCode: null,
      metadata: { allowedFields: input.allowedFields, checklistItemIds: input.checklistItemIds, deadlineAt: input.deadlineAt.toISOString() },
      occurredAt: new Date(),
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_CORRECTION_SCOPE_CREATED', 'AdmissionApplicationCorrectionRequest', correction.id, { applicationId: application.id, deadlineAt: input.deadlineAt.toISOString() }, transaction);
    return correction;
  };
  return existingTransaction ? create(existingTransaction) : sequelize.transaction(create);
}

export function applicantApplicationErrorResponse(error: unknown) {
  if (error instanceof ApplicantApplicationError) return error;
  if (error instanceof AdmissionApplicationError) {
    return new ApplicantApplicationError(error.status, error.status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', error.message, error.errors);
  }
  if (error instanceof AdmissionDocumentError) {
    return new ApplicantApplicationError(error.status, error.status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', error.message, error.errors);
  }
  if (error instanceof AdmissionEligibilityError) {
    return new ApplicantApplicationError(error.status, error.status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', error.message, error.errors);
  }
  return null;
}

