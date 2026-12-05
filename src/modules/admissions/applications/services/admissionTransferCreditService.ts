import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession, ApplicationDocument, Course, Program } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { CreditTransferLine, CreditTransferRequest, AdmissionTransferCreditPolicy, type Row } from '../../student-records/models/admissionManagement.js';
import {
  canEvaluateTransferFully,
  isDifferentTransferReviewer,
  transferCourseAgeAllowed,
  transferCreditLimit,
  transferGradeAllowed,
} from './transferCreditPolicy.js';

type MappingType = 'ACADEMIC_COURSE' | 'ELECTIVE_CREDIT' | 'NOT_ACCEPTED';
type EvaluationStage = 'PRELIMINARY' | 'FULL';
type RequirementType = 'CORE' | 'ELECTIVE' | 'GENERAL_EDUCATION' | 'OTHER';
type CreditTransferRequestInstance = InstanceType<typeof CreditTransferRequest>;
type CreditTransferLineInstance = InstanceType<typeof CreditTransferLine>;
type TransferCreditPolicyInstance = InstanceType<typeof AdmissionTransferCreditPolicy>;
type TransferLineInput = {
  externalCourseCode: string;
  externalCourseName: string;
  externalCourseDescription?: string | null;
  externalCredits: number;
  externalGrade: string;
  completedAt?: string | null;
  mappingType?: MappingType;
  mappedCourseId?: number | null;
  requirementType?: RequirementType | null;
  electiveGroupId?: number | null;
};

export class AdmissionTransferCreditError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

function serializeRequest(request: CreditTransferRequestInstance): Row {
  return request.toJSON() as Row;
}

