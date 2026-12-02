export const CURRICULUM_VERSION_STATUSES = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'PUBLISHED',
  'SUPERSEDED',
  'ARCHIVED',
] as const;

export type CurriculumVersionStatus = (typeof CURRICULUM_VERSION_STATUSES)[number];

export const CURRICULUM_VERSION_TRANSITIONS: Record<CurriculumVersionStatus, readonly CurriculumVersionStatus[]> = {
  DRAFT: ['PENDING_REVIEW'],
  PENDING_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: ['PUBLISHED', 'SUPERSEDED'],
  REJECTED: ['DRAFT', 'PENDING_REVIEW'],
  PUBLISHED: ['SUPERSEDED', 'ARCHIVED'],
  SUPERSEDED: ['ARCHIVED'],
  ARCHIVED: [],
};

export function isCurriculumVersionStatus(value: unknown): value is CurriculumVersionStatus {
  return typeof value === 'string' && (CURRICULUM_VERSION_STATUSES as readonly string[]).includes(value);
}

export function canTransitionCurriculumVersion(
  current: CurriculumVersionStatus,
  next: CurriculumVersionStatus,
): boolean {
  return CURRICULUM_VERSION_TRANSITIONS[current].includes(next);
}

export function isUsableCurriculumVersionStatus(status: unknown): status is 'APPROVED' | 'PUBLISHED' {
  return status === 'APPROVED' || status === 'PUBLISHED';
}

export function curriculumVersionOfferingRank(status: unknown): number {
  return status === 'PUBLISHED' ? 0 : status === 'APPROVED' ? 1 : 2;
}

export function assertCurriculumVersionTransition(
  current: unknown,
  next: CurriculumVersionStatus,
): asserts current is CurriculumVersionStatus {
  if (!isCurriculumVersionStatus(current) || !canTransitionCurriculumVersion(current, next)) {
    throw new Error(`Invalid curriculum version transition from ${String(current)} to ${next}`);
  }
}
