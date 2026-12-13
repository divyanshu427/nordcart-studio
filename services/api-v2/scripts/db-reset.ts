/**
 * Usage: npm run db:reset
 *
 * Drops every table in the dev database and re-runs all migrations, giving you
 * a clean, empty schema. Refuses to run in production or on any database whose
 * name doesn't end in _dev or _test. Run `npm run seed` afterwards for demo data.
 */
import { dropAllTables, runMigrations } from '../src/db/migrations.js';

try {
  await dropAllTables();
  await runMigrations();
} catch (error) {
  console.error(`[db:reset] FAILED: ${(error as Error).message}`);
  process.exitCode = 1;
}
