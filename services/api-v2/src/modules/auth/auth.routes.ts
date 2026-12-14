/**
 * Auth routes, mounted at /auth.
 *
 *   POST /auth/login   { email, password } → 200 { email, role } + session cookie
 *   POST /auth/logout  → 200, session deleted, cookie cleared
 *   GET  /auth/me      → 200 { email, role } | 401
 */
import { Router, type RequestHandler } from 'express';
import { validate, getValidated } from '../../middleware/validate.js';
import { SESSION_COOKIE, sessionCookieOptions } from './auth.middleware.js';
import { loginBody, type LoginBody } from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import { currentUser } from './auth.middleware.js';

export function createAuthRouter(
  authService: AuthService,
  gates: { loginRateLimiter: RequestHandler; requireAuth: RequestHandler },
): Router {
  const router = Router();

  // Responses about who you are must never be cached by a browser or proxy.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post('/login', gates.loginRateLimiter, validate({ body: loginBody }), async (req, res) => {
    const { body } = getValidated<unknown, unknown, LoginBody>(res);
    const result = await authService.login(body.email, body.password);

    // Logging in while holding an old session: end that one (rotation).
    await authService.logout(req.cookies?.[SESSION_COOKIE]);

    res.cookie(SESSION_COOKIE, result.token, { ...sessionCookieOptions, maxAge: result.maxAgeMs });
    res.json({ email: result.user.email, role: result.user.role });
  });

  router.post('/logout', async (req, res) => {
    await authService.logout(req.cookies?.[SESSION_COOKIE]);
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions);
    res.json({ message: 'Logged out' });
  });

  router.get('/me', gates.requireAuth, (_req, res) => {
    const user = currentUser(res);
    res.json({ email: user.email, role: user.role });
  });

  return router;
}
