/** Money helpers: all arithmetic is done in integer minor units (cents/paisa) to avoid floating point drift. */
export const toMinor = (value: number): number => Math.round((Number(value) + Number.EPSILON) * 100);
export const fromMinor = (minor: number): number => Math.round(minor) / 100 + 0; // + 0 turns -0 into 0
export const round2 = (value: number): number => fromMinor(toMinor(value));
/** Splits `total` minor units by weights, giving the rounding remainder to the last bucket. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const parts = weights.map((weight) => Math.floor((total * weight) / sum));
  parts[parts.length - 1] += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}
