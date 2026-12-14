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
  await db.query('DELETE FROM sessions');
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

/** Inserts a campaign with control over timestamps; returns internal id and public id. */
export async function createCampaign(
  db: Queryable,
  options: { name?: string; createdAt?: Date; deletedAt?: Date | null } = {},
): Promise<{ id: number; publicId: string }> {
  const publicId = randomUUID();
  const [result] = await db.execute<ResultSetHeader>(
    'INSERT INTO campaigns (public_id, name, created_at, deleted_at) VALUES (?, ?, ?, ?)',
    [publicId, options.name ?? 'Test campaign', options.createdAt ?? new Date(), options.deletedAt ?? null],
  );
  return { id: result.insertId, publicId };
}

/** Inserts one version. A published version gets published_at (default: now). */
export async function insertVersion(
  db: Queryable,
  campaignId: number,
  options: {
    version: number;
    status?: 'draft' | 'published';
    config?: unknown;
    publishedAt?: Date;
    startsAt?: Date | null;
    endsAt?: Date | null;
  },
): Promise<void> {
  const status = options.status ?? 'draft';
  await db.execute(
    `INSERT INTO campaign_versions (campaign_id, version, status, config_json, published_at, starts_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      campaignId,
      options.version,
      status,
      JSON.stringify(options.config ?? { blocks: [] }),
      status === 'published' ? (options.publishedAt ?? new Date()) : null,
      options.startsAt ?? null,
      options.endsAt ?? null,
    ],
  );
}

export async function countRows(
  db: Queryable,
  table: 'campaigns' | 'campaign_versions' | 'users' | 'sessions',
): Promise<number> {
  // `table` is limited by its TypeScript type to three known names. Identifiers
  // can't be ? placeholders, so they must never come from user input.
  const [rows] = await db.query<({ n: number } & import('mysql2').RowDataPacket)[]>(
    `SELECT COUNT(*) AS n FROM ${table}`,
  );
  return Number(rows[0]?.n ?? 0);
}
