/**
 * Request validation with Zod.
 *
 *   router.post('/campaigns/:campaignId/draft',
 *     validate({ params: campaignIdParams, body: saveDraftBody }),
 *     controller.saveDraft);
 *
 * - Validates params, query and body against the given schemas.
 * - ALL problems are reported at once (not just the first), each with its location.
 * - Parsed values (with defaults applied, strings trimmed, etc.) are stored in
 *   res.locals.validated. Read them with getValidated(); don't re-read req.body.
 *
 * Express 5 note: req.query is a read-only getter, so parsed values can't be
 * written back onto req. That's why they go in res.locals.
 */
import type { RequestHandler, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { ValidationError } from '../lib/errors.js';
import { formatZodIssues, MAX_REPORTED_ISSUES, type ValidationIssue } from './errorHandler.js';

type RequestPart = 'params' | 'query' | 'body';
type Schemas = Partial<Record<RequestPart, ZodTypeAny>>;

export interface Validated<Params = unknown, Query = unknown, Body = unknown> {
  params: Params;
  query: Query;
  body: Body;
}

export function validate(schemas: Schemas): RequestHandler {
  return (req, res, next) => {
    let issues: ValidationIssue[] = [];
    const validated: Record<string, unknown> = {};

    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (result.success) {
        validated[part] = result.data;
      } else {
        // concat, not push(...spread): spread passes every element as a function
        // argument, and ~100k+ arguments overflow the call stack (a RangeError → 500).
        issues = issues.concat(formatZodIssues(result.error.issues, part));
      }
    }

    if (issues.length > 0) {
      throw new ValidationError('Invalid request', { details: issues.slice(0, MAX_REPORTED_ISSUES) });
    }

    res.locals.validated = validated;
    next();
  };
}

/** Typed access to what validate() stored. */
export function getValidated<Params = unknown, Query = unknown, Body = unknown>(
  res: Response,
): Validated<Params, Query, Body> {
  return res.locals.validated as Validated<Params, Query, Body>;
}
