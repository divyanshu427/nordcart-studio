/**
 * Three gates, applied in this order to /admin and /auth:
 *
 *   requireTrustedOrigin  CSRF defence: state-changing requests must come from the admin app
 *   requireAuth           401 unless the request carries a valid session cookie
 *   requireRole('admin')  403 unless the logged-in user has that role
 *
 * 401 = "we don't know who you are" (log in). 403 = "we know who you are, and
 * the answer is no" (logging in again won't help).
 */
import type { CookieOptions, RequestHandler, Response } from 'express';
import { env } from '../../config/env.js';
import { ForbiddenError, UnauthorizedError } from '../../lib/errors.js';
import type { Role } from './auth.repository.js';
import type { AuthService, AuthUser } from './auth.service.js';

/**
 * In production the cookie name carries the `__Host-` prefix: browsers then
 * only accept it if it's Secure, has Path=/ and no Domain, so it can't be set
 * or overwritten by a sibling subdomain. (Not possible over plain http locally.)
 */
export const SESSION_COOKIE = env.NODE_ENV === 'production' ? '__Host-nordcart_session' : 'nordcart_session';

/**
 * httpOnly  JavaScript can't read it: an XSS bug can't steal the session.
 * secure    Only sent over HTTPS (production).
 * sameSite  'lax': not sent on cross-site POST/DELETE (the classic CSRF), but
 *           still sent when you follow a link to the admin from elsewhere.
 * path '/'  Sent to /admin and /auth alike.
 */
export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence in depth. SameSite=lax is not enough here: cookies ignore
 * PORTS, so the storefront (localhost:5174) is the "same site" as the admin
 * (localhost:5173), and a script on the storefront could otherwise send a
 * publish request with the admin's cookie. Browsers always send an `Origin`
 * header on POST/PUT/PATCH/DELETE, so we check it against ADMIN_ORIGINS.
 * Requests without Origin (curl, scripts) carry no browser cookies to abuse.
 */
export function requireTrustedOrigin(allowedOrigins: readonly string[] = env.ADMIN_ORIGINS): RequestHandler {
  return (req, _res, next) => {
    const origin = req.get('origin');
    if (SAFE_METHODS.has(req.method) || origin === undefined || allowedOrigins.includes(origin)) {
      next();
      return;
    }
    throw new ForbiddenError('Request origin not allowed', { code: 'ORIGIN_NOT_ALLOWED' });
  };
}

export function createRequireAuth(authService: AuthService): RequestHandler {
  return async (req, res, next) => {
    const token: string | undefined = req.cookies?.[SESSION_COOKIE];
    const user = await authService.authenticate(token);
    if (!user) {
      // Remove a dead cookie (expired / logged out elsewhere) from the browser.
      if (token) res.clearCookie(SESSION_COOKIE, sessionCookieOptions);
      throw new UnauthorizedError('Please log in', { code: 'UNAUTHENTICATED' });
    }
    res.locals.user = user;
    next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!roles.includes(currentUser(res).role)) {
      throw new ForbiddenError(`Only ${roles.join(' or ')} users can do this`, { code: 'FORBIDDEN' });
    }
    next();
  };
}

/** The logged-in user. Only valid after requireAuth; calling it elsewhere is a bug. */
export function currentUser(res: Response): AuthUser {
  const user = res.locals.user as AuthUser | undefined;
  if (!user) throw new Error('currentUser() called on a route without requireAuth');
  return user;
}
