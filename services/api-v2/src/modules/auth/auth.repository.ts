/**
 * All SQL for users and sessions. Session tokens arrive here already HASHED:
 * the plain token never reaches the database.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Queryable } from '../../db/transaction.js';

export type Role = 'admin' | 'editor';

export interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  password_hash: string;
  role: Role;
}

export interface SessionUserRow extends RowDataPacket {
  id: number;
  email: string;
  role: Role;
}

export async function findUserByEmail(db: Queryable, email: string): Promise<UserRow | undefined> {
  const [rows] = await db.execute<UserRow[]>('SELECT id, email, password_hash, role FROM users WHERE email = ?', [email]);
  return rows[0];
}

export async function insertUser(
  db: Queryable,
  user: { email: string; passwordHash: string; role: Role },
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)',
    [user.email, user.passwordHash, user.role],
  );
  return result.insertId;
}

/** Expiry is computed by the DATABASE clock, the same clock that checks it. */
export async function insertSession(db: Queryable, tokenHash: string, userId: number, ttlHours: number): Promise<void> {
  await db.execute(
    'INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, UTC_TIMESTAMP(3) + INTERVAL ? HOUR)',
    [tokenHash, userId, ttlHours],
  );
}

/**
 * The user behind a session, if the session exists AND hasn't expired.
 * One primary-key lookup + one join: cheap enough to run on every request.
 */
export async function findSessionUser(db: Queryable, tokenHash: string): Promise<SessionUserRow | undefined> {
  const [rows] = await db.execute<SessionUserRow[]>(
    `SELECT u.id, u.email, u.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > UTC_TIMESTAMP(3)`,
    [tokenHash],
  );
  return rows[0];
}

export async function deleteSession(db: Queryable, tokenHash: string): Promise<void> {
  await db.execute('DELETE FROM sessions WHERE id = ?', [tokenHash]);
}

/** Housekeeping at login: remove this user's old, expired sessions. */
export async function deleteExpiredSessionsOf(db: Queryable, userId: number): Promise<void> {
  await db.execute('DELETE FROM sessions WHERE user_id = ? AND expires_at <= UTC_TIMESTAMP(3)', [userId]);
}

/**
 * Deletes expired sessions in batches of `batchSize` rows. Small batches keep
 * each DELETE short, so it never holds locks on many rows at once (a single
 * huge DELETE on a busy table can block logins for seconds). Uses
 * idx_sessions_expires_at. Returns how many rows were removed.
 */
export async function deleteExpiredSessions(db: Queryable, batchSize = 1000): Promise<number> {
  let total = 0;
  for (;;) {
    const [result] = await db.execute<ResultSetHeader>(
      'DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP(3) ORDER BY expires_at LIMIT ?',
      [batchSize],
    );
    total += result.affectedRows;
    if (result.affectedRows < batchSize) return total;
  }
}
