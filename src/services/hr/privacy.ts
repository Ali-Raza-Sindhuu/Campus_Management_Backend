/**
 * Pure CNIC and identity privacy utilities.
 * CNIC format: 13 digits (XXXXX-XXXXXXX-X).
 */
export function normalizeCnic(cnic: string | null | undefined): string | null {
  if (!cnic) return null;
  const digits = cnic.replace(/\D/g, '');
  return digits.length === 13 ? digits : null;
}

export function isValidCnic(cnic: string | null | undefined): boolean {
  if (!cnic) return false;
  return /^\d{5}-?\d{7}-?\d{1}$/.test(cnic.trim());
}

export function formatCnic(digits: string | null | undefined): string | null {
  if (!digits || digits.length !== 13) return null;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
}

export function maskCnic(cnic: string | null | undefined): string | null {
  const norm = normalizeCnic(cnic);
  if (!norm) return null;
  return `${norm.slice(0, 5)}-*******-${norm.slice(12)}`;
}

export function maskBankAccount(accountNumber: string | null | undefined): string | null {
  if (!accountNumber) return null;
  const s = accountNumber.trim();
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(s.length - 4, 4))}${s.slice(-4)}`;
}

export function maskPassport(passport: string | null | undefined): string | null {
  if (!passport) return null;
  const s = passport.trim();
  if (s.length <= 3) return '***';
  return `${s.slice(0, 2)}${'*'.repeat(Math.max(s.length - 3, 3))}${s.slice(-1)}`;
}
