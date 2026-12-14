/**
 * Rate limiting: each client IP may make at most `limit` requests per `windowMs`.
 * Protects against scripts hammering the API (brute force, scraping, accidental loops).
 *
 * Limitation: counts are kept in THIS process's memory. With several API
 * instances behind a load balancer, each one counts separately. Production
 * setups with many instances use a shared store (e.g. Redis). See Phase 10.
 */
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { TooManyRequestsError } from '../lib/errors.js';

export interface RateLimitOptions {
  windowMs: number;
  limit: number;
  /** Count only failed requests (status >= 400). Used for login: typing your password right doesn't use up attempts. */
  skipSuccessfulRequests?: boolean;
}

export const ADMIN_RATE_LIMIT: RateLimitOptions = { windowMs: 15 * 60 * 1000, limit: 300 };

/** Brute-force protection: 5 FAILED logins per 15 minutes per IP address. */
export const LOGIN_RATE_LIMIT: RateLimitOptions = { windowMs: 15 * 60 * 1000, limit: 5, skipSuccessfulRequests: true };

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    standardHeaders: 'draft-8', // RateLimit / RateLimit-Policy headers tell clients their budget
    legacyHeaders: false, // no old X-RateLimit-* headers
    // Pass a normal AppError on, so the response has our usual JSON error shape.
    handler: (_req, _res, next) => next(new TooManyRequestsError()),
  });
}
