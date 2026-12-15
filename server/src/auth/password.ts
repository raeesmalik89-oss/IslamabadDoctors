import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * scrypt (memory-hard, built into Node — no native addon to break on deploy).
 * Parameters follow OWASP's recommendation N=2^15, r=8, p=3 (~32 MiB per hash).
 * Encoded as  scrypt$N$r$p$salt$hash  so parameters can be raised later and
 * old hashes still verify.
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 2 ** 15, R = 8, P = 3, KEYLEN = 32;
const MAXMEM = 128 * N * R * P * 2;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  const actual = await scrypt(password.normalize('NFKC'), salt, expected.length, {
    N: n, r, p, maxmem: 128 * n * r * p * 2,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Used when the email does not exist, so response time doesn't reveal which emails are registered. */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('not-a-real-password');
  await verifyPassword(password, await dummyHash);
}

export const passwordPolicy = (pw: string): string | null => {
  if (pw.length < 10) return 'Password must be at least 10 characters';
  if (pw.length > 128) return 'Password is too long';
  if (!/[a-zA-Z]/.test(pw) || !/\d/.test(pw)) return 'Password must contain letters and numbers';
  return null;
};
