/**
 * The ERROR contract, end to end: every error the API can produce has the
 * same shape, and none of them leaks internals (SQL, table names, MySQL error
 * codes, stack traces, file paths).
 *
 * Clients (the admin reads `body.error`) and attackers both read error
 * responses: one needs a stable shape, the other must learn nothing.
 */
import type { Pool } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, JSON_BODY_LIMIT_BYTES } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { clearTables, createCampaign, insertVersion, openTestDatabase } from './helpers/db.js';
import { asUser, loginAs } from './helpers/auth.js';

let pool: Pool;
/** An admin's session cookie, fresh for every test. */
let cookie: string;
let closedPool: Pool;
/** A REAL error object thrown by MySQL for a broken query: it carries the SQL text. */
let realSqlError: Error & { sql?: string; sqlMessage?: string; code?: string };

beforeAll(async () => {
  pool = await openTestDatabase();
  realSqlError = await pool.execute('SELECT secret_column FROM internal_table_xyz').then(
    () => {
      throw new Error('expected the query to fail');
    },
    (error: Error) => error,
  );
  closedPool = createPool();
  await closedPool.end();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await clearTables(pool);
  ({ cookie } = await loginAs(pool, 'admin'));
});

/**
 * A pool whose queries fail with that real MySQL error: simulates a bug (e.g.
 * a migration not applied in production) hitting a real endpoint. Session
 * lookups still go to the real database, so the request gets PAST the login
 * check and the failure happens inside the endpoint itself.
 */
function poolThatFailsWith(error: Error): Pool {
  const fail = async () => {
    throw error;
  };
  const execute = (sql: string, params?: unknown[]) =>
    /\bFROM sessions\b/.test(sql) ? pool.execute(sql, params as never) : fail();
  return { execute, query: fail, getConnection: fail } as unknown as Pool;
}

/** Anything here in an error body means internals are leaking. */
const LEAKS = [
  /select|insert|update|delete from/i, // SQL
  /internal_table_xyz|secret_column|campaign_versions/i, // schema names
  /ER_[A-Z_]+|errno|sqlState|sqlMessage/i, // MySQL error details
  /\bat \S+ \(|\.ts:\d+|node_modules/i, // stack traces / file paths
];

function expectCleanError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/application\/json/);
  // Exactly the documented keys, nothing else.
  for (const key of Object.keys(res.body)) expect(['error', 'code', 'details', 'requestId']).toContain(key);
  expect(res.body).toMatchObject({ error: expect.any(String), code });
  // The id in the body is the same one in the header and in the logs.
  expect(res.body.requestId).toBe(res.headers['x-request-id']);
  const text = JSON.stringify(res.body);
  for (const leak of LEAKS) expect(text).not.toMatch(leak);
}

describe('unexpected database errors on real endpoints', () => {
  it('the test really has a dangerous error to hide', () => {
    expect(realSqlError.code).toBe('ER_NO_SUCH_TABLE');
    expect(realSqlError.message).toContain('internal_table_xyz');
    expect(realSqlError.sql).toContain('SELECT secret_column');
  });

  it.each([
    ['GET', '/admin/campaigns'],
    ['GET', '/admin/campaigns/5eed0000-0000-4000-8000-000000000001/versions'],
    ['POST', '/admin/campaigns'],
    ['POST', '/admin/campaigns/5eed0000-0000-4000-8000-000000000001/publish'],
    ['DELETE', '/admin/campaigns/5eed0000-0000-4000-8000-000000000001'],
    ['GET', '/storefront/campaigns/active'],
  ])('%s %s → 500 INTERNAL_ERROR with a generic message', async (method, path) => {
    const app = createApp({ pool: poolThatFailsWith(realSqlError) });
    const res = await asUser(app, cookie)[method.toLowerCase() as 'get'](path);
    expectCleanError(res, 500, 'INTERNAL_ERROR');
  });

  it('a closed pool (e.g. during shutdown) → 503 DATABASE_UNAVAILABLE, not 500', async () => {
    const res = await asUser(createApp({ pool: closedPool }), cookie).get('/admin/campaigns');
    expectCleanError(res, 503, 'DATABASE_UNAVAILABLE');
  });
});

describe('every error response has the same clean shape', () => {
  const app = () => createApp({ pool });
  const json = { 'Content-Type': 'application/json' };

  it.each<[string, () => request.Test, number, string]>([
    ['unknown route', () => asUser(app(), cookie).get('/nope'), 404, 'ROUTE_NOT_FOUND'],
    ['bad UUID', () => asUser(app(), cookie).get('/admin/campaigns/xyz/versions'), 400, 'VALIDATION_ERROR'],
    [
      'invalid configJson',
      () => asUser(app(), cookie).post('/admin/campaigns/5eed0000-0000-4000-8000-000000000001/draft').send({ configJson: {} }),
      400,
      'VALIDATION_ERROR',
    ],
    ['malformed JSON', () => asUser(app(), cookie).post('/admin/campaigns').set(json).send('{"name":'), 400, 'MALFORMED_JSON'],
    [
      'unsupported charset',
      () => asUser(app(), cookie).post('/admin/campaigns').set('Content-Type', 'application/json; charset=iso-8859-1').send('{}'),
      415,
      'BAD_REQUEST',
    ],
    [
      'body over the JSON limit',
      () => asUser(app(), cookie).post('/admin/campaigns').set(json).send(JSON.stringify({ name: 'x'.repeat(JSON_BODY_LIMIT_BYTES) })),
      413,
      'PAYLOAD_TOO_LARGE',
    ],
    [
      'unknown campaign',
      () => asUser(app(), cookie).post('/admin/campaigns/00000000-0000-4000-8000-000000000000/publish'),
      404,
      'CAMPAIGN_NOT_FOUND',
    ],
    ['no active campaign', () => asUser(app(), cookie).get('/storefront/campaigns/active'), 404, 'NO_ACTIVE_CAMPAIGN'],
  ])('%s', async (_label, send, status, code) => {
    expectCleanError(await send(), status, code);
  });

  it('409 NO_DRAFT and 409 DRAFT_INVALID (the details describe the CONFIG, not the database)', async () => {
    const published = await createCampaign(pool);
    await insertVersion(pool, published.id, { version: 1, status: 'published' });
    expectCleanError(await asUser(app(), cookie).post(`/admin/campaigns/${published.publicId}/publish`), 409, 'NO_DRAFT');

    const broken = await createCampaign(pool);
    await insertVersion(pool, broken.id, { version: 1, config: { blocks: [{ id: 'b', type: 'hero', data: {} }] } });
    const res = await asUser(app(), cookie).post(`/admin/campaigns/${broken.publicId}/publish`);
    expectCleanError(res, 409, 'DRAFT_INVALID');
    expect(res.body.details.length).toBeGreaterThan(0);
  });

  it('a database constraint violation → 409 that names no table or key', async () => {
    // Two drafts for one campaign: only the database's unique index can stop this one.
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1 });
    const app = createApp({
      pool: poolThatFailsWith(
        await insertVersion(pool, c.id, { version: 2 }).then(
          () => new Error('expected a duplicate'),
          (error: Error) => error,
        ),
      ),
    });
    expectCleanError(await asUser(app, cookie).post('/admin/campaigns'), 409, 'DUPLICATE_ENTRY');
  });
});
