/**
 * The two kinds of secrets in authentication, and why they're treated differently.
 *
 *  PASSWORDS are chosen by humans: short, guessable, reused. If the users table
 *  leaks, attackers try billions of guesses per second against the hashes.
 *  So we use a deliberately SLOW, MEMORY-HARD hash (argon2id): each guess costs
 *  ~19 MiB of RAM and a few milliseconds, which makes GPUs and custom chips useless.
 *  A fast hash like SHA-256 would let a GPU test ~10 billion guesses per second.
 *
 *  SESSION TOKENS are 256 random bits chosen by the computer. There's nothing
 *  to guess (2^256 possibilities), so a FAST hash (SHA-256) is enough to
 *  store them safely.
 */
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';

// ---------------------------------------------------------------- passwords

/**
 * OWASP's recommended minimum for argon2id: 19 MiB memory, 2 iterations,
 * 1 lane. Written out (not left to library defaults) so a library upgrade
 * can't silently weaken them. The settings are stored INSIDE each hash
 * ($argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>), so old hashes still verify
 * after the settings are raised.
 */
// algorithm 2 = Argon2id (the library's `Algorithm` is a const enum, which
// can't be imported under isolatedModules; 0 = Argon2d, 1 = Argon2i).
const ARGON2ID = 2;
const ARGON2_OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound: hashing a 10 MB "password" would be a cheap way to burn our CPU. */
export const PASSWORD_MAX_LENGTH = 128;

/** A new random salt is generated for every hash, so equal passwords get different hashes. */
export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/** Constant-time comparison inside the library; never compare hashes with ===. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false; // a malformed hash in the database must not crash login
  }
}

/**
 * Used when the email doesn't exist: we still run a full verify against this
 * dummy hash, so "unknown email" takes as long as "wrong password". Otherwise
 * the response TIME would reveal which emails have accounts.
 */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(await dummyHash, password);
}

// ----------------------------------------------------------- session tokens

/** 32 random bytes from the OS's secure generator, URL-safe: 43 characters. */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What the database stores: SHA-256 of the token, as 64 hex characters. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
