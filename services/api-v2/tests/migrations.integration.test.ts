/**
 * Migrations from an EMPTY database, against real MySQL (nordcart_test).
 *
 * Every other test file starts from an already-migrated schema. This one checks
 * what a fresh clone, CI, or a new server does: drop everything, migrate from
 * zero, and end with the same schema, safely, even if two migrators start at
 * the same moment (two servers deploying at once).
 */
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { dropAllTables, readMigrationFiles, runMigrations } from '../src/db/migrations.js';
import { openTestDatabase } from './helpers/db.js';

const quiet = { log: () => {} };

async function tablesInTestDatabase(): Promise<string[]> {
  const pool = await openTestDatabase();
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
    );
    return rows.map((row) => String(row.name));
  } finally {
    await pool.end();
  }
}

describe('migrations from scratch', () => {
  it('drop everything → migrate → the full schema is back, and a second run applies nothing', async () => {
    const files = (await readMigrationFiles()).map((file) => file.filename);

    const dropped = await dropAllTables(quiet);
    expect(dropped).toEqual(
      expect.arrayContaining(['campaigns', 'campaign_versions', 'users', 'sessions', 'schema_migrations']),
    );

    const first = await runMigrations(quiet);
    expect(first.applied).toEqual(files); // every file, in order

    const second = await runMigrations(quiet);
    expect(second).toEqual({ applied: [], pending: [] }); // idempotent

    expect(await tablesInTestDatabase()).toEqual(['campaign_versions', 'campaigns', 'schema_migrations', 'sessions', 'users']);
  });

  it('two migrators at the same moment: the lock makes them take turns, each file runs ONCE', async () => {
    await dropAllTables(quiet);

    const [a, b] = await Promise.all([runMigrations(quiet), runMigrations(quiet)]);

    // One did all the work; the other waited for the lock, then found nothing to do.
    const counts = [a.applied.length, b.applied.length].sort();
    expect(counts).toEqual([0, (await readMigrationFiles()).length]);
  });

  it('--status reports without changing anything', async () => {
    const status = await runMigrations({ ...quiet, statusOnly: true });
    expect(status).toEqual({ applied: [], pending: [] });
  });
});
