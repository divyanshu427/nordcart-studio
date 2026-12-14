/**
 * Connection settings shared by every MySQL connection this service opens:
 * the migration runner, the seed script, and (from Phase 4) the app's pool.
 * Keeping them in one place means all connections behave identically.
 */
import mysql, { type Connection, type ConnectionOptions } from 'mysql2/promise';
import { env, isLoopbackHost } from '../config/env.js';

export interface DbCredentials {
  user: string;
  password: string;
}

export function baseConnectionOptions(credentials: DbCredentials): ConnectionOptions {
  return {
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: credentials.user,
    password: credentials.password,
    // Must match the tables' collation. NOTE: mysql2 maps plain 'utf8mb4' to the
    // older utf8mb4_general_ci, which can cause "Illegal mix of collations" errors.
    charset: 'UTF8MB4_0900_AI_CI',
    // JS Date ↔ DATETIME conversions are done in UTC.
    timezone: 'Z',
    connectTimeout: 10_000,
    // Encrypt traffic to remote databases. Never use rejectUnauthorized: false.
    ssl: env.DB_SSL ? { rejectUnauthorized: true } : undefined,
    // MySQL 8+/9 logins (caching_sha2_password): whenever the server's password
    // cache is empty (e.g. after a MySQL RESTART), the client must encrypt the
    // password with the server's RSA public key. Without TLS, fetching that key
    // is blocked by default (a network attacker could swap in their own key), so
    // the CORRECT password would be rejected with PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED.
    // Allowed only where there is no network path to attack: loopback, or a
    // private network someone explicitly vouched for with DB_ALLOW_PLAINTEXT.
    // Remote databases use TLS instead (enforced in production by config/env.ts).
    allowPublicKeyRetrieval: !env.DB_SSL && (isLoopbackHost(env.DB_HOST) || env.DB_ALLOW_PLAINTEXT),
  };
}

/** Run on every new connection so NOW(), CURRENT_TIMESTAMP etc. are UTC too. */
export const SET_UTC_SQL = "SET time_zone = '+00:00'";

/**
 * Opens ONE connection (not a pool). Used by short-lived scripts.
 * `multipleStatements` lets one query() call run a whole .sql file. It is
 * dangerous (it makes SQL injection far worse), so only the migrator enables it.
 */
export async function openConnection(
  credentials: DbCredentials,
  options: { multipleStatements?: boolean } = {},
): Promise<Connection> {
  const connection = await mysql.createConnection({
    ...baseConnectionOptions(credentials),
    multipleStatements: options.multipleStatements ?? false,
  });
  await connection.query(SET_UTC_SQL);
  return connection;
}
