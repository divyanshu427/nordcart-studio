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
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { ADMIN_RATE_LIMIT, createRateLimiter, type RateLimitOptions } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { createHealthRouter } from './modules/health/health.routes.js';

export interface AppDependencies {
  pingDatabase: () => Promise<void>;
  isShuttingDown?: () => boolean;
  readinessTimeoutMs?: number;
  adminRateLimit?: RateLimitOptions;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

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
      pingDatabase: deps.pingDatabase,
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      readinessTimeoutMs: deps.readinessTimeoutMs ?? 2000,
    }),
  );
  app.use('/admin', createRateLimiter(deps.adminRateLimit ?? ADMIN_RATE_LIMIT));
  // Phase 5: app.use('/admin', campaignRouter); app.use('/storefront', storefrontRouter);

  // 6. Nothing matched → JSON 404.
  app.use(notFound);

  // 7. Errors from anywhere above end up here. Must be LAST.
  app.use(errorHandler);

  return app;
}
