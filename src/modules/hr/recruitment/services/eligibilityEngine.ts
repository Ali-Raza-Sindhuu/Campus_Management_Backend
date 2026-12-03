/**
 * Pure engine for evaluating academic rank eligibility against HEC criteria.
 */
export type CriterionStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

export interface CriterionResult {
  criterion: string;
  status: CriterionStatus;
  message: string;
}

export interface EligibilityResult {
  overall: CriterionStatus;
  criteria: CriterionResult[];
  notes?: string;
}

export interface QualificationFact {
  level: string; // MATRIC, INTERMEDIATE, BACHELOR, MASTER, MPHIL, PHD, POST_DOC
  division?: string | null; // FIRST, SECOND, THIRD, NOT_APPLICABLE
  equivalenceRequired?: boolean;
  equivalenceStatus?: string | null; // PENDING, VERIFIED, REJECTED
  verificationStatus: string; // PENDING, VERIFIED, REJECTED
}

export interface PublicationFact {
  publicationYear: number;
  hecRecognized?: boolean;
  countsTowardsCriteria?: boolean;
  verificationStatus?: string;
}

export interface ExperienceFact {
  experienceType: string;
  startDate: string;
  endDate?: string | null;
  verified?: boolean;
}

export interface EligibilityRule {
  academicRank: string;
  disciplineGroup: string;
  minDegreeLevel: string;
  maxThirdDivisions: number;
  requireFirstClass: boolean;
  minExperienceYears?: number | null;
  minPublicationsTotal?: number | null;
  minPublicationsRecent?: number | null;
  recentWindowYears?: number;
  foreignEquivalenceRequired?: boolean;
  enforcementMode: 'ADVISORY' | 'STRICT';
}

const DEGREE_RANK_ORDER: Record<string, number> = {
  MATRIC: 1,
  INTERMEDIATE: 2,
  DIPLOMA: 3,
  BACHELOR: 4,
  MASTER: 5,
  MPHIL: 6,
  PHD: 7,
  POST_DOC: 8,
};

function combinedExperienceYears(experiences: ExperienceFact[], verifiedOnly: boolean, currentDate: Date): number {
  const endOfToday = Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth(), currentDate.getUTCDate());
  const intervals = experiences
    .filter((experience) => !verifiedOnly || experience.verified === true)
    .map((experience) => {
      const start = Date.parse(`${experience.startDate}T00:00:00Z`);
      const end = experience.endDate ? Date.parse(`${experience.endDate}T00:00:00Z`) : endOfToday;
      return { start, end: Math.min(end, endOfToday) };
    })
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.start <= interval.end)
    .sort((left, right) => left.start - right.start);
  let totalDays = 0;
  let currentStart: number | null = null;
  let currentEnd: number | null = null;
  for (const interval of intervals) {
    if (currentStart === null || currentEnd === null || interval.start > currentEnd) {
      if (currentStart !== null && currentEnd !== null) totalDays += currentEnd - currentStart;
      currentStart = interval.start;
      currentEnd = interval.end;
    } else {
      currentEnd = Math.max(currentEnd, interval.end);
    }
  }
  if (currentStart !== null && currentEnd !== null) totalDays += currentEnd - currentStart;
  return totalDays / (365.25 * 24 * 60 * 60 * 1000);
}

