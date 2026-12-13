/**
 * Health checks: endpoints that load balancers, Docker and Kubernetes call
 * every few seconds to decide what to do with this instance.
 *
 *   GET /health        { status: 'ok' }  kept for compatibility with the old API
 *   GET /health/live   LIVENESS:  "is the process alive?" Never touches the database.
 *                      If this fails, the platform RESTARTS the container.
 *   GET /health/ready  READINESS: "can it serve requests right now?" Pings the database.
 *                      If this fails (503), the load balancer stops SENDING TRAFFIC here
 *                      but does not restart it. Also 503 while shutting down, so traffic
 *                      drains away before the process exits.
 *
 * Why liveness must NOT check the database: if MySQL goes down, every instance's
 * liveness would fail and the platform would restart ALL of them, over and
 * over, which doesn't fix MySQL and makes recovery slower.
 */
import { Router } from 'express';
import { logger } from '../../lib/logger.js';

export interface HealthDependencies {
  pingDatabase: () => Promise<void>;
  isShuttingDown: () => boolean;
  readinessTimeoutMs: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createHealthRouter(deps: HealthDependencies): Router {
  const router = Router();

  // Health responses must always be fresh: never cached by proxies.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/live', (_req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  router.get('/ready', async (_req, res) => {
    if (deps.isShuttingDown()) {
      res.status(503).json({ status: 'shutting_down' });
      return;
    }
    try {
      await withTimeout(deps.pingDatabase(), deps.readinessTimeoutMs);
      res.json({ status: 'ready', checks: { database: 'ok' } });
    } catch (error) {
      // Log the real reason; tell the caller only that it's unavailable.
      logger.warn({ err: error }, 'readiness check failed: database unavailable');
      res.status(503).json({ status: 'not_ready', checks: { database: 'unavailable' } });
    }
  });

  return router;
}
