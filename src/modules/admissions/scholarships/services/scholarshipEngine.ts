/**
 * Scholarship rules (pure): eligibility, merit bands, stacking / exclusivity / combined caps and approval authority.
 */
export interface SchemeFacts {
  id: number; code: string; status: string; category: string; benefitType: 'PERCENT' | 'FIXED_AMOUNT' | 'FULL'; benefitValue: number | null; maxBenefitValue: number | null; isStackable: boolean; exclusivityGroup: string | null; maxCombinedPercent: number;
  applicantTypes: string[] | null; degreeAwardLevels: string[] | null; programIds: number[] | null; eligibility: Record<string, unknown> | null; applicationStart: string | null; applicationEnd: string | null; effectiveFrom: string | null; effectiveUntil: string | null;
  approvalTiers: Array<{ maxPercent: number; authority: 'ADMIN' | 'SUPER_ADMIN' }> | null;
}
export interface ApplicantFacts { applicantType: string; programId: number; awardLevel: string | null; bestPercentage: number | null; ageYears: number | null; documentTypes: string[]; needAssessment: Record<string, unknown> | null; gender: string | null; positionHolder?: boolean; verifiedQuotaCodes?: string[]; today: string }
export interface Eligibility { eligible: boolean; reasons: string[] }

export function evaluateEligibility(scheme: SchemeFacts, facts: ApplicantFacts): Eligibility {
  const reasons: string[] = []; const rules = scheme.eligibility ?? {};
  if (scheme.status !== 'ACTIVE') reasons.push('Scholarship scheme is not active');
  if (scheme.effectiveFrom && facts.today < scheme.effectiveFrom) reasons.push('Scheme is not effective yet');
  if (scheme.effectiveUntil && facts.today > scheme.effectiveUntil) reasons.push('Scheme has ended');
  if (scheme.applicationStart && facts.today < scheme.applicationStart) reasons.push('Applications for this scheme have not opened');
  if (scheme.applicationEnd && facts.today > scheme.applicationEnd) reasons.push('Applications for this scheme have closed');
  if (scheme.applicantTypes?.length && !scheme.applicantTypes.includes(facts.applicantType)) reasons.push(`Scheme is not open to ${facts.applicantType} applicants`);
  if (scheme.degreeAwardLevels?.length && (!facts.awardLevel || !scheme.degreeAwardLevels.includes(facts.awardLevel))) reasons.push('Scheme does not cover this degree level');
  if (scheme.programIds?.length && !scheme.programIds.includes(facts.programId)) reasons.push('Scheme does not cover this programme');
  const minPercentage = typeof rules.minPercentage === 'number' ? rules.minPercentage : null;
  if (minPercentage != null && (facts.bestPercentage == null || facts.bestPercentage < minPercentage)) reasons.push(`Minimum ${minPercentage}% in the qualifying examination is required`);
  const maxIncome = typeof rules.maxFamilyIncome === 'number' ? rules.maxFamilyIncome : null;
  if (maxIncome != null) { const income = Number(facts.needAssessment?.monthlyFamilyIncome ?? NaN); if (Number.isNaN(income)) reasons.push('A need assessment with the monthly family income is required'); else if (income > maxIncome) reasons.push(`Monthly family income exceeds the limit of ${maxIncome}`); }
  const maxAge = typeof rules.maxAge === 'number' ? rules.maxAge : null;
  if (maxAge != null && facts.ageYears != null && facts.ageYears > maxAge) reasons.push(`Age limit of ${maxAge} exceeded`);
  const genders = Array.isArray(rules.genders) ? rules.genders as string[] : null;
  if (genders?.length && (!facts.gender || !genders.includes(facts.gender))) reasons.push('Scheme is restricted by gender');
  if (rules.requiresPositionHolder === true && !facts.positionHolder) reasons.push('Board or university position holder status is required');
  const requiredQuotaClaims = typeof rules.requiredQuotaClaim === 'string'
    ? [rules.requiredQuotaClaim]
    : Array.isArray(rules.requiredQuotaClaims)
      ? rules.requiredQuotaClaims.filter((value): value is string => typeof value === 'string')
      : [];
  for (const quotaCode of requiredQuotaClaims) {
    if (!facts.verifiedQuotaCodes?.some((verified) => verified.toUpperCase() === quotaCode.toUpperCase())) {
      reasons.push(`A verified ${quotaCode} quota claim is required`);
    }
  }
  const documents = Array.isArray(rules.requiredDocuments) ? rules.requiredDocuments as string[] : [];
  for (const documentType of documents) if (!facts.documentTypes.includes(documentType)) reasons.push(`Supporting document missing: ${documentType}`);
  return { eligible: reasons.length === 0, reasons };
}

export interface MeritBand { minPercentage: number; maxPercentage: number; awardPercent: number; qualificationLevel?: string | null }
export function meritAwardPercent(bands: MeritBand[], percentage: number | null): number | null {
  if (percentage == null) return null;
  const band = [...bands].sort((a, b) => b.minPercentage - a.minPercentage).find((entry) => percentage >= entry.minPercentage && percentage <= entry.maxPercentage);
  return band ? band.awardPercent : null;
}

export interface ExistingAward { schemeId: number; code: string; isStackable: boolean; exclusivityGroup: string | null; maxCombinedPercent: number; percent: number }
/** Applies exclusivity groups, stackability and the lowest combined cap among all involved schemes. */
export function checkStacking(existing: ExistingAward[], candidate: { schemeId: number; code: string; isStackable: boolean; exclusivityGroup: string | null; maxCombinedPercent: number; percent: number }): { allowed: boolean; grantedPercent: number; reasons: string[] } {
  const reasons: string[] = [];
  const clashes = existing.filter((award) => candidate.exclusivityGroup && award.exclusivityGroup === candidate.exclusivityGroup);
  if (clashes.length) return { allowed: false, grantedPercent: 0, reasons: [`Exclusive with ${clashes.map((award) => award.code).join(', ')} (group ${candidate.exclusivityGroup})`] };
  if (existing.length && !candidate.isStackable) return { allowed: false, grantedPercent: 0, reasons: [`${candidate.code} cannot be combined with other awards`] };
  const blocking = existing.filter((award) => !award.isStackable);
  if (blocking.length) return { allowed: false, grantedPercent: 0, reasons: [`${blocking.map((award) => award.code).join(', ')} cannot be combined with other awards`] };
  const cap = Math.min(100, candidate.maxCombinedPercent, ...existing.map((award) => award.maxCombinedPercent));
  const used = existing.reduce((total, award) => total + award.percent, 0);
  const room = Math.max(0, cap - used);
  const granted = Math.min(candidate.percent, room);
  if (granted < candidate.percent) reasons.push(`Combined scholarships are capped at ${cap}%; ${candidate.percent}% reduced to ${granted}%`);
  return { allowed: granted > 0, grantedPercent: granted, reasons: granted > 0 ? reasons : [...reasons, 'No scholarship room left under the combined cap'] };
}

export function requiredAuthority(tiers: SchemeFacts['approvalTiers'], percent: number): 'ADMIN' | 'SUPER_ADMIN' {
  const sorted = [...(tiers?.length ? tiers : [{ maxPercent: 25, authority: 'ADMIN' as const }, { maxPercent: 100, authority: 'SUPER_ADMIN' as const }])].sort((a, b) => a.maxPercent - b.maxPercent);
  return (sorted.find((tier) => percent <= tier.maxPercent) ?? sorted[sorted.length - 1]).authority;
}
