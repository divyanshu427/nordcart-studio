/**
 * Runs before every test file. A safety guard: tests may delete data, so they
 * must NEVER run against anything but a dedicated test database.
 */
if (process.env.NODE_ENV !== 'test') {
  throw new Error(`Tests must run with NODE_ENV=test (got "${process.env.NODE_ENV}").`);
}
if (!process.env.DB_NAME?.endsWith('_test')) {
  throw new Error(`Refusing to run tests against database "${process.env.DB_NAME}": name must end in _test.`);
}
