/**
 * Integration tests: the database layer against REAL MySQL (nordcart_test).
 * Requires MySQL running and `npm run migrate:test` permissions (the helper
 * migrates automatically).
 */
import express from 'express';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { duplicateKeyName, mapDatabaseError } from '../src/db/errors.js';
import { withTransaction } from '../src/db/transaction.js';
import { AppError } from '../src/lib/errors.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requestLogger } from '../src/middleware/requestLogger.js';
import { clearTables, countRows, insertCampaign, openTestDatabase } from './helpers/db.js';

let pool: Pool;

beforeAll(async () => {
  pool = await openTestDatabase();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await clearTables(pool);
});

/** Runs `sql`, expecting it to fail, and returns the mapped AppError. */
async function mappedErrorOf(sql: string, params: unknown[] = []): Promise<{ appError: AppError; raw: unknown }> {
  try {
    await pool.execute(sql, params as never);
  } catch (raw) {
    const appError = mapDatabaseError(raw);
    if (!appError) throw new Error(`not mapped: ${String(raw)}`);
    return { appError, raw };
  }
  throw new Error('expected the statement to fail');
}

describe('withTransaction', () => {
  it('commits when the work succeeds', async () => {
    const id = await withTransaction(pool, async (connection) => {
      const campaignId = await insertCampaign(connection, 'Committed');
      await connection.execute(
        "INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (?, 1, '{\"blocks\":[]}')",
        [campaignId],
      );
      return campaignId;
    });
    expect(id).toBeGreaterThan(0);
    expect(await countRows(pool, 'campaigns')).toBe(1);
    expect(await countRows(pool, 'campaign_versions')).toBe(1);
  });

  it('rolls back EVERYTHING when the work throws halfway', async () => {
    await expect(
      withTransaction(pool, async (connection) => {
        await insertCampaign(connection, 'Will be rolled back'); // step 1 succeeds...
        throw new Error('step 2 failed'); // ...step 2 fails
      }),
    ).rejects.toThrow('step 2 failed');

    expect(await countRows(pool, 'campaigns')).toBe(0); // step 1 was undone too
  });

  it('rolls back when the DATABASE rejects a later statement', async () => {
    await expect(
      withTransaction(pool, async (connection) => {
        const campaignId = await insertCampaign(connection);
        // publishing without published_at breaks chk_cv_published
        await connection.execute(
          "INSERT INTO campaign_versions (campaign_id, version, status, config_json) VALUES (?, 1, 'published', '{}')",
          [campaignId],
        );
      }),
    ).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' });

    expect(await countRows(pool, 'campaigns')).toBe(0);
  });

  it('never leaks connections: 30 failed transactions on a pool of 10, then the pool still works', async () => {
    for (let i = 0; i < 30; i++) {
      await withTransaction(pool, async () => {
        throw new Error('fail');
      }).catch(() => {});
    }
    // If connections leaked, the pool would be exhausted and this would wait forever (test timeout).
    const [rows] = await pool.query<RowDataPacket[]>('SELECT 1 AS ok');
    expect(rows[0]?.ok).toBe(1);
  });

  it('a REAL deadlock is detected by InnoDB and the victim is retried automatically', async () => {
    const a = await insertCampaign(pool, 'A');
    const b = await insertCampaign(pool, 'B');

    // Each transaction locks one row, waits until the other has locked its row,
    // then tries to lock the OTHER row: a circular wait (deadlock).
    let lockedFirstRow = 0;
    let releaseBoth: () => void = () => {};
    const bothLocked = new Promise<void>((resolve) => (releaseBoth = resolve));
    const arrive = async () => {
      lockedFirstRow++;
      if (lockedFirstRow >= 2) releaseBoth();
      await bothLocked;
    };

    let attempts = 0;
    const transfer = (first: number, second: number, label: string) =>
      withTransaction(pool, async (connection) => {
        attempts++;
        await connection.execute('SELECT id FROM campaigns WHERE id = ? FOR UPDATE', [first]);
        await arrive();
        await connection.execute('UPDATE campaigns SET name = ? WHERE id = ?', [label, second]);
      });

    await Promise.all([transfer(a, b, 'from T1'), transfer(b, a, 'from T2')]);

    expect(attempts).toBe(3); // 2 first tries + 1 retry of the deadlock victim
  });

  it('gives up after maxAttempts and the deadlock maps to 503 DATABASE_BUSY', async () => {
    const a = await insertCampaign(pool, 'A');
    const b = await insertCampaign(pool, 'B');
    let count = 0;
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    const t = (first: number, second: number) =>
      withTransaction(
        pool,
        async (connection) => {
          await connection.execute('SELECT id FROM campaigns WHERE id = ? FOR UPDATE', [first]);
          if (++count >= 2) release();
          await both;
          await connection.execute('UPDATE campaigns SET name = name WHERE id = ?', [second]);
        },
        { maxAttempts: 1 },
      );

    const results = await Promise.allSettled([t(a, b), t(b, a)]);
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(failed).toHaveLength(1);
    expect(mapDatabaseError(failed[0]?.reason)).toMatchObject({ statusCode: 503, code: 'DATABASE_BUSY' });
  });
});

