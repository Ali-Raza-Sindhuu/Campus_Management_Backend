import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 64;

/** Password hash format: scrypt$N$r$p$saltB64$hashB64 (Node built-in, no native dependency). */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(actual, expected);
}

/** A valid hash of a random password, used so unknown identifiers take as long as real ones. */
export const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** ULID-style public id (26 chars, time-sortable). */
export function publicId() {
  let time = Date.now();
  let out = '';
  for (let index = 0; index < 10; index += 1) { out = CROCKFORD[time % 32] + out; time = Math.floor(time / 32); }
  for (const byte of randomBytes(16)) out += CROCKFORD[byte % 32];
  return out;
}

/** docs/12 P-11 password policy: ≥ 10 chars with upper, lower and a digit. */
export const PASSWORD_RULES = [
  [/.{10,}/, 'at least 10 characters'],
  [/[A-Z]/, 'an uppercase letter'],
  [/[a-z]/, 'a lowercase letter'],
  [/\d/, 'a number'],
];
export const passwordProblems = (password) => PASSWORD_RULES.filter(([rule]) => !rule.test(password)).map(([, text]) => text);