export function evaluateEligibility(
  rule: EligibilityRule,
  qualifications: QualificationFact[],
  experiences: ExperienceFact[],
  publications: PublicationFact[],
  currentYear = new Date().getFullYear()
): EligibilityResult {
  const criteria: CriterionResult[] = [];

  // 1. Min degree level check
  const requiredRank = DEGREE_RANK_ORDER[rule.minDegreeLevel] ?? 0;
  const verifiedDegrees = qualifications.filter((q) => q.verificationStatus === 'VERIFIED');
  const hasPendingDegrees = qualifications.some((q) => q.verificationStatus !== 'VERIFIED');

  const maxVerifiedLevel = verifiedDegrees.reduce((max, q) => Math.max(max, DEGREE_RANK_ORDER[q.level] ?? 0), 0);

  if (maxVerifiedLevel >= requiredRank) {
    criteria.push({
      criterion: 'MIN_DEGREE_LEVEL',
      status: 'PASS',
      message: `Verified degree meets or exceeds ${rule.minDegreeLevel}`,
    });
  } else if (hasPendingDegrees) {
    criteria.push({
      criterion: 'MIN_DEGREE_LEVEL',
      status: 'UNKNOWN',
      message: `Unverified degrees present; minimum ${rule.minDegreeLevel} not yet verified`,
    });
  } else {
    criteria.push({
      criterion: 'MIN_DEGREE_LEVEL',
      status: 'FAIL',
      message: `No verified degree meets required level ${rule.minDegreeLevel}`,
    });
  }

  // 2. Division check
  const thirdDivisions = qualifications.filter((q) => q.division === 'THIRD').length;
  if (thirdDivisions > rule.maxThirdDivisions) {
    criteria.push({
      criterion: 'THIRD_DIVISIONS',
      status: 'FAIL',
      message: `Found ${thirdDivisions} third division(s), maximum allowed is ${rule.maxThirdDivisions}`,
    });
  } else {
    criteria.push({
      criterion: 'THIRD_DIVISIONS',
      status: 'PASS',
      message: `Third divisions within limit (${thirdDivisions}/${rule.maxThirdDivisions})`,
    });
  }

  // 3. First class requirement
  if (rule.requireFirstClass) {
    const highestDegree = verifiedDegrees.sort((a, b) => (DEGREE_RANK_ORDER[b.level] ?? 0) - (DEGREE_RANK_ORDER[a.level] ?? 0))[0];
    if (!highestDegree) {
      criteria.push({
        criterion: 'FIRST_CLASS',
        status: hasPendingDegrees ? 'UNKNOWN' : 'FAIL',
        message: 'No verified terminal degree found to verify first class requirement',
      });
    } else if (highestDegree.division === 'FIRST') {
      criteria.push({
        criterion: 'FIRST_CLASS',
        status: 'PASS',
        message: 'Terminal degree is first division/class',
      });
    } else {
      criteria.push({
        criterion: 'FIRST_CLASS',
        status: 'FAIL',
        message: `Terminal degree division is ${highestDegree.division}, first division required`,
      });
    }
  }

  // 4. Foreign equivalence
  if (rule.foreignEquivalenceRequired) {
    const foreignNeedingEquiv = qualifications.filter((q) => q.equivalenceRequired);
    const pendingEquiv = foreignNeedingEquiv.filter((q) => q.equivalenceStatus !== 'VERIFIED');
    if (pendingEquiv.length > 0) {
      criteria.push({
        criterion: 'FOREIGN_EQUIVALENCE',
        status: 'UNKNOWN',
        message: `${pendingEquiv.length} foreign qualification(s) require verified HEC equivalence certificate`,
      });
    } else {
      criteria.push({
        criterion: 'FOREIGN_EQUIVALENCE',
        status: 'PASS',
        message: 'All foreign qualifications verified or none required',
      });
    }
  }

  // 5. Verified experience
  if (rule.minExperienceYears != null && rule.minExperienceYears > 0) {
    const referenceDate = currentYear === new Date().getFullYear()
      ? new Date()
      : new Date(Date.UTC(currentYear, 11, 31));
    const verifiedYears = combinedExperienceYears(experiences, true, referenceDate);
    const possibleYears = combinedExperienceYears(experiences, false, referenceDate);
    if (verifiedYears >= rule.minExperienceYears) {
      criteria.push({
        criterion: 'MIN_EXPERIENCE',
        status: 'PASS',
        message: `Verified experience meets the requirement (${verifiedYears.toFixed(1)}/${rule.minExperienceYears} years)`,
      });
    } else if (possibleYears >= rule.minExperienceYears) {
      criteria.push({
        criterion: 'MIN_EXPERIENCE',
        status: 'UNKNOWN',
        message: `Unverified experience may meet the requirement (${possibleYears.toFixed(1)}/${rule.minExperienceYears} years)`,
      });
    } else {
      criteria.push({
        criterion: 'MIN_EXPERIENCE',
        status: 'FAIL',
        message: `Experience is below the requirement (${possibleYears.toFixed(1)}/${rule.minExperienceYears} years)`,
      });
    }
  }

  // 6. Total and recent publications
  if (rule.minPublicationsTotal != null && rule.minPublicationsTotal > 0) {
    const validPubs = publications.filter((p) => p.hecRecognized !== false && p.countsTowardsCriteria !== false);
    if (validPubs.length >= rule.minPublicationsTotal) {
      criteria.push({
        criterion: 'PUBLICATIONS_TOTAL',
        status: 'PASS',
        message: `Publications count meets requirement (${validPubs.length}/${rule.minPublicationsTotal})`,
      });
    } else {
      criteria.push({
        criterion: 'PUBLICATIONS_TOTAL',
        status: 'FAIL',
        message: `Insufficient publications (${validPubs.length}/${rule.minPublicationsTotal})`,
      });
    }

    if (rule.minPublicationsRecent != null && rule.minPublicationsRecent > 0) {
      const windowStart = currentYear - (rule.recentWindowYears ?? 5);
      const recentPubs = validPubs.filter((p) => p.publicationYear >= windowStart && p.publicationYear <= currentYear);
      if (recentPubs.length >= rule.minPublicationsRecent) {
        criteria.push({
          criterion: 'PUBLICATIONS_RECENT',
          status: 'PASS',
          message: `Recent publications meet requirement (${recentPubs.length}/${rule.minPublicationsRecent} in last ${rule.recentWindowYears ?? 5} years)`,
        });
      } else {
        criteria.push({
          criterion: 'PUBLICATIONS_RECENT',
          status: 'FAIL',
          message: `Insufficient recent publications (${recentPubs.length}/${rule.minPublicationsRecent})`,
        });
      }
    }
  }

  // Compute overall status
  let overall: CriterionStatus = 'PASS';
  if (criteria.some((c) => c.status === 'FAIL')) {
    overall = 'FAIL';
  } else if (criteria.some((c) => c.status === 'UNKNOWN')) {
    overall = 'UNKNOWN';
  }

  return { overall, criteria };
}
