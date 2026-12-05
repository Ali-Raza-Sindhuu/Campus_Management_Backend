import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { claimJob, withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { Semester } from '../../../../models/index.js';
import {
  FeeAdjustment,
  FeeAssessment,
  FeeAssessmentLine,
  FeeHead,
  FeeStructure,
  FeeStructureItem,
  InstallmentPlan,
  ScholarshipAward,
  StudentAdmissionRecord,
  type Row,
} from '../../../admissions/index.js';
import { StudentCourseRegistration } from '../../../academic/index.js';
import { createStudentChallan } from './challanService.js';
import { ensureAndLockFinanceAccount, postCharge, postCredit } from './ledgerService.js';
import { financeFeeGroupForApplication } from '../../../admissions/applications/services/admissionSpecialCasesService.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;

async function resolveStudentFeeStructure(
  programId: number,
  feeGroup: string,
  admissionSessionId: number | null,
  semesterNumber: number,
  transaction: Transaction,
): Promise<Row | null> {
  const today = new Date().toISOString().slice(0, 10);
  const candidates = await FeeStructure.findAll({
    where: {
      programId,
      feeGroup,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: today },
      [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }],
    },
    order: [['effectiveFrom', 'DESC']],
    transaction,
  });
  return (
    candidates.find((c) => c.semesterNumber === semesterNumber && c.admissionSessionId === admissionSessionId) ??
    candidates.find((c) => c.semesterNumber === semesterNumber && c.admissionSessionId == null) ??
    candidates.find((c) => c.semesterNumber == null && c.admissionSessionId === admissionSessionId) ??
    candidates.find((c) => c.semesterNumber == null && c.admissionSessionId == null) ??
    null
  );
}

