/**
 * Helpers for tests that use the REAL test database (nordcart_test).
 * tests/setup.ts has already checked that DB_NAME ends in _test.
 */
import { randomUUID } from 'node:crypto';
import type { Pool, ResultSetHeader } from 'mysql2/promise';
import { runMigrations } from '../../src/db/migrations.js';
import { createPool } from '../../src/db/pool.js';
import type { Queryable } from '../../src/db/transaction.js';

/** Brings the test schema up to date (safe to call from every test file) and opens a pool. */
export async function openTestDatabase(): Promise<Pool> {
  await runMigrations({ log: () => {} });
  return createPool();
}

/** Empties every table, children first (foreign keys). DELETE, because the app user can't TRUNCATE. */
export async function clearTables(db: Queryable): Promise<void> {
  await db.query('DELETE FROM campaign_versions');
  await db.query('DELETE FROM campaigns');
  await db.query('DELETE FROM users');
}

/** Inserts a campaign and returns its internal id. */
export async function insertCampaign(db: Queryable, name = 'Test campaign'): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>('INSERT INTO campaigns (public_id, name) VALUES (?, ?)', [
    randomUUID(),
    name,
  ]);
  return result.insertId;
}

export async function countRows(db: Queryable, table: 'campaigns' | 'campaign_versions' | 'users'): Promise<number> {
  // `table` is limited by its TypeScript type to three known names. Identifiers
  // can't be ? placeholders, so they must never come from user input.
  const [rows] = await db.query<({ n: number } & import('mysql2').RowDataPacket)[]>(
    `SELECT COUNT(*) AS n FROM ${table}`,
  );
  return Number(rows[0]?.n ?? 0);
}
