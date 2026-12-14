/**
 * A small, production-style migration runner.
 *
 * How it works:
 *   1. Reads migrations/NNN_description.sql, sorted by filename.
 *   2. Records every applied file in the `schema_migrations` table, with a
 *      SHA-256 checksum of its contents.
 *   3. Applies only files that are not recorded yet, in order.
 *   4. Refuses to run if an applied file was edited, deleted, or a new file
 *      was added "in the past" (lower number than the newest applied one).
 *   5. Holds a MySQL named lock while running, so two deploys starting at the
 *      same moment can't apply the same migration twice.
 *
 * Runs as the migrator user (has DDL rights); the app user never can.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { env, requireMigratorCredentials } from '../config/env.js';
import { openConnection } from './connection.js';

/**
 * The migrations/ folder of this package. Found by walking UP from this file to
 * the folder that has both package.json and migrations/, so it works from
 * src/db/ (tsx), from dist/ (the production bundle) and inside the Docker image.
 * A fixed relative path would break as soon as the code moves into dist/.
 */
function findMigrationsDir(): string {
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'package.json')) && existsSync(path.join(dir, 'migrations'))) {
      return path.join(dir, 'migrations') + path.sep;
    }
    if (path.dirname(dir) === dir) throw new Error('migrations/ folder not found');
  }
}

export const MIGRATIONS_DIR = findMigrationsDir();

/** e.g. 003_create_campaign_versions.sql */
const FILENAME_PATTERN = /^(\d{3})_[a-z0-9_]+\.sql$/;
const LOCK_TIMEOUT_SECONDS = 30;

export interface MigrationFile {
  filename: string;
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  filename: string;
  checksum: string;
  appliedAt: Date;
}

export interface MigrationPlan {
  pending: MigrationFile[];
  problems: string[];
}

type Log = (message: string) => void;

// ---------------------------------------------------------------------------
// Pure helpers (no database): easy to unit-test.
// ---------------------------------------------------------------------------