describe('mapDatabaseError with real MySQL errors', () => {
  it('duplicate unique value → 409 DUPLICATE_ENTRY, and names the violated key', async () => {
    await pool.execute("INSERT INTO campaigns (public_id, name) VALUES ('11111111-1111-4111-8111-111111111111', 'x')");
    const { appError, raw } = await mappedErrorOf(
      "INSERT INTO campaigns (public_id, name) VALUES ('11111111-1111-4111-8111-111111111111', 'y')",
    );
    expect(appError).toMatchObject({ statusCode: 409, code: 'DUPLICATE_ENTRY' });
    expect(duplicateKeyName(raw)).toBe('uq_campaigns_public_id');
  });

  it('the one-draft-per-campaign rule is identifiable by its key name', async () => {
    const id = await insertCampaign(pool);
    const sql = "INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (?, ?, '{}')";
    await pool.execute(sql, [id, 1]);
    const { raw } = await mappedErrorOf(sql, [id, 2]);
    expect(duplicateKeyName(raw)).toBe('uq_cv_one_draft_per_campaign');
  });

  it('missing foreign-key parent → 400 INVALID_REFERENCE', async () => {
    const { appError } = await mappedErrorOf(
      "INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (999999, 1, '{}')",
    );
    expect(appError).toMatchObject({ statusCode: 400, code: 'INVALID_REFERENCE' });
  });

  it('deleting a parent that still has children → 409 STILL_REFERENCED', async () => {
    const id = await insertCampaign(pool);
    await pool.execute("INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (?, 1, '{}')", [id]);
    const { appError } = await mappedErrorOf('DELETE FROM campaigns WHERE id = ?', [id]);
    expect(appError).toMatchObject({ statusCode: 409, code: 'STILL_REFERENCED' });
  });

  it('CHECK constraint → 400 CONSTRAINT_VIOLATION', async () => {
    const id = await insertCampaign(pool);
    const { appError } = await mappedErrorOf(
      "INSERT INTO campaign_versions (campaign_id, version, config_json, starts_at, ends_at) VALUES (?, 1, '{}', '2027-02-01', '2027-01-01')",
      [id],
    );
    expect(appError).toMatchObject({ statusCode: 400, code: 'CONSTRAINT_VIOLATION' });
  });

  it('too-long string and invalid JSON → 400 INVALID_DATA', async () => {
    const tooLong = await mappedErrorOf("INSERT INTO campaigns (public_id, name) VALUES (UUID(), ?)", ['x'.repeat(256)]);
    expect(tooLong.appError).toMatchObject({ statusCode: 400, code: 'INVALID_DATA' });

    const id = await insertCampaign(pool);
    const badJson = await mappedErrorOf(
      "INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (?, 1, '{not json')",
      [id],
    );
    expect(badJson.appError).toMatchObject({ statusCode: 400, code: 'INVALID_DATA' });
  });

  it('unreachable database → 503 DATABASE_UNAVAILABLE', async () => {
    const unreachable = mysql.createPool({ host: '127.0.0.1', port: 3399, user: 'x', connectTimeout: 2000 });
    const error = await unreachable.query('SELECT 1').catch((e: unknown) => e);
    await unreachable.end();
    expect(mapDatabaseError(error)).toMatchObject({ statusCode: 503, code: 'DATABASE_UNAVAILABLE' });
  });

  it('unknown errors are NOT mapped (they stay 500s)', () => {
    expect(mapDatabaseError(new Error('something else'))).toBeUndefined();
  });

  it('the HTTP response is a clean 409 that does not leak SQL details', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/x', async () => {
      await pool.execute("INSERT INTO campaigns (public_id, name) VALUES ('22222222-2222-4222-8222-222222222222', 'a')");
      await pool.execute("INSERT INTO campaigns (public_id, name) VALUES ('22222222-2222-4222-8222-222222222222', 'b')");
    });
    app.use(errorHandler);

    const res = await request(app).get('/x');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DUPLICATE_ENTRY');
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/campaigns|uq_|Duplicate entry|2222/);
  });
});

