import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { ScholarshipAward, ScholarshipScheme } from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';

export class ScholarshipAidError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export interface ScholarshipSchemeInput {
  code: string;
  name: string;
  typeCode: string;
  description?: string | null;
  fundingSource?: 'UNIVERSITY' | 'HEC' | 'GOVERNMENT' | 'DONOR' | 'SPONSOR';
  sponsorId?: number | null;
  benefitType: 'PERCENT' | 'FIXED_AMOUNT' | 'FULL';
  benefitValue?: number | null;
  maxBenefitValue?: number | null;
  currency?: string;
  appliesToCategories?: string[] | null;
  applicantTypes?: string[] | null;
  degreeAwardLevels?: string[] | null;
  programIds?: number[] | null;
  eligibility?: Record<string, unknown> | null;
  requiresApplication?: boolean;
  autoAward?: boolean;
  durationType?: 'ONE_TIME' | 'FIRST_SEMESTER' | 'STANDARD_DURATION' | 'ACADEMIC_YEAR_RENEWABLE';
  durationSemesters?: number | null;
  continuation?: Record<string, unknown> | null;
  isStackable?: boolean;
  exclusivityGroup?: string | null;
  maxCombinedPercent?: number;
  seatsPerScope?: number | null;
  seatScope?: 'NONE' | 'PER_PROGRAMME' | 'PER_SESSION' | 'PER_PROGRAMME_SESSION';
  applicationStart?: string | null;
  applicationEnd?: string | null;
  approvalTiers?: Array<{ maxPercent: number; role: 'ADMIN' | 'SUPER_ADMIN' }> | null;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  isPublic?: boolean;
  priority?: number;
  totalBudget?: number | null;
  awardsCap?: number | null;
  singleMeritPerStudent?: boolean;
  renewalRules?: Record<string, unknown> | null;
  forfeitureRules?: Record<string, unknown> | null;
}

export function validateScholarshipSchemeConfig(input: ScholarshipSchemeInput): void {
  if (!input.code.trim()) throw new ScholarshipAidError(422, 'Scheme code is required.');
  if (!input.name.trim()) throw new ScholarshipAidError(422, 'Scheme name is required.');
  if (input.totalBudget != null && input.totalBudget < 0) throw new ScholarshipAidError(422, 'Total budget cannot be negative.');
  if (input.awardsCap != null && input.awardsCap < 0) throw new ScholarshipAidError(422, 'Awards cap cannot be negative.');
  if (input.maxCombinedPercent != null && (input.maxCombinedPercent < 0 || input.maxCombinedPercent > 100)) {
    throw new ScholarshipAidError(422, 'Combined percentage must be between 0 and 100.');
  }
  if (input.benefitType === 'PERCENT' && (input.benefitValue == null || input.benefitValue <= 0 || input.benefitValue > 100)) {
    throw new ScholarshipAidError(422, 'Percentage benefits must be greater than 0 and at most 100.');
  }
  if (input.benefitType === 'FIXED_AMOUNT' && (input.benefitValue == null || input.benefitValue <= 0)) {
    throw new ScholarshipAidError(422, 'Fixed amount benefits must be greater than zero.');
  }
  if (input.applicationStart && input.applicationEnd && input.applicationEnd < input.applicationStart) {
    throw new ScholarshipAidError(422, 'Application end date cannot precede the start date.');
  }
  if (input.effectiveFrom && input.effectiveUntil && input.effectiveUntil < input.effectiveFrom) {
    throw new ScholarshipAidError(422, 'Effective end date cannot precede the start date.');
  }
}

export function assertSchemeVersionChangeAllowed(awardCount: number): void {
  if (awardCount > 0) throw new ScholarshipAidError(409, 'Benefits cannot change in place after an award exists. Create a new scheme version.');
}

