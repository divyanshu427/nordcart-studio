/**
 * Builds the Express application WITHOUT starting it (no listen()).
 *
 * Why separate from server.ts?
 *   - Tests can create an app and send it fake requests (supertest) without a
 *     real port, and can pass fake dependencies (e.g. a database ping that fails).
 *   - server.ts owns the process-level concerns: ports, signals, shutdown.
 *
 * Dependencies are passed in ("dependency injection") instead of imported,
 * so nothing here reaches for the real database by itself.
 */
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Pool } from 'mysql2/promise';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { ADMIN_RATE_LIMIT, createRateLimiter, LOGIN_RATE_LIMIT, type RateLimitOptions } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { pingDatabase } from './db/pool.js';
import { createRequireAuth, requireTrustedOrigin } from './modules/auth/auth.middleware.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createCampaignRouter } from './modules/campaigns/campaign.routes.js';
import { CampaignService } from './modules/campaigns/campaign.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createStorefrontRouter } from './modules/storefront/storefront.routes.js';
import { StorefrontService } from './modules/storefront/storefront.service.js';

export interface AppDependencies {
  /** The MySQL pool. Creating one doesn't connect, so tests that never query don't need MySQL. */
  pool: Pool;
  /** Override for tests (e.g. a ping that fails). Default: SELECT 1 on the pool. */
  pingDatabase?: () => Promise<void>;
  isShuttingDown?: () => boolean;
  readinessTimeoutMs?: number;
  adminRateLimit?: RateLimitOptions;
  loginRateLimit?: RateLimitOptions;
  /** "Now" for the storefront schedule. Override in tests. */
  clock?: () => Date;
}

/**
 * Largest JSON body accepted. A very large real campaign (30 product grids x 12
 * products, long URLs) is ~150 KB; validation work grows with the body, so the
 * limit is a DoS control too (Phase 10 measured 1 MB of junk at ~320 MB heap).
 */
export const JSON_BODY_LIMIT_BYTES = 256 * 1024;

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Services (business logic) are built here, once, from the injected pool.
  const campaignService = new CampaignService(deps.pool);
  const storefrontService = new StorefrontService(deps.pool, deps.clock);
  const authService = new AuthService(deps.pool);

  // Auth gates (see modules/auth/auth.middleware.ts).
  const requireAuth = createRequireAuth(authService);
  const trustedOrigin = requireTrustedOrigin();

  // Trust N proxies in front of us, so req.ip is the real client's address.
  app.set('trust proxy', env.TRUST_PROXY);

  // ORDER MATTERS: middleware runs top to bottom for every request.

  // 1. Request id + one log line per request. First, so everything after it can log.
  app.use(requestLogger);

  // 2. Security headers (nosniff, no X-Powered-By, HSTS, ...).
  app.use(helmet());

  // 3. CORS: which OTHER websites' JavaScript may call this API from a browser.
  //    The storefront (localhost:5174) calls us directly; the admin goes through
  //    Vite's proxy (same origin) but is listed too.
  app.use(cors({ origin: env.CORS_ORIGINS, maxAge: 600 }));

  // 4. Parse JSON bodies. The size limit stops someone sending a 500 MB body.
  app.use(express.json({ limit: JSON_BODY_LIMIT_BYTES }));
  // Cookies → req.cookies (the session cookie). Unsigned: the token is random
  // and checked against the database, so a signature would add nothing.
  app.use(cookieParser());

  // 5. Routes.
  app.use(
    '/health',
    createHealthRouter({
      pingDatabase: deps.pingDatabase ?? (() => pingDatabase(deps.pool)),
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      readinessTimeoutMs: deps.readinessTimeoutMs ?? 2000,
    }),
  );
  app.use(
    '/auth',
    trustedOrigin,
    createAuthRouter(authService, {
      loginRateLimiter: createRateLimiter(deps.loginRateLimit ?? LOGIN_RATE_LIMIT),
      requireAuth,
    }),
  );
  // Rate limit FIRST (also slows down anyone guessing session tokens), then
  // CSRF origin check, then "who are you?". Everything under /admin needs a login.
  app.use(
    '/admin',
    createRateLimiter(deps.adminRateLimit ?? ADMIN_RATE_LIMIT),
    trustedOrigin,
    requireAuth,
    createCampaignRouter(campaignService),
  );
  app.use('/storefront', createStorefrontRouter(storefrontService));

  // 6. Nothing matched → JSON 404.
  app.use(notFound);

  // 7. Errors from anywhere above end up here. Must be LAST.
  app.use(errorHandler);

  return app;
}
