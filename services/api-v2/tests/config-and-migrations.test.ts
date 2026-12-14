/**
 * Unit tests for pure functions: no HTTP, no database.
 */
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { assertResettable, checksumOf, planMigrations, type MigrationFile } from '../src/db/migrations.js';

describe('parseEnv', () => {
  const valid = {
    NODE_ENV: 'development',
    DB_HOST: '127.0.0.1',
    DB_NAME: 'nordcart_dev',
    DB_USER: 'nordcart_app',
    DB_PASSWORD: 'secret',
  };

  it('converts strings to real types and applies defaults', () => {
    const env = parseEnv({ ...valid, DB_PORT: '3307', DB_SSL: 'false', CORS_ORIGINS: 'http://a.test, http://b.test' });
    expect(env.DB_PORT).toBe(3307);
    expect(env.DB_SSL).toBe(false); // the STRING "false" must become the boolean false
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
    expect(env.PORT).toBe(4001);
    expect(env.DB_POOL_SIZE).toBe(10);
  });

  it('lists every problem, but never prints secret values', () => {
    let message = '';
    try {
      parseEnv({ ...valid, DB_PASSWORD: '', DB_PORT: 'abc', DB_SSL: 'yes-SUPERSECRET' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DB_PASSWORD');
    expect(message).toContain('DB_PORT');
    expect(message).toContain('DB_SSL');
    expect(message).not.toContain('SUPERSECRET');
  });

  it('requires TLS in production for a remote database, but not for loopback', () => {
    expect(() => parseEnv({ ...valid, NODE_ENV: 'production', DB_HOST: 'db.internal' })).toThrow(/DB_SSL/);
    expect(() => parseEnv({ ...valid, NODE_ENV: 'production', DB_HOST: 'db.internal', DB_SSL: 'true' })).not.toThrow();
    expect(() => parseEnv({ ...valid, NODE_ENV: 'production' })).not.toThrow();
  });

  it('DB_ALLOW_PLAINTEXT is an explicit opt-out for a private network (docker compose)', () => {
    const compose = { ...valid, NODE_ENV: 'production', DB_HOST: 'mysql' };
    expect(() => parseEnv(compose)).toThrow(/DB_ALLOW_PLAINTEXT=true if it is only reachable over a private network/);
    expect(parseEnv({ ...compose, DB_ALLOW_PLAINTEXT: 'true' }).DB_ALLOW_PLAINTEXT).toBe(true);
    expect(parseEnv(valid).DB_ALLOW_PLAINTEXT).toBe(false); // off unless asked for
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(parseEnv(valid))).toBe(true);
  });
});

describe('planMigrations', () => {
  const file = (filename: string, sql = `-- ${filename}`): MigrationFile => ({ filename, sql, checksum: checksumOf(sql) });
  const applied = (f: MigrationFile) => ({ filename: f.filename, checksum: f.checksum, appliedAt: new Date() });

  const f1 = file('001_a.sql');
  const f2 = file('002_b.sql');
  const f3 = file('003_c.sql');

  it('returns only unapplied files, in order', () => {
    const plan = planMigrations([f1, f2, f3], [applied(f1)]);
    expect(plan.problems).toEqual([]);
    expect(plan.pending.map((f) => f.filename)).toEqual(['002_b.sql', '003_c.sql']);
  });

  it('detects an edited migration', () => {
    const edited = { ...f1, checksum: checksumOf('-- changed') };
    expect(planMigrations([edited, f2], [applied(f1)]).problems[0]).toMatch(/edited after it was applied/);
  });

  it('detects a deleted migration', () => {
    expect(planMigrations([f2], [applied(f1), applied(f2)]).problems[0]).toMatch(/no longer exists/);
  });

  it('detects a new migration numbered before an applied one', () => {
    expect(planMigrations([f1, f2, f3], [applied(f1), applied(f3)]).problems[0]).toMatch(/older than/);
  });

  it('gives the same checksum for Windows and Unix line endings', () => {
    expect(checksumOf('a\r\nb\r\n')).toBe(checksumOf('a\nb\n'));
  });
});

describe('assertResettable (the guard in front of db:reset, which DROPS every table)', () => {
  it.each(['nordcart_dev', 'nordcart_test', 'shop_dev'])('allows %s outside production', (DB_NAME) => {
    expect(() => assertResettable({ NODE_ENV: 'development', DB_NAME })).not.toThrow();
  });

  it.each(['nordcart', 'nordcart_prod', 'nordcart_dev_backup', 'dev', 'nordcart_DEV'])(
    'refuses %s: only names ENDING in _dev or _test',
    (DB_NAME) => {
      expect(() => assertResettable({ NODE_ENV: 'development', DB_NAME })).toThrow(/Refusing to reset/);
    },
  );

  it('refuses ANY database when NODE_ENV is production, even one named _dev', () => {
    expect(() => assertResettable({ NODE_ENV: 'production', DB_NAME: 'nordcart_dev' })).toThrow(/production/);
  });
});
