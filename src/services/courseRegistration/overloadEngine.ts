export interface OverloadCheckInput {
  currentRegisteredCredits: number;
  newCourseCredits: number;
  termType?: 'REGULAR' | 'SUMMER';
  maxRegularCredits?: number;
  maxOverloadCredits?: number;
  maxSummerCredits?: number;
  isOverrideApproved?: boolean;
  overrideReason?: string | null;
}

export interface OverloadCheckResult {
  allowed: boolean;
  currentCredits: number;
  newCredits: number;
  totalCredits: number;
  regularLimit: number;
  maxOverloadLimit: number;
  isOverload: boolean;
  requiresOverride: boolean;
  reason?: string;
}

/**
 * Pure logic engine to evaluate semester credit-hour load and overload rules.
 * Uses configurable, effective-dated limits (regular max, overload max, summer max).
 */
export function checkCreditHourLoad(input: OverloadCheckInput): OverloadCheckResult {
  const isSummer = input.termType === 'SUMMER';
  const regularLimit = isSummer ? (input.maxSummerCredits ?? 9) : (input.maxRegularCredits ?? 18);
  const maxOverloadLimit = isSummer ? (input.maxSummerCredits ?? 9) : (input.maxOverloadCredits ?? 21);

  const totalCredits = input.currentRegisteredCredits + input.newCourseCredits;

  if (totalCredits <= regularLimit) {
    return {
      allowed: true,
      currentCredits: input.currentRegisteredCredits,
      newCredits: input.newCourseCredits,
      totalCredits,
      regularLimit,
      maxOverloadLimit,
      isOverload: false,
      requiresOverride: false,
    };
  }

  // Total credits exceed regular limit: check if within allowable overload limit and authorized
  if (totalCredits > maxOverloadLimit) {
    return {
      allowed: false,
      currentCredits: input.currentRegisteredCredits,
      newCredits: input.newCourseCredits,
      totalCredits,
      regularLimit,
      maxOverloadLimit,
      isOverload: true,
      requiresOverride: true,
      reason: `Credit load of ${totalCredits} credits exceeds the absolute maximum overload limit of ${maxOverloadLimit} credits for this semester.`,
    };
  }

  // Overload is within ceiling; check if an authorized override is present
  if (input.isOverrideApproved) {
    return {
      allowed: true,
      currentCredits: input.currentRegisteredCredits,
      newCredits: input.newCourseCredits,
      totalCredits,
      regularLimit,
      maxOverloadLimit,
      isOverload: true,
      requiresOverride: true,
    };
  }

  return {
    allowed: false,
    currentCredits: input.currentRegisteredCredits,
    newCredits: input.newCourseCredits,
    totalCredits,
    regularLimit,
    maxOverloadLimit,
    isOverload: true,
    requiresOverride: true,
    reason: `Credit load of ${totalCredits} credits exceeds regular semester maximum (${regularLimit} credits). Overload registration up to ${maxOverloadLimit} credits requires an authorized override.`,
  };
}
