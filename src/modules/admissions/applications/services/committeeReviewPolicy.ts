export interface CommitteeCriterion {
  code: string;
  label: string;
  weight: number;
}

export interface CommitteeReviewerScore {
  status: 'ASSIGNED' | 'CONFLICTED' | 'SCORED';
  totalScore: number | null;
}

export function validateCommitteeRubric(criteria: CommitteeCriterion[]): void {
  if (!criteria.length || criteria.length > 12) throw new Error('A rubric must contain between 1 and 12 criteria.');
  const codes = criteria.map((criterion) => criterion.code);
  if (new Set(codes).size !== codes.length) throw new Error('Rubric criterion codes must be unique.');
  if (criteria.some((criterion) => !/^[A-Z][A-Z0-9_]{1,39}$/.test(criterion.code) || !criterion.label.trim() || criterion.weight <= 0 || criterion.weight > 100)) {
    throw new Error('Each rubric criterion needs a valid code, label, and positive weight up to 100.');
  }
  const weight = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
  if (Math.abs(weight - 100) > 0.0001) throw new Error('Rubric weights must total 100.');
}

export function scoreCommitteeRubric(criteria: CommitteeCriterion[], scores: Record<string, number>): number {
  validateCommitteeRubric(criteria);
  const codes = new Set(criteria.map((criterion) => criterion.code));
  if (Object.keys(scores).length !== criteria.length || Object.keys(scores).some((code) => !codes.has(code))) {
    throw new Error('Provide exactly one score for every rubric criterion.');
  }
  for (const criterion of criteria) {
    const score = scores[criterion.code];
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error(`Score for ${criterion.code} must be between 0 and 100.`);
    }
  }
  return Number(criteria.reduce((total, criterion) => total + scores[criterion.code] * criterion.weight / 100, 0).toFixed(3));
}

export function consolidateCommitteeScores(reviewers: CommitteeReviewerScore[]): number {
  const eligible = reviewers.filter((reviewer) => reviewer.status === 'SCORED' && reviewer.totalScore != null);
  if (!eligible.length || reviewers.some((reviewer) => reviewer.status === 'ASSIGNED')) {
    throw new Error('Every non-conflicted reviewer must submit a score before consolidation.');
  }
  return Number((eligible.reduce((total, reviewer) => total + Number(reviewer.totalScore), 0) / eligible.length).toFixed(3));
}

export function assertSupervisorCapacity(input: { eligible: boolean; maximum: number; assigned: number }): void {
  if (!input.eligible) throw new Error('The employee is not flagged as an eligible supervisor.');
  if (input.maximum < 1 || input.assigned >= input.maximum) throw new Error('The supervisor has reached their advising capacity.');
}
