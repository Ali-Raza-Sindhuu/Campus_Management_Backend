/** Integer minor units (paisa/cents) so payroll never drifts. */
export const toMinor = (amount: number): number => Math.round((Number(amount) + Number.EPSILON) * 100);
export const fromMinor = (minor: number): number => Math.round(minor) / 100;
/** Splits an amount in minor units across weights, remainder on the last share, so the parts add up exactly. */
export function allocate(totalMinor: number, weights: number[]): number[] {
  const sum = weights.reduce((total, weight) => total + weight, 0); if (sum <= 0) return weights.map(() => 0);
  const parts = weights.map((weight) => Math.floor((totalMinor * weight) / sum)); const remainder = totalMinor - parts.reduce((total, part) => total + part, 0);
  if (parts.length) parts[parts.length - 1] += remainder; return parts;
}
export const roundMinor = (value: number): number => Math.round(value);
