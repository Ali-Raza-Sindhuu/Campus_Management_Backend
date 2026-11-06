export function parseJsonAttribute<T>(value: T | string | null | undefined): T | null | undefined {
  if (typeof value !== 'string') return value;
  return JSON.parse(value) as T;
}
