import PDFDocument from 'pdfkit';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { nextValue } from '../../../../lib/concurrency.js';
import { AdmissionApplication } from '../../../../models/index.js';
import {
  FeeAssessment,
  FeeAssessmentLine,
  ScholarshipApplication,
  ScholarshipAward,
  ScholarshipScheme,
} from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { applyForScholarship, changeAwardStatus, eligibleSchemes, respondToAward } from './scholarshipService.js';
import { calculateScholarshipBudget, validateScholarshipStacking } from './scholarshipAidService.js';

export class ScholarshipAwardError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

interface MeritProposal {
  runId: number;
  applicationId: number;
  meritEntryId: number;
  schemeId: number;
  schemeCode: string;
  benefitType: 'PERCENT' | 'FIXED_AMOUNT' | 'FULL';
  benefitPercent: number | null;
  benefitAmount: number | null;
  proposalKey: string;
  reasons: string[];
}

async function listPublishedSelectedEntries(runId: number, transaction?: Transaction) {
  const run = await sequelize.query<{ id: number; status: string }>(
    'SELECT id,status FROM admission_merit_runs WHERE id=:runId',
    { replacements: { runId }, type: QueryTypes.SELECT, transaction },
  );
  if (!run[0]) throw new ScholarshipAwardError(404, 'Merit run not found.');
  if (run[0].status !== 'PUBLISHED') throw new ScholarshipAwardError(409, 'Automatic awards require a published merit run.');
  return sequelize.query<{ meritEntryId: number; applicationId: number; meritScore: number; rankPosition: number }>(
    `SELECT id AS meritEntryId,application_id AS applicationId,
            COALESCE(merit_score,0) AS meritScore,COALESCE(rank_position,2147483647) AS rankPosition
       FROM admission_merit_list_entries
      WHERE run_id=:runId AND outcome='SELECTED'
      ORDER BY meritScore DESC,rankPosition ASC,applicationId ASC`,
    { replacements: { runId }, type: QueryTypes.SELECT, transaction },
  );
}

async function estimateAwardAmount(applicationId: number, percent: number | null, fixedAmount: number | null, transaction: Transaction): Promise<number> {
  if (fixedAmount != null) return fixedAmount;
  if (percent == null) return 0;
  const tuition = await sequelize.query<{ amount: number }>(
    `SELECT COALESCE(SUM(line.gross_amount),0) AS amount
       FROM fee_assessment_lines line
       JOIN fee_assessments assessment ON assessment.id=line.assessment_id
       JOIN fee_heads head ON head.id=line.fee_head_id
      WHERE assessment.application_id=:applicationId
        AND assessment.status IN ('DRAFT','ISSUED')
        AND head.category='TUITION'`,
    { replacements: { applicationId }, type: QueryTypes.SELECT, transaction },
  );
  return Math.round((Number(tuition[0]?.amount ?? 0) * percent / 100) * 100) / 100;
}

