/**
 * Pure state machine engine for Employee Lifecycle Status transitions.
 */
export type EmployeeStatus =
  | 'CANDIDATE'
  | 'ONBOARDING'
  | 'ACTIVE'
  | 'ON_LEAVE'
  | 'SUSPENDED'
  | 'NOTICE'
  | 'SEPARATED'
  | 'RETIRED'
  | 'ARCHIVED';

export const ALLOWED_TRANSITIONS: Record<EmployeeStatus, readonly EmployeeStatus[]> = {
  CANDIDATE: ['ONBOARDING', 'ARCHIVED'],
  ONBOARDING: ['ACTIVE', 'ARCHIVED'],
  ACTIVE: ['ON_LEAVE', 'SUSPENDED', 'NOTICE', 'SEPARATED', 'RETIRED'],
  ON_LEAVE: ['ACTIVE', 'NOTICE', 'SEPARATED'],
  SUSPENDED: ['ACTIVE', 'NOTICE', 'SEPARATED'],
  NOTICE: ['ACTIVE', 'SEPARATED', 'RETIRED'],
  SEPARATED: ['ARCHIVED'], // Rehire goes through special rehire flow creating a new record
  RETIRED: ['ARCHIVED'],
  ARCHIVED: [],
};

export function canTransition(from: EmployeeStatus, to: EmployeeStatus): boolean {
  if (from === to) return true;
  const targets = ALLOWED_TRANSITIONS[from];
  return targets ? targets.includes(to) : false;
}

export function validateTransition(from: EmployeeStatus, to: EmployeeStatus): { allowed: boolean; reason?: string } {
  if (canTransition(from, to)) return { allowed: true };
  return {
    allowed: false,
    reason: `Invalid employee status transition from ${from} to ${to}`,
  };
}
