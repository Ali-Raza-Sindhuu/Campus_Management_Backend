import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM encryption/decryption using HR_DATA_KEY env variable (32 bytes base64).
 * Version prefix format: v1:<iv_hex>:<authTag_hex>:<cipher_hex>
 */
const ALGO = 'aes-256-gcm';

function getKey(): Buffer | null {
  const envKey = process.env.HR_DATA_KEY;
  if (!envKey) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('HR_DATA_KEY environment variable (32-byte base64) is required in production.');
    }
    // Dev fallback key (32 bytes)
    return Buffer.from('12345678901234567890123456789012', 'utf-8');
  }
  const buf = Buffer.from(envKey, 'base64');
  if (buf.length !== 32) {
    throw new Error('HR_DATA_KEY must be a 32-byte base64 encoded string.');
  }
  return buf;
}

export function encryptField(plainText: string | null | undefined): string | null {
  if (plainText == null || plainText === '') return null;
  const key = getKey();
  if (!key) return plainText;

  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag();

  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted}`;
}

export function decryptField(encryptedText: string | null | undefined): string | null {
  if (!encryptedText) return null;
  if (!encryptedText.startsWith('v1:')) return encryptedText;

  const parts = encryptedText.split(':');
  if (parts.length !== 4) return encryptedText;

  const [, ivHex, tagHex, cipherHex] = parts;
  const key = getKey();
  if (!key) return encryptedText;

  try {
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const decipher = createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    throw new Error('Failed to decrypt data or authentication tag mismatch');
  }
}