async function applicationFor(applicationId: number, transaction?: Transaction, admissionAccountId?: number): Promise<AdmissionApplication> {
  const application = await AdmissionApplication.findOne({
    where: { id: applicationId, ...(admissionAccountId == null ? {} : { admissionAccountId }) },
    transaction,
    ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!application) throw new AdmissionTransferCreditError(404, 'Admission application not found.');
  return application;
}

async function applicationBeforeEnrollment(applicationId: number, transaction: Transaction, admissionAccountId?: number): Promise<AdmissionApplication> {
  const application = await applicationFor(applicationId, transaction, admissionAccountId);
  if (application.applicationStatus === 'ENROLLED') {
    throw new AdmissionTransferCreditError(409, 'Transfer-credit decisions must be completed before enrollment.');
  }
  return application;
}

async function requestFor(requestId: number, transaction: Transaction, lock = true): Promise<CreditTransferRequestInstance> {
  const request = await CreditTransferRequest.findByPk(requestId, {
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!request) throw new AdmissionTransferCreditError(404, 'Transfer-credit request not found.');
  return request;
}

async function requestLines(requestId: number, transaction: Transaction, lock = true): Promise<CreditTransferLineInstance[]> {
  return CreditTransferLine.findAll({
    where: { requestId },
    order: [['id', 'ASC']],
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
}

async function programContext(applicationId: number, transaction: Transaction): Promise<{
  programId: number;
  programCredits: number;
  pathwayMaximum: number | null;
}> {
  const result = await sequelize.query<{ programId: number; programCredits: number; pathwayMaximum: number | null }>(
    `SELECT offering.program_id AS programId,
            COALESCE(program.total_credit_hours, program.credit_hours, 0) AS programCredits,
            pathway.maximum_transfer_credit_hours AS pathwayMaximum
       FROM admission_applications application
       JOIN program_admission_sessions offering ON offering.id=application.program_admission_session_id
       JOIN programs program ON program.id=offering.program_id
       LEFT JOIN programme_pathways pathway ON pathway.id=(
         SELECT candidate.id FROM programme_pathways candidate
          WHERE candidate.id=(SELECT transfer.pathway_id FROM admission_credit_transfer_requests transfer WHERE transfer.application_id=application.id)
          LIMIT 1
       )
      WHERE application.id=:applicationId`,
    { replacements: { applicationId }, type: QueryTypes.SELECT, transaction },
  );
  const context = result[0];
  if (!context) throw new AdmissionTransferCreditError(404, 'Application programme was not found.');
  return {
    programId: Number(context.programId),
    programCredits: Number(context.programCredits),
    pathwayMaximum: context.pathwayMaximum == null ? null : Number(context.pathwayMaximum),
  };
}

async function policyFor(programId: number, transaction: Transaction): Promise<TransferCreditPolicyInstance> {
  const policy = await AdmissionTransferCreditPolicy.findOne({ where: { programId, }, transaction });
  if (!policy) throw new AdmissionTransferCreditError(409, 'Transfer-credit policy is not configured for this programme.');
  return policy;
}

async function validateLineMapping(input: {
  line: CreditTransferLineInstance;
  values: {
    mappingType: MappingType;
    mappedCourseId: number | null;
    requirementType: RequirementType | null;
    electiveGroupId: number | null;
    proposedCredits: number;
    externalCourseDescription?: string | null;
    completedAt?: string | null;
    remarks?: string | null;
  };
  programId: number;
  policy: TransferCreditPolicyInstance;
  stage: EvaluationStage;
  transaction: Transaction;
}): Promise<void> {
  const { line, values, programId, policy, stage, transaction } = input;
  if (values.proposedCredits > Number(line.externalCredits)) {
    throw new AdmissionTransferCreditError(422, 'Proposed transfer credits cannot exceed the external course credits.', [
      { field: 'proposedCredits', lineId: line.id },
    ]);
  }
  if (values.mappingType === 'ACADEMIC_COURSE') {
    if (!values.mappedCourseId) throw new AdmissionTransferCreditError(422, 'Select an Academic course for this mapping.');
    const course = await Course.findOne({ where: { id: values.mappedCourseId, status: 'ACTIVE', isActive: true }, transaction });
    if (!course) throw new AdmissionTransferCreditError(422, 'The mapped Academic course is not active.');
    const curriculumCourse = await sequelize.query<{ courseId: number }>(
      `SELECT cc.course_id AS courseId
         FROM programs program
         JOIN curricula curriculum ON curriculum.program_id=program.id AND curriculum.is_active=1
         JOIN curriculum_versions version ON version.curriculum_id=curriculum.id
         JOIN curriculum_semesters semester ON semester.curriculum_version_id=version.id
         JOIN curriculum_courses cc ON cc.curriculum_semester_id=semester.id
        WHERE program.id=:programId AND cc.course_id=:courseId
          AND version.status IN ('APPROVED','PUBLISHED','SUPERSEDED','ARCHIVED')
        LIMIT 1`,
      { replacements: { programId, courseId: values.mappedCourseId }, type: QueryTypes.SELECT, transaction },
    );
    if (!curriculumCourse.length) throw new AdmissionTransferCreditError(422, 'The mapped course is not in this programme curriculum.');
  } else if (values.mappedCourseId != null) {
    throw new AdmissionTransferCreditError(422, 'Only Academic-course mappings may include a mapped course ID.');
  }
  if (values.mappingType === 'NOT_ACCEPTED' && values.proposedCredits !== 0) {
    throw new AdmissionTransferCreditError(422, 'A not-accepted course cannot receive transfer credits.');
  }
  if (stage === 'FULL' && values.mappingType !== 'NOT_ACCEPTED') {
    if (!transferGradeAllowed(String(line.externalGrade ?? ''), String(policy.minimumGrade))) {
      throw new AdmissionTransferCreditError(422, `External grade does not meet the minimum grade ${policy.minimumGrade}.`, [
        { field: 'externalGrade', lineId: line.id },
      ]);
    }
    if (!transferCourseAgeAllowed({
      completedAt: values.completedAt == null ? null : String(values.completedAt),
      maximumAgeYears: policy.maximumCourseAgeYears == null ? null : Number(policy.maximumCourseAgeYears),
      today: new Date().toISOString().slice(0, 10),
    })) {
      throw new AdmissionTransferCreditError(422, 'The external course is too old or its completion date is missing.', [
        { field: 'completedAt', lineId: line.id },
      ]);
    }
  }
  if (values.electiveGroupId != null) {
    const group = await sequelize.query<{ id: number }>(
      `SELECT group_row.id
         FROM curriculum_elective_groups group_row
         JOIN curriculum_semesters semester ON semester.id=group_row.curriculum_semester_id
         JOIN curriculum_versions version ON version.id=semester.curriculum_version_id
         JOIN curricula curriculum ON curriculum.id=version.curriculum_id
        WHERE group_row.id=:electiveGroupId AND curriculum.program_id=:programId`,
      { replacements: { electiveGroupId: values.electiveGroupId, programId }, type: QueryTypes.SELECT, transaction },
    );
    if (!group.length) throw new AdmissionTransferCreditError(422, 'The elective group does not belong to this programme.');
  }
}

async function transcriptDocuments(applicationId: number, documentIds: number[], transaction: Transaction): Promise<ApplicationDocument[]> {
  if (!documentIds.length) return [];
  const documents = await ApplicationDocument.findAll({
    where: { id: { [Op.in]: documentIds }, applicationId, isActive: true },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (documents.length !== new Set(documentIds).size) {
    throw new AdmissionTransferCreditError(422, 'Every transcript document must belong to this application.');
  }
  if (documents.some((document) => !['TRANSCRIPT', 'MATRIC_TRANSCRIPT', 'INTERMEDIATE_TRANSCRIPT'].includes(String(document.documentType)))) {
    throw new AdmissionTransferCreditError(422, 'Transfer-credit evidence must use a transcript document type.');
  }
  return documents;
}

export async function createTransferRequest(input: {
  applicationId: number;
  admissionAccountId?: number;
  pathwayId?: number | null;
  previousInstitution: string;
  previousProgram?: string | null;
  previousCgpa?: number | null;
  transcriptDocumentIds: number[];
  lines: TransferLineInput[];
  actorId: number | null;
  transaction: Transaction;
}): Promise<CreditTransferRequestInstance> {
  await applicationBeforeEnrollment(input.applicationId, input.transaction, input.admissionAccountId);
  if (await CreditTransferRequest.findOne({ where: { applicationId: input.applicationId }, transaction: input.transaction, lock: input.transaction.LOCK.UPDATE })) {
    throw new AdmissionTransferCreditError(409, 'A transfer-credit record already exists for this application.');
  }
  await transcriptDocuments(input.applicationId, input.transcriptDocumentIds, input.transaction);
  const request = await CreditTransferRequest.create({
    applicationId: input.applicationId,
    pathwayId: input.pathwayId ?? null,
    previousInstitution: input.previousInstitution,
    previousProgram: input.previousProgram ?? null,
    previousCgpa: input.previousCgpa ?? null,
    transcriptDocumentIds: input.transcriptDocumentIds,
    evaluationStage: 'PRELIMINARY',
    creditsClaimed: input.lines.reduce((total, line) => total + line.externalCredits, 0),
    creditsApproved: 0,
    status: 'SUBMITTED',
    createdBy: input.actorId,
  }, { transaction: input.transaction });
  for (const line of input.lines) {
    await CreditTransferLine.create({
      ...line,
      requestId: request.id,
      mappingType: line.mappingType ?? (line.mappedCourseId ? 'ACADEMIC_COURSE' : 'ELECTIVE_CREDIT'),
      status: 'PENDING',
      approvedCredits: 0,
      proposedCredits: null,
      evaluationStage: 'PRELIMINARY',
    }, { transaction: input.transaction });
  }
  await audit(input.actorId, 'ADMISSION_TRANSFER_CREDIT_SUBMITTED', 'CreditTransferRequest', request.id, {
    applicationId: input.applicationId,
    courseCount: input.lines.length,
    transcriptDocumentCount: input.transcriptDocumentIds.length,
  }, input.transaction);
  return request;
}

export async function getTransferRequest(applicationId: number, admissionAccountId?: number): Promise<Row | null> {
  await applicationFor(applicationId, undefined, admissionAccountId);
  const request = await CreditTransferRequest.findOne({
    where: { applicationId },
    include: [{ model: CreditTransferLine, as: 'lines' }],
    order: [['id', 'DESC']],
  });
  return request ? serializeRequest(request) : null;
}

export async function getTransferRequestById(requestId: number): Promise<Row | null> {
  const request = await CreditTransferRequest.findByPk(requestId, {
    include: [{ model: CreditTransferLine, as: 'lines' }],
  });
  return request ? serializeRequest(request) : null;
}

export async function saveReapplicationPolicy(input: {
  cycleId: number;
  policy: 'ALLOW' | 'DENY' | 'PRIOR_REJECTED_ONLY';
  maximumApplications: number | null;
  actorId: number | null;
  transaction: Transaction;
}): Promise<Record<string, unknown>> {
  const cycle = await AdmissionSession.findByPk(input.cycleId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!cycle) throw new AdmissionTransferCreditError(404, 'Admission cycle not found.');
  await cycle.update({
    reapplicationPolicy: input.policy,
    maxApplicationsPerApplicant: input.maximumApplications,
  }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_REAPPLICATION_POLICY_UPDATED', 'AdmissionSession', cycle.id, {
    policy: input.policy,
    maximumApplications: input.maximumApplications,
  }, input.transaction);
  return {
    cycleId: cycle.id,
    policy: cycle.reapplicationPolicy,
    maximumApplications: cycle.maxApplicationsPerApplicant,
  };
}

export async function getReapplicationPolicy(cycleId: number): Promise<Record<string, unknown> | null> {
  const cycle = await AdmissionSession.findByPk(cycleId);
  return cycle ? {
    cycleId: cycle.id,
    policy: cycle.reapplicationPolicy,
    maximumApplications: cycle.maxApplicationsPerApplicant,
  } : null;
}

export async function listTransferRequests(input: { status?: string; applicationId?: number } = {}): Promise<Row[]> {
  const where: Record<string, unknown> = {};
  if (input.status) where.status = input.status;
  if (input.applicationId) where.applicationId = input.applicationId;
  return CreditTransferRequest.findAll({
    where,
    include: [{ model: CreditTransferLine, as: 'lines' }],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
  }) as unknown as Promise<Row[]>;
}

export async function updateTransferLine(input: {
  requestId: number;
  lineId: number;
  values: Partial<TransferLineInput>;
  transaction: Transaction;
}): Promise<CreditTransferLineInstance> {
  const request = await requestFor(input.requestId, input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(String(request.status))) {
    throw new AdmissionTransferCreditError(409, 'Course mappings cannot be changed after a transfer decision.');
  }
  const line = await CreditTransferLine.findOne({
    where: { id: input.lineId, requestId: request.id },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!line) throw new AdmissionTransferCreditError(404, 'Transfer course was not found.');
  if (line.evaluatedBy != null) throw new AdmissionTransferCreditError(409, 'An evaluated course mapping is locked.');
  await line.update(input.values, { transaction: input.transaction });
  return line;
}

export async function addTransferLine(input: {
  requestId: number;
  values: TransferLineInput;
  transaction: Transaction;
}): Promise<CreditTransferLineInstance> {
  const request = await requestFor(input.requestId, input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(String(request.status))) {
    throw new AdmissionTransferCreditError(409, 'Courses cannot be added after a transfer decision.');
  }
  const line = await CreditTransferLine.create({
    ...input.values,
    requestId: request.id,
    mappingType: input.values.mappingType ?? (input.values.mappedCourseId ? 'ACADEMIC_COURSE' : 'ELECTIVE_CREDIT'),
    status: 'PENDING',
    approvedCredits: 0,
  }, { transaction: input.transaction });
  const lines = await requestLines(request.id, input.transaction, false);
  await request.update({ creditsClaimed: lines.reduce((total, item) => total + Number(item.externalCredits), 0) }, { transaction: input.transaction });
  return line;
}

export async function removeTransferLine(input: { requestId: number; lineId: number; transaction: Transaction }): Promise<void> {
  const request = await requestFor(input.requestId, input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(String(request.status))) {
    throw new AdmissionTransferCreditError(409, 'Courses cannot be removed after a transfer decision.');
  }
  const line = await CreditTransferLine.findOne({ where: { id: input.lineId, requestId: request.id }, transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!line) throw new AdmissionTransferCreditError(404, 'Transfer course was not found.');
  if (line.evaluatedBy != null) throw new AdmissionTransferCreditError(409, 'An evaluated course mapping is locked.');
  await line.destroy({ transaction: input.transaction });
  const lines = await requestLines(request.id, input.transaction, false);
  await request.update({ creditsClaimed: lines.reduce((total, item) => total + Number(item.externalCredits), 0) }, { transaction: input.transaction });
}

export async function saveTransferCreditPolicy(input: {
  programId: number;
  maximumTransferPercent: number;
  minimumGrade: string;
  maximumCourseAgeYears: number | null;
  actorId: number | null;
  transaction: Transaction;
}): Promise<TransferCreditPolicyInstance> {
  const program = await Program.findByPk(input.programId, { transaction: input.transaction });
  if (!program) throw new AdmissionTransferCreditError(404, 'Programme not found.');
  if (input.maximumTransferPercent < 0 || input.maximumTransferPercent > 100) {
    throw new AdmissionTransferCreditError(422, 'Maximum transfer percentage must be from 0 to 100.');
  }
  const [policy] = await AdmissionTransferCreditPolicy.findOrCreate({
    where: { programId: input.programId },
    defaults: {
      programId: input.programId,
      maximumTransferPercent: input.maximumTransferPercent,
      minimumGrade: input.minimumGrade,
      maximumCourseAgeYears: input.maximumCourseAgeYears,
      createdBy: input.actorId,
      updatedBy: input.actorId,
    },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  await policy.update({
    maximumTransferPercent: input.maximumTransferPercent,
    minimumGrade: input.minimumGrade,
    maximumCourseAgeYears: input.maximumCourseAgeYears,
    updatedBy: input.actorId,
  }, { transaction: input.transaction });
  return policy;
}

export async function getTransferCreditPolicy(programId: number): Promise<TransferCreditPolicyInstance | null> {
  return AdmissionTransferCreditPolicy.findOne({ where: { programId } });
}

export async function evaluateTransferRequest(input: {
  requestId: number;
  stage: EvaluationStage;
  lines: Array<{
    lineId: number;
    mappingType: MappingType;
    mappedCourseId: number | null;
    requirementType: RequirementType | null;
    electiveGroupId: number | null;
    proposedCredits: number;
    externalCourseDescription?: string | null;
    completedAt?: string | null;
    remarks?: string | null;
  }>;
  actorId: number;
  transaction: Transaction;
}): Promise<Row> {
  const request = await requestFor(input.requestId, input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(String(request.status))) {
    throw new AdmissionTransferCreditError(409, 'Only submitted transfer-credit requests can be evaluated.');
  }
  const lines = await requestLines(request.id, input.transaction);
  if (!lines.length || input.lines.length !== lines.length || new Set(input.lines.map((line) => line.lineId)).size !== lines.length) {
    throw new AdmissionTransferCreditError(422, 'Provide exactly one evaluation for every transfer course.');
  }
  const documents = await transcriptDocuments(request.applicationId, (request.transcriptDocumentIds as number[] | null) ?? [], input.transaction);
  const transcriptVerified = documents.length > 0 && documents.every((document) => document.verificationStatus === 'VERIFIED');
  if (input.stage === 'FULL' && !canEvaluateTransferFully({
    transcriptVerified,
    courseDescriptions: input.lines.map((line) => line.externalCourseDescription ?? null),
  })) {
    throw new AdmissionTransferCreditError(409, 'A full evaluation requires verified transcripts and a description for every external course.');
  }
  const context = await programContext(request.applicationId, input.transaction);
  const policy = await policyFor(context.programId, input.transaction);
  const decisions = input.lines.map((decision) => {
    const line = lines.find((candidate) => Number(candidate.id) === decision.lineId);
    if (!line) throw new AdmissionTransferCreditError(404, 'A transfer course in the evaluation was not found.');
    return { line, decision };
  });
  let totalProposed = 0;
  for (const { line, decision } of decisions) {
    await validateLineMapping({
      line,
      values: decision,
      programId: context.programId,
      policy,
      stage: input.stage,
      transaction: input.transaction,
    });
    totalProposed += decision.proposedCredits;
  }
  const maximum = transferCreditLimit({
    programCredits: context.programCredits,
    maximumPercent: Number(policy.maximumTransferPercent),
    pathwayMaximum: context.pathwayMaximum,
  });
  if (totalProposed > maximum) {
    throw new AdmissionTransferCreditError(409, `Proposed credits exceed the programme transfer cap of ${maximum}.`, [
      { field: 'proposedCredits', maximum },
    ]);
  }
  for (const { line, decision } of decisions) {
    await line.update({
      mappingType: decision.mappingType,
      mappedCourseId: decision.mappedCourseId,
      requirementType: decision.requirementType,
      electiveGroupId: decision.electiveGroupId,
      proposedCredits: decision.mappingType === 'NOT_ACCEPTED' ? 0 : decision.proposedCredits,
      externalCourseDescription: decision.externalCourseDescription ?? line.externalCourseDescription,
      completedAt: decision.completedAt ?? line.completedAt,
      evaluationStage: input.stage,
      evaluatedBy: input.actorId,
      remarks: decision.remarks ?? line.remarks,
    }, { transaction: input.transaction });
  }
  await request.update({
    status: 'UNDER_REVIEW',
    evaluationStage: input.stage,
    evaluatedBy: input.actorId,
    evaluatedAt: new Date(),
  }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_TRANSFER_CREDIT_EVALUATED', 'CreditTransferRequest', request.id, {
    stage: input.stage,
    proposedCredits: totalProposed,
  }, input.transaction);
  return getTransferRequestInTransaction(request.id, input.transaction);
}

async function getTransferRequestInTransaction(requestId: number, transaction: Transaction): Promise<Row> {
  const request = await CreditTransferRequest.findByPk(requestId, {
    include: [{ model: CreditTransferLine, as: 'lines' }],
    transaction,
  });
  if (!request) throw new AdmissionTransferCreditError(404, 'Transfer-credit request not found.');
  return serializeRequest(request);
}

export async function decideTransferRequest(input: {
  requestId: number;
  decision: 'APPROVE' | 'REJECT';
  note: string;
  actorId: number;
  transaction: Transaction;
}): Promise<Row> {
  const request = await requestFor(input.requestId, input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (request.status !== 'UNDER_REVIEW' || request.evaluationStage !== 'FULL') {
    throw new AdmissionTransferCreditError(409, 'Only fully evaluated requests can be approved.');
  }
  if (Number(request.evaluatedBy) === input.actorId) {
    throw new AdmissionTransferCreditError(403, 'The evaluator cannot approve their own transfer-credit proposal.');
  }
  const lines = await requestLines(request.id, input.transaction);
  if (input.decision === 'REJECT') {
    for (const line of lines) await line.update({ status: 'REJECTED', approvedCredits: 0 }, { transaction: input.transaction });
    await request.update({
      status: 'REJECTED',
      creditsApproved: 0,
      decidedBy: input.actorId,
      decidedAt: new Date(),
      approvedBy: input.actorId,
      approvedAt: new Date(),
      notes: input.note,
    }, { transaction: input.transaction });
  } else {
    let total = 0;
    for (const line of lines) {
      const credits = line.mappingType === 'NOT_ACCEPTED' ? 0 : Number(line.proposedCredits ?? 0);
      total += credits;
      await line.update({
        status: credits > 0 ? 'APPROVED' : 'REJECTED',
        approvedCredits: credits,
      }, { transaction: input.transaction });
    }
    const context = await programContext(request.applicationId, input.transaction);
    const policy = await policyFor(context.programId, input.transaction);
    const maximum = transferCreditLimit({
      programCredits: context.programCredits,
      maximumPercent: Number(policy.maximumTransferPercent),
      pathwayMaximum: context.pathwayMaximum,
    });
    if (total > maximum) throw new AdmissionTransferCreditError(409, 'Approved credits exceed the transfer-credit cap.');
    await request.update({
      status: total === 0 ? 'REJECTED' : total < Number(request.creditsClaimed) ? 'PARTIALLY_APPROVED' : 'APPROVED',
      creditsApproved: total,
      decidedBy: input.actorId,
      decidedAt: new Date(),
      approvedBy: input.actorId,
      approvedAt: new Date(),
      notes: input.note,
    }, { transaction: input.transaction });
  }
  await audit(input.actorId, `ADMISSION_TRANSFER_CREDIT_${input.decision}D`, 'CreditTransferRequest', request.id, {
    creditsApproved: request.creditsApproved,
  }, input.transaction);
  return getTransferRequestInTransaction(request.id, input.transaction);
}

export async function requestTransferReevaluation(input: {
  applicationId: number;
  admissionAccountId: number;
  lineId: number;
  reason: string;
  actorId: number;
  transaction: Transaction;
}): Promise<CreditTransferLineInstance> {
  await applicationBeforeEnrollment(input.applicationId, input.transaction, input.admissionAccountId);
  const request = await CreditTransferRequest.findOne({
    where: { applicationId: input.applicationId },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!request) throw new AdmissionTransferCreditError(404, 'Transfer-credit request not found.');
  const line = await CreditTransferLine.findOne({
    where: { id: input.lineId, requestId: request.id },
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!line) throw new AdmissionTransferCreditError(404, 'Transfer course was not found.');
  if (!['APPROVED', 'REJECTED'].includes(String(line.status))) {
    throw new AdmissionTransferCreditError(409, 'Only a decided transfer course can be re-evaluated.');
  }
  if (line.reevaluationRequestedAt) throw new AdmissionTransferCreditError(409, 'One re-evaluation request is allowed per course decision.');
  await line.update({
    reevaluationRequestedBy: input.actorId,
    reevaluationRequestedAt: new Date(),
    reevaluationReason: input.reason,
  }, { transaction: input.transaction });
  await request.update({ status: 'UNDER_REVIEW' }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_TRANSFER_CREDIT_REEVALUATION_REQUESTED', 'CreditTransferLine', line.id, {}, input.transaction);
  return line;
}

export async function decideTransferReevaluation(input: {
  lineId: number;
  decision: 'UPHOLD' | 'APPROVE' | 'REJECT';
  note: string;
  mappingType?: MappingType;
  mappedCourseId?: number | null;
  requirementType?: RequirementType | null;
  electiveGroupId?: number | null;
  proposedCredits?: number;
  externalCourseDescription?: string | null;
  completedAt?: string | null;
  actorId: number;
  transaction: Transaction;
}): Promise<CreditTransferLineInstance> {
  const line = await CreditTransferLine.findByPk(input.lineId, {
    transaction: input.transaction,
    lock: input.transaction.LOCK.UPDATE,
  });
  if (!line) throw new AdmissionTransferCreditError(404, 'Transfer course was not found.');
  if (!line.reevaluationRequestedAt || line.reevaluationDecidedAt) {
    throw new AdmissionTransferCreditError(409, 'There is no pending re-evaluation request for this course.');
  }
  const request = await requestFor(Number(line.requestId), input.transaction);
  await applicationBeforeEnrollment(request.applicationId, input.transaction);
  if (!isDifferentTransferReviewer({
    evaluatorId: line.evaluatedBy == null ? null : Number(line.evaluatedBy),
    approverId: request.approvedBy == null ? null : Number(request.approvedBy),
    reevaluatorId: input.actorId,
  })) {
    throw new AdmissionTransferCreditError(403, 'A different evaluator must decide the re-evaluation.');
  }
  const changes: Record<string, unknown> = {
    reevaluationDecidedBy: input.actorId,
    reevaluationDecidedAt: new Date(),
    reevaluationDecisionNote: input.note,
  };
  if (input.decision === 'REJECT') {
    Object.assign(changes, { mappingType: 'NOT_ACCEPTED', mappedCourseId: null, approvedCredits: 0, proposedCredits: 0, status: 'REJECTED' });
  } else if (input.decision === 'APPROVE') {
    const mappingType = input.mappingType ?? String(line.mappingType) as MappingType;
    const context = await programContext(request.applicationId, input.transaction);
    const policy = await policyFor(context.programId, input.transaction);
    const proposedCredits = input.proposedCredits ?? Number(line.proposedCredits ?? 0);
    await validateLineMapping({
      line,
      values: {
        mappingType,
        mappedCourseId: input.mappedCourseId === undefined ? line.mappedCourseId : input.mappedCourseId,
        requirementType: input.requirementType === undefined ? line.requirementType : input.requirementType,
        electiveGroupId: input.electiveGroupId === undefined ? line.electiveGroupId : input.electiveGroupId,
        proposedCredits,
        externalCourseDescription: input.externalCourseDescription ?? line.externalCourseDescription,
        completedAt: input.completedAt ?? line.completedAt,
      },
      programId: context.programId,
      policy,
      stage: 'FULL',
      transaction: input.transaction,
    });
    const allLines = await requestLines(request.id, input.transaction);
    const total = allLines.reduce((sum, current) => (
      sum + (Number(current.id) === Number(line.id)
        ? proposedCredits
        : current.status === 'APPROVED' ? Number(current.approvedCredits) : 0)
    ), 0);
    const maximum = transferCreditLimit({
      programCredits: context.programCredits,
      maximumPercent: Number(policy.maximumTransferPercent),
      pathwayMaximum: context.pathwayMaximum,
    });
    if (total > maximum) throw new AdmissionTransferCreditError(409, 'Re-evaluation would exceed the transfer-credit cap.');
    Object.assign(changes, {
      mappingType,
      mappedCourseId: input.mappedCourseId === undefined ? line.mappedCourseId : input.mappedCourseId,
      requirementType: input.requirementType === undefined ? line.requirementType : input.requirementType,
      electiveGroupId: input.electiveGroupId === undefined ? line.electiveGroupId : input.electiveGroupId,
      externalCourseDescription: input.externalCourseDescription ?? line.externalCourseDescription,
      completedAt: input.completedAt ?? line.completedAt,
      proposedCredits,
      approvedCredits: mappingType === 'NOT_ACCEPTED' ? 0 : proposedCredits,
      status: mappingType === 'NOT_ACCEPTED' || proposedCredits === 0 ? 'REJECTED' : 'APPROVED',
      evaluatedBy: input.actorId,
    });
    await request.update({ creditsApproved: total }, { transaction: input.transaction });
  }
  await line.update(changes, { transaction: input.transaction });
  const updatedLines = await requestLines(request.id, input.transaction, false);
  const approvedCredits = updatedLines.reduce((sum, item) => sum + Number(item.approvedCredits), 0);
  const claimedCredits = updatedLines.reduce((sum, item) => sum + Number(item.externalCredits), 0);
  await request.update({
    creditsApproved: approvedCredits,
    status: approvedCredits === 0 ? 'REJECTED' : approvedCredits < claimedCredits ? 'PARTIALLY_APPROVED' : 'APPROVED',
  }, { transaction: input.transaction });
  await audit(input.actorId, `ADMISSION_TRANSFER_CREDIT_REEVALUATION_${input.decision}`, 'CreditTransferLine', line.id, {}, input.transaction);
  return line;
}

export async function reapplicationHistory(applicationId: number, admissionAccountId?: number): Promise<Row[]> {
  await applicationFor(applicationId, undefined, admissionAccountId);
  return sequelize.query<Row>(
    `SELECT prior.id AS applicationId,
            prior.application_number AS applicationNumber,
            prior.application_status AS status,
            prior.submitted_at AS submittedAt,
            prior.admission_session_id AS cycleId,
            cycle.name AS cycleName,
            prior.program_admission_session_id AS programOfferingId,
            program.name AS programName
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
       JOIN admission_sessions cycle ON cycle.id=prior.admission_session_id
       LEFT JOIN program_admission_sessions offering ON offering.id=prior.program_admission_session_id
       LEFT JOIN programs program ON program.id=offering.program_id
      WHERE current.id=:applicationId
        AND prior.submitted_at IS NOT NULL
        AND prior.application_status NOT IN ('DRAFT','WITHDRAWN_DRAFT')
      ORDER BY prior.submitted_at DESC, prior.id DESC`,
    { replacements: { applicationId }, type: QueryTypes.SELECT },
  );
}
