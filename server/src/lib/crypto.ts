import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

/**
 * Application-level encryption for medical free text (visit reason).
 *
 * Why not rely on "the database is encrypted at rest"? Disk encryption protects
 * a stolen hard drive, not a leaked backup, a misconfigured read replica or an
 * over-privileged SQL console. With field encryption, a DB dump contains only
 * ciphertext; the key lives in the app's secret store.
 *
 * Format: [1 byte version][12 byte IV][16 byte auth tag][ciphertext]
 */
const KEY = Buffer.from(config.FIELD_ENCRYPTION_KEY, 'base64').subarray(0, 32);
const VERSION = 1;

export function encryptField(plaintext: string, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  // AAD binds the ciphertext to its row: copying one patient's reason onto
  // another appointment makes decryption fail instead of silently "working".
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function decryptField(blob: Buffer, aad: string): string {
  if (blob.length < 29 || blob[0] !== VERSION) throw new Error('Unsupported ciphertext');
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const decipher = createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]).toString('utf8');
}

export const sha256 = (v: string | Buffer): Buffer => createHash('sha256').update(v).digest();

export function hmac(key: string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

export function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** 6-digit OTP from a CSPRNG (Math.random() is predictable and must never be used here). */
export const otpCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
