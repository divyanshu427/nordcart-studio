/**
 * The app's MySQL connection pool.
 *
 * A pool keeps a few connections open and lends them out per query, instead of
 * opening a new connection for every request (opening one costs a network
 * round-trip, TLS handshake and authentication: far too slow per request).
 *
 * Connects as DB_USER (nordcart_app): SELECT/INSERT/UPDATE/DELETE only.
 */
import mysql from 'mysql2';
import type { Pool } from 'mysql2/promise';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { baseConnectionOptions, SET_UTC_SQL } from './connection.js';

export function createPool(): Pool {
  // Built with the core (callback) API, then converted with .promise().
  // Reason: the pool's 'connection' event hands over a CALLBACK-style
  // connection object, even on a promise pool (whose TypeScript types wrongly
  // say otherwise). Listening on the core pool keeps types and runtime in sync.
  const corePool = mysql.createPool({
    ...baseConnectionOptions({ user: env.DB_USER, password: env.DB_PASSWORD }),
    connectionLimit: env.DB_POOL_SIZE, // max open connections from this process
    waitForConnections: true, // when all are busy, queue the request instead of failing...
    queueLimit: 100, // ...but not forever: beyond 100 waiting, fail fast (overload)
    maxIdle: env.DB_POOL_SIZE, // idle connections kept open for reuse
    idleTimeout: 60_000, // close connections idle for 60 s
    enableKeepAlive: true, // TCP keep-alive: detect connections a firewall silently dropped
    keepAliveInitialDelay: 10_000,
    multipleStatements: false, // NEVER true on the app pool (see Phase 2 notes)
  });

  // Runs once per NEW physical connection, before it is used for any query.
  corePool.on('connection', (connection) => {
    connection.query(SET_UTC_SQL, (error) => {
      if (error) {
        logger.error({ err: error }, 'failed to set UTC time zone on new connection; discarding it');
        connection.destroy();
      }
    });
  });

  return corePool.promise();
}

/** Cheapest possible round-trip: proves the database is reachable and our login works. */
export async function pingDatabase(pool: Pool): Promise<void> {
  await pool.query('SELECT 1');
}
