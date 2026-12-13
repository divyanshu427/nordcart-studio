/**
 * UNIT tests for the startup database check (src/db/waitForDatabase.ts).
 * No database, no real waiting: ping and sleep are fakes, so 15 seconds of
 * backoff run in milliseconds.
 */
import { describe, expect, it } from 'vitest';
import { waitForDatabase } from '../src/db/waitForDatabase.js';

/** A fake MySQL error, as mysql2 would throw it. */
const dbError = (code: string) => Object.assign(new Error(code), { code });

/** A ping that fails with the given errors in order, then succeeds. */
function flakyPing(...failures: Error[]) {
  const calls = { count: 0 };
  const ping = async () => {
    calls.count++;
    const failure = failures.shift();
    if (failure) throw failure;
  };
  return { ping, calls };
}

/** Records requested waits instead of waiting. */
function fakeSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

describe('waitForDatabase', () => {
  it('returns true at once when the database answers', async () => {
    const { ping, calls } = flakyPing();
    const { waits, sleep } = fakeSleep();
    await expect(waitForDatabase(ping, { sleep })).resolves.toBe(true);
    expect(calls.count).toBe(1);
    expect(waits).toEqual([]);
  });

  it('retries TEMPORARY errors with doubling waits (MySQL still starting)', async () => {
    const { ping, calls } = flakyPing(dbError('ECONNREFUSED'), dbError('ECONNREFUSED'), dbError('ETIMEDOUT'));
    const { waits, sleep } = fakeSleep();
    await expect(waitForDatabase(ping, { sleep })).resolves.toBe(true);
    expect(calls.count).toBe(4);
    expect(waits).toEqual([1000, 2000, 4000]);
  });

  it('gives up after the last attempt and throws the real error', async () => {
    const { ping, calls } = flakyPing(...Array.from({ length: 10 }, () => dbError('ECONNREFUSED')));
    const { waits, sleep } = fakeSleep();
    await expect(waitForDatabase(ping, { sleep, attempts: 5 })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(calls.count).toBe(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]); // no wait after the final failure
  });

  it.each(['ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ER_DBACCESS_DENIED_ERROR'])(
    'does NOT retry %s: waiting cannot fix a wrong password or a missing database',
    async (code) => {
      const { ping, calls } = flakyPing(dbError(code));
      const { waits, sleep } = fakeSleep();
      await expect(waitForDatabase(ping, { sleep })).rejects.toMatchObject({ code });
      expect(calls.count).toBe(1);
      expect(waits).toEqual([]);
    },
  );

  it('stops quietly (false) when shutdown starts during a retry', async () => {
    let shuttingDown = false;
    const { ping, calls } = flakyPing(dbError('ECONNREFUSED'), dbError('ECONNREFUSED'));
    const sleep = async () => {
      shuttingDown = true; // Ctrl+C while waiting
    };
    await expect(waitForDatabase(ping, { sleep, isShuttingDown: () => shuttingDown })).resolves.toBe(false);
    expect(calls.count).toBe(1);
  });

  it('never pings at all if shutdown already started', async () => {
    const { ping, calls } = flakyPing();
    await expect(waitForDatabase(ping, { isShuttingDown: () => true })).resolves.toBe(false);
    expect(calls.count).toBe(0);
  });
});