async function existingAwardPercent(applicationId: number, transaction: Transaction): Promise<{ percent: number; fixedCount: number }> {
  const awards = await ScholarshipAward.findAll({
    where: { applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
    transaction,
  });
  let percent = 0;
  let fixedCount = 0;
  for (const award of awards) {
    if (award.benefitType === 'FIXED_AMOUNT') fixedCount += 1;
    else if (award.benefitType === 'FULL') percent += 100;
    else percent += Number(award.benefitPercent ?? 0);
  }
  return { percent, fixedCount };
}

export async function proposeMeritScholarships(runId: number): Promise<{ dryRun: true; proposals: MeritProposal[]; rejected: Array<Record<string, unknown>> }> {
  return sequelize.transaction(async (transaction) => {
    const entries = await listPublishedSelectedEntries(runId, transaction);
    const proposals: MeritProposal[] = [];
    const rejected: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
      const eligible = await eligibleSchemes(entry.applicationId, transaction);
      for (const candidate of eligible.filter((item) => item.eligible && item.scheme.autoAward && item.suggestedPercent != null)) {
        const scheme = candidate.scheme;
        const proposalKey = `MERIT:${runId}:${entry.meritEntryId}:${scheme.id}`;
        const existing = await existingAwardPercent(entry.applicationId, transaction);
        const stacking = validateScholarshipStacking({
          candidate: {
            percent: Number(candidate.suggestedPercent),
            isStackable: Boolean(scheme.isStackable),
            exclusivityGroup: scheme.exclusivityGroup ?? null,
          },
          existing: existing.fixedCount
            ? []
            : [{ percent: existing.percent, isStackable: true, exclusivityGroup: null }],
          maxCombinedPercent: Number(scheme.maxCombinedPercent ?? 100),
          singleMeritPerStudent: Boolean(scheme.singleMeritPerStudent),
          candidateTypeCode: String(scheme.typeCode ?? 'MERIT'),
          existingTypeCodes: await existingMeritTypeCodes(entry.applicationId, transaction),
        });
        if (!stacking.allowed) {
          rejected.push({ runId, applicationId: entry.applicationId, schemeId: scheme.id, reasons: stacking.reasons });
          continue;
        }
        const benefitPercent = scheme.benefitType === 'PERCENT'
          ? stacking.grantedPercent
          : scheme.benefitType === 'FULL'
            ? 100
            : null;
        const benefitAmount = scheme.benefitType === 'FIXED_AMOUNT'
          ? Number(scheme.benefitValue ?? 0)
          : null;
        const budget = await calculateScholarshipBudget(scheme.id, transaction);
        if (budget.awardsCap != null && budget.awardsUsed >= budget.awardsCap) {
          rejected.push({ runId, applicationId: entry.applicationId, schemeId: scheme.id, reasons: ['Scholarship award count cap reached'] });
          continue;
        }
        if (budget.remaining != null) {
          const amount = await estimateAwardAmount(entry.applicationId, benefitPercent, benefitAmount, transaction);
          if (amount > budget.remaining) {
            rejected.push({ runId, applicationId: entry.applicationId, schemeId: scheme.id, reasons: ['Insufficient scholarship budget'] });
            continue;
          }
        }
        proposals.push({
          runId,
          applicationId: entry.applicationId,
          meritEntryId: entry.meritEntryId,
          schemeId: scheme.id,
          schemeCode: scheme.code,
          benefitType: scheme.benefitType,
          benefitPercent,
          benefitAmount,
          proposalKey,
          reasons: candidate.reasons,
        });
      }
    }
    return { dryRun: true, proposals, rejected };
  });
}

