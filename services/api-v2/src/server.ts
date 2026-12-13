/**
 * Process entry point: `npm run dev` (development) / `node dist/server.js` (production).
 *
 * Responsibilities (everything app.ts deliberately does NOT do):
 *   1. Check the database is reachable BEFORE accepting traffic (fail fast).
 *   2. Listen on the port, with sensible HTTP timeouts.
 *   3. Shut down gracefully on SIGTERM / SIGINT.
 *   4. Crash loudly (and restart via the platform) on unexpected errors.
 */
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { createPool, pingDatabase } from './db/pool.js';
import { waitForDatabase } from './db/waitForDatabase.js';
import { logger } from './lib/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const pool = createPool();
let shuttingDown = false;

const app = createApp({
  pool,
  isShuttingDown: () => shuttingDown,
});

const server = createServer(app);
// Slow-client protection: a client gets 15 s to send headers and 30 s for the
// whole request (Node's default is 5 minutes, an easy way to tie up the server).
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;

function listen(): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject); // e.g. EADDRINUSE: port already taken
    server.listen(env.PORT, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return; // a second Ctrl+C shouldn't start a second shutdown
  shuttingDown = true; // from now on /health/ready answers 503
  logger.info({ reason }, 'shutting down: finishing in-flight requests');

  // Safety net: if something hangs (a stuck request or query), exit anyway.
  // unref() means this timer alone won't keep the process alive.
  setTimeout(() => {
    logger.error('graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  // 1. Stop accepting new connections; resolves once in-flight requests have finished.
  if (server.listening) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  // 2. Close all database connections (waits for running queries).
  await pool.end();

  logger.info('shutdown complete');
  // Let Node exit by itself once everything is closed (flushes logs first).
  process.exitCode = exitCode;
}

// SIGTERM: sent by Docker/Kubernetes/most platforms to stop a container.
// SIGINT: Ctrl+C in the terminal.
process.once('SIGTERM', () => void shutdown('SIGTERM', 0));
process.once('SIGINT', () => void shutdown('SIGINT', 0));

// A bug nobody caught. The process may be in a broken state: log it, shut down,
// and let the platform start a fresh process. Never just keep running.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaught exception');
  void shutdown('uncaughtException', 1);
});

try {
  // 1. Database first (retries temporary errors; see db/waitForDatabase.ts).
  const connected = await waitForDatabase(() => pingDatabase(pool), { isShuttingDown: () => shuttingDown });
  if (connected) {
    logger.info({ database: env.DB_NAME, host: env.DB_HOST }, 'database connection OK');
    await listen();
    logger.info({ port: env.PORT }, `api-v2 listening on http://localhost:${env.PORT}`);
  }
} catch (error) {
  logger.fatal({ err: error }, 'failed to start');
  await shutdown('startup failure', 1);
}
