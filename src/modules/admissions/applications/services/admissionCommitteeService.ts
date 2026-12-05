import { createHash, randomBytes } from 'node:crypto';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { config } from '../../../../config/env.js';
import { AdmissionApplication, DegreeLevel, Program, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { HrEmployee } from '../../../hr/people/models/employee.js';
import { AdmissionApplicationPreference } from '../models/admissionApplications.js';
import {
  AdmissionCommitteeReview,
  AdmissionCommitteeReviewer,
  AdmissionCommitteeRubric,
  AdmissionRefereeInvitation,
  AdmissionSupervisorProfile,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import {
  assertSupervisorCapacity,
  consolidateCommitteeScores,
  scoreCommitteeRubric,
  validateCommitteeRubric,
  type CommitteeCriterion,
} from './committeeReviewPolicy.js';
import { refereeInvitationState, refereeReminderDue } from './admissionConditionalPolicies.js';

export class AdmissionCommitteeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function rubricCriteria(rubric: Row): CommitteeCriterion[] {
  return rubric.criteria as CommitteeCriterion[];
}

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function setCommitteeRubric(input: {
  offeringId: number;
  criteria: CommitteeCriterion[];
  isHolisticReview: boolean;
  actorId: number | null;
}): Promise<Row> {
  try {
    validateCommitteeRubric(input.criteria);
  } catch (error) {
    throw new AdmissionCommitteeError(422, error instanceof Error ? error.message : 'Invalid committee rubric.');
  }
  return sequelize.transaction(async (transaction) => {
    const offering = await ProgramAdmissionSession.findByPk(input.offeringId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!offering) throw new AdmissionCommitteeError(404, 'Program offering not found.');
    const rubric = await AdmissionCommitteeRubric.findOne({
      where: { programAdmissionSessionId: input.offeringId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (rubric && await AdmissionCommitteeReview.count({ where: { rubricId: rubric.id }, transaction })) {
      throw new AdmissionCommitteeError(409, 'A rubric cannot change after committee reviews have been assigned.');
    }
    const values = {
      criteria: input.criteria,
      isHolisticReview: input.isHolisticReview,
      updatedBy: input.actorId,
    };
    const saved = rubric
      ? await rubric.update(values, { transaction })
      : await AdmissionCommitteeRubric.create({
        programAdmissionSessionId: input.offeringId,
        ...values,
        createdBy: input.actorId,
      }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMITTEE_RUBRIC_SAVED', 'AdmissionCommitteeRubric', saved.id, { offeringId: input.offeringId }, transaction);
    return saved;
  });
}

export async function assignCommitteeReview(input: {
  applicationId: number;
  offeringId: number;
  employeeIds: number[];
  actorId: number | null;
}): Promise<Row> {
  if (!input.employeeIds.length || new Set(input.employeeIds).size !== input.employeeIds.length) {
    throw new AdmissionCommitteeError(422, 'Assign at least one unique reviewer.');
  }
  return sequelize.transaction(async (transaction) => {
    const [application, offering, preference, rubric] = await Promise.all([
      AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE }),
      ProgramAdmissionSession.findByPk(input.offeringId, { transaction }),
      AdmissionApplicationPreference.findOne({ where: { applicationId: input.applicationId, programAdmissionSessionId: input.offeringId }, transaction }),
      AdmissionCommitteeRubric.findOne({ where: { programAdmissionSessionId: input.offeringId }, transaction }),
    ]);
    if (!application || !offering) throw new AdmissionCommitteeError(404, 'Application or program offering not found.');
    if (!preference) throw new AdmissionCommitteeError(422, 'The applicant did not select this program offering.');
    if (!rubric?.isHolisticReview) throw new AdmissionCommitteeError(409, 'Holistic review is not enabled for this offering.');
    const employees = await HrEmployee.findAll({
      where: { id: { [Op.in]: input.employeeIds }, status: 'ACTIVE', category: 'FACULTY' },
      attributes: ['id'],
      transaction,
    });
    if (employees.length !== input.employeeIds.length) throw new AdmissionCommitteeError(422, 'Every reviewer must be an active HR faculty employee.');
    const existing = await AdmissionCommitteeReview.findOne({
      where: { applicationId: input.applicationId, programAdmissionSessionId: input.offeringId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw new AdmissionCommitteeError(409, 'A committee review already exists for this application and offering.');
    const review = await AdmissionCommitteeReview.create({
      applicationId: input.applicationId,
      programAdmissionSessionId: input.offeringId,
      rubricId: rubric.id,
      status: 'IN_REVIEW',
      createdBy: input.actorId,
    }, { transaction });
    await AdmissionCommitteeReviewer.bulkCreate(input.employeeIds.map((employeeId) => ({
      reviewId: review.id,
      employeeId,
      status: 'ASSIGNED',
    })), { transaction });
    await audit(input.actorId, 'ADMISSION_COMMITTEE_REVIEW_ASSIGNED', 'AdmissionCommitteeReview', review.id, { reviewerCount: input.employeeIds.length }, transaction);
    return review;
  });
}

async function reviewerAssignment(reviewId: number, actorId: number | null, transaction: Transaction): Promise<Row> {
  if (!actorId) throw new AdmissionCommitteeError(401, 'Authenticated reviewer identity is required.');
  const employee = await HrEmployee.findOne({ where: { userId: actorId, status: 'ACTIVE' }, attributes: ['id'], transaction });
  if (!employee) throw new AdmissionCommitteeError(403, 'The account is not linked to an active HR employee.');
  const assignment = await AdmissionCommitteeReviewer.findOne({
    where: { reviewId, employeeId: employee.id },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!assignment) throw new AdmissionCommitteeError(403, 'The reviewer is not assigned to this committee.');
  return assignment;
}

export async function declareReviewerConflict(input: {
  reviewId: number;
  note: string;
  actorId: number | null;
}): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const assignment = await reviewerAssignment(input.reviewId, input.actorId, transaction);
    if (assignment.status !== 'ASSIGNED') throw new AdmissionCommitteeError(409, 'A conflict can only be declared before scoring.');
    await assignment.update({ status: 'CONFLICTED', conflictNote: input.note }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMITTEE_CONFLICT_DECLARED', 'AdmissionCommitteeReviewer', assignment.id, { reviewId: input.reviewId }, transaction);
    return assignment;
  });
}

export async function scoreCommitteeReview(input: {
  reviewId: number;
  scores: Record<string, number>;
  comments?: string | null;
  actorId: number | null;
}): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const assignment = await reviewerAssignment(input.reviewId, input.actorId, transaction);
    if (assignment.status !== 'ASSIGNED') throw new AdmissionCommitteeError(409, 'A conflicted or already-submitted reviewer cannot score.');
    const review = await AdmissionCommitteeReview.findByPk(input.reviewId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!review || review.status !== 'IN_REVIEW') throw new AdmissionCommitteeError(409, 'The committee review is not open for scoring.');
    const rubric = await AdmissionCommitteeRubric.findByPk(review.rubricId, { transaction });
    if (!rubric) throw new AdmissionCommitteeError(409, 'The committee rubric is unavailable.');
    let totalScore: number;
    try {
      totalScore = scoreCommitteeRubric(rubricCriteria(rubric), input.scores);
    } catch (error) {
      throw new AdmissionCommitteeError(422, error instanceof Error ? error.message : 'Invalid committee scores.');
    }
    await assignment.update({
      status: 'SCORED',
      scores: input.scores,
      totalScore,
      comments: input.comments?.trim() || null,
      scoredAt: new Date(),
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMITTEE_REVIEW_SCORED', 'AdmissionCommitteeReviewer', assignment.id, { reviewId: review.id, totalScore }, transaction);
    return assignment;
  });
}

export async function consolidateCommitteeReview(reviewId: number, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const review = await AdmissionCommitteeReview.findByPk(reviewId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!review) throw new AdmissionCommitteeError(404, 'Committee review not found.');
    if (review.status !== 'IN_REVIEW') throw new AdmissionCommitteeError(409, 'The committee review is not open for consolidation.');
    const [reviewers, invitations] = await Promise.all([
      AdmissionCommitteeReviewer.findAll({ where: { reviewId }, transaction, lock: transaction.LOCK.UPDATE }),
      AdmissionRefereeInvitation.findAll({ where: { reviewId, status: 'PENDING' }, transaction, lock: transaction.LOCK.UPDATE }),
    ]);
    const now = new Date();
    const pendingInvitations = invitations.filter((invitation) => invitation.expiresAt > now);
    for (const invitation of invitations.filter((item) => item.expiresAt <= now)) {
      await invitation.update({ status: 'EXPIRED' }, { transaction });
    }
    if (pendingInvitations.length) {
      throw new AdmissionCommitteeError(409, 'Committee consolidation must wait until outstanding referee invitations are submitted or expire.');
    }
    let score: number;
    try {
      score = consolidateCommitteeScores(reviewers.map((reviewer) => ({
        status: reviewer.status as 'ASSIGNED' | 'CONFLICTED' | 'SCORED',
        totalScore: reviewer.totalScore == null ? null : Number(reviewer.totalScore),
      })));
    } catch (error) {
      throw new AdmissionCommitteeError(409, error instanceof Error ? error.message : 'Committee scores cannot be consolidated.');
    }
    await review.update({ status: 'CONSOLIDATED', consolidatedScore: score, consolidatedAt: new Date() }, { transaction });
    await audit(actorId, 'ADMISSION_COMMITTEE_REVIEW_CONSOLIDATED', 'AdmissionCommitteeReview', review.id, { score }, transaction);
    return review;
  });
}

export async function decideCommitteeReview(input: {
  reviewId: number;
  decision: 'ACCEPT' | 'REJECT' | 'DEFER';
  note: string;
  actorId: number | null;
}): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const review = await AdmissionCommitteeReview.findByPk(input.reviewId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!review) throw new AdmissionCommitteeError(404, 'Committee review not found.');
    if (review.status !== 'CONSOLIDATED') throw new AdmissionCommitteeError(409, 'Scores must be consolidated before a committee decision.');
    await review.update({
      status: 'DECIDED',
      decision: input.decision,
      decisionNote: input.note,
      decidedBy: input.actorId,
      decidedAt: new Date(),
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMITTEE_REVIEW_DECIDED', 'AdmissionCommitteeReview', review.id, { decision: input.decision }, transaction);
    return review;
  });
}

export async function getCommitteeReview(reviewId: number): Promise<Record<string, unknown>> {
  const review = await AdmissionCommitteeReview.findByPk(reviewId);
  if (!review) throw new AdmissionCommitteeError(404, 'Committee review not found.');
  const [reviewers, invitations] = await Promise.all([
    AdmissionCommitteeReviewer.findAll({ where: { reviewId }, order: [['id', 'ASC']] }),
    AdmissionRefereeInvitation.findAll({ where: { reviewId }, attributes: ['id', 'refereeName', 'relationship', 'status', 'expiresAt', 'submittedAt'], order: [['id', 'ASC']] }),
  ]);
  return { ...review.toJSON(), reviewers, refereeInvitations: invitations };
}

export async function inviteReferee(input: {
  reviewId: number;
  refereeName: string;
  email: string;
  relationship?: string | null;
  expiresAt: Date;
  actorId: number | null;
}): Promise<{ invitation: Record<string, unknown>; submissionLink: string }> {
  if (input.expiresAt <= new Date()) throw new AdmissionCommitteeError(422, 'The referee invitation expiry must be in the future.');
  return sequelize.transaction(async (transaction) => {
    const review = await AdmissionCommitteeReview.findByPk(input.reviewId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!review || review.status === 'DECIDED') throw new AdmissionCommitteeError(404, 'Open committee review not found.');
    const token = randomBytes(32).toString('hex');
    const invitation = await AdmissionRefereeInvitation.create({
      reviewId: review.id,
      refereeName: input.refereeName.trim(),
      email: input.email.trim().toLowerCase(),
      relationship: input.relationship?.trim() || null,
      tokenHash: tokenDigest(token),
      expiresAt: input.expiresAt,
      status: 'PENDING',
      createdBy: input.actorId,
    }, { transaction });
    const submissionLink = `${config.frontendOrigin.replace(/\/$/, '')}/admissions/referee/${token}`;
    await queueAdmissionEmail({
      eventKey: `admission-referee-invitation:${invitation.id}`,
      recipient: invitation.email,
      subject: 'Confidential recommendation request',
      body: `Please submit your confidential recommendation using this secure link before ${input.expiresAt.toISOString()}: ${submissionLink}`,
      transaction,
    });
    await audit(input.actorId, 'ADMISSION_REFEREE_INVITED', 'AdmissionRefereeInvitation', invitation.id, { reviewId: review.id, expiresAt: input.expiresAt.toISOString() }, transaction);
    return {
      invitation: {
        id: invitation.id,
        reviewId: invitation.reviewId,
        refereeName: invitation.refereeName,
        email: invitation.email,
        relationship: invitation.relationship,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
      },
      submissionLink,
    };
  });
}

export async function queueDueRefereeReminders(transaction: Transaction): Promise<number> {
  const now = new Date();
  const invitations = await AdmissionRefereeInvitation.findAll({
    where: { status: 'PENDING', expiresAt: { [Op.lte]: new Date(now.getTime() + 24 * 60 * 60 * 1000) } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  let queued = 0;
  for (const invitation of invitations) {
    if (!refereeReminderDue({
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      now,
      windowMs: 24 * 60 * 60 * 1000,
    })) continue;
    await queueAdmissionEmail({
      eventKey: `admission-referee-reminder:${invitation.id}`,
      recipient: invitation.email,
      subject: 'Reminder: recommendation deadline approaching',
      body: `This is a reminder that your confidential recommendation is due by ${invitation.expiresAt.toISOString()}. Please use the secure submission link in the original invitation email.`,
      transaction,
    });
    queued += 1;
  }
  return queued;
}

export async function getRefereeInvitation(token: string): Promise<Record<string, unknown>> {
  const invitation = await AdmissionRefereeInvitation.findOne({ where: { tokenHash: tokenDigest(token) } });
  if (!invitation) throw new AdmissionCommitteeError(404, 'Referee invitation not found.');
  const state = refereeInvitationState({ status: invitation.status, expiresAt: invitation.expiresAt, now: new Date() });
  if (state === 'SUBMITTED') throw new AdmissionCommitteeError(409, 'This invitation has already been used.');
  if (state === 'EXPIRED') {
    await invitation.update({ status: 'EXPIRED' });
    throw new AdmissionCommitteeError(410, 'This referee invitation has expired.');
  }
  return {
    refereeName: invitation.refereeName,
    relationship: invitation.relationship,
    expiresAt: invitation.expiresAt,
    status: invitation.status,
  };
}

export async function submitRefereeLetter(token: string, letter: string): Promise<void> {
  let expired = false;
  await sequelize.transaction(async (transaction) => {
    const invitation = await AdmissionRefereeInvitation.findOne({
      where: { tokenHash: tokenDigest(token) },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!invitation) throw new AdmissionCommitteeError(404, 'Referee invitation not found.');
    const state = refereeInvitationState({ status: invitation.status, expiresAt: invitation.expiresAt, now: new Date() });
    if (state === 'SUBMITTED') throw new AdmissionCommitteeError(409, 'This invitation has already been used.');
    if (state === 'EXPIRED') {
      await invitation.update({ status: 'EXPIRED' }, { transaction });
      expired = true;
      return;
    }
    await invitation.update({ status: 'SUBMITTED', letter: letter.trim(), submittedAt: new Date() }, { transaction });
  });
  if (expired) throw new AdmissionCommitteeError(410, 'This referee invitation has expired.');
}

export async function setSupervisorEligibility(input: {
  employeeId: number;
  eligible: boolean;
  maximumSupervisions: number;
  programIds?: number[] | null;
  actorId: number | null;
}): Promise<Row> {
  if (!Number.isInteger(input.maximumSupervisions) || input.maximumSupervisions < 0) {
    throw new AdmissionCommitteeError(422, 'Maximum supervisions must be a non-negative integer.');
  }
  if (input.eligible && input.maximumSupervisions < 1) {
    throw new AdmissionCommitteeError(422, 'An eligible supervisor needs capacity for at least one student.');
  }
  return sequelize.transaction(async (transaction) => {
    const employee = await HrEmployee.findOne({
      where: { id: input.employeeId, status: 'ACTIVE', category: 'FACULTY' },
      transaction,
    });
    if (!employee) throw new AdmissionCommitteeError(404, 'Active HR faculty employee not found.');
    const [profile] = await AdmissionSupervisorProfile.findOrCreate({
      where: { employeeId: input.employeeId },
      defaults: {
        employeeId: input.employeeId,
        eligible: false,
        maximumSupervisions: 0,
        programIds: null,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    await profile.update({
      eligible: input.eligible,
      maximumSupervisions: input.maximumSupervisions,
      programIds: input.programIds ?? null,
      updatedBy: input.actorId,
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_SUPERVISOR_ELIGIBILITY_UPDATED', 'AdmissionSupervisorProfile', profile.id, { employeeId: input.employeeId, eligible: input.eligible, maximumSupervisions: input.maximumSupervisions }, transaction);
    return profile;
  });
}

export async function listEligibleSupervisors(programId: number): Promise<Array<Record<string, unknown>>> {
  const profiles = await AdmissionSupervisorProfile.findAll({ where: { eligible: true }, order: [['employeeId', 'ASC']] });
  const program = await Program.findByPk(programId);
  if (!program) throw new AdmissionCommitteeError(404, 'Program not found.');
  const degreeLevel = program.degreeLevelId ? await DegreeLevel.findByPk(program.degreeLevelId) : null;
  if (!degreeLevel || !['MS', 'PHD'].includes(degreeLevel.code.toUpperCase())) {
    throw new AdmissionCommitteeError(422, 'Supervisor matching is available only for MS and PhD programs.');
  }
  const allowed = profiles.filter((profile) => {
    const programIds = profile.programIds as number[] | null;
    return !programIds?.length || programIds.includes(programId);
  });
  const employees = await HrEmployee.findAll({
    where: { id: { [Op.in]: allowed.map((profile) => profile.employeeId) }, status: 'ACTIVE', category: 'FACULTY' },
    attributes: ['id', 'employeeNumber', 'fullName', 'primaryDepartmentId'],
  });
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  const rows: Array<Record<string, unknown>> = [];
  for (const profile of allowed) {
    const employee = employeeById.get(profile.employeeId);
    if (!employee) continue;
    const existingAcademic = await sequelize.query<{ count: number | string }>(
      "SELECT COUNT(*) AS count FROM thesis_supervisions WHERE employee_id=:employeeId AND status='ACTIVE'",
      { replacements: { employeeId: profile.employeeId }, type: QueryTypes.SELECT },
    );
    const admissionAssignments = await AdmissionCommitteeReview.count({
      where: {
        supervisorEmployeeId: profile.employeeId,
        status: { [Op.in]: ['IN_REVIEW', 'CONSOLIDATED'] },
      },
    });
    rows.push({
      employeeId: employee.id,
      employeeNumber: employee.employeeNumber,
      name: employee.fullName,
      departmentId: employee.primaryDepartmentId,
      maximumSupervisions: profile.maximumSupervisions,
      activeSupervisions: Number(existingAcademic[0]?.count ?? 0) + admissionAssignments,
    });
  }
  return rows;
}

export async function matchSupervisor(input: {
  reviewId: number;
  employeeId: number;
  actorId: number | null;
}): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const review = await AdmissionCommitteeReview.findByPk(input.reviewId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!review || review.status === 'DECIDED') throw new AdmissionCommitteeError(404, 'Open committee review not found.');
    const [profile, employee, offering] = await Promise.all([
      AdmissionSupervisorProfile.findOne({ where: { employeeId: input.employeeId, eligible: true }, transaction, lock: transaction.LOCK.UPDATE }),
      HrEmployee.findOne({ where: { id: input.employeeId, status: 'ACTIVE', category: 'FACULTY' }, transaction }),
      ProgramAdmissionSession.findByPk(review.programAdmissionSessionId, { transaction }),
    ]);
    if (!profile || !employee || !offering) throw new AdmissionCommitteeError(404, 'Eligible supervisor or program offering not found.');
    const program = await Program.findByPk(offering.programId, { transaction });
    const degreeLevel = program?.degreeLevelId ? await DegreeLevel.findByPk(program.degreeLevelId, { transaction }) : null;
    if (!degreeLevel || !['MS', 'PHD'].includes(degreeLevel.code.toUpperCase())) {
      throw new AdmissionCommitteeError(422, 'Supervisor matching is available only for MS and PhD programs.');
    }
    const programIds = profile.programIds as number[] | null;
    if (programIds?.length && !programIds.includes(offering.programId)) {
      throw new AdmissionCommitteeError(422, 'The supervisor is not approved for this program.');
    }
    const academicRows = await sequelize.query<{ count: number | string }>(
      "SELECT COUNT(*) AS count FROM thesis_supervisions WHERE employee_id=:employeeId AND status='ACTIVE'",
      { replacements: { employeeId: input.employeeId }, type: QueryTypes.SELECT, transaction },
    );
    const admissionAssignments = await AdmissionCommitteeReview.count({
      where: {
        supervisorEmployeeId: input.employeeId,
        status: { [Op.in]: ['IN_REVIEW', 'CONSOLIDATED'] },
        id: { [Op.ne]: review.id },
      },
      transaction,
    });
    try {
      assertSupervisorCapacity({
        eligible: profile.eligible,
        maximum: Number(profile.maximumSupervisions),
        assigned: Number(academicRows[0]?.count ?? 0) + admissionAssignments,
      });
    } catch (error) {
      throw new AdmissionCommitteeError(409, error instanceof Error ? error.message : 'Supervisor capacity is unavailable.');
    }
    await review.update({ supervisorEmployeeId: employee.id }, { transaction });
    await audit(input.actorId, 'ADMISSION_SUPERVISOR_MATCHED', 'AdmissionCommitteeReview', review.id, { employeeId: employee.id }, transaction);
    return review;
  });
}
