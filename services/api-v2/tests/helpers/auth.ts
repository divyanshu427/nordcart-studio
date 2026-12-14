/**
 * Logged-in test users WITHOUT going through POST /auth/login: the user and
 * session rows are inserted directly. Hashing a password with argon2 costs
 * ~15 ms on purpose, so it's done once per test file, not once per test.
 * The real login flow has its own tests (tests/auth.test.ts).
 */
import type { Express } from 'express';
import type { Pool } from 'mysql2/promise';
import request from 'supertest';
import { SESSION_COOKIE } from '../../src/modules/auth/auth.middleware.js';
import { insertSession, insertUser, type Role } from '../../src/modules/auth/auth.repository.js';
import { generateSessionToken, hashPassword, hashSessionToken } from '../../src/modules/auth/crypto.js';
import type { Queryable } from '../../src/db/transaction.js';

export const TEST_PASSWORD = 'correct horse battery staple';
let testPasswordHash: Promise<string> | undefined;

let counter = 0;

/** Inserts a user whose password is TEST_PASSWORD. */
export async function createUser(
  db: Queryable,
  options: { role?: Role; email?: string } = {},
): Promise<{ id: number; email: string; role: Role }> {
  testPasswordHash ??= hashPassword(TEST_PASSWORD);
  const email = options.email ?? `user${++counter}-${Date.now()}@test.local`;
  const role = options.role ?? 'editor';
  const id = await insertUser(db, { email, role, passwordHash: await testPasswordHash });
  return { id, email, role };
}

/** A valid session for the user, as a `Cookie` request header value. */
export async function sessionCookieFor(db: Queryable, userId: number, ttlHours = 1): Promise<string> {
  const token = generateSessionToken();
  await insertSession(db, hashSessionToken(token), userId, ttlHours);
  return `${SESSION_COOKIE}=${token}`;
}

/** A user of the given role plus a session cookie for them. */
export async function loginAs(db: Queryable, role: Role = 'admin') {
  const user = await createUser(db, { role });
  return { user, cookie: await sessionCookieFor(db, user.id) };
}

/** A supertest client that sends the cookie on every request. */
export function asUser(app: Express, cookie: string) {
  return request.agent(app).set('Cookie', cookie);
}

export type { Pool };
