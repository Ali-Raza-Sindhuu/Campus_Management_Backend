import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import {
  AdmissionScholarshipEntitlement,
  FeeAdjustment,
  ScholarshipAward,
  ScholarshipScheme,
} from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { reassessApplication } from './scholarshipService.js';

export class ScholarshipRenewalError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export type RenewalOutcome = 'RENEWED' | 'WARNING' | 'SUSPENDED' | 'REVOKED';

export function evaluateScholarshipRenewal(input: {
  cgpa: number | null;
  creditHoursEarned: number | null;
  renewalRules: Record<string, unknown> | null;
  priorWarningCount: number;
}): { outcome: RenewalOutcome; reasons: string[] } {
  const rules = input.renewalRules ?? {};
  const reasons: string[] = [];
  const minCgpa = typeof rules.minimumCgpa === 'number' ? rules.minimumCgpa : null;
  const minCredits = typeof rules.minimumCreditHours === 'number' ? rules.minimumCreditHours : null;
  const probationTerms = typeof rules.probationTerms === 'number' && rules.probationTerms >= 1
    ? rules.probationTerms
    : 1;

  if (minCgpa != null && (input.cgpa == null || input.cgpa < minCgpa)) {
    reasons.push(`CGPA ${input.cgpa ?? 0} is below the required ${minCgpa}`);
  }
  if (minCredits != null && (input.creditHoursEarned == null || input.creditHoursEarned < minCredits)) {
    reasons.push(`Credit hours ${input.creditHoursEarned ?? 0} are below the required ${minCredits}`);
  }
  if (reasons.length === 0) return { outcome: 'RENEWED', reasons: [] };
  if (input.priorWarningCount >= probationTerms) return { outcome: 'REVOKED', reasons };
  return { outcome: 'WARNING', reasons };
}

