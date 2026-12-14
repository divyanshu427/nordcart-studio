/**
 * The ONE place that turns errors into HTTP responses.
 *
 * Express recognises error middleware by its 4 parameters (err, req, res, next).
 * In Express 5, errors thrown inside async route handlers arrive here
 * automatically: no try/catch needed in routes.
 *
 * Rules:
 *   - Known errors (AppError) → their own status, message and code.
 *   - Validation errors (Zod), bad JSON, too-large bodies → 4xx with a clear message.
 *   - Anything else is a bug → 500 with a GENERIC message. The real error
 *     (stack trace, SQL text...) is logged, never sent to the client: it could
 *     reveal table names, file paths or library versions to an attacker.
 */
import type { ErrorRequestHandler } from 'express';
import { ZodError, type ZodIssue } from 'zod';
import { mapDatabaseError } from '../db/errors.js';
import { AppError, InternalServerError, ValidationError } from '../lib/errors.js';

export interface ValidationIssue {
  location?: string;
  path: string;
  message: string;
}

/**
 * A client needs the first few problems to fix its request, not every one of them.
 * The cap keeps a malicious body from turning into a huge error response.
 */
export const MAX_REPORTED_ISSUES = 20;

export function formatZodIssues(issues: ZodIssue[], location?: string): ValidationIssue[] {
  return issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
    ...(location ? { location } : {}),
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

/** Errors created by express.json() (body-parser) carry a `type` and `status`. */
function isBodyParserError(error: unknown): error is { type: string; status: number; expose?: boolean } {
  return typeof error === 'object' && error !== null && 'type' in error && 'status' in error;
}

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new ValidationError('Invalid request', { details: formatZodIssues(error.issues) });
  }

  // MySQL rejected a write (duplicate, foreign key, CHECK...) or is unreachable.
  const databaseError = mapDatabaseError(error);
  if (databaseError) return databaseError;

  if (isBodyParserError(error)) {
    if (error.type === 'entity.parse.failed') {
      return new AppError(400, 'MALFORMED_JSON', 'Request body is not valid JSON');
    }
    if (error.type === 'entity.too.large') {
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    }
    if (error.status >= 400 && error.status < 500) {
      return new AppError(error.status, 'BAD_REQUEST', 'Bad request');
    }
  }

  return new InternalServerError({ cause: error });
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  // If the response already started streaming, we can't send a new status code.
  // Hand over to Express's default handler, which closes the connection.
  if (res.headersSent) {
    next(error);
    return;
  }

  const appError = toAppError(error);

  if (appError.statusCode >= 500) {
    // pino-http includes `res.err` (with its stack) in this request's log line.
    res.err = error instanceof Error ? error : new Error(String(error));
  }

  res.status(appError.statusCode).json({
    error: appError.message,
    code: appError.code,
    ...(appError.details === undefined ? {} : { details: appError.details }),
    requestId: String(req.id),
  });
};
