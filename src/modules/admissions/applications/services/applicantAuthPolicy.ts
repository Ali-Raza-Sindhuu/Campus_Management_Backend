export const applicantOtpMaxAttempts = 5;
export const applicantLoginMaxAttempts = 5;

export function isApplicantOtpUsable(input: {
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
}, now = new Date()): boolean {
  return input.consumedAt === null && input.expiresAt > now && input.attempts < applicantOtpMaxAttempts;
}

export function nextApplicantLoginFailure(attempts: number, now = new Date()): {
  failedLoginAttempts: number;
  lockedUntil: Date | null;
} {
  const nextAttempts = attempts + 1;
  if (nextAttempts >= applicantLoginMaxAttempts) {
    return { failedLoginAttempts: 0, lockedUntil: new Date(now.getTime() + 15 * 60 * 1000) };
  }
  return { failedLoginAttempts: nextAttempts, lockedUntil: null };
}

export function normalizeApplicantNationalId(value: string): string {
  return value.replace(/\D/g, '');
}
