/**
 * Runs only if no route matched. Instead of Express's default HTML
 * "Cannot GET /x" page, clients get the same JSON error shape as everything else.
 */
import type { RequestHandler } from 'express';
import { NotFoundError } from '../lib/errors.js';

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new NotFoundError('Route not found', { code: 'ROUTE_NOT_FOUND' }));
};
