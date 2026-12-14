/**
 * Login, logout and "who is this request from?".
 */
import type { Pool } from 'mysql2/promise';
import { env } from '../../config/env.js';
import { UnauthorizedError } from '../../lib/errors.js';
import * as repository from './auth.repository.js';
import type { Role } from './auth.repository.js';
import { burnPasswordCheck, generateSessionToken, hashSessionToken, verifyPassword } from './crypto.js';

/** The logged-in user, as the rest of the app sees it. `id` is internal: never sent to clients. */
export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

export interface LoginResult {
  /** The plain token: goes into the cookie, and nowhere else. */
  token: string;
  user: AuthUser;
  maxAgeMs: number;
}

/** What a real token looks like (43 base64url characters). Anything else is rejected without a query. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** ONE message for "no such email" and "wrong password": don't reveal which accounts exist. */
const invalidCredentials = () =>
  new UnauthorizedError('Invalid email or password', { code: 'INVALID_CREDENTIALS' });

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly ttlHours: number = env.SESSION_TTL_HOURS,
  ) {}

  async login(email: string, password: string): Promise<LoginResult> {
    const user = await repository.findUserByEmail(this.pool, email);
    if (!user) {
      await burnPasswordCheck(password); // same time cost as a real check
      throw invalidCredentials();
    }
    if (!(await verifyPassword(user.password_hash, password))) {
      throw invalidCredentials();
    }

    // A brand-new token on every login. Never reuse one a client brought along
    // (that would allow "session fixation": an attacker plants a token in your
    // browser, you log in, and the attacker's token is now logged in too).
    const token = generateSessionToken();
    await repository.insertSession(this.pool, hashSessionToken(token), user.id, this.ttlHours);
    await repository.deleteExpiredSessionsOf(this.pool, user.id);

    return {
      token,
      user: { id: user.id, email: user.email, role: user.role },
      maxAgeMs: this.ttlHours * 60 * 60 * 1000,
    };
  }

  /** The user for a session token, or undefined (missing, malformed, unknown or expired). */
  async authenticate(token: string | undefined): Promise<AuthUser | undefined> {
    if (!token || !TOKEN_FORMAT.test(token)) return undefined;
    const row = await repository.findSessionUser(this.pool, hashSessionToken(token));
    return row ? { id: row.id, email: row.email, role: row.role } : undefined;
  }

  /** Deletes the session server-side. Afterwards the token is worthless, even if someone copied it. */
  async logout(token: string | undefined): Promise<void> {
    if (!token || !TOKEN_FORMAT.test(token)) return;
    await repository.deleteSession(this.pool, hashSessionToken(token));
  }
}
