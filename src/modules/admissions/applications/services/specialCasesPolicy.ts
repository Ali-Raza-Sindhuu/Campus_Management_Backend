import { maskPassport } from '../../../hr/access/services/privacy.js';

export interface EnglishExemptionRuleFact {
  countryCode: string | null;
  instructionLanguage: string | null;
  isActive: boolean;
}

export interface SisStudentClaimFact {
  accountStatus: string | null;
  admissionStatus: string | null;
  graduationStatus: string | null;
}
export interface AccommodationFact {
  applicationId: number;
  type: string;
  details: string | null;
}

export function groupAccommodationFlags(rows: AccommodationFact[]): Map<number, Array<{ type: string; details: string | null }>> {
  const result = new Map<number, Array<{ type: string; details: string | null }>>();
  for (const row of rows) {
    const current = result.get(row.applicationId) ?? [];
    current.push({ type: row.type, details: row.details });
    result.set(row.applicationId, current);
  }
  return result;
}

export function englishExemptionApplies(
  countryCode: string | null | undefined,
  instructionLanguage: string | null | undefined,
  rules: EnglishExemptionRuleFact[],
): boolean {
  const country = countryCode?.trim().toUpperCase() ?? null;
  const language = instructionLanguage?.trim().toLocaleLowerCase() ?? null;
  return rules.some((rule) => {
    if (!rule.isActive) return false;
    const ruleCountry = rule.countryCode?.trim().toUpperCase() ?? null;
    const ruleLanguage = rule.instructionLanguage?.trim().toLocaleLowerCase() ?? null;
    if (!ruleCountry && !ruleLanguage) return false;
    return (!ruleCountry || ruleCountry === country) && (!ruleLanguage || ruleLanguage === language);
  });
}

export function englishTestIsCurrent(expiresAt: string | null | undefined, today: string): boolean {
  return Boolean(expiresAt && expiresAt >= today);
}

export function sisStudentClaimMatches(quotaCode: string, student: SisStudentClaimFact | null): boolean {
  if (!student || student.accountStatus?.toUpperCase() !== 'ACTIVE') return false;
  const code = quotaCode.trim().toUpperCase();
  if (code === 'ALUMNI_CHILD') return student.graduationStatus === 'DEGREE_ISSUED';
  if (code === 'SIBLING') return student.admissionStatus === 'ACTIVE';
  return false;
}

export function quotaClaimCounts(status: string): boolean {
  return status === 'VERIFIED';
}

export function maskedInternationalProfile<T extends Record<string, unknown>>(profile: T): T & {
  passportNumber: string | null;
  visaNumber: string | null;
} {
  return {
    ...profile,
    passportNumber: maskPassport(typeof profile.passportNumber === 'string' ? profile.passportNumber : null),
    visaNumber: maskPassport(typeof profile.visaNumber === 'string' ? profile.visaNumber : null),
  };
}
