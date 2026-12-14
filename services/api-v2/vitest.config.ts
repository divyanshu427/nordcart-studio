/**
 * Test configuration.
 *
 * Tests read settings from .env.test (database nordcart_test), never .env.
 * In CI there is no .env.test file: the CI job sets the variables itself.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

const envFile = new URL('./.env.test', import.meta.url);
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // Integration tests share ONE test database and empty its tables before each
    // test, so test files must not run at the same time.
    fileParallelism: false,
    env: {
      ...fileEnv,
      NODE_ENV: 'test',
      // Tests assert these origins, so they are pinned HERE, not left to a local
      // .env.test (CI has none: the first CI run failed exactly on this).
      CORS_ORIGINS: 'http://localhost:5173,http://localhost:5174',
      ADMIN_ORIGINS: 'http://localhost:5173',
      // Quiet test output. Run with TEST_LOG_LEVEL=debug to see the app's logs.
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
    },

    // `npm run test:coverage`: which lines of src/ did the tests actually run?
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // server.ts is process wiring (signals, listen, exit). Its logic was moved
      // out to testable modules (waitForDatabase, createApp); what's left is
      // checked by the smoke test and the shutdown experiments, not unit tests.
      exclude: ['src/server.ts'],
      reporter: ['text-summary', 'html'], // html report: coverage/index.html
      // The build FAILS if coverage drops below these. Set just under today's
      // numbers: raise them as tests improve, never lower them to "get green".
      thresholds: { statements: 96, branches: 89, functions: 98, lines: 97 },
    },
  },
});
