/**
 * UNIT tests for withTransaction's failure handling, with a FAKE pool and
 * connection. A real MySQL rollback can't be made to fail on demand (it fails
 * when e.g. the network drops mid-transaction), so we simulate exactly that.
 *
 * The rule under test: a connection whose rollback failed is in an unknown
 * state and must be DESTROYED, never returned to the pool, or the next request
 * could inherit a half-finished transaction.
 */
import type { Pool } from 'mysql2/promise';
import { describe, expect, it, vi } from 'vitest';
import { withTransaction } from '../src/db/transaction.js';

function fakePool(options: { rollbackFails?: boolean } = {}) {
  const connection = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => {
      if (options.rollbackFails) throw new Error('Connection lost: The server closed the connection.');
    }),
    release: vi.fn(),
    destroy: vi.fn(),
  };
  const pool = { getConnection: vi.fn(async () => connection) } as unknown as Pool;
  return { pool, connection };
}

describe('withTransaction failure handling', () => {
  it('work fails, rollback succeeds → the connection is RELEASED back to the pool', async () => {
    const { pool, connection } = fakePool();
    await expect(withTransaction(pool, async () => Promise.reject(new Error('work failed')))).rejects.toThrow(
      'work failed',
    );
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it('work fails AND rollback fails → the connection is DESTROYED, and the ORIGINAL error is thrown', async () => {
    const { pool, connection } = fakePool({ rollbackFails: true });
    await expect(withTransaction(pool, async () => Promise.reject(new Error('work failed')))).rejects.toThrow(
      'work failed', // not "Connection lost": the caller needs to know what actually went wrong
    );
    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(connection.release).not.toHaveBeenCalled();
  });

  it('commit fails → rolled back, released, error thrown (a failed COMMIT is not success)', async () => {
    const { pool, connection } = fakePool();
    connection.commit.mockRejectedValueOnce(new Error('commit failed'));
    await expect(withTransaction(pool, async () => 'result')).rejects.toThrow('commit failed');
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it('non-deadlock errors are NOT retried (only deadlocks are safe to retry)', async () => {
    const { pool } = fakePool();
    const work = vi.fn(async () => Promise.reject(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' })));
    await expect(withTransaction(pool, work)).rejects.toThrow('dup');
    expect(work).toHaveBeenCalledOnce();
  });
});
