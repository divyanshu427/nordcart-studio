/**
 * Translating MySQL errors into API errors.
 *
 * The database enforces our rules (unique keys, foreign keys, CHECK constraints:
 * see the Phase 2 migrations). When it rejects a write, the client should get a
 * meaningful 4xx/503, not a generic 500. But the response must never contain the
 * raw MySQL message (it names tables, columns and constraints): the original error
 * is kept as `cause`, so it is still logged.
 *
 * Services can also check for a SPECIFIC constraint and throw a friendlier error:
 *
 *   if (duplicateKeyName(error) === 'uq_cv_one_draft_per_campaign') {
 *     throw new ConflictError('This campaign already has a draft');
 *   }
 */
import { ConflictError, ServiceUnavailableError, ValidationError, type AppError } from '../lib/errors.js';

/** The fields mysql2 puts on its errors (and Node puts on network errors). */
export interface DatabaseError extends Error {
  code: string; // e.g. 'ER_DUP_ENTRY', 'ECONNREFUSED'
  errno?: number; // e.g. 1062
  sqlState?: string;
  sqlMessage?: string;
}

export function isDatabaseError(error: unknown): error is DatabaseError {
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'string';
}

/** For ER_DUP_ENTRY: which unique key was violated (e.g. 'uq_campaigns_public_id'). */
export function duplicateKeyName(error: unknown): string | undefined {
  if (!isDatabaseError(error) || error.code !== 'ER_DUP_ENTRY') return undefined;
  // MySQL 8+: "Duplicate entry '1' for key 'campaign_versions.uq_cv_one_draft_per_campaign'"
  const match = /for key '([^']+)'/.exec(error.sqlMessage ?? error.message);
  return match?.[1]?.split('.').pop();
}

/**
 * Errors that mean "two transactions blocked each other": InnoDB has already
 * rolled back our transaction, and simply running it again usually succeeds.
 */
export function isRetryableTransactionError(error: unknown): boolean {
  return isDatabaseError(error) && error.code === 'ER_LOCK_DEADLOCK';
}

const INVALID_DATA_CODES = new Set([
  'ER_DATA_TOO_LONG', // string longer than the column allows (strict mode rejects it)
  'ER_BAD_NULL_ERROR', // NULL into a NOT NULL column
  'ER_TRUNCATED_WRONG_VALUE',
  'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD',
  'ER_WARN_DATA_OUT_OF_RANGE',
  'ER_INVALID_JSON_TEXT',
]);

/** The database can't be reached or is overloaded: a 503, not a bug. */
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'ER_CON_COUNT_ERROR', // MySQL max_connections reached
  'ER_SERVER_SHUTDOWN',
]);

/** mysql2 pool errors that have no `code`, only a message. */
const UNAVAILABLE_MESSAGES = new Set(['Queue limit reached.', 'Pool is closed.']);

/** Returns the matching AppError, or undefined if this isn't a known database error. */
export function mapDatabaseError(error: unknown): AppError | undefined {
  if (error instanceof Error && UNAVAILABLE_MESSAGES.has(error.message)) {
    return new ServiceUnavailableError('The database is temporarily unavailable', {
      code: 'DATABASE_UNAVAILABLE',
      cause: error,
    });
  }
  if (!isDatabaseError(error)) return undefined;

  switch (error.code) {
    case 'ER_DUP_ENTRY':
      return new ConflictError('A record with the same unique value already exists', {
        code: 'DUPLICATE_ENTRY',
        cause: error,
      });
    case 'ER_NO_REFERENCED_ROW_2':
      return new ValidationError('A referenced record does not exist', { code: 'INVALID_REFERENCE', cause: error });
    case 'ER_ROW_IS_REFERENCED_2':
      return new ConflictError('This record is still used by other records', {
        code: 'STILL_REFERENCED',
        cause: error,
      });
    case 'ER_CHECK_CONSTRAINT_VIOLATED':
      return new ValidationError('The data breaks a validation rule', { code: 'CONSTRAINT_VIOLATION', cause: error });
    case 'ER_LOCK_DEADLOCK':
    case 'ER_LOCK_WAIT_TIMEOUT':
      return new ServiceUnavailableError('The database is busy, please retry', { code: 'DATABASE_BUSY', cause: error });
  }

  if (INVALID_DATA_CODES.has(error.code)) {
    return new ValidationError('A value is invalid for storage', { code: 'INVALID_DATA', cause: error });
  }
  if (UNAVAILABLE_CODES.has(error.code)) {
    return new ServiceUnavailableError('The database is temporarily unavailable', {
      code: 'DATABASE_UNAVAILABLE',
      cause: error,
    });
  }
  return undefined;
}
