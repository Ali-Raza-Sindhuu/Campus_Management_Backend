import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AcademicRecord, AdmissionApplication, ApplicationDocument } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionAccommodationRequest,
  AdmissionEnglishExemptionRule,
  AdmissionEnglishProficiencyRecord,
  AdmissionForeignCertificateEvaluation,
  AdmissionInternationalCountryRule,
  AdmissionInternationalFeeCategory,
  AdmissionQuotaClaim,
  AdmissionQuotaType,
  InternationalApplicantDetails,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { autoResolveFromInternational } from './conditionService.js';
import {
  englishExemptionApplies,
  englishTestIsCurrent,
  quotaClaimCounts,
  sisStudentClaimMatches,
  type EnglishExemptionRuleFact,
  type SisStudentClaimFact,
} from './specialCasesPolicy.js';

export class AdmissionSpecialCaseError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

const todayIso = (): string => new Date().toISOString().slice(0, 10);

async function applicationFor(
  applicationId: number,
  transaction?: Transaction,
  admissionAccountId?: number,
): Promise<AdmissionApplication> {
  const application = await AdmissionApplication.findOne({
    where: { id: applicationId, ...(admissionAccountId ? { admissionAccountId } : {}) },
    transaction,
    ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!application) throw new AdmissionSpecialCaseError(404, 'Admission application not found.');
  return application;
}

async function activeEnglishRules(transaction?: Transaction): Promise<EnglishExemptionRuleFact[]> {
  const rows = await AdmissionEnglishExemptionRule.findAll({ where: { isActive: true }, transaction });
  return rows.map((row) => ({
    countryCode: row.countryCode == null ? null : String(row.countryCode),
    instructionLanguage: row.instructionLanguage == null ? null : String(row.instructionLanguage),
    isActive: Boolean(row.isActive),
  }));
}

export async function saveInternationalProfile(input: {
  applicationId: number;
  admissionAccountId?: number;
  values: Record<string, unknown>;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const application = await applicationFor(input.applicationId, input.transaction, input.admissionAccountId);
  if (application.applicantType !== 'INTERNATIONAL') {
    throw new AdmissionSpecialCaseError(409, 'International details can only be saved for international applicants.');
  }
  if (input.admissionAccountId != null && (
    (input.values.englishTestType != null && !['NONE', 'EXEMPT'].includes(String(input.values.englishTestType)))
    || input.values.englishScore != null
    || input.values.englishTestDate != null
  )) {
    throw new AdmissionSpecialCaseError(422, 'Submit English test results as a proficiency record for reviewer verification.');
  }
  const country = String(input.values.nationalityCountry ?? '').toUpperCase();
  const language = typeof input.values.previousInstructionLanguage === 'string'
    ? input.values.previousInstructionLanguage
    : null;
  const countryRule = await AdmissionInternationalCountryRule.findOne({
    where: { countryCode: country, isActive: true },
    transaction: input.transaction,
  });
  const categoryCode = String(
    input.values.internationalFeeCategoryCode
      ?? countryRule?.feeCategoryCode
      ?? 'STANDARD_INTERNATIONAL',
  ).toUpperCase();
  const feeCategory = await AdmissionInternationalFeeCategory.findOne({
    where: { code: categoryCode, isActive: true },
    transaction: input.transaction,
  });
  if (!feeCategory) {
    throw new AdmissionSpecialCaseError(422, 'Select an active international fee category.', [
      { field: 'internationalFeeCategoryCode', message: 'Unknown or inactive fee category.' },
    ]);
  }

  const values: Record<string, unknown> = { ...input.values, nationalityCountry: country, internationalFeeCategoryCode: categoryCode };
  if (countryRule?.equivalenceRequired) {
    values.equivalenceBody = countryRule.equivalenceBody;
    if (values.equivalenceStatus === 'NOT_REQUIRED') values.equivalenceStatus = 'PENDING';
  }

  if (values.englishTestType === 'EXEMPT') {
    const rules = await activeEnglishRules(input.transaction);
    if (!englishExemptionApplies(country, language, rules)) {
      throw new AdmissionSpecialCaseError(422, 'No configured English proficiency exemption applies.', [
        { field: 'englishTestType', message: 'An active country or language exemption rule is required.' },
      ]);
    }
    values.englishExemptionReason = 'Configured country or medium-of-instruction exemption';
  }

  let details = await InternationalApplicantDetails.findOne({
    where: { applicationId: input.applicationId },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (details) await details.update(values, { transaction: input.transaction });
  else details = await InternationalApplicantDetails.create({
    ...values,
    applicationId: input.applicationId,
  }, { transaction: input.transaction });

  await audit(input.actorId, 'INTERNATIONAL_DETAILS_UPDATED', 'InternationalApplicantDetails', details.id, {
    changedFields: Object.keys(values).filter((key) => !['passportNumber', 'visaNumber'].includes(key)),
  }, input.transaction);
  return details;
}

export async function createEnglishProficiencyRecord(input: {
  applicationId: number;
  admissionAccountId?: number;
  values: Record<string, unknown>;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const application = await applicationFor(input.applicationId, input.transaction, input.admissionAccountId);
  if (application.applicantType !== 'INTERNATIONAL') throw new AdmissionSpecialCaseError(409, 'English proficiency records are only for international applicants.');
  const docId = input.values.documentId == null ? null : Number(input.values.documentId);
  if (docId != null) {
    const document = await ApplicationDocument.findOne({
      where: { id: docId, applicationId: input.applicationId },
      transaction: input.transaction,
    });
    if (!document) throw new AdmissionSpecialCaseError(422, 'The supporting document does not belong to this application.');
  }
  const row = await AdmissionEnglishProficiencyRecord.create({
    ...input.values,
    applicationId: input.applicationId,
    documentId: docId,
    status: 'SUBMITTED',
  }, { transaction: input.transaction });
  await audit(input.actorId, 'INTERNATIONAL_ENGLISH_RECORD_CREATED', 'AdmissionEnglishProficiencyRecord', row.id, {
    testType: row.testType,
    applicationId: input.applicationId,
  }, input.transaction);
  return row;
}

export async function reviewEnglishProficiencyRecord(input: {
  recordId: number;
  decision: 'VERIFY' | 'REJECT';
  note: string;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const row = await AdmissionEnglishProficiencyRecord.findByPk(input.recordId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!row) throw new AdmissionSpecialCaseError(404, 'English proficiency record not found.');
  if (row.status !== 'SUBMITTED') throw new AdmissionSpecialCaseError(409, 'This English proficiency record has already been reviewed.');
  if (input.decision === 'VERIFY') {
    if (!englishTestIsCurrent(row.expiresAt == null ? null : String(row.expiresAt), todayIso())) {
      throw new AdmissionSpecialCaseError(409, 'An expired English proficiency score cannot be verified.');
    }
    if (row.documentId) {
      const document = await ApplicationDocument.findOne({
        where: { id: row.documentId, applicationId: row.applicationId, verificationStatus: 'VERIFIED' },
        transaction: input.transaction,
      });
      if (!document) throw new AdmissionSpecialCaseError(409, 'The English proficiency document must be verified first.');
    }
    await row.update({ status: 'VERIFIED', reviewerId: input.actorId, reviewedAt: new Date(), reviewNote: input.note }, { transaction: input.transaction });
    const details = await InternationalApplicantDetails.findOne({ where: { applicationId: row.applicationId }, transaction: input.transaction });
    if (details) {
      await details.update({
        englishTestType: row.testType,
        englishScore: row.score,
        englishTestDate: row.testDate,
        englishExemptionReason: null,
      }, { transaction: input.transaction });
      await autoResolveFromInternational(Number(row.applicationId), details, null, input.transaction);
    }
  } else {
    await row.update({ status: 'REJECTED', reviewerId: input.actorId, reviewedAt: new Date(), reviewNote: input.note }, { transaction: input.transaction });
  }
  await audit(input.actorId, `INTERNATIONAL_ENGLISH_${input.decision}`, 'AdmissionEnglishProficiencyRecord', row.id, {}, input.transaction);
  return row;
}

export async function createForeignCertificateEvaluation(input: {
  applicationId: number;
  admissionAccountId?: number;
  values: Record<string, unknown>;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const application = await applicationFor(input.applicationId, input.transaction, input.admissionAccountId);
  const documentId = input.values.certificateDocumentId == null ? null : Number(input.values.certificateDocumentId);
  if (documentId != null && !await ApplicationDocument.findOne({
    where: { id: documentId, applicationId: input.applicationId },
    transaction: input.transaction,
  })) throw new AdmissionSpecialCaseError(422, 'The certificate document does not belong to this application.');
  if (input.values.equivalenceDocumentId != null && !await ApplicationDocument.findOne({
    where: { id: Number(input.values.equivalenceDocumentId), applicationId: input.applicationId },
    transaction: input.transaction,
  })) throw new AdmissionSpecialCaseError(422, 'The equivalence document does not belong to this application.');
  if (input.values.academicRecordId != null && !await AcademicRecord.findOne({
    where: { id: Number(input.values.academicRecordId), applicationId: input.applicationId },
    transaction: input.transaction,
  })) throw new AdmissionSpecialCaseError(422, 'The academic record does not belong to this application.');

  const details = await InternationalApplicantDetails.findOne({ where: { applicationId: input.applicationId }, transaction: input.transaction });
  const countryRule = details
    ? await AdmissionInternationalCountryRule.findOne({ where: { countryCode: details.nationalityCountry, isActive: true }, transaction: input.transaction })
    : null;
  const required = Boolean(countryRule?.equivalenceRequired);
  const row = await AdmissionForeignCertificateEvaluation.create({
    ...input.values,
    applicationId: input.applicationId,
    certificateDocumentId: documentId,
    equivalenceRequired: required,
    status: 'PENDING',
  }, { transaction: input.transaction });
  await audit(input.actorId, 'FOREIGN_CERTIFICATE_EVALUATION_CREATED', 'AdmissionForeignCertificateEvaluation', row.id, {
    applicationId: application.id,
    equivalenceRequired: required,
  }, input.transaction);
  return row;
}

export async function reviewForeignCertificateEvaluation(input: {
  evaluationId: number;
  decision: 'VERIFY' | 'REJECT';
  note: string;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const row = await AdmissionForeignCertificateEvaluation.findByPk(input.evaluationId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!row) throw new AdmissionSpecialCaseError(404, 'Certificate evaluation not found.');
  if (row.status !== 'PENDING') throw new AdmissionSpecialCaseError(409, 'This certificate evaluation has already been reviewed.');
  if (input.decision === 'VERIFY') {
    const certificate = row.certificateDocumentId
      ? await ApplicationDocument.findOne({ where: { id: row.certificateDocumentId, applicationId: row.applicationId, verificationStatus: 'VERIFIED' }, transaction: input.transaction })
      : null;
    if (!certificate) throw new AdmissionSpecialCaseError(409, 'A verified certificate document is required.');
    if (row.equivalenceRequired) {
      const equivalence = row.equivalenceDocumentId
        ? await ApplicationDocument.findOne({ where: { id: row.equivalenceDocumentId, applicationId: row.applicationId, verificationStatus: 'VERIFIED' }, transaction: input.transaction })
        : null;
      if (!equivalence) throw new AdmissionSpecialCaseError(409, 'The country requires a verified board equivalence document.');
    }
    await row.update({ status: 'VERIFIED', reviewerId: input.actorId, reviewedAt: new Date(), reviewNote: input.note }, { transaction: input.transaction });
    if (row.equivalenceRequired) {
      await InternationalApplicantDetails.update(
        { equivalenceStatus: 'VERIFIED', equivalenceCertificateNumber: row.certificateNumber },
        { where: { applicationId: row.applicationId }, transaction: input.transaction },
      );
    }
  } else {
    await row.update({ status: 'REJECTED', reviewerId: input.actorId, reviewedAt: new Date(), reviewNote: input.note }, { transaction: input.transaction });
    if (row.equivalenceRequired) {
      await InternationalApplicantDetails.update(
        { equivalenceStatus: 'REJECTED' },
        { where: { applicationId: row.applicationId }, transaction: input.transaction },
      );
    }
  }
  await audit(input.actorId, `FOREIGN_CERTIFICATE_${input.decision}`, 'AdmissionForeignCertificateEvaluation', row.id, {}, input.transaction);
  return row;
}

export async function createQuotaClaim(input: {
  applicationId: number;
  admissionAccountId?: number;
  values: Record<string, unknown>;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  await applicationFor(input.applicationId, input.transaction, input.admissionAccountId);
  const quotaTypeId = Number(input.values.quotaTypeId);
  const quotaType = await AdmissionQuotaType.findOne({ where: { id: quotaTypeId, isActive: true }, transaction: input.transaction });
  if (!quotaType) throw new AdmissionSpecialCaseError(422, 'Select an active quota type.');
  const method = String(input.values.verificationMethod);
  const code = String(quotaType.code).toUpperCase();
  if (method === 'SIS_STUDENT' && !['ALUMNI_CHILD', 'SIBLING'].includes(code)) {
    throw new AdmissionSpecialCaseError(422, 'SIS roll-number verification is only supported for alumni-child or sibling claims.');
  }
  if (method === 'HR_EMPLOYEE' && code !== 'EMPLOYEE_WARD') {
    throw new AdmissionSpecialCaseError(422, 'HR employee verification is only supported for employee-ward claims.');
  }
  const documentId = input.values.supportingDocumentId == null ? null : Number(input.values.supportingDocumentId);
  if (method === 'SUPPORTING_DOCUMENT' && !documentId) throw new AdmissionSpecialCaseError(422, 'A supporting document is required.');
  if (documentId != null && !await ApplicationDocument.findOne({
    where: { id: documentId, applicationId: input.applicationId },
    transaction: input.transaction,
  })) throw new AdmissionSpecialCaseError(422, 'The supporting document does not belong to this application.');
  if (await AdmissionQuotaClaim.findOne({ where: { applicationId: input.applicationId, quotaTypeId }, transaction: input.transaction })) {
    throw new AdmissionSpecialCaseError(409, 'A claim for this quota type already exists.');
  }
  const row = await AdmissionQuotaClaim.create({
    ...input.values,
    applicationId: input.applicationId,
    referenceRollNumber: method === 'SIS_STUDENT' ? input.values.referenceRollNumber : null,
    employeeNumber: method === 'HR_EMPLOYEE' ? input.values.employeeNumber : null,
    supportingDocumentId: documentId,
    status: 'PENDING',
  }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_QUOTA_CLAIM_CREATED', 'AdmissionQuotaClaim', row.id, {
    applicationId: input.applicationId,
    quotaTypeId,
    verificationMethod: method,
  }, input.transaction);
  return row;
}

export async function reviewQuotaClaim(input: {
  claimId: number;
  decision: 'VERIFY' | 'REJECT';
  note: string;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const claim = await AdmissionQuotaClaim.findByPk(input.claimId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!claim) throw new AdmissionSpecialCaseError(404, 'Quota claim not found.');
  if (claim.status !== 'PENDING') throw new AdmissionSpecialCaseError(409, 'This quota claim has already been reviewed.');
  if (input.decision === 'VERIFY') {
    const quotaType = await AdmissionQuotaType.findByPk(claim.quotaTypeId, { transaction: input.transaction });
    if (!quotaType) throw new AdmissionSpecialCaseError(409, 'The referenced quota type no longer exists.');
    let valid = false;
    if (claim.verificationMethod === 'SIS_STUDENT') {
      const students = await sequelize.query<SisStudentClaimFact>(
        `SELECT student.account_status AS accountStatus,
                admission.status AS admissionStatus,
                graduation.status AS graduationStatus
           FROM students_user student
           LEFT JOIN student_admission_records admission ON admission.student_user_id=student.user_id
           LEFT JOIN graduation_applications graduation ON graduation.student_user_id=student.user_id
          WHERE student.roll_number=:rollNumber
          LIMIT 1`,
        { replacements: { rollNumber: claim.referenceRollNumber }, type: QueryTypes.SELECT, transaction: input.transaction },
      );
      valid = sisStudentClaimMatches(String(quotaType.code), students[0] ?? null);
    } else if (claim.verificationMethod === 'HR_EMPLOYEE') {
      const employees = await sequelize.query<{ id: number }>(
        `SELECT id FROM hr_employees
          WHERE employee_number=:employeeNumber AND status='ACTIVE'
          LIMIT 1`,
        { replacements: { employeeNumber: claim.employeeNumber }, type: QueryTypes.SELECT, transaction: input.transaction },
      );
      valid = String(quotaType.code).toUpperCase() === 'EMPLOYEE_WARD' && employees.length > 0;
    } else if (claim.supportingDocumentId) {
      valid = Boolean(await ApplicationDocument.findOne({
        where: { id: claim.supportingDocumentId, applicationId: claim.applicationId, verificationStatus: 'VERIFIED' },
        transaction: input.transaction,
      }));
    }
    if (!valid) throw new AdmissionSpecialCaseError(409, 'The SIS, HR, or verified-document lookup did not support this claim.');
    await claim.update({ status: 'VERIFIED', verificationNote: input.note, verifiedBy: input.actorId, verifiedAt: new Date() }, { transaction: input.transaction });
  } else {
    await claim.update({ status: 'REJECTED', verificationNote: input.note, verifiedBy: input.actorId, verifiedAt: new Date() }, { transaction: input.transaction });
  }
  await audit(input.actorId, `ADMISSION_QUOTA_CLAIM_${input.decision}`, 'AdmissionQuotaClaim', claim.id, {
    applicationId: claim.applicationId,
    quotaTypeId: claim.quotaTypeId,
  }, input.transaction);
  return claim;
}

export async function listVerifiedQuotaClaims(applicationId: number, transaction?: Transaction): Promise<Array<{ quotaCode: string; quotaTypeId: number }>> {
  const rows = await sequelize.query<{ quotaCode: string; quotaTypeId: number }>(
    `SELECT quota.code AS quotaCode, claim.quota_type_id AS quotaTypeId
       FROM admission_quota_claims claim
       JOIN admission_quota_types quota ON quota.id=claim.quota_type_id
      WHERE claim.application_id=:applicationId AND claim.status='VERIFIED' AND quota.is_active=1`,
    { replacements: { applicationId }, type: QueryTypes.SELECT, transaction },
  );
  return rows;
}

export async function createAccommodationRequest(input: {
  applicationId: number;
  admissionAccountId?: number;
  values: Record<string, unknown>;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  await applicationFor(input.applicationId, input.transaction, input.admissionAccountId);
  const row = await AdmissionAccommodationRequest.create({
    ...input.values,
    applicationId: input.applicationId,
    status: 'REQUESTED',
    createdBy: input.actorId,
  }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_ACCOMMODATION_REQUESTED', 'AdmissionAccommodationRequest', row.id, {
    applicationId: input.applicationId,
    accommodationType: row.accommodationType,
  }, input.transaction);
  return row;
}

export async function reviewAccommodationRequest(input: {
  requestId: number;
  decision: 'APPROVED' | 'REJECTED';
  note: string;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Row> {
  const row = await AdmissionAccommodationRequest.findByPk(input.requestId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!row) throw new AdmissionSpecialCaseError(404, 'Accommodation request not found.');
  if (row.status !== 'REQUESTED') throw new AdmissionSpecialCaseError(409, 'This accommodation request has already been reviewed.');
  await row.update({ status: input.decision, reviewNote: input.note, reviewedBy: input.actorId, reviewedAt: new Date() }, { transaction: input.transaction });
  await audit(input.actorId, `ADMISSION_ACCOMMODATION_${input.decision}`, 'AdmissionAccommodationRequest', row.id, {
    applicationId: row.applicationId,
    accommodationType: row.accommodationType,
  }, input.transaction);
  return row;
}

export async function financeFeeGroupForApplication(applicationId: number, transaction?: Transaction): Promise<string> {
  const details = await InternationalApplicantDetails.findOne({ where: { applicationId }, transaction });
  if (!details?.internationalFeeCategoryCode) return 'INTERNATIONAL';
  const category = await AdmissionInternationalFeeCategory.findOne({
    where: { code: details.internationalFeeCategoryCode, isActive: true },
    transaction,
  });
  return category ? String(category.financeFeeGroup) : 'INTERNATIONAL';
}

export async function verifiedAccommodationFlags(applicationIds: number[], transaction?: Transaction): Promise<Map<number, Array<{ type: string; details: string | null }>>> {
  if (!applicationIds.length) return new Map();
  const rows = await AdmissionAccommodationRequest.findAll({
    where: { applicationId: { [Op.in]: applicationIds }, status: 'APPROVED' },
    order: [['id', 'ASC']],
    transaction,
  });
  const result = new Map<number, Array<{ type: string; details: string | null }>>();
  for (const row of rows) {
    const appId = Number(row.applicationId);
    const current = result.get(appId) ?? [];
    current.push({ type: String(row.accommodationType), details: row.details == null ? null : String(row.details) });
    result.set(appId, current);
  }
  return result;
}

export async function isDocumentVerifiedForApplication(applicationId: number, documentId: number, transaction?: Transaction): Promise<boolean> {
  return Boolean(await ApplicationDocument.findOne({
    where: { id: documentId, applicationId, verificationStatus: 'VERIFIED' },
    transaction,
  }));
}

export function claimStatusCounts(status: string): boolean {
  return quotaClaimCounts(status);
}
