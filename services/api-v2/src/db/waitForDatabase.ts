/**
 * Startup check: is the database reachable? Called by server.ts BEFORE it
 * starts accepting traffic (fail fast instead of answering 503 to everyone).
 *
 * Retries with growing waits (1 s, 2 s, 4 s, 8 s) for TEMPORARY problems, e.g.
 * MySQL still starting up in Docker (ECONNREFUSED). Gives up at once on
 * problems waiting can't fix (wrong password, unknown database).
 *
 * Everything it depends on (ping, sleep, "are we shutting down?") is a
 * parameter, so tests can run it with a fake clock in milliseconds.
 */
import { setTimeout as realSleep } from 'node:timers/promises';
import { logger } from '../lib/logger.js';

/** Errors that will never fix themselves by waiting. Retrying only delays the inevitable. */
export const NON_RETRYABLE_DB_ERRORS = new Set(['ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ER_DBACCESS_DENIED_ERROR']);

export interface WaitForDatabaseOptions {
  /** Total tries, including the first. Default 5 (waits 1+2+4+8 = 15 s at most). */
  attempts?: number;
  /** First wait; doubles each time. Default 1000 ms. */
  baseDelayMs?: number;
  /** Ctrl+C during startup: stop quietly instead of retrying. */
  isShuttingDown?: () => boolean;
  sleep?: (ms: number) => Promise<unknown>;
}

/**
 * Resolves true once the database answers, false if shutdown began first.
 * Throws the last error for non-retryable problems or when attempts run out.
 */
export async function waitForDatabase(
  ping: () => Promise<void>,
  options: WaitForDatabaseOptions = {},
): Promise<boolean> {
  const attempts = options.attempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const isShuttingDown = options.isShuttingDown ?? (() => false);
  const sleep = options.sleep ?? realSleep;

  for (let attempt = 1; !isShuttingDown(); attempt++) {
    try {
      await ping();
      return true;
    } catch (error) {
      if (isShuttingDown()) return false;
      const code = (error as { code?: string }).code ?? '';
      if (NON_RETRYABLE_DB_ERRORS.has(code) || attempt >= attempts) throw error;

      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      logger.warn({ err: error, attempt, retryInMs: delayMs }, 'database not reachable yet, retrying');
      await sleep(delayMs);
    }
  }
  return false;
}