export async function previewScholarshipDisbursement(applicationId: number) {
  const awards = await ScholarshipAward.findAll({
    where: { applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
  });
  const items = [];
  for (const award of awards) {
    const scheme = await ScholarshipScheme.findByPk(award.schemeId);
    items.push({
      awardId: award.id,
      schemeId: award.schemeId,
      schemeName: scheme?.name ?? null,
      benefitType: award.benefitType,
      benefitPercent: award.benefitPercent == null ? null : Number(award.benefitPercent),
      benefitAmount: award.benefitAmount == null ? null : Number(award.benefitAmount),
      currency: award.currency,
      validFromSemesterNumber: award.validFromSemesterNumber,
      durationSemesters: award.durationSemesters,
      status: award.status,
    });
  }
  return { applicationId, items };
}

export async function handoverAwardAtEnrollment(input: {
  applicationId: number;
  studentUserId: number;
  actorId: number | null;
  transaction?: Transaction;
}) {
  const run = async (transaction: Transaction) => {
    const awards = await ScholarshipAward.findAll({
      where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE'] } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const handovers = [];
    for (const award of awards) {
      await award.update({ studentUserId: input.studentUserId, status: 'ACTIVE' }, { transaction });
      const entitlement = await AdmissionScholarshipEntitlement.findOrCreate({
        where: { applicationId: input.applicationId, awardId: award.id },
        defaults: {
          applicationId: input.applicationId,
          awardId: award.id,
          schemeId: award.schemeId,
          benefitType: award.benefitType,
          benefitPercent: award.benefitPercent,
          benefitAmount: award.benefitAmount,
          currency: award.currency,
          status: 'CARRIED',
          sisScholarshipRecordId: null,
          carriedAt: new Date(),
          createdBy: input.actorId,
        },
        transaction,
      });
      const existingAdjustment = await FeeAdjustment.findOne({
        where: { applicationId: input.applicationId, scholarshipAwardId: award.id, status: { [Op.in]: ['APPROVED', 'APPLIED'] } },
        transaction,
      });
      if (!existingAdjustment) {
        await FeeAdjustment.create({
          applicationId: input.applicationId,
          studentUserId: input.studentUserId,
          adjustmentType: 'SCHOLARSHIP',
          scholarshipAwardId: award.id,
          schemeId: award.schemeId,
          calc: award.benefitType === 'FIXED_AMOUNT' ? 'FIXED' : 'PERCENT',
          value: award.benefitType === 'FIXED_AMOUNT'
            ? Number(award.benefitAmount ?? 0)
            : award.benefitType === 'FULL'
              ? 100
              : Number(award.benefitPercent ?? 0),
          reason: `Scholarship enrollment handover ${award.awardLetterNumber ?? award.id}`,
          status: 'APPROVED',
          requestedBy: input.actorId,
          approvedBy: input.actorId,
          approvedAt: new Date(),
          fundedBySponsorId: award.sponsorId ?? null,
          appliedAt: new Date(),
        }, { transaction });
      }
      await entitlement[0].update({
        status: 'CARRIED',
        sisScholarshipRecordId: entitlement[0].sisScholarshipRecordId,
        carriedAt: new Date(),
      }, { transaction });
      await audit(input.actorId, 'SCHOLARSHIP_HANDOVER_COMPLETED', 'ScholarshipAward', award.id, {
        applicationId: input.applicationId,
        studentUserId: input.studentUserId,
        financeConcession: existingAdjustment ? 'EXISTING' : 'CREATED',
      }, transaction);
      handovers.push({ awardId: award.id, entitlementId: entitlement[0].id, studentUserId: input.studentUserId });
    }
    return handovers;
  };
  if (input.transaction) return run(input.transaction);
  return sequelize.transaction(run);
}

export async function previewRenewalRun(termSemesterId: number) {
  return renewalRun({ termSemesterId, dryRun: true, actorId: null });
}

export async function renewalRun(input: {
  termSemesterId: number;
  dryRun: boolean;
  actorId: number | null;
}) {
  const runKey = `TERM:${input.termSemesterId}`;
  if (input.dryRun) {
    const awards = await ScholarshipAward.findAll({
      where: { status: { [Op.in]: ['ACTIVE', 'SUSPENDED'] }, studentUserId: { [Op.ne]: null } },
    });
    const items = [];
    for (const award of awards) {
      const [term] = await sequelize.query<{ cgpa: number | null; creditHoursEarned: number | null }>(
        `SELECT cgpa,credit_hours_earned AS creditHoursEarned
           FROM academic_student_term_records
          WHERE student_user_id=:studentUserId AND semester_id=:termSemesterId`,
        { replacements: { studentUserId: award.studentUserId, termSemesterId: input.termSemesterId }, type: QueryTypes.SELECT },
      );
      const warningCount = await countPriorWarnings(Number(award.id));
      const scheme = await ScholarshipScheme.findByPk(award.schemeId);
      const renewalRules = scheme?.renewalRules ?? scheme?.continuation ?? null;
      items.push({
        awardId: award.id,
        studentUserId: award.studentUserId,
        ...evaluateScholarshipRenewal({
          cgpa: term?.cgpa == null ? null : Number(term.cgpa),
          creditHoursEarned: term?.creditHoursEarned == null ? null : Number(term.creditHoursEarned),
          renewalRules: renewalRules as Record<string, unknown> | null,
          priorWarningCount: warningCount,
        }),
      });
    }
    return { dryRun: true, termSemesterId: input.termSemesterId, items };
  }

  return sequelize.transaction(async (transaction) => {
    const existingRun = await sequelize.query<{ id: number; summary: string | Record<string, unknown> | null }>(
      'SELECT id,summary FROM scholarship_renewal_runs WHERE term_semester_id=:termSemesterId AND run_key=:runKey FOR UPDATE',
      { replacements: { termSemesterId: input.termSemesterId, runKey }, type: QueryTypes.SELECT, transaction },
    );
    if (existingRun[0]) {
      const summary = typeof existingRun[0].summary === 'string'
        ? JSON.parse(existingRun[0].summary)
        : existingRun[0].summary;
      return { dryRun: false, termSemesterId: input.termSemesterId, repeated: true, summary };
    }

    const [insert] = await sequelize.query(
      `INSERT INTO scholarship_renewal_runs
       (term_semester_id,status,dry_run,run_key,started_by,started_at,created_at,updated_at)
       VALUES (:termSemesterId,'RUNNING',0,:runKey,:actorId,NOW(),NOW(),NOW())`,
      { replacements: { termSemesterId: input.termSemesterId, runKey, actorId: input.actorId }, type: QueryTypes.INSERT, transaction },
    );
    const runId = Number((insert as unknown as { insertId?: number }).insertId);
    const awards = await ScholarshipAward.findAll({
      where: { status: { [Op.in]: ['ACTIVE', 'SUSPENDED'] }, studentUserId: { [Op.ne]: null } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const summary = { renewed: 0, warning: 0, suspended: 0, revoked: 0 };
    for (const award of awards) {
      const [term] = await sequelize.query<{ cgpa: number | null; creditHoursEarned: number | null }>(
        `SELECT cgpa,credit_hours_earned AS creditHoursEarned
           FROM academic_student_term_records
          WHERE student_user_id=:studentUserId AND semester_id=:termSemesterId`,
        { replacements: { studentUserId: award.studentUserId, termSemesterId: input.termSemesterId }, type: QueryTypes.SELECT, transaction },
      );
      const warningCount = await countPriorWarnings(Number(award.id), transaction);
      const scheme = await ScholarshipScheme.findByPk(award.schemeId, { transaction });
      const evaluated = evaluateScholarshipRenewal({
        cgpa: term?.cgpa == null ? null : Number(term.cgpa),
        creditHoursEarned: term?.creditHoursEarned == null ? null : Number(term.creditHoursEarned),
        renewalRules: (scheme?.renewalRules ?? scheme?.continuation ?? null) as Record<string, unknown> | null,
        priorWarningCount: warningCount,
      });

      await sequelize.query(
        `INSERT INTO scholarship_renewal_results
         (run_id,award_id,student_user_id,outcome,cgpa,credit_hours_earned,reasons,override_reason,overridden_by,created_at)
         VALUES (:runId,:awardId,:studentUserId,:outcome,:cgpa,:creditHoursEarned,:reasons,NULL,NULL,NOW())`,
        {
          replacements: {
            runId,
            awardId: award.id,
            studentUserId: award.studentUserId,
            outcome: evaluated.outcome,
            cgpa: term?.cgpa ?? null,
            creditHoursEarned: term?.creditHoursEarned ?? null,
            reasons: JSON.stringify(evaluated.reasons),
          },
          type: QueryTypes.INSERT,
          transaction,
        },
      );

      if (evaluated.outcome === 'RENEWED') {
        summary.renewed += 1;
        if (award.status !== 'ACTIVE') await award.update({ status: 'ACTIVE' }, { transaction });
      } else if (evaluated.outcome === 'WARNING') {
        summary.warning += 1;
        if (award.status !== 'SUSPENDED') await award.update({ status: 'SUSPENDED', revokedReason: evaluated.reasons.join('; ') }, { transaction });
      } else if (evaluated.outcome === 'SUSPENDED') {
        summary.suspended += 1;
        await award.update({ status: 'SUSPENDED', revokedReason: evaluated.reasons.join('; ') }, { transaction });
      } else {
        summary.revoked += 1;
        await award.update({ status: 'REVOKED', revokedReason: evaluated.reasons.join('; '), revokedBy: input.actorId }, { transaction });
        await FeeAdjustment.update(
          { status: 'REVERSED', decisionNotes: evaluated.reasons.join('; ') },
          { where: { scholarshipAwardId: award.id, status: { [Op.in]: ['APPROVED', 'APPLIED'] } }, transaction },
        );
        await reassessApplication(award.applicationId, input.actorId, transaction);
      }
      await audit(input.actorId, 'SCHOLARSHIP_RENEWAL_RESULT', 'ScholarshipAward', award.id, {
        termSemesterId: input.termSemesterId,
        outcome: evaluated.outcome,
        reasons: evaluated.reasons,
      }, transaction);
    }
    await sequelize.query(
      `UPDATE scholarship_renewal_runs
         SET status='COMPLETED',summary=:summary,completed_at=NOW(),updated_at=NOW()
       WHERE id=:runId`,
      { replacements: { runId, summary: JSON.stringify(summary) }, type: QueryTypes.UPDATE, transaction },
    );
    await transaction.commit();
    return { dryRun: false, repeated: false, termSemesterId: input.termSemesterId, runId, summary };
  });
}

async function countPriorWarnings(awardId: number, transaction?: Transaction): Promise<number> {
  const rows = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM scholarship_renewal_results
      WHERE award_id=:awardId AND outcome='WARNING'`,
    { replacements: { awardId }, type: QueryTypes.SELECT, transaction },
  );
  return Number(rows[0]?.count ?? 0);
}

export async function listRenewalResults(termSemesterId?: number, page = 1, pageSize = 25) {
  const replacements: Record<string, unknown> = { limit: pageSize, offset: (page - 1) * pageSize };
  const where = termSemesterId
    ? 'WHERE run.term_semester_id=:termSemesterId'
    : '';
  if (termSemesterId) replacements.termSemesterId = termSemesterId;
  const items = await sequelize.query<Record<string, unknown>>(
    `SELECT result.*,run.term_semester_id AS termSemesterId,run.status AS runStatus
       FROM scholarship_renewal_results result
       JOIN scholarship_renewal_runs run ON run.id=result.run_id
      ${where}
      ORDER BY result.created_at DESC,result.id DESC
      LIMIT :limit OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const totals = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM scholarship_renewal_results result
       JOIN scholarship_renewal_runs run ON run.id=result.run_id
      ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return { items, total: Number(totals[0]?.total ?? 0), page, pageSize };
}

export async function requestReinstatement(input: {
  awardId: number;
  studentUserId: number;
  reason: string;
  supportingDocumentIds?: number[];
}) {
  if (!input.reason.trim()) throw new ScholarshipRenewalError(422, 'Reinstatement reason is required.');
  return sequelize.transaction(async (transaction) => {
    const award = await ScholarshipAward.findByPk(input.awardId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!award) throw new ScholarshipRenewalError(404, 'Scholarship award not found.');
    if (!['SUSPENDED', 'REVOKED'].includes(award.status)) {
      throw new ScholarshipRenewalError(409, 'Only suspended or revoked awards can request reinstatement.');
    }
    const existing = await sequelize.query<{ id: number }>(
      `SELECT id FROM scholarship_reinstatement_requests
        WHERE award_id=:awardId AND status='REQUESTED'`,
      { replacements: { awardId: input.awardId }, type: QueryTypes.SELECT, transaction },
    );
    if (existing[0]) throw new ScholarshipRenewalError(409, 'A reinstatement request is already pending.');
    const [insert] = await sequelize.query(
      `INSERT INTO scholarship_reinstatement_requests
       (award_id,student_user_id,reason,supporting_document_ids,status,created_at,updated_at)
       VALUES (:awardId,:studentUserId,:reason,:documentIds,'REQUESTED',NOW(),NOW())`,
      {
        replacements: {
          awardId: input.awardId,
          studentUserId: input.studentUserId,
          reason: input.reason.trim(),
          documentIds: JSON.stringify(input.supportingDocumentIds ?? []),
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    const requestId = Number((insert as unknown as { insertId?: number }).insertId);
    await audit(input.studentUserId, 'SCHOLARSHIP_REINSTATEMENT_REQUESTED', 'ScholarshipAward', input.awardId, { requestId }, transaction);
    return { id: requestId, awardId: input.awardId, status: 'REQUESTED' };
  });
}

export async function decideReinstatement(input: {
  requestId: number;
  decision: 'APPROVED' | 'REJECTED';
  note: string;
  actorId: number | null;
}) {
  if (!input.note.trim()) throw new ScholarshipRenewalError(422, 'Reinstatement decision note is required.');
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<{ id: number; awardId: number; status: string }>(
      `SELECT id,award_id AS awardId,status
         FROM scholarship_reinstatement_requests
        WHERE id=:requestId
        FOR UPDATE`,
      { replacements: { requestId: input.requestId }, type: QueryTypes.SELECT, transaction },
    );
    const row = rows[0];
    if (!row) throw new ScholarshipRenewalError(404, 'Reinstatement request not found.');
    if (row.status !== 'REQUESTED') throw new ScholarshipRenewalError(409, 'Reinstatement request is no longer pending.');
    await sequelize.query(
      `UPDATE scholarship_reinstatement_requests
         SET status=:decision,reviewed_by=:actorId,reviewed_at=NOW(),decision_note=:note,updated_at=NOW()
       WHERE id=:requestId`,
      { replacements: { requestId: input.requestId, decision: input.decision, actorId: input.actorId, note: input.note.trim() }, type: QueryTypes.UPDATE, transaction },
    );
    if (input.decision === 'APPROVED') {
      await sequelize.query(
        `UPDATE scholarship_awards SET status='ACTIVE',revoked_reason=NULL,revoked_by=NULL,updated_at=NOW()
          WHERE id=:awardId`,
        { replacements: { awardId: row.awardId }, type: QueryTypes.UPDATE, transaction },
      );
      await FeeAdjustment.update(
        { status: 'APPROVED', decisionNotes: input.note.trim() },
        { where: { scholarshipAwardId: row.awardId, status: 'REVERSED' }, transaction },
      );
    }
    await audit(input.actorId, `SCHOLARSHIP_REINSTATEMENT_${input.decision}`, 'ScholarshipAward', row.awardId, { requestId: input.requestId, note: input.note.trim() }, transaction);
    return { id: input.requestId, awardId: row.awardId, status: input.decision };
  });
}

export async function overrideRenewalResult(input: {
  resultId: number;
  outcome: RenewalOutcome;
  reason: string;
  actorId: number | null;
}) {
  if (!input.reason.trim()) throw new ScholarshipRenewalError(422, 'Manual override reason is required.');
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<{ id: number; awardId: number }>(
      'SELECT id,award_id AS awardId FROM scholarship_renewal_results WHERE id=:resultId FOR UPDATE',
      { replacements: { resultId: input.resultId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows[0]) throw new ScholarshipRenewalError(404, 'Renewal result not found.');
    await sequelize.query(
      `UPDATE scholarship_renewal_results
         SET outcome=:outcome,override_reason=:reason,overridden_by=:actorId
       WHERE id=:resultId`,
      { replacements: { resultId: input.resultId, outcome: input.outcome, reason: input.reason.trim(), actorId: input.actorId }, type: QueryTypes.UPDATE, transaction },
    );
    if (input.outcome === 'REVOKED') {
      await sequelize.query(
        `UPDATE scholarship_awards SET status='REVOKED',revoked_reason=:reason,revoked_by=:actorId,updated_at=NOW()
          WHERE id=:awardId`,
        { replacements: { awardId: rows[0].awardId, reason: input.reason.trim(), actorId: input.actorId }, type: QueryTypes.UPDATE, transaction },
      );
      await FeeAdjustment.update(
        { status: 'REVERSED', decisionNotes: input.reason.trim() },
        { where: { scholarshipAwardId: rows[0].awardId, status: { [Op.in]: ['APPROVED', 'APPLIED'] } }, transaction },
      );
    } else if (input.outcome === 'RENEWED') {
      await sequelize.query(
        `UPDATE scholarship_awards SET status='ACTIVE',revoked_reason=NULL,revoked_by=NULL,updated_at=NOW()
          WHERE id=:awardId`,
        { replacements: { awardId: rows[0].awardId }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await audit(input.actorId, 'SCHOLARSHIP_RENEWAL_OVERRIDDEN', 'ScholarshipRenewalResult', input.resultId, {
      outcome: input.outcome,
      reason: input.reason.trim(),
    }, transaction);
    return { id: input.resultId, awardId: rows[0].awardId, outcome: input.outcome };
  });
}

export async function scholarshipRenewalReports() {
  const [outcomes, budget] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      'SELECT outcome,COUNT(*) AS count FROM scholarship_renewal_results GROUP BY outcome',
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT scheme.id,scheme.code,scheme.name,
              COALESCE(scheme.total_budget,0) AS totalBudget,
              COALESCE(scheme.budget_used,0) AS budgetUsed,
              COALESCE(scheme.awards_cap,0) AS awardsCap,
              COALESCE(scheme.awards_used,0) AS awardsUsed
         FROM scholarship_schemes scheme
        ORDER BY scheme.priority ASC,scheme.id DESC`,
      { type: QueryTypes.SELECT },
    ),
  ]);
  return { outcomes, budgetUtilization: budget };
}
