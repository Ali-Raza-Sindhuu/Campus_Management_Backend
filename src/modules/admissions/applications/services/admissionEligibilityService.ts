import { QueryTypes, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { AcademicRecord, AdmissionApplication, AdmissionSession, Program, ProgramAdmissionSession } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionEligibilityEvaluation, AdmissionEligibilityRule, AdmissionEligibilityRuleSet } from '../models/admissionRules.js';
import { AdmissionApplicationPreference } from '../models/admissionApplications.js';

export class AdmissionEligibilityError extends Error {
  constructor(message: string, public status: number, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export const educationLevels = ['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC'] as const;
export const eligibilityRuleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('MIN_EDUCATION_LEVEL'), parameters: z.object({ minimumLevel: z.enum(educationLevels) }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('MIN_PERCENTAGE'), parameters: z.object({ minimum: z.number().min(0).max(100), qualificationLevel: z.enum(educationLevels).optional() }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('MIN_CGPA'), parameters: z.object({ minimum: z.number().min(0).max(4), qualificationLevel: z.enum(educationLevels).optional() }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('REQUIRED_SUBJECTS'), parameters: z.object({ subjects: z.array(z.string().trim().min(1).max(80)).min(1).max(50) }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('MINIMUM_AGE'), parameters: z.object({ years: z.number().int().min(1).max(120), asOfDate: z.string().date() }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('MAXIMUM_AGE'), parameters: z.object({ years: z.number().int().min(1).max(120), asOfDate: z.string().date() }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('ENTRY_TEST_REQUIRED'), parameters: z.object({}).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
  z.object({ type: z.literal('MIN_TEST_SCORE'), parameters: z.object({ minimumPercentage: z.number().min(0).max(100) }).strict(), anyOfGroup: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).optional() }).strict(),
]);
export const eligibilitySampleSchema = z.object({
  dateOfBirth: z.string().date().nullable().optional(),
  academicRecords: z.array(z.object({
    qualificationLevel: z.string().trim().min(1).max(40),
    passingYear: z.number().int().nullable().default(null),
    percentage: z.number().min(0).max(100).nullable().default(null),
    obtainedMarks: z.number().min(0).nullable().default(null),
    totalMarks: z.number().positive().nullable().default(null),
    cgpa: z.number().min(0).max(4).nullable().default(null),
    subjects: z.array(z.string().trim().min(1).max(80)).default([]),
  }).strict()).default([]),
  entryTests: z.array(z.object({
    score: z.number().min(0),
    maximumScore: z.number().positive(),
  }).strict()).default([]),
}).strict();

export type EligibilityRuleInput = z.infer<typeof eligibilityRuleSchema>;
export interface EligibilityApplicationFacts {
  dateOfBirth: string | null;
  academicRecords: Array<{
    qualificationLevel: string;
    passingYear: number | null;
    percentage: number | null;
    obtainedMarks: number | null;
    totalMarks: number | null;
    cgpa: number | null;
    subjects: string[];
  }>;
  entryTests: Array<{ score: number; maximumScore: number }>;
}
export interface EligibilityRuleSetView {
  id: number;
  version: number;
  rules: Array<{ id?: number; type: EligibilityRuleInput['type']; parameters: Record<string, unknown>; anyOfGroup?: string | null }>;
}
export interface EligibilityRuleResult {
  ruleId?: number;
  type: string;
  anyOfGroup: string | null;
  passed: boolean;
  message: string;
}

const educationRank: Record<string, number> = {
  MATRIC: 1,
  INTERMEDIATE: 2,
  DIPLOMA: 3,
  BACHELOR: 4,
  MASTER: 5,
  MPHIL: 6,
  PHD: 7,
  POST_DOC: 8,
};

function normalizedLevel(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]+/g, '_');
}

function percentageOf(record: EligibilityApplicationFacts['academicRecords'][number]): number | null {
  if (record.percentage != null && Number.isFinite(record.percentage)) return record.percentage;
  if (record.obtainedMarks == null || record.totalMarks == null || record.totalMarks <= 0) return null;
  return record.obtainedMarks / record.totalMarks * 100;
}

function bestRecord<T extends { qualificationLevel: string; passingYear: number | null }>(
  records: T[],
  qualificationLevel?: string,
): T | undefined {
  return records
    .filter((record) => !qualificationLevel || normalizedLevel(record.qualificationLevel) === qualificationLevel)
    .sort((left, right) => (right.passingYear ?? 0) - (left.passingYear ?? 0))[0];
}

function ageOn(dateOfBirth: string | null, asOfDate: string): number | null {
  if (!dateOfBirth || !z.string().date().safeParse(dateOfBirth).success) return null;
  const birth = new Date(`${dateOfBirth}T00:00:00Z`);
  const reference = new Date(`${asOfDate}T00:00:00Z`);
  if (birth > reference) return null;
  let age = reference.getUTCFullYear() - birth.getUTCFullYear();
  if (
    reference.getUTCMonth() < birth.getUTCMonth()
    || (reference.getUTCMonth() === birth.getUTCMonth() && reference.getUTCDate() < birth.getUTCDate())
  ) age -= 1;
  return age;
}

function evaluateRule(facts: EligibilityApplicationFacts, rule: EligibilityRuleSetView['rules'][number]): EligibilityRuleResult {
  const parameters = rule.parameters;
  const level = typeof parameters.qualificationLevel === 'string' ? parameters.qualificationLevel : undefined;
  switch (rule.type) {
    case 'MIN_EDUCATION_LEVEL': {
      const requiredLevel = String(parameters.minimumLevel);
      const highestRank = Math.max(0, ...facts.academicRecords.map((record) => educationRank[normalizedLevel(record.qualificationLevel)] ?? 0));
      const passed = highestRank >= (educationRank[requiredLevel] ?? Number.POSITIVE_INFINITY);
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: passed ? `Education level meets the minimum ${requiredLevel}.` : `Education records do not meet the minimum ${requiredLevel}.` };
    }
    case 'MIN_PERCENTAGE': {
      const record = bestRecord(facts.academicRecords, level);
      const percentage = record ? percentageOf(record) : null;
      const minimum = Number(parameters.minimum);
      const passed = percentage != null && percentage >= minimum;
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: percentage == null ? 'No matching education percentage is available.' : `Education percentage ${percentage.toFixed(2)}% ${passed ? 'meets' : 'is below'} the required ${minimum}%.` };
    }
    case 'MIN_CGPA': {
      const record = bestRecord(facts.academicRecords.filter((item) => item.cgpa != null), level);
      const cgpa = record?.cgpa ?? null;
      const minimum = Number(parameters.minimum);
      const passed = cgpa != null && cgpa >= minimum;
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: cgpa == null ? 'No matching CGPA is available.' : `CGPA ${cgpa.toFixed(2)} ${passed ? 'meets' : 'is below'} the required ${minimum.toFixed(2)}.` };
    }
    case 'REQUIRED_SUBJECTS': {
      const available = new Set(facts.academicRecords.flatMap((record) => record.subjects).map((subject) => subject.trim().toLocaleLowerCase()));
      const missing = (parameters.subjects as string[]).filter((subject) => !available.has(subject.trim().toLocaleLowerCase()));
      const passed = missing.length === 0;
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: passed ? 'All required subjects are present.' : `Required subjects missing: ${missing.join(', ')}.` };
    }
    case 'MINIMUM_AGE':
    case 'MAXIMUM_AGE': {
      const age = ageOn(facts.dateOfBirth, String(parameters.asOfDate));
      const years = Number(parameters.years);
      const passed = age != null && (rule.type === 'MINIMUM_AGE' ? age >= years : age <= years);
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: age == null ? 'A valid date of birth is required for the age check.' : `Age ${age} ${passed ? 'satisfies' : 'does not satisfy'} the ${rule.type === 'MINIMUM_AGE' ? 'minimum' : 'maximum'} of ${years} on ${String(parameters.asOfDate)}.` };
    }
    case 'ENTRY_TEST_REQUIRED': {
      const passed = facts.entryTests.some((test) => test.maximumScore > 0 && test.score >= 0);
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: passed ? 'A completed entry-test score is available.' : 'A completed entry-test score is required.' };
    }
    case 'MIN_TEST_SCORE': {
      const score = Math.max(-1, ...facts.entryTests.map((test) => test.maximumScore > 0 ? test.score / test.maximumScore * 100 : -1));
      const minimum = Number(parameters.minimumPercentage);
      const passed = score >= minimum;
      return { ruleId: rule.id, type: rule.type, anyOfGroup: rule.anyOfGroup ?? null, passed, message: score < 0 ? 'No completed entry-test score is available.' : `Best entry-test score ${score.toFixed(2)}% ${passed ? 'meets' : 'is below'} the required ${minimum}%.` };
    }
  }
}

