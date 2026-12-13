/**
 * Transactions: several SQL statements that succeed or fail TOGETHER.
 *
 *   const result = await withTransaction(pool, async (connection) => {
 *     await connection.execute('UPDATE ...', [...]);
 *     await connection.execute('INSERT ...', [...]);
 *     return something;
 *   });
 *
 * - Every statement inside MUST use `connection`, never `pool`: a pool query
 *   would run on a DIFFERENT connection, outside the transaction.
 * - If `work` throws, everything is rolled back and the error is re-thrown.
 * - On a deadlock, InnoDB aborts one transaction; we run `work` again (up to
 *   3 attempts). So `work` must be safe to repeat: database statements only.
 *   No emails, HTTP calls or other side effects inside it.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { logger } from '../lib/logger.js';
import { isRetryableTransactionError } from './errors.js';

/**
 * "Something you can run SQL on": the pool OR a single connection.
 * Repository functions accept this, so the same function works both on its
 * own (pool) and inside a transaction (connection).
 */
export type Queryable = Pick<PoolConnection, 'query' | 'execute'>;

export interface TransactionOptions {
  /** Total tries including the first one. Default 3. */
  maxAttempts?: number;
}

export async function withTransaction<T>(
  pool: Pool,
  work: (connection: PoolConnection) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;

  for (let attempt = 1; ; attempt++) {
    try {
      return await runOnce(pool, work);
    } catch (error) {
      if (!isRetryableTransactionError(error) || attempt >= maxAttempts) throw error;

      // Random wait ("jitter") so the two transactions that collided don't
      // retry at exactly the same moment and collide again.
      const delayMs = Math.round(20 * attempt + Math.random() * 30 * attempt);
      logger.warn({ err: error, attempt, retryInMs: delayMs }, 'transaction deadlock, retrying');
      await sleep(delayMs);
    }
  }
}

async function runOnce<T>(pool: Pool, work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await pool.getConnection();
  let reusable = true;

  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      // The connection is in an unknown state (e.g. the network dropped).
      // Never hand it back to the pool: the next user could inherit a broken
      // or half-finished transaction.
      reusable = false;
      logger.error({ err: rollbackError }, 'rollback failed; discarding the connection');
    }
    throw error; // the ORIGINAL error, not the rollback error
  } finally {
    // ALWAYS give the connection back (or destroy it). Forgetting this "leaks"
    // it: after DB_POOL_SIZE leaks, every query waits forever and the API freezes.
    if (reusable) connection.release();
    else connection.destroy();
  }
}
