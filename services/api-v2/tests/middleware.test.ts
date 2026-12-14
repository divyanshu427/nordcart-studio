/**
 * Tests for the error handler and validate() middleware, using a tiny
 * Express app built just for the test.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConflictError, NotFoundError } from '../src/lib/errors.js';
import { errorHandler, MAX_REPORTED_ISSUES } from '../src/middleware/errorHandler.js';
import { requestLogger } from '../src/middleware/requestLogger.js';
import { getValidated, validate } from '../src/middleware/validate.js';

function appWith(register: (app: express.Express) => void) {
  const app = express();
  app.use(requestLogger);
  app.use(express.json());
  register(app);
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('uses the status, message and code of AppErrors', async () => {
    const app = appWith((a) =>
      a.get('/x', () => {
        throw new NotFoundError('Campaign not found', { code: 'CAMPAIGN_NOT_FOUND' });
      }),
    );
    const res = await request(app).get('/x');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
    expect(res.body.requestId).toBeTypeOf('string');
  });

  it('catches errors thrown in ASYNC handlers (Express 5)', async () => {
    const app = appWith((a) =>
      a.post('/x', async () => {
        await Promise.resolve();
        throw new ConflictError('No draft to publish');
      }),
    );
    const res = await request(app).post('/x');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('No draft to publish');
  });

  it('hides the details of unexpected errors (500)', async () => {
    const app = appWith((a) =>
      a.get('/x', async () => {
        throw new Error("ER_NO_SUCH_TABLE: Table 'nordcart_dev.campaigns' doesn't exist at /srv/app/repo.ts:42");
      }),
    );
    const res = await request(app).get('/x');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: 'Internal server error',
      code: 'INTERNAL_ERROR',
      requestId: expect.any(String),
    });
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('nordcart_dev');
    expect(body).not.toContain('repo.ts');
  });

  it('turns a thrown ZodError into a 400 with details', async () => {
    const app = appWith((a) =>
      a.get('/x', () => {
        z.object({ n: z.number() }).parse({ n: 'not a number' });
      }),
    );
    const res = await request(app).get('/x');
    expect(res.status).toBe(400);
    expect(res.body.details[0]).toMatchObject({ path: 'n' });
  });
});

describe('validate()', () => {
  const app = appWith((a) =>
    a.post(
      '/campaigns/:id',
      validate({
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ name: z.string().trim().min(1), priority: z.number().int().default(1) }),
      }),
      (_req, res) => {
        res.json(getValidated(res));
      },
    ),
  );
  const validId = '5eed0000-0000-4000-8000-000000000001';

  it('passes parsed values (trimmed, defaults applied) to the handler', async () => {
    const res = await request(app).post(`/campaigns/${validId}`).send({ name: '  Winter  ' });
    expect(res.status).toBe(200);
    expect(res.body.params).toEqual({ id: validId });
    expect(res.body.body).toEqual({ name: 'Winter', priority: 1 });
  });

  it('reports ALL problems at once, each with its location', async () => {
    const res = await request(app).post('/campaigns/not-a-uuid').send({ name: '   ', priority: 1.5 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    const locations = res.body.details.map((d: { location: string; path: string }) => `${d.location}:${d.path}`);
    expect(locations).toEqual(expect.arrayContaining(['params:id', 'body:name', 'body:priority']));
  });

  it('rejects a missing body', async () => {
    const res = await request(app).post(`/campaigns/${validId}`);
    expect(res.status).toBe(400);
  });

  it('200,000 issues are still a 400 with at most MAX_REPORTED_ISSUES details (was a 500: push(...spread) overflowed the stack)', async () => {
    // Own app: appWith()'s default 100 KB body limit would answer 413 before validate() runs.
    const tags = express();
    tags.use(express.json({ limit: '1mb' }));
    tags.post('/tags', validate({ body: z.object({ tags: z.array(z.string()) }) }), (_req, res) => {
      res.json({});
    });
    tags.use(errorHandler);
    const res = await request(tags).post('/tags').send({ tags: Array.from({ length: 200_000 }, () => 0) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.details).toHaveLength(MAX_REPORTED_ISSUES);
    expect(res.body.details[0]).toEqual({ location: 'body', path: 'tags.0', message: 'Expected string, received number' });
  });
});
