import { createHash } from 'node:crypto';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionSession, Program, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionQuotaType, ProgramSeatQuota } from '../../student-records/models/admissionManagement.js';
import { AdmissionMeritFormula } from '../models/admissionRules.js';

export class AdmissionMeritFormulaError extends Error {
  constructor(message: string, public status: number, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export const meritComponentTypes = [
  'PREVIOUS_EDUCATION_PERCENTAGE',
  'ENTRY_TEST',
  'INTERVIEW_SCORE',
  'EXTRA_MARKS',
  'COMMITTEE_SCORE',
] as const;
export const tieBreakCriteria = [
  'PREVIOUS_EDUCATION_PERCENTAGE',
  'ENTRY_TEST_PERCENTAGE',
  'INTERVIEW_SCORE',
  'EXTRA_MARKS',
  'COMMITTEE_SCORE',
  'SUBMITTED_AT',
  'APPLICATION_ID',
  'SEEDED_RANDOM',
] as const;
export const meritFormulaSchema = z.object({
  cycleId: z.number().int().positive(),
  programId: z.number().int().positive(),
  quotaTypeId: z.number().int().positive().nullable().optional(),
  components: z.array(z.object({
    type: z.enum(meritComponentTypes),
    weight: z.number().min(0).max(100),
    minimumThreshold: z.number().min(0).max(100).nullable().optional(),
  }).strict()).min(1).max(5),
  tieBreakOrder: z.array(z.enum(tieBreakCriteria)).min(1).max(tieBreakCriteria.length),
  randomSeed: z.string().trim().min(1).max(128),
}).strict();
export const meritFormulaUpdateSchema = meritFormulaSchema.omit({ cycleId: true, programId: true, quotaTypeId: true }).partial().strict();

export const meritPreviewSchema = z.object({
  applicationId: z.number().int().positive().optional(),
  scores: z.object({
    PREVIOUS_EDUCATION_PERCENTAGE: z.number().min(0).max(100).optional(),
    ENTRY_TEST: z.object({ score: z.number().min(0), maximumScore: z.number().positive() }).strict().optional(),
    INTERVIEW_SCORE: z.object({ score: z.number().min(0), maximumScore: z.number().positive() }).strict().optional(),
    EXTRA_MARKS: z.object({ score: z.number().min(0), maximumScore: z.number().positive() }).strict().optional(),
    COMMITTEE_SCORE: z.number().min(0).max(100).optional(),
  }).strict(),
  submittedAt: z.string().datetime().optional(),
}).strict();

export type MeritFormulaInput = z.infer<typeof meritFormulaSchema>;
export type MeritFormulaUpdate = z.infer<typeof meritFormulaUpdateSchema>;
export type MeritPreviewInput = z.infer<typeof meritPreviewSchema>;

export function validateMeritFormula(input: Pick<MeritFormulaInput, 'components' | 'tieBreakOrder' | 'randomSeed'>): void {
  const errors: Array<Record<string, unknown>> = [];
  const componentTypes = input.components.map((component) => component.type);
  const duplicates = componentTypes.filter((type, index) => componentTypes.indexOf(type) !== index);
  if (duplicates.length) errors.push({ field: 'components', message: `Component types must be unique: ${[...new Set(duplicates)].join(', ')}.` });
  const totalWeight = input.components.reduce((total, component) => total + component.weight, 0);
  if (Math.abs(totalWeight - 100) > 0.0001) errors.push({ field: 'components', message: `Component weights must total 100; received ${totalWeight}.` });
  const tieBreak = input.tieBreakOrder;
  if (new Set(tieBreak).size !== tieBreak.length) errors.push({ field: 'tieBreakOrder', message: 'Tie-break criteria must not repeat.' });
  if (tieBreak[tieBreak.length - 1] !== 'SEEDED_RANDOM') errors.push({ field: 'tieBreakOrder', message: 'Tie-break order must end with SEEDED_RANDOM.' });
  if (tieBreak.slice(0, -1).includes('SEEDED_RANDOM')) errors.push({ field: 'tieBreakOrder', message: 'SEEDED_RANDOM may appear only as the final criterion.' });
  if (errors.length) throw new AdmissionMeritFormulaError('Merit formula is invalid.', 422, errors);
}

export function seededTieBreakKey(seed: string, applicationId: number): string {
  return createHash('sha256').update(`${seed}:${applicationId}`).digest('hex');
}

function normalizedScore(type: typeof meritComponentTypes[number], value: number | { score: number; maximumScore: number } | undefined): number | null {
  if (value === undefined) return null;
  if (type === 'PREVIOUS_EDUCATION_PERCENTAGE' || type === 'COMMITTEE_SCORE') return typeof value === 'number' ? value : null;
  if (typeof value === 'number' || value.maximumScore <= 0 || value.score < 0 || value.score > value.maximumScore) return null;
  return value.score / value.maximumScore * 100;
}

export function previewMeritFormula(formula: Pick<MeritFormulaInput, 'components' | 'tieBreakOrder' | 'randomSeed'>, sample: MeritPreviewInput) {
  validateMeritFormula(formula);
  const breakdown = formula.components.map((component) => {
    const raw = sample.scores[component.type];
    const normalized = normalizedScore(component.type, raw as number | { score: number; maximumScore: number } | undefined);
    if (normalized == null) {
      throw new AdmissionMeritFormulaError(`A valid ${component.type} score is required for preview.`, 422, [{ field: `scores.${component.type}`, message: 'Provide a score and, except for previous education percentage, its maximum score.' }]);
    }
    return {
      type: component.type,
      rawScore: typeof raw === 'number' ? raw : raw?.score,
      maximumScore: typeof raw === 'number' ? 100 : raw?.maximumScore,
      normalizedPercentage: Number(normalized.toFixed(4)),
      weight: component.weight,
      weightedScore: Number((normalized * component.weight / 100).toFixed(4)),
      meetsMinimumThreshold: component.minimumThreshold == null || normalized >= component.minimumThreshold,
    };
  });
  const score = Number(breakdown.reduce((total, component) => total + component.weightedScore, 0).toFixed(4));
  const tieBreakValues: Record<string, string | number | null> = {};
  for (const criterion of formula.tieBreakOrder) {
    if (criterion === 'SEEDED_RANDOM') {
      tieBreakValues[criterion] = sample.applicationId == null ? null : seededTieBreakKey(formula.randomSeed, sample.applicationId);
    } else if (criterion === 'APPLICATION_ID') {
      tieBreakValues[criterion] = sample.applicationId ?? null;
    } else if (criterion === 'SUBMITTED_AT') {
      tieBreakValues[criterion] = sample.submittedAt ?? null;
    } else {
      const component = breakdown.find((item) => item.type === criterion || `${item.type}_PERCENTAGE` === criterion);
      tieBreakValues[criterion] = component?.normalizedPercentage ?? null;
    }
  }
  return {
    score,
    eligibleByComponentThresholds: breakdown.every((component) => component.meetsMinimumThreshold),
    breakdown,
    tieBreakOrder: formula.tieBreakOrder,
    tieBreakValues,
  };
}

function scopeKey(quotaTypeId: number | null): string {
  return quotaTypeId == null ? 'ALL' : `QUOTA_${quotaTypeId}`;
}

async function assertFormulaScope(cycleId: number, programId: number, quotaTypeId: number | null, transaction: Transaction, lock = false): Promise<void> {
  const [cycle, program, seats] = await Promise.all([
    AdmissionSession.findByPk(cycleId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) }),
    Program.findByPk(programId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) }),
    ProgramAdmissionSession.findAll({ where: { admissionSessionId: cycleId, programId }, attributes: ['id'], transaction }),
  ]);
  if (!cycle) throw new AdmissionMeritFormulaError('Admission cycle not found.', 404);
  if (!program) throw new AdmissionMeritFormulaError('Program not found.', 404);
  if (!seats.length) throw new AdmissionMeritFormulaError('The program has no seat configuration in this cycle.', 422, [{ field: 'programId', message: 'Configure program seats before adding a merit formula.' }]);
  if (quotaTypeId != null) {
    const quotaType = await AdmissionQuotaType.findByPk(quotaTypeId, { transaction });
    if (!quotaType || !quotaType.isActive) throw new AdmissionMeritFormulaError('Quota type not found or inactive.', 422, [{ field: 'quotaTypeId', message: 'Select an active quota type.' }]);
    const quota = await ProgramSeatQuota.count({
      where: { programAdmissionSessionId: { [Op.in]: seats.map((seat) => seat.id) }, quotaTypeId },
      transaction,
    });
    if (!quota) throw new AdmissionMeritFormulaError('The quota is not configured for this program in the cycle.', 422, [{ field: 'quotaTypeId', message: 'Select a quota configured in this cycle and program.' }]);
  }
}

