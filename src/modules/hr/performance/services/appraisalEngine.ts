/**
 * Pure engine for calculating performance appraisal scores and ratings.
 */
export interface AppraisalSectionInput {
  key: string;
  weight: number; // percentage, e.g. 40
  score: number;  // 0 - 100
}

export interface RatingLevel {
  label: string;
  minScore: number;
}

export function calculateOverallAppraisalScore(
  sections: AppraisalSectionInput[],
  ratingScaleLevels: RatingLevel[]
): { overallScore: number; ratingLabel: string; valid: boolean; error?: string } {
  const totalWeight = sections.reduce((sum, s) => sum + s.weight, 0);
  if (Math.abs(totalWeight - 100) > 0.01) {
    return {
      overallScore: 0,
      ratingLabel: 'UNRATED',
      valid: false,
      error: `Section weights must total 100% (currently ${totalWeight}%)`,
    };
  }

  const overallScore = sections.reduce((sum, s) => sum + (s.score * (s.weight / 100)), 0);
  const rounded = Math.round(overallScore * 100) / 100;

  // Map to rating scale
  const sorted = [...ratingScaleLevels].sort((a, b) => b.minScore - a.minScore);
  const match = sorted.find((lvl) => rounded >= lvl.minScore);
  const ratingLabel = match ? match.label : (sorted[sorted.length - 1]?.label ?? 'UNSATISFACTORY');

  return {
    overallScore: rounded,
    ratingLabel,
    valid: true,
  };
}
