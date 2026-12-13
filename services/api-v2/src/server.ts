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
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { createPool, pingDatabase } from './db/pool.js';
import { logger } from './lib/logger.js';

const STARTUP_DB_ATTEMPTS = 5;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const pool = createPool();
let shuttingDown = false;

const app = createApp({
  pingDatabase: () => pingDatabase(pool),
  isShuttingDown: () => shuttingDown,
});

const server = createServer(app);
// Slow-client protection: a client gets 15 s to send headers and 30 s for the
// whole request (Node's default is 5 minutes, an easy way to tie up the server).
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;

/**
 * Errors that will never fix themselves by waiting: wrong password, unknown
 * database. Retrying those only delays the (inevitable) failure.
 */
const NON_RETRYABLE_DB_ERRORS = new Set(['ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ER_DBACCESS_DENIED_ERROR']);

/**
 * Retries with growing waits (1 s, 2 s, 4 s...) for TEMPORARY problems, e.g.
 * MySQL still starting up in Docker (ECONNREFUSED).
 */
async function waitForDatabase(): Promise<void> {
  for (let attempt = 1; !shuttingDown; attempt++) {
    try {
      await pingDatabase(pool);
      logger.info({ database: env.DB_NAME, host: env.DB_HOST }, 'database connection OK');
      return;
    } catch (error) {
      if (shuttingDown) return; // Ctrl+C during startup: stop quietly
      const code = (error as { code?: string }).code ?? '';
      if (NON_RETRYABLE_DB_ERRORS.has(code) || attempt >= STARTUP_DB_ATTEMPTS) throw error;
      const delayMs = 1000 * 2 ** (attempt - 1);
      logger.warn({ err: error, attempt, retryInMs: delayMs }, 'database not reachable yet, retrying');
      await sleep(delayMs);
    }
  }
}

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
  await waitForDatabase();
  if (!shuttingDown) {
    await listen();
    logger.info({ port: env.PORT }, `api-v2 listening on http://localhost:${env.PORT}`);
  }
} catch (error) {
  logger.fatal({ err: error }, 'failed to start');
  await shutdown('startup failure', 1);
}
