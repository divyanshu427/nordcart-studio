/**
 * Application errors.
 *
 * Throw these anywhere (services, controllers, middleware). The central error
 * handler (middleware/errorHandler.ts) turns them into JSON responses:
 *
 *   { "error": "Campaign not found", "code": "CAMPAIGN_NOT_FOUND", "requestId": "..." }
 *
 * `error`  : human-readable message (the admin app shows it)
 * `code`   : stable, machine-readable identifier: clients can rely on it,
 *            unlike the message, which may be reworded
 * `details`: optional extra info, e.g. which fields failed validation
 *
 * Anything that is NOT an AppError is treated as a bug: the client gets a
 * generic 500 and the real error is only logged.
 */

interface AppErrorOptions {
  code?: string;
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, options: Omit<AppErrorOptions, 'code'> = {}) {
    // `cause` keeps the original error (e.g. the MySQL error) for logging.
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name; // "NotFoundError" instead of "Error" in logs
    this.statusCode = statusCode;
    this.code = code;
    this.details = options.details;
  }
}

/** 400: the request is malformed or fails validation. */
export class ValidationError extends AppError {
  constructor(message = 'Invalid request', options: AppErrorOptions = {}) {
    super(400, options.code ?? 'VALIDATION_ERROR', message, options);
  }
}

/** 401: not logged in (Phase 9). */
export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', options: AppErrorOptions = {}) {
    super(401, options.code ?? 'UNAUTHORIZED', message, options);
  }
}

/** 403: logged in, but not allowed (Phase 9). */
export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do this', options: AppErrorOptions = {}) {
    super(403, options.code ?? 'FORBIDDEN', message, options);
  }
}

/** 404: the thing (or route) doesn't exist. */
export class NotFoundError extends AppError {
  constructor(message = 'Not found', options: AppErrorOptions = {}) {
    super(404, options.code ?? 'NOT_FOUND', message, options);
  }
}

/** 409: the request conflicts with the current state (e.g. no draft to publish). */
export class ConflictError extends AppError {
  constructor(message = 'Conflict', options: AppErrorOptions = {}) {
    super(409, options.code ?? 'CONFLICT', message, options);
  }
}

/** 429: rate limit exceeded. */
export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests, please try again later', options: AppErrorOptions = {}) {
    super(429, options.code ?? 'TOO_MANY_REQUESTS', message, options);
  }
}

/** 503: a dependency (the database) is down or overloaded. Not a bug; retrying later may work. */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable', options: AppErrorOptions = {}) {
    super(503, options.code ?? 'SERVICE_UNAVAILABLE', message, options);
  }
}

/** 500: a bug. The message is deliberately generic: never leak internals. */
export class InternalServerError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(500, options.code ?? 'INTERNAL_ERROR', 'Internal server error', options);
  }
}
