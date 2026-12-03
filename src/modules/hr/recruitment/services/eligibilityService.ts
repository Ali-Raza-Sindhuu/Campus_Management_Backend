import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { HrEligibilityRule, HrEligibilityOverride, HrQualification, HrExperience, HrPublication } from '../../people/models/qualifications.js';
import { evaluateEligibility, type EligibilityResult } from './eligibilityEngine.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { todayIso } from '../../people/services/dates.js';

export async function evaluateEmployeeEligibility(
  employeeId: number,
  rank: string,
  disciplineGroup = 'GENERAL',
  transaction?: Transaction
): Promise<{ result: EligibilityResult; rule: any; override: any | null }> {
  const today = todayIso();

  // Find matching active published rule
  const rule = await HrEligibilityRule.findOne({
    where: {
      academicRank: rank,
      disciplineGroup,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: today },
      [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }],
    },
    order: [['effectiveFrom', 'DESC']],
    transaction,
  });

  if (!rule) {
    throw new HrError(`No published eligibility rule found for rank ${rank} and group ${disciplineGroup}`, 404);
  }

  // Load employee facts
  const qualifications = await HrQualification.findAll({ where: { employeeId }, transaction });
  const experiences = await HrExperience.findAll({ where: { employeeId }, transaction });
  const publications = await HrPublication.findAll({ where: { employeeId }, transaction });

  const qualFacts = qualifications.map((q) => ({
    level: q.level as string,
    division: q.division as string | null,
    equivalenceRequired: !!q.equivalenceRequired,
    equivalenceStatus: q.equivalenceCertificateNumber ? 'VERIFIED' : 'PENDING',
    verificationStatus: q.verificationStatus as string,
  }));

  const expFacts = experiences.map((e) => ({
    experienceType: e.experienceType as string,
    startDate: e.startDate as string,
    endDate: e.endDate as string | null,
    verified: !!e.verified,
  }));

  const pubFacts = publications.map((p) => ({
    publicationYear: Number(p.publicationYear),
    hecRecognized: !!p.hecRecognized,
    countsTowardsCriteria: !!p.countsTowardsCriteria,
    verificationStatus: p.verified ? 'VERIFIED' : 'PENDING',
  }));

  const evalResult = evaluateEligibility(rule.toJSON() as any, qualFacts, expFacts, pubFacts);

  // Check if override exists
  const override = await HrEligibilityOverride.findOne({
    where: { employeeId, targetRank: rank },
    order: [['createdAt', 'DESC']],
    transaction,
  });

  return { result: evalResult, rule: rule.toJSON(), override: override ? override.toJSON() : null };
}

export async function createEligibilityOverride(
  employeeId: number | null,
  candidateId: number | null,
  ruleId: number,
  targetRank: string,
  reason: string,
  actorUserId: number | null
): Promise<any> {
  if (!reason.trim()) throw new HrError('Reason is required to grant an eligibility override', 400);

  const override = await HrEligibilityOverride.create({
    employeeId: employeeId ?? null,
    candidateId: candidateId ?? null,
    ruleId,
    targetRank,
    reason,
    approvedBy: actorUserId,
  });

  return override.toJSON();
}
