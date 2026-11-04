export const passwordPolicy = {
  minLength: 6,
  uppercase: /[A-Z]/,
  special: /[^A-Za-z0-9\s]/,
} as const;

export function isValidPassword(password: string): boolean {
  return password.length >= passwordPolicy.minLength
    && passwordPolicy.uppercase.test(password)
    && passwordPolicy.special.test(password);
}

export const passwordPolicyMessage = 'Password must be at least 6 characters and include one uppercase letter (A-Z) and one special character (@, #, $, !, %, or &).';