async function hasMeritRun(cycleId: number, programId: number, transaction?: Transaction): Promise<boolean> {
  const rows = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM admission_merit_runs merit
     LEFT JOIN program_admission_sessions offering ON offering.id = merit.program_offering_id
     WHERE merit.cycle_id = :cycleId
       AND (merit.scope_type = 'ALL_PROGRAMS' OR offering.program_id = :programId)`,
    { replacements: { cycleId, programId }, type: QueryTypes.SELECT, transaction },
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

async function assertFormulaUnlocked(formula: AdmissionMeritFormula, transaction: Transaction): Promise<void> {
  if (formula.lockedAt || await hasMeritRun(formula.cycleId, formula.programId, transaction)) {
    throw new AdmissionMeritFormulaError('This merit formula is locked because a merit run exists for this program and cycle.', 409);
  }
}

export async function listMeritFormulas(input: { cycleId?: number; programId?: number; quotaTypeId?: number; page: number; pageSize: number; transaction?: Transaction }) {
  const where: Record<string, unknown> = {};
  if (input.cycleId) where.cycleId = input.cycleId;
  if (input.programId) where.programId = input.programId;
  if (input.quotaTypeId) where.quotaTypeId = input.quotaTypeId;
  const result = await AdmissionMeritFormula.findAndCountAll({
    where,
    include: [{ model: AdmissionQuotaType, as: 'quotaType', attributes: ['id', 'code', 'name'] }],
    order: [['cycleId', 'DESC'], ['programId', 'ASC'], ['quotaTypeId', 'ASC'], ['id', 'ASC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
    transaction: input.transaction,
  });
  const rows = await Promise.all(result.rows.map(async (formula) => ({
    ...formula.toJSON(),
    locked: Boolean(formula.lockedAt) || await hasMeritRun(formula.cycleId, formula.programId, input.transaction),
  })));
  return { data: rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function getMeritFormula(id: number, transaction?: Transaction) {
  const formula = await AdmissionMeritFormula.findByPk(id, {
    include: [{ model: AdmissionQuotaType, as: 'quotaType', attributes: ['id', 'code', 'name'] }],
    transaction,
  });
  if (!formula) throw new AdmissionMeritFormulaError('Merit formula not found.', 404);
  return { ...formula.toJSON(), locked: Boolean(formula.lockedAt) || await hasMeritRun(formula.cycleId, formula.programId, transaction) };
}

export async function createMeritFormula(input: MeritFormulaInput, actorId: number | null, transaction: Transaction) {
  validateMeritFormula(input);
  const quotaTypeId = input.quotaTypeId ?? null;
  await assertFormulaScope(input.cycleId, input.programId, quotaTypeId, transaction, true);
  if (await hasMeritRun(input.cycleId, input.programId, transaction)) {
    throw new AdmissionMeritFormulaError('A merit formula cannot be added after a merit run exists for this program and cycle.', 409);
  }
  const existing = await AdmissionMeritFormula.findOne({
    where: { cycleId: input.cycleId, programId: input.programId, scopeKey: scopeKey(quotaTypeId) },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (existing) throw new AdmissionMeritFormulaError('A merit formula already exists for this program and quota scope.', 409);
  const formula = await AdmissionMeritFormula.create({
    cycleId: input.cycleId,
    programId: input.programId,
    quotaTypeId,
    scopeKey: scopeKey(quotaTypeId),
    components: input.components,
    tieBreakOrder: input.tieBreakOrder,
    randomSeed: input.randomSeed,
    lockedAt: null,
    createdBy: actorId,
    updatedBy: actorId,
  }, { transaction });
  await audit(actorId, 'ADMISSION_MERIT_FORMULA_CREATED', 'AdmissionMeritFormula', formula.id, { cycleId: input.cycleId, programId: input.programId, quotaTypeId }, transaction);
  return formula;
}

export async function updateMeritFormula(id: number, input: MeritFormulaUpdate, actorId: number | null, transaction: Transaction) {
  const formula = await AdmissionMeritFormula.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!formula) throw new AdmissionMeritFormulaError('Merit formula not found.', 404);
  await assertFormulaUnlocked(formula, transaction);
  const merged = {
    components: input.components ?? formula.components as MeritFormulaInput['components'],
    tieBreakOrder: (input.tieBreakOrder ?? formula.tieBreakOrder) as MeritFormulaInput['tieBreakOrder'],
    randomSeed: input.randomSeed ?? formula.randomSeed,
  };
  validateMeritFormula(merged);
  await formula.update({ ...merged, updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_MERIT_FORMULA_UPDATED', 'AdmissionMeritFormula', id, { changedFields: Object.keys(input) }, transaction);
  return formula;
}

export async function deleteMeritFormula(id: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const formula = await AdmissionMeritFormula.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!formula) throw new AdmissionMeritFormulaError('Merit formula not found.', 404);
  await assertFormulaUnlocked(formula, transaction);
  await formula.destroy({ transaction });
  await audit(actorId, 'ADMISSION_MERIT_FORMULA_DELETED', 'AdmissionMeritFormula', id, { cycleId: formula.cycleId, programId: formula.programId }, transaction);
}

export async function meritFormulaReadinessForCycle(cycleId: number, transaction?: Transaction) {
  const seats = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: cycleId }, attributes: ['id', 'programId'], transaction });
  const programs = [...new Set(seats.map((seat) => seat.programId))];
  const details = [];
  const blockers: Array<Record<string, unknown>> = [];
  for (const programId of programs) {
    const formulas = await AdmissionMeritFormula.findAll({ where: { cycleId, programId }, transaction });
    const generic = formulas.find((formula) => formula.quotaTypeId == null && formulaIsValid(formula));
    const programSeats = seats.filter((seat) => seat.programId === programId);
    const quotaRows = programSeats.length
      ? await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: { [Op.in]: programSeats.map((seat) => seat.id) }, seats: { [Op.gt]: 0 } }, transaction })
      : [];
    const quotaIds = [...new Set(quotaRows.map((quota) => quota.quotaTypeId))];
    const missingQuotaIds = generic ? [] : quotaIds.filter((quotaId) => !formulas.some((formula) => formula.quotaTypeId === quotaId && formulaIsValid(formula)));
    const valid = Boolean(generic) || (quotaIds.length > 0 && missingQuotaIds.length === 0);
    details.push({ programId, valid, genericFormulaId: generic?.id ?? null, missingQuotaTypeIds: missingQuotaIds });
    if (!valid) blockers.push({ field: 'meritFormula', programId, missingQuotaTypeIds: missingQuotaIds, message: 'Configure a valid general merit formula or a formula for each quota with seats.' });
  }
  if (!programs.length) blockers.push({ field: 'meritFormula', message: 'Configure program seats before merit formulas.' });
  return { programs: details, blockers };
}

function formulaIsValid(formula: AdmissionMeritFormula): boolean {
  try {
    validateMeritFormula({
      components: formula.components as MeritFormulaInput['components'],
      tieBreakOrder: formula.tieBreakOrder as MeritFormulaInput['tieBreakOrder'],
      randomSeed: formula.randomSeed,
    });
    return true;
  } catch (error) {
    if (error instanceof AdmissionMeritFormulaError && error.status === 422) {
    return false;
    }
    throw error;
  }
}