export async function generateStudentSemesterAssessment(input: {
  studentUserId: number;
  semesterId: number;
  installmentPlanId?: number | null;
  selectedOptionalHeadIds?: number[];
  actorId?: number | null;
  transaction?: Transaction;
}): Promise<{ assessment: Row; challans: Row[] }> {
  const run = async (tx: Transaction): Promise<{ assessment: Row; challans: Row[] }> => {
    await ensureAndLockFinanceAccount(input.studentUserId, tx);

    const existing = await FeeAssessment.findOne({
      where: { studentUserId: input.studentUserId, semesterId: input.semesterId, status: 'ISSUED' },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (existing) {
      const existingChallans = await (await import('../../../admissions/index.js')).FeeChallan.findAll({
        where: { assessmentId: existing.id },
        order: [['installmentNumber', 'ASC']],
        transaction: tx,
      });
      return { assessment: existing, challans: existingChallans };
    }

    const [record, semester] = await Promise.all([
      StudentAdmissionRecord.findOne({ where: { studentUserId: input.studentUserId }, transaction: tx }),
      Semester.findByPk(input.semesterId, { transaction: tx }),
    ]);
    if (!record) throw new NotFoundError('Student admission record not found');
    if (!semester) throw new NotFoundError('Semester not found');

    const feeGroup = String(record.applicantType) === 'INTERNATIONAL' && record.applicationId
      ? await financeFeeGroupForApplication(Number(record.applicationId), tx)
      : String(record.applicantType ?? 'DOMESTIC');
    const semesterNumber = Number(semester.sequenceNumber ?? record.entrySemesterNumber ?? 1);
    const structure = await resolveStudentFeeStructure(
      Number(record.programId),
      feeGroup,
      record.admissionSessionId ? Number(record.admissionSessionId) : null,
      semesterNumber,
      tx,
    );
    if (!structure) throw new ConflictError(`No published ${feeGroup} fee structure found for program ${record.programId}`);

    const regs = await StudentCourseRegistration.findAll({
      where: { studentUserId: input.studentUserId, semesterId: input.semesterId, status: { [Op.in]: ['REGISTERED', 'COMPLETED'] } },
      transaction: tx,
    });
    let totalCreditHours = 0;
    const courseCount = regs.length;
    for (const r of regs) totalCreditHours += Number(r.credits ?? 0);
    if (totalCreditHours === 0) totalCreditHours = Number(structure.firstSemesterCreditHours ?? 0);

    const items = await FeeStructureItem.findAll({
      where: { feeStructureId: structure.id },
      include: [{ model: FeeHead, as: 'feeHead' }],
      order: [['displayOrder', 'ASC']],
      transaction: tx,
    });

    const selectedOpt = new Set(input.selectedOptionalHeadIds ?? []);
    const activeItems = items.filter((item) => {
      if (item.semesterNumber != null && Number(item.semesterNumber) !== semesterNumber) return false;
      if (item.isOptional && !selectedOpt.has(Number(item.feeHeadId))) return false;
      return true;
    });

    let tuitionGross = 0;
    const computedLines: Array<{
      feeHeadId: number;
      description: string;
      basis: string;
      quantity: number;
      unitAmount: number;
      gross: number;
      refundClass: string;
      scholarshipEligible: boolean;
      isOptional: boolean;
    }> = [];

    for (const item of activeItems) {
      const head = item.get('feeHead') as Row;
      const basis = String(item.basis);
      const unitAmount =
        feeGroup === 'INTERNATIONAL' && item.internationalAmount != null
          ? Number(item.internationalAmount)
          : Number(item.amount);
      if (basis === 'PERCENT_OF_TUITION') continue;
      let quantity = 1;
      if (basis === 'PER_CREDIT_HOUR') quantity = totalCreditHours;
      else if (basis === 'PER_COURSE') quantity = courseCount;
      const gross = round2(unitAmount * quantity);
      if (String(head?.category) === 'TUITION') tuitionGross += gross;
      computedLines.push({
        feeHeadId: Number(item.feeHeadId),
        description: String(head?.name ?? `Fee head #${item.feeHeadId}`),
        basis,
        quantity,
        unitAmount,
        gross,
        refundClass: String(head?.refundClass ?? 'SCHEDULE'),
        scholarshipEligible: Boolean(head?.isScholarshipEligible),
        isOptional: Boolean(item.isOptional),
      });
    }

    for (const item of activeItems) {
      if (String(item.basis) !== 'PERCENT_OF_TUITION') continue;
      const head = item.get('feeHead') as Row;
      const pct = Number(item.amount);
      const gross = round2((tuitionGross * pct) / 100);
      computedLines.push({
        feeHeadId: Number(item.feeHeadId),
        description: String(head?.name ?? `Fee head #${item.feeHeadId}`),
        basis: 'PERCENT_OF_TUITION',
        quantity: 1,
        unitAmount: gross,
        gross,
        refundClass: String(head?.refundClass ?? 'SCHEDULE'),
        scholarshipEligible: Boolean(head?.isScholarshipEligible),
        isOptional: Boolean(item.isOptional),
      });
    }

    const grossTotal = round2(computedLines.reduce((acc, l) => acc + l.gross, 0));

    // Apply active scholarship awards once per (student, semester, scheme)
    const awards = await ScholarshipAward.findAll({
      where: { studentUserId: input.studentUserId, status: 'ACTIVE' },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });

    const eligibleGross = round2(computedLines.filter((l) => l.scholarshipEligible).reduce((acc, l) => acc + l.gross, 0));
    let scholarshipTotal = 0;
    let sponsorShareTotal = 0;
    const appliedScholarships: Array<{ award: Row; amount: number; schemeId: number }> = [];

    for (const award of awards) {
      const schemeId = Number(award.schemeId);
      const already = await FeeAdjustment.findOne({
        where: { studentUserId: input.studentUserId, semesterId: input.semesterId, schemeId },
        transaction: tx,
      });
      if (already) continue;

      let amt = 0;
      if (String(award.benefitType) === 'FULL') amt = eligibleGross;
      else if (String(award.benefitType) === 'PERCENT') amt = round2((eligibleGross * Number(award.benefitPercent ?? 0)) / 100);
      else amt = round2(Math.min(eligibleGross, Number(award.benefitAmount ?? 0)));

      if (amt <= 0) continue;
      scholarshipTotal = round2(scholarshipTotal + amt);
      if (award.sponsorId) sponsorShareTotal = round2(sponsorShareTotal + amt);
      appliedScholarships.push({ award, amount: amt, schemeId });
    }

    const netTotal = round2(Math.max(0, grossTotal - scholarshipTotal));

    const assessment = await FeeAssessment.create(
      {
        applicationId: record.applicationId ?? null,
        studentUserId: input.studentUserId,
        semesterId: input.semesterId,
        version: 1,
        status: 'ISSUED',
        feeStructureId: structure.id,
        feeGroup,
        currency: structure.currency,
        creditHoursAssumed: totalCreditHours,
        grossAmount: grossTotal,
        adjustmentTotal: scholarshipTotal,
        scholarshipTotal,
        sponsorShareTotal,
        netAmount: netTotal,
        installmentPlanId: input.installmentPlanId ?? null,
        issuedBy: input.actorId ?? null,
        issuedAt: new Date(),
      },
      { transaction: tx },
    );

    for (const line of computedLines) {
      await FeeAssessmentLine.create(
        {
          assessmentId: assessment.id,
          feeHeadId: line.feeHeadId,
          description: line.description,
          basis: line.basis,
          quantity: line.quantity,
          unitAmount: line.unitAmount,
          grossAmount: line.gross,
          adjustmentAmount: 0,
          netAmount: line.gross,
          refundClass: line.refundClass,
          scholarshipEligible: line.scholarshipEligible,
          isOptional: line.isOptional,
        },
        { transaction: tx },
      );
    }

    // Create challan(s)
    const challans: Row[] = [];
    if (netTotal > 0) {
      if (input.installmentPlanId) {
        const plan = await InstallmentPlan.findOne({ where: { id: input.installmentPlanId, isActive: true }, transaction: tx });
        if (!plan) throw new ConflictError('Installment plan not found or inactive');
        const schedule = (plan.schedule as Array<{ percent: number; offsetDays?: number }>) ?? [{ percent: 100 }];
        let allocated = 0;
        for (let i = 0; i < schedule.length; i += 1) {
          const isLast = i === schedule.length - 1;
          const part = isLast ? round2(netTotal - allocated) : round2((netTotal * Number(schedule[i].percent)) / 100);
          allocated = round2(allocated + part);
          if (part <= 0) continue;
          const dueDate = schedule[i].offsetDays
            ? new Date(Date.now() + Number(schedule[i].offsetDays) * 86400000).toISOString().slice(0, 10)
            : undefined;
          challans.push(
            await createStudentChallan({
              studentUserId: input.studentUserId,
              semesterId: input.semesterId,
              assessmentId: assessment.id,
              amountDue: part,
              currency: String(structure.currency),
              installmentNumber: i + 1,
              dueDate,
              challanType: 'INSTALLMENT',
              transaction: tx,
            }),
          );
        }
      } else {
        challans.push(
          await createStudentChallan({
            studentUserId: input.studentUserId,
            semesterId: input.semesterId,
            assessmentId: assessment.id,
            amountDue: netTotal,
            currency: String(structure.currency),
            installmentNumber: 1,
            challanType: 'OTHER',
            transaction: tx,
          }),
        );
      }
    }

    const primaryChallanId = challans[0]?.id ?? null;

    // Post CHARGE entries to ledger
    for (const line of computedLines) {
      if (line.gross <= 0) continue;
      await postCharge({
        studentUserId: input.studentUserId,
        semesterId: input.semesterId,
        feeHeadId: line.feeHeadId,
        challanId: primaryChallanId,
        amount: line.gross,
        currency: String(structure.currency),
        referenceType: 'SEMESTER_ASSESSMENT',
        referenceId: `${assessment.id}:${line.feeHeadId}`,
        description: `${line.description} (Semester ${semester.code})`,
        idempotencyKey: `assessment-charge:${assessment.id}:${line.feeHeadId}`,
        postedBy: input.actorId ?? null,
        transaction: tx,
      });
    }

    // Post SCHOLARSHIP entries & FeeAdjustment rows
    for (const item of appliedScholarships) {
      const entry = await postCredit({
        studentUserId: input.studentUserId,
        semesterId: input.semesterId,
        challanId: primaryChallanId,
        entryType: 'SCHOLARSHIP',
        amount: item.amount,
        currency: String(structure.currency),
        referenceType: 'SCHOLARSHIP_AWARD',
        referenceId: `${item.award.id}:${input.semesterId}`,
        description: `Scholarship/Sponsor credit (Scheme #${item.schemeId})`,
        idempotencyKey: `assessment-scholarship:${input.studentUserId}:${input.semesterId}:${item.schemeId}`,
        postedBy: input.actorId ?? null,
        transaction: tx,
      });
      await FeeAdjustment.create(
        {
          applicationId: record.applicationId ?? null,
          studentUserId: input.studentUserId,
          semesterId: input.semesterId,
          schemeId: item.schemeId,
          assessmentId: assessment.id,
          adjustmentType: 'SCHOLARSHIP',
          scholarshipAwardId: item.award.id,
          calc: 'FIXED',
          value: item.amount,
          computedAmount: item.amount,
          reason: `Semester ${semester.code} scholarship/sponsor application`,
          status: 'APPLIED',
          appliedAt: new Date(),
          fundedBySponsorId: item.award.sponsorId ?? null,
          idempotencyKey: `adj-sch:${input.studentUserId}:${input.semesterId}:${item.schemeId}`,
          ledgerEntryId: entry.id,
        },
        { transaction: tx },
      );
    }

    return { assessment, challans };
  };

  return input.transaction ? run(input.transaction) : withTransaction(run);
}

export async function bulkGenerateAssessments(input: {
  semesterId: number;
  programId?: number;
  cohortId?: number;
  actorId?: number | null;
  periodKey?: string;
}): Promise<{ claimed: boolean; generated: number; errors: Array<{ studentUserId: number; message: string }> }> {
  const key = input.periodKey ?? `sem:${input.semesterId}:prog:${input.programId ?? 'all'}:coh:${input.cohortId ?? 'all'}`;
  const claimed = await claimJob('finance-bulk-assessment', key);
  if (!claimed) return { claimed: false, generated: 0, errors: [] };

  const students = await sequelize.query<{ studentUserId: number }>(
    `SELECT student_user_id AS studentUserId
     FROM student_admission_records
     WHERE status = 'ACTIVE'
       ${input.programId ? 'AND program_id = :programId' : ''}
       ${input.cohortId ? 'AND cohort_id = :cohortId' : ''}`,
    {
      replacements: {
        ...(input.programId ? { programId: input.programId } : {}),
        ...(input.cohortId ? { cohortId: input.cohortId } : {}),
      },
      type: QueryTypes.SELECT,
    },
  );

  let generated = 0;
  const errors: Array<{ studentUserId: number; message: string }> = [];
  for (const s of students) {
    try {
      await generateStudentSemesterAssessment({
        studentUserId: Number(s.studentUserId),
        semesterId: input.semesterId,
        actorId: input.actorId ?? null,
      });
      generated += 1;
    } catch (err) {
      errors.push({ studentUserId: Number(s.studentUserId), message: err instanceof Error ? err.message : 'Failed' });
    }
  }
  return { claimed: true, generated, errors };
}

export async function adjustAssessmentForRegistration(input: {
  studentUserId: number;
  semesterId: number;
  registrationId: number;
  action: 'ADD' | 'DROP';
  amount: number;
  description?: string;
  actorId?: number | null;
  transaction?: Transaction;
}) {
  const key = `reg-adj:${input.registrationId}:${input.action}`;
  const desc = input.description ?? `Course ${input.action.toLowerCase()} adjustment (Registration #${input.registrationId})`;
  if (input.action === 'ADD') {
    return postCharge({
      studentUserId: input.studentUserId,
      semesterId: input.semesterId,
      amount: input.amount,
      referenceType: 'COURSE_REGISTRATION',
      referenceId: input.registrationId,
      description: desc,
      idempotencyKey: key,
      postedBy: input.actorId ?? null,
      transaction: input.transaction,
    });
  }
  return postCredit({
    studentUserId: input.studentUserId,
    semesterId: input.semesterId,
    entryType: 'ADJUSTMENT',
    amount: input.amount,
    referenceType: 'COURSE_REGISTRATION',
    referenceId: input.registrationId,
    description: desc,
    idempotencyKey: key,
    postedBy: input.actorId ?? null,
    transaction: input.transaction,
  });
}