async function existingMeritTypeCodes(applicationId: number, transaction: Transaction): Promise<string[]> {
  const rows = await sequelize.query<{ typeCode: string }>(
    `SELECT scheme.type_code AS typeCode
       FROM scholarship_awards award
       JOIN scholarship_schemes scheme ON scheme.id=award.scheme_id
      WHERE award.application_id=:applicationId
        AND award.status IN ('PENDING_ACCEPTANCE','ACTIVE','SUSPENDED')`,
    { replacements: { applicationId }, type: QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => String(row.typeCode ?? ''));
}

export async function commitMeritScholarships(input: {
  runId: number;
  actorId: number | null;
  chunkSize?: number;
}) {
  const proposal = await proposeMeritScholarships(input.runId);
  const chunkSize = Math.min(100, Math.max(1, input.chunkSize ?? 50));
  let committed = 0;
  let repeated = 0;
  for (let offset = 0; offset < proposal.proposals.length; offset += chunkSize) {
    const chunk = proposal.proposals.slice(offset, offset + chunkSize);
    await sequelize.transaction(async (transaction) => {
      for (const item of chunk) {
        const duplicate = await ScholarshipAward.findOne({
          where: { proposalKey: item.proposalKey },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (duplicate) { repeated += 1; continue; }

        const scheme = await ScholarshipScheme.findByPk(item.schemeId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!scheme) throw new ScholarshipAwardError(404, 'Scholarship scheme not found.');
        const budget = await calculateScholarshipBudget(scheme.id, transaction);
        if (budget.awardsCap != null && budget.awardsUsed >= budget.awardsCap) {
          throw new ScholarshipAwardError(409, `Award count cap reached for scheme ${scheme.code}.`);
        }
        const amount = await estimateAwardAmount(item.applicationId, item.benefitPercent, item.benefitAmount, transaction);
        if (budget.remaining != null && amount > budget.remaining) {
          throw new ScholarshipAwardError(409, `Insufficient budget for scheme ${scheme.code}.`);
        }

        const application = await ScholarshipApplication.findOne({
          where: { applicationId: item.applicationId, schemeId: item.schemeId },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        const scholarshipApplication = application ?? await applyForScholarship({
          applicationId: item.applicationId,
          schemeId: item.schemeId,
          requestedPercent: item.benefitPercent,
          actorId: input.actorId,
          transaction,
        });

        const award = await ScholarshipAward.create({
          scholarshipApplicationId: scholarshipApplication.id,
          applicationId: item.applicationId,
          schemeId: item.schemeId,
          benefitType: item.benefitType,
          benefitPercent: item.benefitPercent,
          benefitAmount: item.benefitAmount,
          currency: scheme.currency,
          appliesToCategories: scheme.appliesToCategories ?? ['TUITION'],
          validFromSemesterNumber: 1,
          durationSemesters: scheme.durationSemesters,
          status: 'PENDING_ACCEPTANCE',
          proposalKey: item.proposalKey,
          awardLetterNumber: `SCH-${new Date().getUTCFullYear()}-${String(item.applicationId).padStart(6, '0')}-${scholarshipApplication.id}`,
          continuation: scheme.continuation ?? null,
          fundingSource: scheme.fundingSource,
          sponsorId: scheme.sponsorId ?? null,
          createdBy: input.actorId,
        }, { transaction });
        await scholarshipApplication.update({
          status: 'APPROVED',
          approvedPercent: item.benefitPercent,
          approvedAmount: item.benefitAmount,
          approvedBy: input.actorId,
          approvedAt: new Date(),
        }, { transaction });
        await scheme.update({
          awardsUsed: Number(scheme.awardsUsed ?? 0) + 1,
          budgetUsed: Number(scheme.budgetUsed ?? 0) + amount,
        }, { transaction });
        await audit(input.actorId, 'SCHOLARSHIP_MERIT_AWARD_COMMITTED', 'ScholarshipAward', award.id, {
          runId: input.runId,
          meritEntryId: item.meritEntryId,
          proposalKey: item.proposalKey,
        }, transaction);
        committed += 1;
      }
    });
  }
  return { runId: input.runId, committed, repeated, rejected: proposal.rejected.length };
}

export async function listScholarshipApplications(input: {
  status?: string;
  schemeId?: number;
  applicationId?: number;
  page: number;
  pageSize: number;
}) {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = { limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  if (input.status) { conditions.push('application.status=:status'); replacements.status = input.status; }
  if (input.schemeId) { conditions.push('application.scheme_id=:schemeId'); replacements.schemeId = input.schemeId; }
  if (input.applicationId) { conditions.push('application.application_id=:applicationId'); replacements.applicationId = input.applicationId; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = await sequelize.query<Record<string, unknown>>(
    `SELECT application.*,scheme.code AS schemeCode,scheme.name AS schemeName
       FROM scholarship_applications application
       LEFT JOIN scholarship_schemes scheme ON scheme.id=application.scheme_id
      ${where} ORDER BY application.created_at DESC,application.id DESC LIMIT :limit OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const totals = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM scholarship_applications application
      ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function createScholarshipApplicationOnBehalf(input: {
  applicationId: number;
  schemeId: number;
  needAssessment?: Record<string, unknown> | null;
  requestedPercent?: number | null;
  rationale?: string | null;
  actorId: number | null;
}) {
  return sequelize.transaction(async (transaction) => applyForScholarship({
    applicationId: input.applicationId,
    schemeId: input.schemeId,
    needAssessment: input.needAssessment,
    requestedPercent: input.requestedPercent,
    rationale: input.rationale,
    actorId: input.actorId,
    transaction,
  }));
}

export async function submitScholarshipAppeal(input: {
  applicationId: number;
  scholarshipApplicationId: number;
  reason: string;
  documentIds?: number[];
}) {
  if (!input.reason.trim()) throw new ScholarshipAwardError(422, 'Appeal reason is required.');
  return sequelize.transaction(async (transaction) => {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction });
    if (!application) throw new ScholarshipAwardError(404, 'Application not found.');
    const row = await ScholarshipApplication.findOne({
      where: { id: input.scholarshipApplicationId, applicationId: input.applicationId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) throw new ScholarshipAwardError(404, 'Scholarship application not found.');
    if (row.status !== 'REJECTED') throw new ScholarshipAwardError(409, 'Only rejected scholarship applications can be appealed.');
    if (row.appealStatus) throw new ScholarshipAwardError(409, 'An appeal was already submitted.');
    await row.update({
      appealStatus: 'REQUESTED',
      appealReason: input.reason.trim(),
      appealDocumentIds: input.documentIds ?? [],
      appealedAt: new Date(),
    }, { transaction });
    await audit(null, 'SCHOLARSHIP_APPEAL_REQUESTED', 'ScholarshipApplication', row.id, {}, transaction);
    return row;
  });
}

export async function decideScholarshipAppeal(input: {
  scholarshipApplicationId: number;
  decision: 'APPROVED' | 'REJECTED';
  note: string;
  reviewerId: number | null;
}) {
  if (!input.note.trim()) throw new ScholarshipAwardError(422, 'Appeal decision note is required.');
  return sequelize.transaction(async (transaction) => {
    const row = await ScholarshipApplication.findByPk(input.scholarshipApplicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new ScholarshipAwardError(404, 'Scholarship application not found.');
    if (row.appealStatus !== 'REQUESTED') throw new ScholarshipAwardError(409, 'Scholarship appeal is not pending.');
    if (row.approvedBy && input.reviewerId && row.approvedBy === input.reviewerId) {
      throw new ScholarshipAwardError(409, 'The appeal reviewer must differ from the original decision reviewer.');
    }
    await row.update({
      appealStatus: input.decision,
      appealDecisionNote: input.note.trim(),
      appealDecidedAt: new Date(),
      appealDecidedBy: input.reviewerId,
    }, { transaction });
    await audit(input.reviewerId, `SCHOLARSHIP_APPEAL_${input.decision}`, 'ScholarshipApplication', row.id, { note: input.note.trim() }, transaction);
    return row;
  });
}

export async function overAwardCheck(applicationId: number, transaction?: Transaction) {
  const run = async (tx: Transaction) => {
    const assessment = await FeeAssessment.findOne({
      where: { applicationId, status: { [Op.in]: ['DRAFT', 'ISSUED'] } },
      order: [['version', 'DESC']],
      transaction: tx,
    });
    if (!assessment) return { allowed: true, termFees: 0, concessions: 0 };
    const lines = await FeeAssessmentLine.findAll({ where: { assessmentId: assessment.id }, transaction: tx });
    const termFees = lines.reduce((sum, line) => sum + Number(line.grossAmount ?? 0), 0);
    const awards = await ScholarshipAward.findAll({
      where: { applicationId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED'] } },
      transaction: tx,
    });
    let concessions = 0;
    for (const award of awards) {
      if (award.benefitType === 'FIXED_AMOUNT') concessions += Number(award.benefitAmount ?? 0);
      else concessions += termFees * (award.benefitType === 'FULL' ? 100 : Number(award.benefitPercent ?? 0)) / 100;
    }
    return { allowed: concessions <= termFees, termFees, concessions };
  };
  if (transaction) return run(transaction);
  return sequelize.transaction(run);
}

export async function applicantRespondAward(awardId: number, accept: boolean, actorId: number | null) {
  return sequelize.transaction(async (transaction) => respondToAward({
    awardId,
    accept,
    actorId,
    transaction,
  }));
}

export async function revokeAwardBeforeEnrollment(awardId: number, reason: string, actorId: number | null) {
  if (!reason.trim()) throw new ScholarshipAwardError(422, 'Revocation reason is required.');
  return sequelize.transaction(async (transaction) => changeAwardStatus({
    awardId,
    status: 'REVOKED',
    reason: reason.trim(),
    actorId,
    transaction,
  }));
}

export async function listAwards(input: {
  applicationId?: number;
  schemeId?: number;
  status?: string;
  page: number;
  pageSize: number;
}) {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = { limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  if (input.applicationId) { conditions.push('award.application_id=:applicationId'); replacements.applicationId = input.applicationId; }
  if (input.schemeId) { conditions.push('award.scheme_id=:schemeId'); replacements.schemeId = input.schemeId; }
  if (input.status) { conditions.push('award.status=:status'); replacements.status = input.status; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = await sequelize.query<Record<string, unknown>>(
    `SELECT award.*,scheme.code AS schemeCode,scheme.name AS schemeName
       FROM scholarship_awards award
       LEFT JOIN scholarship_schemes scheme ON scheme.id=award.scheme_id
      ${where} ORDER BY award.created_at DESC,award.id DESC LIMIT :limit OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const totals = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM scholarship_awards award ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function generateAwardLetter(awardId: number, actorId: number | null): Promise<Buffer> {
  return sequelize.transaction(async (transaction) => {
    const award = await ScholarshipAward.findByPk(awardId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!award) throw new ScholarshipAwardError(404, 'Scholarship award not found.');
    const [applicationRows, schemeRows] = await Promise.all([
      sequelize.query<{ applicationNumber: string; applicantName: string }>(
        `SELECT application.application_number AS applicationNumber,
                COALESCE(JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile,'$.fullName')),applicant.name,'Applicant') AS applicantName
           FROM admission_applications application
           LEFT JOIN admission_applicants applicant ON applicant.id=application.applicant_id
          WHERE application.id=:applicationId`,
        { replacements: { applicationId: award.applicationId }, type: QueryTypes.SELECT, transaction },
      ),
      sequelize.query<{ name: string; code: string }>(
        'SELECT name,code FROM scholarship_schemes WHERE id=:schemeId',
        { replacements: { schemeId: award.schemeId }, type: QueryTypes.SELECT, transaction },
      ),
    ]);
    const previous = await sequelize.query<{ version: number }>(
      'SELECT version FROM scholarship_award_letters WHERE award_id=:awardId ORDER BY version DESC LIMIT 1',
      { replacements: { awardId }, type: QueryTypes.SELECT, transaction },
    );
    const version = Number(previous[0]?.version ?? 0) + 1;
    const seq = await nextValue('SCHOLARSHIP_AWARD_LETTER', new Date().getUTCFullYear().toString(), transaction);
    const letterNumber = `SCH-LTR-${new Date().getUTCFullYear()}-${String(seq).padStart(6, '0')}`;
    const applicationNumber = applicationRows[0]?.applicationNumber ?? `APPLICATION-${award.applicationId}`;
    const applicantName = applicationRows[0]?.applicantName ?? 'Applicant';
    const schemeName = schemeRows[0]?.name ?? 'Scholarship';
    const benefit = award.benefitType === 'FIXED_AMOUNT'
      ? `${award.currency} ${Number(award.benefitAmount ?? 0).toFixed(2)}`
      : `${award.benefitType === 'FULL' ? 100 : Number(award.benefitPercent ?? 0).toFixed(2)}%`;
    const pdf = await renderAwardLetterPdf({
      applicantName,
      applicationNumber,
      letterNumber,
      schemeName,
      benefit,
    });
    await sequelize.query(
      `INSERT INTO scholarship_award_letters
       (award_id,letter_number,version,template_version,pdf_path,letter_data,issued_by,issued_at)
       VALUES (:awardId,:letterNumber,:version,'MINIMAL_V1',NULL,:letterData,:actorId,NOW())`,
      {
        replacements: {
          awardId,
          letterNumber,
          version,
          letterData: JSON.stringify({ applicantName, applicationNumber, schemeName, benefit }),
          actorId,
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    await award.update({ letterNumber, letterVersion: version }, { transaction });
    await audit(actorId, 'SCHOLARSHIP_AWARD_LETTER_GENERATED', 'ScholarshipAward', awardId, { letterNumber, version }, transaction);
    return pdf;
  });
}

async function renderAwardLetterPdf(input: {
  applicantName: string;
  applicationNumber: string;
  letterNumber: string;
  schemeName: string;
  benefit: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    document.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.fontSize(18).text('Scholarship Award Letter', { align: 'center' });
    document.moveDown();
    document.fontSize(11).text(`Letter number: ${input.letterNumber}`);
    document.text(`Application: ${input.applicationNumber}`);
    document.moveDown();
    document.text(`Dear ${input.applicantName},`);
    document.moveDown();
    document.text(`We are pleased to award you the ${input.schemeName} scholarship with a benefit of ${input.benefit}.`);
    document.moveDown();
    document.text('Please accept or decline these award terms through the official admissions portal.');
    document.moveDown();
    document.text('Admissions Office');
    document.end();
  });
}

export async function listAwardLetters(awardId: number) {
  return sequelize.query<Record<string, unknown>>(
    `SELECT id,award_id AS awardId,letter_number AS letterNumber,version,template_version AS templateVersion,
            issued_by AS issuedBy,issued_at AS issuedAt
       FROM scholarship_award_letters
      WHERE award_id=:awardId
      ORDER BY version DESC,id DESC`,
    { replacements: { awardId }, type: QueryTypes.SELECT },
  );
}

export async function downloadAwardLetter(letterId: number): Promise<Buffer> {
  const rows = await sequelize.query<{
    letterNumber: string;
    letterData: string | Record<string, unknown>;
  }>(
    'SELECT letter_number AS letterNumber,letter_data AS letterData FROM scholarship_award_letters WHERE id=:letterId',
    { replacements: { letterId }, type: QueryTypes.SELECT },
  );
  if (!rows[0]) throw new ScholarshipAwardError(404, 'Scholarship award letter not found.');
  const letterData = typeof rows[0].letterData === 'string'
    ? JSON.parse(rows[0].letterData) as Record<string, unknown>
    : rows[0].letterData;
  return renderAwardLetterPdf({
    applicantName: String(letterData.applicantName ?? 'Applicant'),
    applicationNumber: String(letterData.applicationNumber ?? ''),
    letterNumber: rows[0].letterNumber,
    schemeName: String(letterData.schemeName ?? 'Scholarship'),
    benefit: String(letterData.benefit ?? ''),
  });
}