describe('readiness with the REAL database ping (no fakes)', () => {
  it('/health/ready runs a real query: 200 with a live pool, 503 with a closed one', async () => {
    const { createApp } = await import('../src/app.js');
    const { createPool } = await import('../src/db/pool.js');

    const live = await request(createApp({ pool })).get('/health/ready');
    expect(live.status).toBe(200);
    expect(live.body).toEqual({ status: 'ready', checks: { database: 'ok' } });

    const closed = createPool();
    await closed.end();
    const down = await request(createApp({ pool: closed })).get('/health/ready');
    expect(down.status).toBe(503);
  });
});

describe('connection settings', () => {
  it('every pooled connection uses UTC and the right collation', async () => {
    // Hold 3 connections at once so we really check 3 different ones.
    const connections = await Promise.all([pool.getConnection(), pool.getConnection(), pool.getConnection()]);
    try {
      for (const connection of connections) {
        const [rows] = await connection.query<RowDataPacket[]>(
          'SELECT @@session.time_zone AS tz, @@collation_connection AS coll',
        );
        expect(rows[0]).toMatchObject({ tz: '+00:00', coll: 'utf8mb4_0900_ai_ci' });
      }
    } finally {
      connections.forEach((connection) => connection.release());
    }
  });

  it('a JS Date round-trips through DATETIME(3) exactly, to the millisecond', async () => {
    const id = await insertCampaign(pool);
    const when = new Date('2027-03-04T05:06:07.089Z');
    await pool.execute(
      "INSERT INTO campaign_versions (campaign_id, version, config_json, starts_at) VALUES (?, 1, '{}', ?)",
      [id, when],
    );
    const [rows] = await pool.execute<RowDataPacket[]>(
      "SELECT starts_at, DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i:%s.%f') AS stored_value FROM campaign_versions WHERE campaign_id = ?",
      [id],
    );
    expect((rows[0]?.starts_at as Date).toISOString()).toBe(when.toISOString());
    expect(rows[0]?.stored_value).toBe('2027-03-04 05:06:07.089000'); // stored as UTC, not local time
  });

  it('JSON columns come back as parsed objects', async () => {
    const id = await insertCampaign(pool);
    await pool.execute('INSERT INTO campaign_versions (campaign_id, version, config_json) VALUES (?, 1, ?)', [
      id,
      JSON.stringify({ blocks: [{ id: 'b1', type: 'hero' }] }),
    ]);
    const [rows] = await pool.execute<RowDataPacket[]>('SELECT config_json FROM campaign_versions WHERE campaign_id = ?', [id]);
    expect(rows[0]?.config_json).toEqual({ blocks: [{ id: 'b1', type: 'hero' }] });
  });
});

describe('SQL injection: why placeholders are mandatory', () => {
  const attack = "nothing' OR '1'='1";

  it('UNSAFE string-building lets input rewrite the query (NEVER do this)', async () => {
    await insertCampaign(pool, 'Secret campaign');
    // The attacker's quote closes the string, and OR '1'='1' makes the condition always true:
    //   SELECT name FROM campaigns WHERE name = 'nothing' OR '1'='1'
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT name FROM campaigns WHERE name = '${attack}'`);
    expect(rows.map((r) => r.name)).toEqual(['Secret campaign']); // leaked!
  });

  it('a ? placeholder treats the same input as plain data', async () => {
    await insertCampaign(pool, 'Secret campaign');
    const [rows] = await pool.execute<RowDataPacket[]>('SELECT name FROM campaigns WHERE name = ?', [attack]);
    expect(rows).toHaveLength(0); // looked for a campaign literally named "nothing' OR '1'='1"
  });
});