export function checksumOf(sql: string): string {
  // Normalise Windows line endings so the same file has the same checksum on every OS.
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

export async function readMigrationFiles(dir: string = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();

  const badNames = entries.filter((name) => !FILENAME_PATTERN.test(name));
  if (badNames.length > 0) {
    throw new Error(
      `Badly named migration file(s): ${badNames.join(', ')}. Use NNN_lowercase_words.sql`,
    );
  }

  const seenNumbers = new Map<string, string>();
  for (const name of entries) {
    const number = name.slice(0, 3);
    const other = seenNumbers.get(number);
    if (other) throw new Error(`Two migrations share number ${number}: ${other} and ${name}`);
    seenNumbers.set(number, name);
  }

  return Promise.all(
    entries.map(async (filename) => {
      const sql = await readFile(path.join(dir, filename), 'utf8');
      return { filename, checksum: checksumOf(sql), sql };
    }),
  );
}

/** Compares files on disk with what the database says was applied. */
export function planMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationPlan {
  const problems: string[] = [];
  const filesByName = new Map(files.map((file) => [file.filename, file]));
  const appliedByName = new Map(applied.map((row) => [row.filename, row]));

  for (const row of applied) {
    const file = filesByName.get(row.filename);
    if (!file) {
      problems.push(`${row.filename} was applied but the file no longer exists.`);
    } else if (file.checksum !== row.checksum) {
      problems.push(
        `${row.filename} was edited after it was applied. Never edit an applied ` +
          `migration: restore the original and add a new migration instead.`,
      );
    }
  }

  const pending = files.filter((file) => !appliedByName.has(file.filename));

  const newestApplied = applied.map((row) => row.filename).sort().at(-1);
  if (newestApplied) {
    for (const file of pending) {
      if (file.filename < newestApplied) {
        problems.push(
          `${file.filename} is older than the already-applied ${newestApplied}. ` +
            `Renumber it so it comes after the newest applied migration.`,
        );
      }
    }
  }

  return { pending, problems };
}

// ---------------------------------------------------------------------------
// Database steps
// ---------------------------------------------------------------------------

async function ensureMigrationsTable(connection: Connection): Promise<void> {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename     VARCHAR(255) NOT NULL,
      checksum     CHAR(64)     NOT NULL,
      applied_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      execution_ms INT UNSIGNED NOT NULL,
      PRIMARY KEY (filename)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `);
}

async function readApplied(connection: Connection): Promise<AppliedMigration[]> {
  const [rows] = await connection.query<RowDataPacket[]>(
    'SELECT filename, checksum, applied_at FROM schema_migrations ORDER BY filename',
  );
  return rows.map((row) => ({
    filename: String(row.filename),
    checksum: String(row.checksum),
    appliedAt: row.applied_at as Date,
  }));
}

/** MySQL named lock: only one connection can hold a given name at a time. */
async function withMigrationLock<T>(connection: Connection, work: () => Promise<T>): Promise<T> {
  const lockName = `nordcart_migrate_${env.DB_NAME}`;
  const [rows] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS acquired', [
    lockName,
    LOCK_TIMEOUT_SECONDS,
  ]);
  if (rows[0]?.acquired !== 1) {
    throw new Error(
      `Could not get the migration lock within ${LOCK_TIMEOUT_SECONDS}s. Is another migration running?`,
    );
  }
  try {
    return await work();
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lockName]);
  }
}

async function openMigratorConnection(): Promise<Connection> {
  return openConnection(requireMigratorCredentials(), { multipleStatements: true });
}

// ---------------------------------------------------------------------------
// Public entry points (used by scripts/migrate.ts, scripts/db-reset.ts, tests)
// ---------------------------------------------------------------------------

export async function runMigrations(
  options: { statusOnly?: boolean; log?: Log } = {},
): Promise<{ applied: string[]; pending: string[] }> {
  const log = options.log ?? console.log;
  const files = await readMigrationFiles();
  const connection = await openMigratorConnection();

  try {
    return await withMigrationLock(connection, async () => {
      await ensureMigrationsTable(connection);
      const alreadyApplied = await readApplied(connection);
      const { pending, problems } = planMigrations(files, alreadyApplied);

      log(`[migrate] database ${env.DB_NAME}: ${alreadyApplied.length} applied, ${pending.length} pending`);

      if (problems.length > 0) {
        throw new Error(`Refusing to migrate:\n  - ${problems.join('\n  - ')}`);
      }

      if (options.statusOnly) {
        for (const row of alreadyApplied) log(`  applied  ${row.filename}  (${row.appliedAt.toISOString()})`);
        for (const file of pending) log(`  pending  ${file.filename}`);
        return { applied: [], pending: pending.map((file) => file.filename) };
      }

      if (pending.length === 0) {
        log('[migrate] nothing to migrate: database is up to date');
        return { applied: [], pending: [] };
      }

      const appliedNow: string[] = [];
      for (const file of pending) {
        const started = performance.now();
        try {
          await connection.query(file.sql);
        } catch (error) {
          // DDL statements auto-commit in MySQL: they can't be rolled back.
          // If a file had several statements, some may already have run.
          throw new Error(
            `${file.filename} failed: ${(error as Error).message}\n` +
              `  Note: MySQL DDL can't be rolled back. Check the schema by hand before retrying.`,
          );
        }
        const executionMs = Math.round(performance.now() - started);
        await connection.execute(
          'INSERT INTO schema_migrations (filename, checksum, execution_ms) VALUES (?, ?, ?)',
          [file.filename, file.checksum, executionMs],
        );
        appliedNow.push(file.filename);
        log(`[migrate] applied ${file.filename} (${executionMs} ms)`);
      }

      log(`[migrate] done: ${appliedNow.length} migration(s) applied`);
      return { applied: appliedNow, pending: [] };
    });
  } finally {
    await connection.end();
  }
}

/** Drops EVERY table in the configured database. Development and test only. */
export async function dropAllTables(options: { log?: Log } = {}): Promise<string[]> {
  const log = options.log ?? console.log;
  assertResettable();

  const connection = await openMigratorConnection();
  try {
    return await withMigrationLock(connection, async () => {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`,
      );
      const tables = rows.map((row) => String(row.name));
      if (tables.length === 0) return tables;

      // Foreign keys would otherwise force a specific drop order. This setting
      // only affects THIS connection (session), not other users of the database.
      await connection.query('SET FOREIGN_KEY_CHECKS = 0');
      // mysql.escapeId quotes identifiers safely (`name`): never paste names into SQL raw.
      await connection.query(`DROP TABLE ${tables.map((t) => mysql.escapeId(t)).join(', ')}`);
      await connection.query('SET FOREIGN_KEY_CHECKS = 1');

      log(`[db:reset] dropped ${tables.length} table(s) from ${env.DB_NAME}: ${tables.join(', ')}`);
      return tables;
    });
  } finally {
    await connection.end();
  }
}

/** Two independent safety checks before anything destructive. */
export function assertResettable(settings: Pick<typeof env, 'NODE_ENV' | 'DB_NAME'> = env): void {
  if (settings.NODE_ENV === 'production') {
    throw new Error('Refusing to reset: NODE_ENV is "production".');
  }
  if (!/_(dev|test)$/.test(settings.DB_NAME)) {
    throw new Error(`Refusing to reset "${settings.DB_NAME}": only databases ending in _dev or _test.`);
  }
}