export function evaluateEligibility(application: EligibilityApplicationFacts, ruleSet: EligibilityRuleSetView) {
  const rules = ruleSet.rules.map((rule) => evaluateRule(application, rule));
  const grouped = new Map<string, EligibilityRuleResult[]>();
  const standalone = rules.filter((rule) => !rule.anyOfGroup);
  for (const rule of rules) {
    if (!rule.anyOfGroup) continue;
    grouped.set(rule.anyOfGroup, [...(grouped.get(rule.anyOfGroup) ?? []), rule]);
  }
  const anyOfGroups = [...grouped.entries()].map(([groupId, groupRules]) => ({
    groupId,
    passed: groupRules.some((rule) => rule.passed),
    ruleIds: groupRules.map((rule) => rule.ruleId).filter((id): id is number => id != null),
  }));
  const passed = rules.length > 0
    && standalone.every((rule) => rule.passed)
    && anyOfGroups.every((group) => group.passed);
  return {
    ruleSetId: ruleSet.id,
    version: ruleSet.version,
    passed,
    rules,
    anyOfGroups,
    message: passed ? 'Eligibility requirements are satisfied.' : 'One or more eligibility requirements are not satisfied.',
  };
}

async function assertProgramScope(cycleId: number, programId: number, transaction: Transaction, lock = false): Promise<void> {
  const [cycle, program, seat] = await Promise.all([
    AdmissionSession.findByPk(cycleId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) }),
    Program.findByPk(programId, { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) }),
    ProgramAdmissionSession.findOne({ where: { admissionSessionId: cycleId, programId }, transaction }),
  ]);
  if (!cycle) throw new AdmissionEligibilityError('Admission cycle not found.', 404);
  if (!program) throw new AdmissionEligibilityError('Program not found.', 404);
  if (!seat) throw new AdmissionEligibilityError('The program has no seat configuration in this cycle.', 422, [{ field: 'programId', message: 'Configure program seats before adding eligibility rules.' }]);
}