export function validateScholarshipStacking(input: {
  candidate: { percent: number; isStackable: boolean; exclusivityGroup: string | null };
  existing: Array<{ percent: number; isStackable: boolean; exclusivityGroup: string | null }>;
  maxCombinedPercent: number;
  singleMeritPerStudent: boolean;
  candidateTypeCode: string;
  existingTypeCodes: string[];
}): { allowed: boolean; grantedPercent: number; reasons: string[] } {
  const reasons: string[] = [];
  if (input.singleMeritPerStudent && input.candidateTypeCode === 'MERIT'
    && input.existingTypeCodes.includes('MERIT')) {
    return { allowed: false, grantedPercent: 0, reasons: ['Only one merit scholarship is allowed per student'] };
  }
  if (!input.candidate.isStackable) return { allowed: false, grantedPercent: 0, reasons: ['Candidate scheme is not stackable'] };
  if (input.existing.some((award) => !award.isStackable)) return { allowed: false, grantedPercent: 0, reasons: ['An existing award is not stackable'] };
  if (input.candidate.exclusivityGroup
    && input.existing.some((award) => award.exclusivityGroup === input.candidate.exclusivityGroup)) {
    return { allowed: false, grantedPercent: 0, reasons: ['Candidate belongs to an exclusive stacking group'] };
  }
  const used = input.existing.reduce((total, award) => total + award.percent, 0);
  const room = Math.max(0, Math.min(100, input.maxCombinedPercent) - used);
  const grantedPercent = Math.min(input.candidate.percent, room);
  if (grantedPercent <= 0) reasons.push('No stacking room remains under the combined cap');
  if (grantedPercent < input.candidate.percent) reasons.push(`Candidate benefit reduced to the combined cap of ${input.maxCombinedPercent}%`);
  return { allowed: grantedPercent > 0, grantedPercent, reasons };
}

export async function calculateScholarshipBudget(
  schemeId: number,
  transaction?: Transaction,
): Promise<{ budget: number | null; used: number; remaining: number | null; awardsCap: number | null; awardsUsed: number }> {
  const scheme = await ScholarshipScheme.findByPk(schemeId, { transaction });
  if (!scheme) throw new ScholarshipAidError(404, 'Scholarship scheme not found.');
  const awards = await ScholarshipAward.count({
    where: { schemeId, status: { [Op.in]: ['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED', 'COMPLETED'] } },
    transaction,
  });
  const fixedRows = await sequelize.query<{ amount: number }>(
    `SELECT COALESCE(SUM(COALESCE(computed_amount,0)),0) AS amount
       FROM fee_adjustments
      WHERE status IN ('APPROVED','APPLIED') AND scholarship_award_id IN
       (SELECT id FROM scholarship_awards WHERE scheme_id=:schemeId)`,
    { replacements: { schemeId }, type: QueryTypes.SELECT, transaction },
  );
  const used = Number(fixedRows[0]?.amount ?? 0);
  const budget = scheme.totalBudget == null ? null : Number(scheme.totalBudget);
  return {
    budget,
    used,
    remaining: budget == null ? null : Math.max(0, budget - used),
    awardsCap: scheme.awardsCap == null ? null : Number(scheme.awardsCap),
    awardsUsed: awards,
  };
}

export async function listScholarshipSchemeTypes(): Promise<Array<Record<string, unknown>>> {
  return sequelize.query<Record<string, unknown>>(
    'SELECT id,code,name,is_active AS isActive FROM scholarship_scheme_types WHERE is_active=1 ORDER BY name',
    { type: QueryTypes.SELECT },
  );
}

