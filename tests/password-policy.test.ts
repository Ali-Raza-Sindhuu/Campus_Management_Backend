import { describe, expect, it } from 'vitest';
import { isValidPassword } from '../src/lib/passwordPolicy.js';

describe('password policy', () => {
  it.each(['Hello@1', 'Campus#7', 'Admin!9'])('accepts %s', (password) => {
    expect(isValidPassword(password)).toBe(true);
  });

  it.each(['hello123', 'HELLO123', 'Hello'])('rejects %s', (password) => {
    expect(isValidPassword(password)).toBe(false);
  });

  it('accepts Hello! because it is exactly six characters under the stated policy', () => {
    expect(isValidPassword('Hello!')).toBe(true);
  });
});