async function rulesFor(ruleSetId: number, transaction?: Transaction) {
  return AdmissionEligibilityRule.findAll({ where: { ruleSetId }, order: [['sequence', 'ASC']], transaction });
}

async function latestRuleSet(cycleId: number, programId: number, transaction?: Transaction, lock = false) {
  return AdmissionEligibilityRuleSet.findOne({
    where: { cycleId, programId },
    order: [['version', 'DESC']],
    transaction,
    ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
}

async function ruleSetLocked(ruleSet: AdmissionEligibilityRuleSet, transaction: Transaction): Promise<boolean> {
  if (ruleSet.lockedAt) return true;
  return (await AdmissionEligibilityEvaluation.count({ where: { ruleSetId: ruleSet.id }, transaction })) > 0;
}

function validateAnyOfGroups(rules: EligibilityRuleInput[]): void {
  const counts = new Map<string, number>();
  for (const rule of rules) {
    if (rule.anyOfGroup) counts.set(rule.anyOfGroup, (counts.get(rule.anyOfGroup) ?? 0) + 1);
  }
  const invalid = [...counts.entries()].filter(([, count]) => count < 2);
  if (invalid.length) throw new AdmissionEligibilityError('Any-of groups require at least two rules.', 422, invalid.map(([group]) => ({ field: 'rules.anyOfGroup', group, message: 'Add at least two rules to each any-of group.' })));
}

export async function createEligibilityRuleSet(input: { cycleId: number; programId: number; name: string; description?: string | null }, actorId: number | null, transaction: Transaction) {
  await assertProgramScope(input.cycleId, input.programId, transaction, true);
  const existing = await AdmissionEligibilityRuleSet.findOne({ where: { cycleId: input.cycleId, programId: input.programId }, transaction, lock: transaction.LOCK.UPDATE });
  if (existing) throw new AdmissionEligibilityError('An eligibility rule set already exists for this program and cycle.', 409);
  const ruleSet = await AdmissionEligibilityRuleSet.create({
    cycleId: input.cycleId,
    programId: input.programId,
    version: 1,
    name: input.name,
    description: input.description ?? null,
    lockedAt: null,
    createdBy: actorId,
    updatedBy: actorId,
  }, { transaction });
  await audit(actorId, 'ADMISSION_ELIGIBILITY_RULE_SET_CREATED', 'AdmissionEligibilityRuleSet', ruleSet.id, { cycleId: input.cycleId, programId: input.programId, version: 1 }, transaction);
  return ruleSet;
}

export async function listEligibilityRuleSets(cycleId: number, programId: number, transaction?: Transaction) {
  return AdmissionEligibilityRuleSet.findAll({
    where: { cycleId, programId },
    include: [{ model: AdmissionEligibilityRule, as: 'rules', separate: true, order: [['sequence', 'ASC']] }],
    order: [['version', 'DESC']],
    transaction,
  });
}

export async function getEligibilityRuleSet(id: number, transaction?: Transaction) {
  const ruleSet = await AdmissionEligibilityRuleSet.findByPk(id, {
    include: [{ model: AdmissionEligibilityRule, as: 'rules', separate: true, order: [['sequence', 'ASC']] }],
    transaction,
  });
  if (!ruleSet) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  return ruleSet;
}

export async function updateEligibilityRuleSet(id: number, input: { name?: string; description?: string | null }, actorId: number | null, transaction: Transaction) {
  const ruleSet = await AdmissionEligibilityRuleSet.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!ruleSet) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  if (await ruleSetLocked(ruleSet, transaction)) throw new AdmissionEligibilityError('This rule-set version is locked; create a new version to change it.', 409);
  await ruleSet.update({ ...input, updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_ELIGIBILITY_RULE_SET_UPDATED', 'AdmissionEligibilityRuleSet', id, { changedFields: Object.keys(input) }, transaction);
  return ruleSet;
}

export async function replaceEligibilityRules(id: number, input: EligibilityRuleInput[], actorId: number | null, transaction: Transaction) {
  const ruleSet = await AdmissionEligibilityRuleSet.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!ruleSet) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  if (await ruleSetLocked(ruleSet, transaction)) throw new AdmissionEligibilityError('This rule-set version is locked; create a new version to change its rules.', 409);
  validateAnyOfGroups(input);
  await AdmissionEligibilityRule.destroy({ where: { ruleSetId: id }, transaction });
  const rules = [];
  for (const [index, rule] of input.entries()) {
    rules.push(await AdmissionEligibilityRule.create({
      ruleSetId: id,
      type: rule.type,
      parameters: rule.parameters,
      anyOfGroup: rule.anyOfGroup ?? null,
      sequence: index + 1,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction }));
  }
  await ruleSet.update({ updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_ELIGIBILITY_RULES_REPLACED', 'AdmissionEligibilityRuleSet', id, { ruleCount: rules.length }, transaction);
  return rules;
}

export async function deleteEligibilityRuleSet(id: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const ruleSet = await AdmissionEligibilityRuleSet.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!ruleSet) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  if (await ruleSetLocked(ruleSet, transaction)) throw new AdmissionEligibilityError('A rule-set version used by an application cannot be deleted.', 409);
  await ruleSet.destroy({ transaction });
  await audit(actorId, 'ADMISSION_ELIGIBILITY_RULE_SET_DELETED', 'AdmissionEligibilityRuleSet', id, { version: ruleSet.version }, transaction);
}

export async function createEligibilityRuleSetVersion(id: number, actorId: number | null, transaction: Transaction) {
  const existing = await AdmissionEligibilityRuleSet.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!existing) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  await assertProgramScope(existing.cycleId, existing.programId, transaction, true);
  const current = await latestRuleSet(existing.cycleId, existing.programId, transaction, true);
  if (!current) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  if (current.id !== existing.id) throw new AdmissionEligibilityError('Create a version from the latest rule set only.', 409);
  const previousRules = await rulesFor(existing.id, transaction);
  const next = await AdmissionEligibilityRuleSet.create({
    cycleId: existing.cycleId,
    programId: existing.programId,
    version: existing.version + 1,
    name: existing.name,
    description: existing.description,
    lockedAt: null,
    createdBy: actorId,
    updatedBy: actorId,
  }, { transaction });
  for (const [index, rule] of previousRules.entries()) {
    await AdmissionEligibilityRule.create({
      ruleSetId: next.id,
      type: rule.type,
      parameters: rule.parameters,
      anyOfGroup: rule.anyOfGroup,
      sequence: index + 1,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
  }
  await audit(actorId, 'ADMISSION_ELIGIBILITY_RULE_SET_VERSION_CREATED', 'AdmissionEligibilityRuleSet', next.id, { sourceRuleSetId: existing.id, version: next.version }, transaction);
  return getEligibilityRuleSet(next.id, transaction);
}

function recordFacts(records: AcademicRecord[]): EligibilityApplicationFacts['academicRecords'] {
  return records.map((record) => ({
    qualificationLevel: String(record.get('qualificationLevel') ?? ''),
    passingYear: record.get('passingYear') == null ? null : Number(record.get('passingYear')),
    percentage: record.get('percentage') == null ? null : Number(record.get('percentage')),
    obtainedMarks: record.get('obtainedMarks') == null ? null : Number(record.get('obtainedMarks')),
    totalMarks: record.get('totalMarks') == null ? null : Number(record.get('totalMarks')),
    cgpa: record.get('cgpa') == null ? null : Number(record.get('cgpa')),
    subjects: Array.isArray(record.get('subjects')) ? (record.get('subjects') as string[]) : [],
  }));
}

export async function previewApplicantEligibility(
  cycleId: number,
  programId: number,
  facts: EligibilityApplicationFacts,
  transaction?: Transaction,
) {
  const ruleSet = await latestRuleSet(cycleId, programId, transaction);
  if (!ruleSet) return { configured: false as const, outcome: 'UNCONFIGURED' as const, ruleSetId: null, version: null, result: null };
  const rules = await rulesFor(ruleSet.id, transaction);
  const result = evaluateEligibility(facts, {
    id: ruleSet.id,
    version: ruleSet.version,
    rules: rules.map((rule) => ({
      id: rule.id,
      type: rule.type as EligibilityRuleInput['type'],
      parameters: rule.parameters,
      anyOfGroup: rule.anyOfGroup,
    })),
  });
  return {
    configured: true as const,
    outcome: result.passed ? 'PASS' as const : 'FAIL' as const,
    ruleSetId: ruleSet.id,
    version: ruleSet.version,
    result,
  };
}

async function entryTestFacts(applicationId: number, programAdmissionSessionId: number, transaction: Transaction) {
  const rows = await sequelize.query<{ score: number; maximumScore: number }>(
    `SELECT candidate.score AS score, test.maximum_score AS maximumScore
     FROM admission_test_candidates candidate
     JOIN admission_tests test ON test.id = candidate.test_id
     WHERE candidate.application_id = :applicationId
       AND test.program_admission_session_id = :programAdmissionSessionId
       AND candidate.attendance_status = 'PRESENT'
       AND candidate.score IS NOT NULL
       AND candidate.score >= 0
       AND candidate.score <= test.maximum_score
       AND test.maximum_score > 0
       AND test.status = 'COMPLETED'
     ORDER BY test.scheduled_at DESC, candidate.id DESC`,
    { replacements: { applicationId, programAdmissionSessionId }, type: QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => ({ score: Number(row.score), maximumScore: Number(row.maximumScore) }));
}

export async function evaluateApplicationEligibility(
  applicationId: number,
  actorId: number | null,
  transaction: Transaction,
  programOfferingId?: number,
) {
  const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionEligibilityError('Application not found.', 404);
  const offeringId = programOfferingId ?? application.programAdmissionSessionId;
  const preference = await AdmissionApplicationPreference.findOne({
    where: { applicationId, programAdmissionSessionId: offeringId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!preference && offeringId !== application.programAdmissionSessionId) {
    throw new AdmissionEligibilityError('The selected program is not an application preference.', 422, [{ field: 'programOfferingId', message: "Select one of this application's program preferences." }]);
  }
  const offering = await ProgramAdmissionSession.findByPk(offeringId, { transaction });
  if (!offering || offering.admissionSessionId !== application.admissionSessionId) {
    throw new AdmissionEligibilityError('Application program and cycle do not match.', 409);
  }
  await Program.findByPk(offering.programId, { transaction, lock: transaction.LOCK.UPDATE });
  const ruleSet = await latestRuleSet(application.admissionSessionId, offering.programId, transaction, true);
  if (!ruleSet) throw new AdmissionEligibilityError('No eligibility rule set is configured for this application.', 409, [{ field: 'ruleSet', message: 'Configure a rule set for the application cycle and program first.' }]);
  const rules = await rulesFor(ruleSet.id, transaction);
  const records = await AcademicRecord.findAll({ where: { applicationId }, transaction, lock: transaction.LOCK.UPDATE });
  const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  const facts: EligibilityApplicationFacts = {
    dateOfBirth: typeof profile.dateOfBirth === 'string' ? profile.dateOfBirth : null,
    academicRecords: recordFacts(records),
    entryTests: await entryTestFacts(applicationId, offering.id, transaction),
  };
  const result = evaluateEligibility(facts, {
    id: ruleSet.id,
    version: ruleSet.version,
    rules: rules.map((rule) => ({
      id: rule.id,
      type: rule.type as EligibilityRuleInput['type'],
      parameters: rule.parameters,
      anyOfGroup: rule.anyOfGroup,
    })),
  });
  const evaluatedAt = new Date();
  const snapshot = {
    applicationId,
    programOfferingId: offering.id,
    ruleSetId: ruleSet.id,
    version: ruleSet.version,
    rules: rules.map((rule) => ({ type: rule.type, parameters: rule.parameters, anyOfGroup: rule.anyOfGroup })),
    result,
  };
  const evaluation = await AdmissionEligibilityEvaluation.create({
    applicationId,
    ruleSetId: ruleSet.id,
    ruleSetVersion: ruleSet.version,
    outcome: result.passed ? 'PASS' : 'FAIL',
    snapshot,
    evaluatedAt,
    evaluatedBy: actorId,
  }, { transaction });
  if (!ruleSet.lockedAt) await ruleSet.update({ lockedAt: evaluatedAt }, { transaction });
  if (preference) await preference.update({ eligibilitySnapshot: snapshot }, { transaction });
  await audit(actorId, 'ADMISSION_ELIGIBILITY_EVALUATED', 'AdmissionEligibilityEvaluation', evaluation.id, {
    applicationId,
    programOfferingId: offering.id,
    ruleSetId: ruleSet.id,
    version: ruleSet.version,
    outcome: evaluation.outcome,
  }, transaction);
  return evaluation;
}

export async function latestApplicationEligibility(applicationId: number, transaction?: Transaction) {
  return AdmissionEligibilityEvaluation.findOne({
    where: { applicationId },
    order: [['evaluatedAt', 'DESC'], ['id', 'DESC']],
    transaction,
  });
}

export async function assertApplicationEligibleForCurrentRules(applicationId: number, transaction: Transaction) {
  const application = await AdmissionApplication.findByPk(applicationId, { transaction });
  if (!application) throw new AdmissionEligibilityError('Application not found.', 404);
  const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction });
  if (!offering) throw new AdmissionEligibilityError('Application program offering not found.', 404);
  const currentRuleSet = await latestRuleSet(application.admissionSessionId, offering.programId, transaction);
  const evaluation = await latestApplicationEligibility(applicationId, transaction);
  if (!currentRuleSet || !evaluation || evaluation.ruleSetId !== currentRuleSet.id) {
    throw new AdmissionEligibilityError('Evaluate this application against the current eligibility rules before marking it eligible.', 409, [{ field: 'eligibility', message: 'A current rule-set evaluation is required.' }]);
  }
  if (evaluation.outcome !== 'PASS') {
    const snapshot = evaluation.snapshot as { result?: { rules?: Array<{ passed: boolean; message: string }> } };
    const errors = snapshot.result?.rules?.filter((rule) => !rule.passed).map((rule) => ({ field: 'eligibility', message: rule.message })) ?? [];
    throw new AdmissionEligibilityError('The application did not pass the current eligibility rules.', 409, errors);
  }
  return evaluation;
}

export async function dryRunEligibility(ruleSetId: number, sample: z.infer<typeof eligibilitySampleSchema>, transaction?: Transaction) {
  const ruleSet = await AdmissionEligibilityRuleSet.findByPk(ruleSetId, { transaction });
  if (!ruleSet) throw new AdmissionEligibilityError('Eligibility rule set not found.', 404);
  const rules = await rulesFor(ruleSetId, transaction);
  return evaluateEligibility({
    dateOfBirth: sample.dateOfBirth ?? null,
    academicRecords: sample.academicRecords,
    entryTests: sample.entryTests,
  }, {
    id: ruleSet.id,
    version: ruleSet.version,
    rules: rules.map((rule) => ({
      id: rule.id,
      type: rule.type as EligibilityRuleInput['type'],
      parameters: rule.parameters,
      anyOfGroup: rule.anyOfGroup,
    })),
  });
}

export async function eligibilityReadinessForCycle(cycleId: number, transaction?: Transaction) {
  const seats = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: cycleId }, attributes: ['programId'], transaction });
  const programIds = [...new Set(seats.map((seat) => seat.programId))];
  const programs = [];
  const blockers: Array<Record<string, unknown>> = [];
  for (const programId of programIds) {
    const ruleSet = await AdmissionEligibilityRuleSet.findOne({ where: { cycleId, programId }, order: [['version', 'DESC']], transaction });
    const ruleCount = ruleSet ? await AdmissionEligibilityRule.count({ where: { ruleSetId: ruleSet.id }, transaction }) : 0;
    const valid = ruleSet != null && ruleCount > 0;
    programs.push({ programId, ruleSetId: ruleSet?.id ?? null, version: ruleSet?.version ?? null, valid });
    if (!valid) blockers.push({ field: 'eligibilityRules', programId, message: 'A non-empty eligibility rule set is required for this program.' });
  }
  if (!programIds.length) blockers.push({ field: 'eligibilityRules', message: 'Configure program seats before eligibility rules.' });
  return { programs, blockers };
}

export async function hasEligibilityEvaluations(ruleSetId: number, transaction?: Transaction): Promise<boolean> {
  const count = await AdmissionEligibilityEvaluation.count({ where: { ruleSetId }, transaction });
  return count > 0;
}