export async function listAidSchemes(input: { status?: string; typeCode?: string; page: number; pageSize: number }) {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = { limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  if (input.status) { conditions.push('status=:status'); replacements.status = input.status; }
  if (input.typeCode) { conditions.push('type_code=:typeCode'); replacements.typeCode = input.typeCode; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = await sequelize.query<Record<string, unknown>>(
    `SELECT * FROM scholarship_schemes ${where} ORDER BY priority ASC,id DESC LIMIT :limit OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const totals = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM scholarship_schemes ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function createAidScheme(input: ScholarshipSchemeInput, actorId: number | null) {
  validateScholarshipSchemeConfig(input);
  return sequelize.transaction(async (transaction) => {
    const existing = await ScholarshipScheme.findOne({
      where: { code: input.code.trim(), versionNumber: 1 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw new ScholarshipAidError(409, 'A scheme with this code and version already exists.');
    const type = await sequelize.query<{ id: number }>(
      'SELECT id FROM scholarship_scheme_types WHERE code=:code AND is_active=1',
      { replacements: { code: input.typeCode }, type: QueryTypes.SELECT, transaction },
    );
    if (!type[0]) throw new ScholarshipAidError(422, 'Unknown scholarship scheme type.', [{ field: 'typeCode' }]);
    const scheme = await ScholarshipScheme.create({
      code: input.code.trim(),
      name: input.name.trim(),
      description: input.description ?? null,
      category: input.typeCode === 'MERIT' ? 'MERIT' : input.typeCode === 'NEED_BASED' ? 'NEED_BASED' : 'OTHER',
      typeCode: input.typeCode,
      fundingSource: input.fundingSource ?? 'UNIVERSITY',
      sponsorId: input.sponsorId ?? null,
      benefitType: input.benefitType,
      benefitValue: input.benefitValue ?? null,
      maxBenefitValue: input.maxBenefitValue ?? null,
      currency: input.currency ?? 'PKR',
      appliesToCategories: input.appliesToCategories ?? ['TUITION'],
      applicantTypes: input.applicantTypes ?? null,
      degreeAwardLevels: input.degreeAwardLevels ?? null,
      programIds: input.programIds ?? null,
      eligibility: input.eligibility ?? {},
      requiresApplication: input.requiresApplication ?? true,
      autoAward: input.autoAward ?? false,
      durationType: input.durationType ?? 'STANDARD_DURATION',
      durationSemesters: input.durationSemesters ?? null,
      continuation: input.continuation ?? null,
      isStackable: input.isStackable ?? true,
      exclusivityGroup: input.exclusivityGroup ?? null,
      maxCombinedPercent: input.maxCombinedPercent ?? 100,
      seatsPerScope: input.seatsPerScope ?? null,
      seatScope: input.seatScope ?? 'NONE',
      applicationStart: input.applicationStart ?? null,
      applicationEnd: input.applicationEnd ?? null,
      approvalTiers: input.approvalTiers ?? null,
      effectiveFrom: input.effectiveFrom ?? null,
      effectiveUntil: input.effectiveUntil ?? null,
      isPublic: input.isPublic ?? false,
      status: 'DRAFT',
      versionNumber: 1,
      parentSchemeId: null,
      priority: input.priority ?? 100,
      totalBudget: input.totalBudget ?? null,
      budgetUsed: 0,
      awardsCap: input.awardsCap ?? null,
      awardsUsed: 0,
      singleMeritPerStudent: input.singleMeritPerStudent ?? true,
      renewalRules: input.renewalRules ?? null,
      forfeitureRules: input.forfeitureRules ?? null,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    await audit(actorId, 'SCHOLARSHIP_SCHEME_CREATED', 'ScholarshipScheme', scheme.id, { code: scheme.code, version: 1 }, transaction);
    return scheme;
  });
}

export async function createAidSchemeVersion(schemeId: number, actorId: number | null) {
  return sequelize.transaction(async (transaction) => {
    const source = await ScholarshipScheme.findByPk(schemeId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!source) throw new ScholarshipAidError(404, 'Scholarship scheme not found.');
    const awardCount = await ScholarshipAward.count({ where: { schemeId }, transaction });
    if (awardCount > 0) {
      const nextVersion = Number(source.versionNumber ?? 1) + 1;
      const copy = await ScholarshipScheme.create({
        ...source.toJSON(),
        id: undefined,
        versionNumber: nextVersion,
        parentSchemeId: source.parentSchemeId ?? source.id,
        status: 'DRAFT',
        budgetUsed: 0,
        awardsUsed: 0,
        createdBy: actorId,
        updatedBy: actorId,
      }, { transaction });
      await audit(actorId, 'SCHOLARSHIP_SCHEME_VERSION_CREATED', 'ScholarshipScheme', copy.id, { sourceSchemeId: source.id, version: nextVersion }, transaction);
      return copy;
    }
    throw new ScholarshipAidError(409, 'Version 2 is not required until an award exists.');
  });
}

export async function getAidScheme(schemeId: number) {
  const scheme = await ScholarshipScheme.findByPk(schemeId);
  if (!scheme) throw new ScholarshipAidError(404, 'Scholarship scheme not found.');
  return scheme;
}

export async function updateAidScheme(schemeId: number, input: Partial<ScholarshipSchemeInput>, actorId: number | null) {
  return sequelize.transaction(async (transaction) => {
    const scheme = await ScholarshipScheme.findByPk(schemeId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!scheme) throw new ScholarshipAidError(404, 'Scholarship scheme not found.');
    if (scheme.status !== 'DRAFT') throw new ScholarshipAidError(409, 'Only draft schemes can be edited.');
    const awardCount = await ScholarshipAward.count({ where: { schemeId }, transaction });
    if (awardCount > 0) throw new ScholarshipAidError(409, 'Benefits cannot change in place after an award exists. Create a new scheme version.');
    const merged = {
      code: scheme.code,
      name: scheme.name,
      typeCode: scheme.typeCode ?? 'OTHER',
      benefitType: scheme.benefitType,
      benefitValue: scheme.benefitValue == null ? null : Number(scheme.benefitValue),
      maxCombinedPercent: scheme.maxCombinedPercent == null ? 100 : Number(scheme.maxCombinedPercent),
      totalBudget: scheme.totalBudget == null ? null : Number(scheme.totalBudget),
      awardsCap: scheme.awardsCap == null ? null : Number(scheme.awardsCap),
      ...input,
    } as ScholarshipSchemeInput;
    validateScholarshipSchemeConfig(merged);
    await scheme.update({
      ...(input.name != null ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.typeCode != null ? { typeCode: input.typeCode } : {}),
      ...(input.fundingSource != null ? { fundingSource: input.fundingSource } : {}),
      ...(input.sponsorId !== undefined ? { sponsorId: input.sponsorId } : {}),
      ...(input.benefitType != null ? { benefitType: input.benefitType } : {}),
      ...(input.benefitValue !== undefined ? { benefitValue: input.benefitValue } : {}),
      ...(input.maxBenefitValue !== undefined ? { maxBenefitValue: input.maxBenefitValue } : {}),
      ...(input.currency != null ? { currency: input.currency } : {}),
      ...(input.appliesToCategories !== undefined ? { appliesToCategories: input.appliesToCategories } : {}),
      ...(input.applicantTypes !== undefined ? { applicantTypes: input.applicantTypes } : {}),
      ...(input.degreeAwardLevels !== undefined ? { degreeAwardLevels: input.degreeAwardLevels } : {}),
      ...(input.programIds !== undefined ? { programIds: input.programIds } : {}),
      ...(input.eligibility !== undefined ? { eligibility: input.eligibility } : {}),
      ...(input.requiresApplication !== undefined ? { requiresApplication: input.requiresApplication } : {}),
      ...(input.autoAward !== undefined ? { autoAward: input.autoAward } : {}),
      ...(input.durationType != null ? { durationType: input.durationType } : {}),
      ...(input.durationSemesters !== undefined ? { durationSemesters: input.durationSemesters } : {}),
      ...(input.continuation !== undefined ? { continuation: input.continuation } : {}),
      ...(input.isStackable !== undefined ? { isStackable: input.isStackable } : {}),
      ...(input.exclusivityGroup !== undefined ? { exclusivityGroup: input.exclusivityGroup } : {}),
      ...(input.maxCombinedPercent !== undefined ? { maxCombinedPercent: input.maxCombinedPercent } : {}),
      ...(input.seatsPerScope !== undefined ? { seatsPerScope: input.seatsPerScope } : {}),
      ...(input.seatScope != null ? { seatScope: input.seatScope } : {}),
      ...(input.applicationStart !== undefined ? { applicationStart: input.applicationStart } : {}),
      ...(input.applicationEnd !== undefined ? { applicationEnd: input.applicationEnd } : {}),
      ...(input.approvalTiers !== undefined ? { approvalTiers: input.approvalTiers } : {}),
      ...(input.effectiveFrom !== undefined ? { effectiveFrom: input.effectiveFrom } : {}),
      ...(input.effectiveUntil !== undefined ? { effectiveUntil: input.effectiveUntil } : {}),
      ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.totalBudget !== undefined ? { totalBudget: input.totalBudget } : {}),
      ...(input.awardsCap !== undefined ? { awardsCap: input.awardsCap } : {}),
      ...(input.singleMeritPerStudent !== undefined ? { singleMeritPerStudent: input.singleMeritPerStudent } : {}),
      ...(input.renewalRules !== undefined ? { renewalRules: input.renewalRules } : {}),
      ...(input.forfeitureRules !== undefined ? { forfeitureRules: input.forfeitureRules } : {}),
      updatedBy: actorId,
    }, { transaction });
    await audit(actorId, 'SCHOLARSHIP_SCHEME_UPDATED', 'ScholarshipScheme', scheme.id, {}, transaction);
    return scheme;
  });
}

export async function getScholarshipBudgetSummary(schemeId: number) {
  return calculateScholarshipBudget(schemeId);
}
