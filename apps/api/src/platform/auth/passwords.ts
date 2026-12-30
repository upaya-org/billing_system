import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number, options: object) => Promise<Buffer>;
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 32;
const OPTIONS = { N, r: R, p: P, maxmem: 64 * 1024 * 1024 };

/** scrypt$N$r$p$salt$hash (base64url); the parameters travel with the hash so they can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFC'), salt, KEYLEN, OPTIONS);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parts = stored?.split('$');
  if (!parts || parts.length !== 6 || parts[0] !== 'scrypt') {
    // Same work as a real check, so a missing password does not answer faster.
    await scryptAsync(password, randomBytes(16), KEYLEN, OPTIONS);
    return false;
  }
  const [, n, r, p, salt, hash] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hash, 'base64url');
  const key = await scryptAsync(password.normalize('NFC'), Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return timingSafeEqual(key, expected);
}

/** 10 to 128 characters, not the email, not all one character. Returns the problem, or null. */
export function passwordProblem(password: string, email?: string | null): string | null {
  if (password.length < 10) return 'use at least 10 characters';
  if (password.length > 128) return 'use at most 128 characters';
  if (email && password.toLowerCase() === email.toLowerCase()) return 'do not use your email as the password';
  if (new Set(password).size < 4) return 'use more different characters';
  return null;
}
