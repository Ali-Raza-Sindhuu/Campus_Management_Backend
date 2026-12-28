import assert from 'node:assert/strict';
import test from 'node:test';
import { codeAt, matchCode, newRecoveryCodes, newSecret, plainCode } from '../src/modules/identity/totp.js';

// Secret "12345678901234567890" of RFC 6238, appendix B (last six digits of its SHA-1 table).
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('SE10: codes match the table of RFC 6238', () => {
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) assert.equal(codeAt(RFC, Math.floor(seconds / 30)), code);
});

test('SE10: one step of clock difference passes, a used code does not', () => {
  const now = 1_800_000_000_000; const step = now / 30_000;
  assert.equal(matchCode(RFC, codeAt(RFC, step), 0, now), step);
  assert.equal(matchCode(RFC, codeAt(RFC, step - 1), 0, now), step - 1);
  assert.equal(matchCode(RFC, codeAt(RFC, step - 2), 0, now), null);
  assert.equal(matchCode(RFC, codeAt(RFC, step), step, now), null);
});

test('SE11: keys and spare codes are random and readable', () => {
  assert.match(newSecret(), /^[A-Z2-7]{32}$/);
  const codes = newRecoveryCodes(); assert.equal(new Set(codes).size, 8);
  for (const code of codes) assert.match(code, /^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}$/);
  assert.equal(plainCode(' k7qm-29xt '), 'K7QM29XT');
});
