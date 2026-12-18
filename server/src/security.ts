import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

// Argon2id with the OWASP minimum settings (19 MiB, 2 passes, 1 lane).
const options = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const hashPassword = (p: string) => hash(p, options);
export const checkPassword = (stored: string, p: string) => verify(stored, p).catch(() => false);

let dummy: Promise<string> | undefined;
/** Verifying against this takes as long as a real check, so unknown emails cannot be told apart by timing. */
export const burnTime = async (p: string) => { dummy ??= hashPassword('not-a-real-password-0'); await checkPassword(await dummy, p); };

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export function sameSecret(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const common = new Set(['password12', 'password123', '1234567890', 'qwertyuiop1', 'iloveyou123', 'admin12345', 'welcome123', 'password1234']);
/** Empty string means the password is acceptable. The web pages use the same rule. */
export function passwordProblem(p: string, email = ''): string {
  if (p.length < 10) return 'Use at least 10 characters.';
  if (p.length > 128) return 'Use 128 characters or fewer.';
  if (!/[a-z]/i.test(p) || !/\d/.test(p)) return 'Use letters and at least one number.';
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  if (local.length > 3 && p.toLowerCase().includes(local)) return 'Do not put your email name in the password.';
  if (common.has(p.toLowerCase())) return 'That password is too common.';
  return '';
}
