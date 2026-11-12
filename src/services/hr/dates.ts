/** Pure ISO date helpers (YYYY-MM-DD) used across the HR module. All arithmetic is done in UTC to avoid time-zone drift. */
const toUtc = (iso: string): number => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const todayIso = (): string => new Date().toISOString().slice(0, 10);
export const addDays = (iso: string, days: number): string => fromUtc(toUtc(iso) + days * 86400000);
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number); const total = (y * 12 + (m - 1)) + months; const year = Math.floor(total / 12); const month = (total % 12 + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(); return fromUtc(Date.UTC(year, month, Math.min(d, last)));
}
export const daysBetween = (fromIso: string, toIso: string): number => Math.round((toUtc(toIso) - toUtc(fromIso)) / 86400000);
/** Inclusive overlap of two periods; a null end means open-ended. */
export function overlaps(aFrom: string, aUntil: string | null | undefined, bFrom: string, bUntil: string | null | undefined): boolean {
  const aEnd = aUntil ?? '9999-12-31'; const bEnd = bUntil ?? '9999-12-31'; return aFrom <= bEnd && bFrom <= aEnd;
}
export function ageOn(dateOfBirth: string, onDate: string): number {
  const [by, bm, bd] = dateOfBirth.slice(0, 10).split('-').map(Number); const [y, m, d] = onDate.slice(0, 10).split('-').map(Number);
  let age = y - by; if (m < bm || (m === bm && d < bd)) age -= 1; return age;
}
export function monthRange(year: number, month: number): { from: string; to: string; days: number } {
  const from = fromUtc(Date.UTC(year, month - 1, 1)); const days = new Date(Date.UTC(year, month, 0)).getUTCDate(); return { from, to: fromUtc(Date.UTC(year, month - 1, days)), days };
}
/** ISO weekday: Monday 1 ... Sunday 7. */
export function isoWeekday(iso: string): number { const day = new Date(toUtc(iso)).getUTCDay(); return day === 0 ? 7 : day; }
export const isWeekend = (iso: string): boolean => isoWeekday(iso) >= 6;
export function eachDay(fromIso: string, toIso: string): string[] { const days: string[] = []; for (let cursor = fromIso; cursor <= toIso; cursor = addDays(cursor, 1)) days.push(cursor); return days; }
export const maxIso = (a: string, b: string): string => (a >= b ? a : b);
export const minIso = (a: string, b: string): string => (a <= b ? a : b);
export const isIsoDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
