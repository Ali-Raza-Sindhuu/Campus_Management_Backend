import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../../config/env.js';

/** Personal identifiers at rest (docs/13 HR2): AES-256-GCM ciphertext plus a keyed hash for uniqueness lookups. */
const key = createHash('sha256').update(config.dataKey).digest();

export function encryptField(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`;
}

export function decryptField(stored) {
  if (!stored) return null;
  const [version, iv, tag, body] = stored.split('.');
  if (version !== 'v1') return null;
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}

export const hashField = (value) => createHmac('sha256', key).update(String(value).trim()).digest('hex');

/** 35202-1234567-1 → 35202-*******-1 */
export const maskCnic = (cnic) => `${cnic.slice(0, 5)}-*******-${cnic.slice(-1)}`;
