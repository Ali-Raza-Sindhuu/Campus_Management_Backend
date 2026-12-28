import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** One-time codes of an authenticator app: RFC 6238, SHA-1, 6 digits, 30 seconds (what every app expects). */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

export const newSecret = () => [...randomBytes(32)].map((byte) => LETTERS[byte % 32]).join('');

function secretBytes(secret) {
  let bits = 0; let value = 0; const out = [];
  for (const letter of secret) { value = (value << 5) | LETTERS.indexOf(letter); bits += 5; if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); value &= (1 << bits) - 1; } }
  return Buffer.from(out);
}

export function codeAt(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', secretBytes(secret)).update(counter).digest(); const at = hash[19] & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step the code belongs to, or null. One step early or late is accepted; a step already used is not (`lastStep`). */
export function matchCode(secret, code, lastStep = 0, now = Date.now()) {
  const current = Math.floor(now / 1000 / STEP); let found = null;
  for (const step of [current - 1, current, current + 1]) if (step > lastStep && timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(String(code).padStart(6, '0').slice(0, 6)))) found = step;
  return found;
}

/** 8 spare codes such as `K7QM-29XT`, without letters that look like digits. */
const CLEAR = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const part = () => Array.from({ length: 4 }, () => CLEAR[randomInt(CLEAR.length)]).join('');
export const newRecoveryCodes = () => Array.from({ length: 8 }, () => `${part()}-${part()}`);
export const plainCode = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
export const keyUri = (secret, account, issuer) => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
