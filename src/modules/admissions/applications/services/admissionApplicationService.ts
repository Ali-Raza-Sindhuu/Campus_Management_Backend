import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AcademicRecord, AdmissionApplication, AdmissionSession, AdmissionStatusHistory, ApplicationDocument, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionApplicant,
  AdmissionApplicantMerge,
  AdmissionApplicationEvent,
  AdmissionApplicationPreference,
} from '../models/admissionApplications.js';
import { canReapply } from './transferCreditPolicy.js';

export class AdmissionApplicationError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export async function assertReapplicationAllowed(application: AdmissionApplication, transaction: Transaction): Promise<void> {
  const cycle = await AdmissionSession.findByPk(application.admissionSessionId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!cycle) throw new AdmissionApplicationError(409, 'The admission cycle is unavailable.');

  const previous = await sequelize.query<{ id: number; status: string }>(
    `SELECT DISTINCT prior.id, prior.application_status AS status
       FROM admission_applications current
       JOIN admission_applications prior
         ON prior.id<>current.id
        AND prior.admission_session_id<>current.admission_session_id
        AND (
          (current.applicant_id IS NOT NULL AND prior.applicant_id=current.applicant_id)
          OR (current.admission_account_id IS NOT NULL AND prior.admission_account_id=current.admission_account_id)
          OR (
            JSON_UNQUOTE(JSON_EXTRACT(current.applicant_profile,'$.cnic')) IS NOT NULL
            AND REPLACE(REPLACE(JSON_UNQUOTE(JSON_EXTRACT(current.applicant_profile,'$.cnic')),'-',''),' ','')
              = REPLACE(REPLACE(JSON_UNQUOTE(JSON_EXTRACT(prior.applicant_profile,'$.cnic')),'-',''),' ','')
          )
        )
      WHERE current.id=:applicationId
        AND prior.submitted_at IS NOT NULL
        AND prior.application_status NOT IN ('DRAFT','WITHDRAWN_DRAFT')`,
    { replacements: { applicationId: application.id }, type: QueryTypes.SELECT, transaction },
  );
  const priorStatuses = previous.map((row) => row.status);
  if (!canReapply({
    policy: cycle.reapplicationPolicy,
    priorStatuses,
    maximumApplications: cycle.maxApplicationsPerApplicant == null
      ? null
      : Number(cycle.maxApplicationsPerApplicant),
  })) {
    throw new AdmissionApplicationError(409, 'This admission cycle does not allow another application based on the applicant prior history.', [
      { field: 'reapplicationPolicy', message: 'The cycle reapplication policy blocked submission.', priorApplicationCount: priorStatuses.length },
    ]);
  }
}

export function maskNationalId(value: string): string {
  const normalized = value.replace(/\s/g, '');
  if (normalized.length <= 4) return '*'.repeat(normalized.length);
  return `${'*'.repeat(Math.max(2, normalized.length - 4))}${normalized.slice(-4)}`;
}

export function maskApplicant(applicant: AdmissionApplicant, includeSensitive: boolean) {
  const row = applicant.toJSON();
  return {
    ...row,
    nationalIdNumber: includeSensitive ? row.nationalIdNumber : maskNationalId(String(row.nationalIdNumber)),
  };
}

