/**
 * Usage:
 *   npm run migrate          apply pending migrations to the dev database (.env)
 *   npm run migrate:status   list applied / pending migrations, change nothing
 *   npm run migrate:test     apply pending migrations to the test database (.env.test)
 */
import { runMigrations } from '../src/db/migrations.js';

const statusOnly = process.argv.includes('--status');

try {
  await runMigrations({ statusOnly });
} catch (error) {
  console.error(`[migrate] FAILED: ${(error as Error).message}`);
  // exitCode (rather than process.exit) lets open connections close cleanly first.
  process.exitCode = 1;
}
