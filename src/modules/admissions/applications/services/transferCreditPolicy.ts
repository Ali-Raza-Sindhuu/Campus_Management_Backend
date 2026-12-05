import { gradeMeetsMinimum } from '../../../academic/registration/services/prerequisiteEngine.js';

export type ReapplicationPolicy = 'ALLOW' | 'DENY' | 'PRIOR_REJECTED_ONLY';

export function canReapply(input: {
  policy: ReapplicationPolicy;
  priorStatuses: string[];
  maximumApplications: number | null;
}): boolean {
  const priorCount = input.priorStatuses.length;
  if (input.maximumApplications != null && priorCount >= input.maximumApplications) return false;
  if (input.policy === 'DENY') return priorCount === 0;
  if (input.policy === 'PRIOR_REJECTED_ONLY') return input.priorStatuses.every((status) => status === 'REJECTED');
  return true;
}

export function transferCreditLimit(input: {
  programCredits: number;
  maximumPercent: number;
  pathwayMaximum: number | null;
}): number {
  const percentageLimit = Math.floor(Math.max(0, input.programCredits) * Math.max(0, input.maximumPercent) / 100);
  return input.pathwayMaximum == null ? percentageLimit : Math.min(percentageLimit, input.pathwayMaximum);
}

export function transferGradeAllowed(actualGrade: string | null, minimumGrade: string): boolean {
  return gradeMeetsMinimum(actualGrade, minimumGrade);
}

export function transferCourseAgeAllowed(input: {
  completedAt: string | null;
  maximumAgeYears: number | null;
  today: string;
}): boolean {
  if (input.maximumAgeYears == null) return true;
  if (!input.completedAt) return false;
  const completed = new Date(`${input.completedAt}T00:00:00.000Z`);
  const today = new Date(`${input.today}T00:00:00.000Z`);
  if (!Number.isFinite(completed.getTime()) || completed > today) return false;
  const cutoff = new Date(today);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - input.maximumAgeYears);
  return completed >= cutoff;
}

export function canEvaluateTransferFully(input: {
  transcriptVerified: boolean;
  courseDescriptions: Array<string | null>;
}): boolean {
  return input.transcriptVerified
    && input.courseDescriptions.length > 0
    && input.courseDescriptions.every((description) => Boolean(description?.trim()));
}

export function isDifferentTransferReviewer(input: {
  evaluatorId: number | null;
  approverId: number | null;
  reevaluatorId: number;
}): boolean {
  return input.reevaluatorId !== input.evaluatorId
    && input.reevaluatorId !== input.approverId;
}
