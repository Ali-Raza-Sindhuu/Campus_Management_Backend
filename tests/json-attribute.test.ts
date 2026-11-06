import { describe, expect, it } from 'vitest';
import { parseJsonAttribute } from '../src/db/jsonAttribute.js';

describe('JSON model attributes', () => {
  it('parses JSON strings returned by MySQL-compatible drivers', () => {
    expect(parseJsonAttribute<string[]>('["MATRIC","INTERMEDIATE"]')).toEqual(['MATRIC', 'INTERMEDIATE']);
    expect(parseJsonAttribute<{ firstName: string }>('{"firstName":"Test"}')).toEqual({ firstName: 'Test' });
  });

  it('preserves already parsed and nullable JSON values', () => {
    const parsed = ['MATRIC'];
    expect(parseJsonAttribute(parsed)).toBe(parsed);
    expect(parseJsonAttribute(null)).toBeNull();
  });

  it('surfaces malformed stored JSON instead of hiding corrupted data', () => {
    expect(() => parseJsonAttribute('{invalid')).toThrow(SyntaxError);
  });
});
