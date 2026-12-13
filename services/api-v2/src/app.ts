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
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Pool } from 'mysql2/promise';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { ADMIN_RATE_LIMIT, createRateLimiter, type RateLimitOptions } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { pingDatabase } from './db/pool.js';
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
  /** "Now" for the storefront schedule. Override in tests. */
  clock?: () => Date;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Services (business logic) are built here, once, from the injected pool.
  const campaignService = new CampaignService(deps.pool);
  const storefrontService = new StorefrontService(deps.pool, deps.clock);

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
  app.use(express.json({ limit: '1mb' }));

  // 5. Routes.
  app.use(
    '/health',
    createHealthRouter({
      pingDatabase: deps.pingDatabase ?? (() => pingDatabase(deps.pool)),
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      readinessTimeoutMs: deps.readinessTimeoutMs ?? 2000,
    }),
  );
  app.use('/admin', createRateLimiter(deps.adminRateLimit ?? ADMIN_RATE_LIMIT), createCampaignRouter(campaignService));
  app.use('/storefront', createStorefrontRouter(storefrontService));

  // 6. Nothing matched → JSON 404.
  app.use(notFound);

  // 7. Errors from anywhere above end up here. Must be LAST.
  app.use(errorHandler);

  return app;
}
