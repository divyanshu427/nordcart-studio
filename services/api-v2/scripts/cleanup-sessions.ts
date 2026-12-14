/**
 * Removes expired sessions. Logins only clean up after their own user, so
 * sessions of people who never come back would pile up forever without this.
 *
 * Run it on a schedule (e.g. hourly): cron, the hosting platform's scheduler,
 * a Kubernetes CronJob, or with Docker:
 *   docker compose run --rm api node dist/cleanup-sessions.js
 *
 * Safe to run on several machines at once: each DELETE simply finds fewer rows.
 */
import { createPool } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';
import { deleteExpiredSessions } from '../src/modules/auth/auth.repository.js';

const pool = createPool();
try {
  const removed = await deleteExpiredSessions(pool);
  logger.info({ removed }, 'expired sessions cleaned up');
} catch (error) {
  logger.error({ err: error }, 'session cleanup failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