export async function listApplicants(input: { page: number; pageSize: number; search?: string }) {
  const where: Record<string, unknown> = { isMerged: false };
  if (input.search) {
    (where as Record<symbol, unknown>)[Op.or] = [
      { name: { [Op.like]: `%${input.search}%` } },
      { email: { [Op.like]: `%${input.search}%` } },
      { phone: { [Op.like]: `%${input.search}%` } },
      { nationalIdNumber: { [Op.like]: `%${input.search}%` } },
    ];
  }
  const result = await AdmissionApplicant.findAndCountAll({
    where,
    order: [['name', 'ASC'], ['id', 'ASC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function getApplicant(id: number) {
  const applicant = await AdmissionApplicant.findByPk(id);
  if (!applicant || applicant.isMerged) throw new AdmissionApplicationError(404, 'Applicant not found');
  const applications = await AdmissionApplication.findAll({ where: { applicantId: id }, order: [['submittedAt', 'DESC'], ['id', 'DESC']] });
  return { applicant, applications };
}

export async function updateApplicant(id: number, input: Record<string, unknown>, actorId: number | null, transaction: Transaction) {
  const applicant = await AdmissionApplicant.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!applicant || applicant.isMerged) throw new AdmissionApplicationError(404, 'Applicant not found');
  try {
    await applicant.update({ ...input, updatedBy: actorId }, { transaction });
  } catch (error) {
    if (String(error).includes('Duplicate')) throw new AdmissionApplicationError(409, 'Applicant email or national ID is already used.', [{ field: 'emailOrNationalId', message: 'Duplicate applicant identity.' }]);
    throw error;
  }
  await audit(actorId, 'ADMISSION_APPLICANT_UPDATED', 'AdmissionApplicant', id, { changedFields: Object.keys(input) }, transaction);
  return applicant;
}

export async function duplicateCandidates(id: number) {
  const applicant = await AdmissionApplicant.findByPk(id);
  if (!applicant) throw new AdmissionApplicationError(404, 'Applicant not found');
  const candidates = await AdmissionApplicant.findAll({
    where: {
      id: { [Op.ne]: id },
      isMerged: false,
      [Op.or]: [
        { nationalIdNumber: applicant.nationalIdNumber },
        { email: applicant.email },
        ...(applicant.phone ? [{ phone: applicant.phone }] : []),
      ],
    },
    order: [['name', 'ASC'], ['id', 'ASC']],
  });
  return candidates.map((candidate) => ({
    applicantId: candidate.id,
    name: candidate.name,
    email: candidate.email,
    phone: candidate.phone,
    nationalIdMasked: maskNationalId(candidate.nationalIdNumber),
    matchReasons: [
      ...(candidate.nationalIdNumber === applicant.nationalIdNumber ? ['NATIONAL_ID'] : []),
      ...(candidate.email === applicant.email ? ['EMAIL'] : []),
      ...(applicant.phone && candidate.phone === applicant.phone ? ['PHONE'] : []),
    ],
  }));
}

export async function mergeApplicants(keptId: number, mergedId: number, note: string | null, actorId: number | null, transaction: Transaction) {
  if (keptId === mergedId) throw new AdmissionApplicationError(422, 'The kept and merged applicants must differ.');
  const kept = await AdmissionApplicant.findByPk(keptId, { transaction, lock: transaction.LOCK.UPDATE });
  const merged = await AdmissionApplicant.findByPk(mergedId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!kept || !merged || kept.isMerged || merged.isMerged) throw new AdmissionApplicationError(404, 'Applicant merge target not found.');
  const count = await AdmissionApplication.count({ where: { applicantId: mergedId }, transaction });
  await AdmissionApplication.update({ applicantId: keptId, updatedBy: actorId }, { where: { applicantId: mergedId }, transaction });
  await merged.update({ isMerged: true, mergedIntoApplicantId: keptId, updatedBy: actorId }, { transaction });
  await AdmissionApplicantMerge.create({
    keptApplicantId: keptId,
    mergedApplicantId: mergedId,
    applicationCountMoved: count,
    mergedBy: actorId,
    mergedAt: new Date(),
    note,
  }, { transaction });
  await audit(actorId, 'ADMISSION_APPLICANTS_MERGED', 'AdmissionApplicant', keptId, { mergedApplicantId: mergedId, applicationCountMoved: count }, transaction);
  return { keptApplicantId: keptId, mergedApplicantId: mergedId, applicationCountMoved: count };
}

export async function applicationCompleteness(application: AdmissionApplication, transaction?: Transaction): Promise<number> {
  const [recordCount, documentCount, preferenceCount] = await Promise.all([
    AcademicRecord.count({ where: { applicationId: application.id }, transaction }),
    ApplicationDocument.count({ where: { applicationId: application.id }, transaction }),
    AdmissionApplicationPreference.count({ where: { applicationId: application.id }, transaction }),
  ]);
  const profile = application.applicantProfile ?? {};
  const parts = [
    Boolean(profile.fullName || profile.name),
    Boolean(profile.dateOfBirth),
    Boolean(profile.nationality),
    Boolean(profile.address),
    recordCount > 0,
    documentCount > 0,
    preferenceCount > 0,
    application.declarationAccepted,
  ];
  return Number((parts.filter(Boolean).length / parts.length * 100).toFixed(2));
}

export async function replacePreferences(applicationId: number, offeringIds: number[], actorId: number | null, transaction: Transaction) {
  const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionApplicationError(404, 'Application not found');
  const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction });
  const maxPreferences = cycle ? Number((cycle as unknown as { maxProgramPreferences?: number }).maxProgramPreferences ?? 5) : 5;
  if (offeringIds.length > maxPreferences) throw new AdmissionApplicationError(422, 'Program preference limit exceeded.', [{ field: 'programPreferences', message: `Maximum ${maxPreferences} preferences are allowed.` }]);
  if (new Set(offeringIds).size !== offeringIds.length) throw new AdmissionApplicationError(422, 'Duplicate program preferences are not allowed.', [{ field: 'programPreferences', message: 'Each offering may appear only once.' }]);
  const offerings = await ProgramAdmissionSession.findAll({ where: { id: { [Op.in]: offeringIds }, admissionSessionId: application.admissionSessionId }, transaction });
  if (offerings.length !== offeringIds.length) throw new AdmissionApplicationError(422, 'One or more program preferences do not belong to this cycle.', [{ field: 'programPreferences', message: 'Select offerings from the application cycle.' }]);
  await AdmissionApplicationPreference.destroy({ where: { applicationId }, transaction });
  await Promise.all(offeringIds.map((offeringId, index) => AdmissionApplicationPreference.create({
    applicationId,
    programAdmissionSessionId: offeringId,
    preferenceRank: index + 1,
    eligibilitySnapshot: null,
  }, { transaction })));
  await application.update({ preferenceRank: 1, updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_APPLICATION_PREFERENCES_UPDATED', 'AdmissionApplication', applicationId, { offeringIds }, transaction);
}

async function issueApplicationNumber(application: AdmissionApplication, transaction: Transaction): Promise<string> {
  await sequelize.query(
    `INSERT INTO admission_application_sequences (cycle_id, last_value, updated_at)
     VALUES (:cycleId, 0, NOW())
     ON DUPLICATE KEY UPDATE updated_at = updated_at`,
    { replacements: { cycleId: application.admissionSessionId }, type: QueryTypes.INSERT, transaction },
  );
  const rows = await sequelize.query<{ lastValue: number }>(
    `SELECT last_value AS lastValue
       FROM admission_application_sequences
      WHERE cycle_id = :cycleId
      FOR UPDATE`,
    { replacements: { cycleId: application.admissionSessionId }, type: QueryTypes.SELECT, transaction },
  );
  const nextValue = Number(rows[0]?.lastValue ?? 0) + 1;
  await sequelize.query(
    'UPDATE admission_application_sequences SET last_value = :nextValue, updated_at = NOW() WHERE cycle_id = :cycleId',
    { replacements: { cycleId: application.admissionSessionId, nextValue }, type: QueryTypes.UPDATE, transaction },
  );
  const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction });
  const format = String((cycle as unknown as { applicationNumberFormat?: string } | null)?.applicationNumberFormat ?? 'ADM-{year}-{sequence}');
  const year = new Date().getUTCFullYear();
  return format
    .replace('{year}', String(year))
    .replace('{sequence}', String(nextValue).padStart(6, '0'));
}

export async function listApplications(input: {
  page: number;
  pageSize: number;
  cycleId?: number;
  programId?: number;
  status?: string;
  stage?: string;
  quota?: string;
  source?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
}) {
  const where: Record<string, unknown> = {};
  if (input.cycleId) where.admissionSessionId = input.cycleId;
  if (input.programId) where.programAdmissionSessionId = input.programId;
  if (input.status) where.applicationStatus = input.status;
  if (input.source) where.applicationSource = input.source;
  if (input.quota) where.admissionCategory = input.quota;
  if (input.stage) where.applicationStatus = input.stage;
  if (input.dateFrom || input.dateTo) {
    const submittedAt: Record<symbol, Date> = {} as Record<symbol, Date>;
    if (input.dateFrom) submittedAt[Op.gte] = new Date(input.dateFrom);
    if (input.dateTo) submittedAt[Op.lte] = new Date(input.dateTo);
    where.submittedAt = submittedAt;
  }
  if (input.search) {
    const applicantWhere: Record<string | symbol, unknown> = {};
    applicantWhere[Op.or] = [
      { name: { [Op.like]: `%${input.search}%` } },
      { email: { [Op.like]: `%${input.search}%` } },
      { nationalIdNumber: { [Op.like]: `%${input.search.replace(/\*/g, '')}%` } },
    ];
    const candidates = await AdmissionApplicant.findAll({
      where: applicantWhere,
      attributes: ['id'],
    });
    (where as Record<symbol, unknown>)[Op.or] = [
      { applicationNumber: { [Op.like]: `%${input.search}%` } },
      { applicantProfile: { [Op.like]: `%${input.search}%` } },
      { applicantGuardian: { [Op.like]: `%${input.search}%` } },
      ...(candidates.length ? [{ applicantId: { [Op.in]: candidates.map((candidate) => candidate.id) } }] : []),
    ];
  }
  const result = await AdmissionApplication.findAndCountAll({
    where,
    order: [['submittedAt', 'DESC'], ['id', 'DESC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function getApplicationDetail(id: number) {
  const application = await AdmissionApplication.findByPk(id);
  if (!application) throw new AdmissionApplicationError(404, 'Application not found');
  const [applicant, preferences, academicRecords, documents, timeline] = await Promise.all([
    application.applicantId ? AdmissionApplicant.findByPk(application.applicantId) : null,
    AdmissionApplicationPreference.findAll({ where: { applicationId: id }, order: [['preferenceRank', 'ASC']] }),
    AcademicRecord.findAll({ where: { applicationId: id }, order: [['passingYear', 'DESC'], ['id', 'ASC']] }),
    ApplicationDocument.findAll({ where: { applicationId: id }, order: [['uploadedAt', 'DESC'], ['id', 'DESC']] }),
    AdmissionApplicationEvent.findAll({ where: { applicationId: id }, order: [['occurredAt', 'ASC'], ['id', 'ASC']] }),
  ]);
  const completenessPercent = await applicationCompleteness(application);
  if (Number(application.completenessPercent) !== completenessPercent) {
    await application.update({ completenessPercent });
  }
  return { application, applicant, preferences, academicRecords, documents, timeline, completenessPercent };
}

export async function updateApplicationAdmin(id: number, input: Record<string, unknown>, actorId: number | null, transaction: Transaction) {
  const application = await AdmissionApplication.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionApplicationError(404, 'Application not found');
  await application.update({ ...input, updatedBy: actorId }, { transaction });
  await AdmissionApplicationEvent.create({
    applicationId: id,
    eventType: 'APPLICATION_EDITED',
    actorId,
    note: 'Administrator updated application fields.',
    metadata: { changedFields: Object.keys(input) },
    occurredAt: new Date(),
  }, { transaction });
  await audit(actorId, 'ADMISSION_APPLICATION_UPDATED', 'AdmissionApplication', id, { changedFields: Object.keys(input) }, transaction);
  return application;
}

async function addEvent(applicationId: number, eventType: string, actorId: number | null, note: string | null, reasonCode: string | null, metadata: Record<string, unknown>, transaction: Transaction) {
  await AdmissionApplicationEvent.create({ applicationId, eventType, actorId, note, reasonCode, metadata, occurredAt: new Date() }, { transaction });
}

export async function transitionApplication(input: {
  id: number;
  target: 'SUBMIT' | 'UNDER_SCRUTINY' | 'CORRECTION_REQUIRED' | 'RESUBMITTED' | 'VERIFIED' | 'REJECTED' | 'WITHDRAWN' | 'REOPEN';
  reasonCode?: string;
  note?: string;
  actorId: number | null;
  transaction: Transaction;
}) {
  const application = await AdmissionApplication.findByPk(input.id, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionApplicationError(404, 'Application not found');
  const previous = application.applicationStatus;
  let next: string | null = null;
  const errors: Array<Record<string, unknown>> = [];

  switch (input.target) {
    case 'SUBMIT':
      if (!['DRAFT', 'NEEDS_CORRECTION', 'RESUBMITTED'].includes(previous)) errors.push({ field: 'status', message: 'Only a draft or correction-required application can be submitted.' });
      if (await applicationCompleteness(application, input.transaction) < 100) errors.push({ field: 'completeness', message: 'Application is incomplete.' });
      if (!application.declarationAccepted) errors.push({ field: 'declarationAccepted', message: 'Declaration must be accepted.' });
      {
        const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction: input.transaction });
        if (cycle?.requireApplicationFeeOnSubmit && !['PAID', 'WAIVED'].includes(application.paymentStatus)) {
          errors.push({ field: 'paymentStatus', message: 'Application fee must be paid before submission.' });
        }
      }
      next = 'SUBMITTED';
      break;
    case 'UNDER_SCRUTINY':
      if (!['SUBMITTED', 'RESUBMITTED'].includes(previous)) errors.push({ field: 'status', message: 'Only submitted applications can enter scrutiny.' });
      next = 'UNDER_REVIEW';
      break;
    case 'CORRECTION_REQUIRED':
      if (!['SUBMITTED', 'UNDER_REVIEW', 'RESUBMITTED'].includes(previous)) errors.push({ field: 'status', message: 'Application cannot be returned for correction.' });
      next = 'NEEDS_CORRECTION';
      break;
    case 'RESUBMITTED':
      if (previous !== 'NEEDS_CORRECTION') errors.push({ field: 'status', message: 'Application must be awaiting correction.' });
      next = 'RESUBMITTED';
      break;
    case 'VERIFIED':
      if (!['SUBMITTED', 'UNDER_REVIEW', 'RESUBMITTED'].includes(previous)) errors.push({ field: 'status', message: 'Application cannot be verified from its current status.' });
      {
        const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction: input.transaction });
        const required = (offering?.requiredDocuments ?? []).filter((item) => item.required).map((item) => item.documentType);
        const documents = await ApplicationDocument.findAll({ where: { applicationId: application.id, documentType: { [Op.in]: required } }, transaction: input.transaction });
        const missing = required.filter((type) => !documents.some((document) => document.documentType === type && document.verificationStatus === 'VERIFIED'));
        for (const type of missing) errors.push({ field: 'documents', documentType: type, message: 'Required document is missing or not accepted.' });
      }
      next = 'VERIFIED';
      break;
    case 'REJECTED':
      if (!input.reasonCode) errors.push({ field: 'reasonCode', message: 'A rejection reason code is required.' });
      if (!['SUBMITTED', 'UNDER_REVIEW', 'RESUBMITTED', 'VERIFIED', 'NEEDS_CORRECTION'].includes(previous)) errors.push({ field: 'status', message: 'Application cannot be rejected from its current status.' });
      next = 'REJECTED';
      break;
    case 'WITHDRAWN':
      if (['REJECTED', 'WITHDRAWN', 'ENROLLED'].includes(previous)) errors.push({ field: 'status', message: 'Application cannot be withdrawn.' });
      next = 'WITHDRAWN';
      break;
    case 'REOPEN':
      if (!['REJECTED', 'WITHDRAWN', 'VERIFIED', 'NEEDS_CORRECTION'].includes(previous)) errors.push({ field: 'status', message: 'Application cannot be reopened.' });
      if (!input.note?.trim()) errors.push({ field: 'note', message: 'A reopen note is required.' });
      next = 'DRAFT';
      break;
  }
  if (errors.length) throw new AdmissionApplicationError(422, 'Application transition has validation errors.', errors);
  if (input.target === 'SUBMIT' && previous === 'DRAFT') {
    await assertReapplicationAllowed(application, input.transaction);
  }

  await application.update({
    applicationStatus: next,
    ...(input.target === 'SUBMIT' ? { submittedAt: new Date(), applicationNumber: await issueApplicationNumber(application, input.transaction) } : {}),
    updatedBy: input.actorId,
  }, { transaction: input.transaction });
  const history = await AdmissionStatusHistory.create({
    applicationId: application.id,
    previousStatus: previous,
    newStatus: next,
    changedBy: input.actorId,
    remarks: input.note ?? null,
  }, { transaction: input.transaction });
  await addEvent(application.id, `STATUS_${input.target}`, input.actorId, input.note ?? null, input.reasonCode ?? null, { previousStatus: previous, newStatus: next }, input.transaction);
  await audit(input.actorId, `ADMISSION_APPLICATION_${input.target}`, 'AdmissionApplication', application.id, { previousStatus: previous, newStatus: next, reasonCode: input.reasonCode ?? null }, input.transaction);
  const communication = input.target === 'SUBMIT'
    ? ['APPLICATION_SUBMITTED', 'Application submitted', 'Your application has been submitted.']
    : input.target === 'CORRECTION_REQUIRED'
      ? ['CORRECTION_REQUESTED', 'Application returned for correction', input.note ?? 'Your application requires corrections.']
      : input.target === 'VERIFIED'
        ? ['APPLICATION_VERIFIED', 'Application verified', 'Your application has been verified.']
        : null;
  if (communication) {
    const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
    await notifyApplication(application, `application-status:${String(history.get('id'))}`, communication[0], communication[1], communication[2], input.transaction);
  }
  return application;
}

export async function applicationTimeline(id: number) {
  const application = await AdmissionApplication.findByPk(id);
  if (!application) throw new AdmissionApplicationError(404, 'Application not found');
  return AdmissionApplicationEvent.findAll({ where: { applicationId: id }, order: [['occurredAt', 'ASC'], ['id', 'ASC']] });
}

export async function bulkTransition(
  ids: number[],
  target: 'VERIFIED' | 'REJECTED',
  reasonCode: string | undefined,
  note: string | undefined,
  actorId: number | null,
): Promise<{ processed: number; failed: number; results: Array<Record<string, unknown>> }> {
  const results: Array<Record<string, unknown>> = [];
  let processed = 0;
  let failed = 0;
  for (const id of ids) {
    const transaction = await sequelize.transaction();
    try {
      await transitionApplication({
        id,
        target: target === 'VERIFIED' ? 'VERIFIED' : 'REJECTED',
        reasonCode,
        note,
        actorId,
        transaction,
      });
      await transaction.commit();
      processed += 1;
      results.push({ id, success: true });
    } catch (error) {
      await transaction.rollback();
      failed += 1;
      results.push({
        id,
        success: false,
        status: error instanceof AdmissionApplicationError ? error.status : 500,
        message: error instanceof Error ? error.message : 'Bulk transition failed.',
        errors: error instanceof AdmissionApplicationError ? error.errors : [],
      });
    }
  }
  return { processed, failed, results };
}

export async function exportApplications(input: Parameters<typeof listApplications>[0], includeSensitive: boolean, limit = 5000): Promise<string> {
  const result = await listApplications({ ...input, page: 1, pageSize: Math.min(Math.max(limit, 1), 5000) });
  const data = result.data as AdmissionApplication[];
  const rows = await Promise.all(data.map(async (application) => {
    const applicant = application.applicantId ? await AdmissionApplicant.findByPk(application.applicantId) : null;
    return [
      application.applicationNumber ?? '',
      applicant?.name ?? '',
      applicant?.email ?? '',
      includeSensitive ? applicant?.nationalIdNumber ?? '' : applicant ? maskNationalId(applicant.nationalIdNumber) : '',
      application.admissionSessionId,
      application.programAdmissionSessionId,
      application.applicationStatus,
      application.applicationSource,
      application.submittedAt ? application.submittedAt.toISOString() : '',
    ];
  }));
  const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  return [
    ['Application Number', 'Applicant Name', 'Email', 'National ID', 'Cycle ID', 'Primary Offering ID', 'Status', 'Source', 'Submitted At'].join(','),
    ...rows.map((row) => row.map(escape).join(',')),
  ].join('\n');
}
