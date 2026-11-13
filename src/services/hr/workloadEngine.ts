/**
 * Pure engine for calculating employee workload in a semester.
 */
export type WorkloadStatus = 'BELOW_MIN' | 'WITHIN' | 'OVERLOAD_APPROVED' | 'OVER_LIMIT' | 'NOT_CONFIGURED';

export interface WorkloadRule {
  minCreditHours?: number | null;
  maxCreditHours?: number | null;
  overloadThreshold?: number | null;
  enforcementMode: 'ADVISORY' | 'STRICT';
}

export interface WorkloadCalculation {
  teachingCreditHours: number;
  supervisionCreditHours: number;
  workloadReliefHours: number;
  netCreditHours: number;
  minCreditHours: number | null;
  maxCreditHours: number | null;
  overloadThreshold: number | null;
  approvedOverloadHours: number;
  effectiveMaxCreditHours: number | null;
  status: WorkloadStatus;
  message: string;
}

export function calculateWorkload(
  teachingCredits: number,
  supervisionCredits: number,
  reliefCredits: number,
  rule: WorkloadRule | null,
  approvedOverloadHours = 0
): WorkloadCalculation {
  const netCreditHours = Math.max(0, teachingCredits + supervisionCredits - reliefCredits);

  if (!rule) {
    return {
      teachingCreditHours: teachingCredits,
      supervisionCreditHours: supervisionCredits,
      workloadReliefHours: reliefCredits,
      netCreditHours,
      minCreditHours: null,
      maxCreditHours: null,
      overloadThreshold: null,
      approvedOverloadHours,
      effectiveMaxCreditHours: null,
      status: 'NOT_CONFIGURED',
      message: 'No applicable workload rule configured for this rank/employment type',
    };
  }

  const min = rule.minCreditHours ?? 0;
  const standardMax = rule.maxCreditHours ?? 12;
  const effectiveMax = standardMax + approvedOverloadHours;
  const threshold = rule.overloadThreshold ?? standardMax;

  let status: WorkloadStatus = 'WITHIN';
  let message = 'Workload within acceptable limits';

  if (netCreditHours < min) {
    status = 'BELOW_MIN';
    message = `Workload (${netCreditHours} cr) is below minimum required (${min} cr)`;
  } else if (netCreditHours > effectiveMax) {
    status = 'OVER_LIMIT';
    message = `Workload (${netCreditHours} cr) exceeds maximum allowed (${effectiveMax} cr)`;
  } else if (netCreditHours > threshold) {
    status = 'OVERLOAD_APPROVED';
    message = `Workload (${netCreditHours} cr) is within approved overload cap (${effectiveMax} cr)`;
  }

  return {
    teachingCreditHours: teachingCredits,
    supervisionCreditHours: supervisionCredits,
    workloadReliefHours: reliefCredits,
    netCreditHours,
    minCreditHours: rule.minCreditHours ?? null,
    maxCreditHours: rule.maxCreditHours ?? null,
    overloadThreshold: rule.overloadThreshold ?? null,
    approvedOverloadHours,
    effectiveMaxCreditHours: effectiveMax,
    status,
    message,
  };
}
