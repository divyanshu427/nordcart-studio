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
      // Quiet test output. Run with TEST_LOG_LEVEL=debug to see the app's logs.
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
    },
  },
});
