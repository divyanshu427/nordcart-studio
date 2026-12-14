/**
 * HTTP-level tests of the app skeleton, using supertest: it sends real HTTP
 * requests to the Express app in memory, without opening a port.
 * The database is faked (dependency injection), so these tests need no MySQL.
 */
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, JSON_BODY_LIMIT_BYTES, type AppDependencies } from '../src/app.js';
import { createPool } from '../src/db/pool.js';

const healthyDb = () => Promise.resolve();

// A pool only connects when first queried. These tests never query it, so
// they still don't need MySQL.
const unusedPool = createPool();
afterAll(async () => {
  await unusedPool.end();
});

function makeApp(overrides: Partial<AppDependencies> = {}) {
  return createApp({ pool: unusedPool, pingDatabase: healthyDb, ...overrides });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('health checks', () => {
  it('GET /health returns the old API-compatible shape', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /health/live never touches the database', async () => {
    const app = makeApp({ pingDatabase: () => Promise.reject(new Error('db down')) });
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /health/ready is 200 when the database answers', async () => {
    const res = await request(makeApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', checks: { database: 'ok' } });
  });

  it('GET /health/ready is 503 when the database fails, without leaking the error', async () => {
    const app = makeApp({ pingDatabase: () => Promise.reject(new Error('ECONNREFUSED 10.0.0.5:3306')) });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'not_ready', checks: { database: 'unavailable' } });
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
  });

  it('GET /health/ready is 503 when the database hangs (timeout)', async () => {
    const app = makeApp({ pingDatabase: () => new Promise(() => {}), readinessTimeoutMs: 50 });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
  });

  it('GET /health/ready is 503 while shutting down', async () => {
    const res = await request(makeApp({ isShuttingDown: () => true })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'shutting_down' });
  });
});

describe('request ids', () => {
  it('generates a UUID and returns it in the header and in error bodies', async () => {
    const res = await request(makeApp()).get('/does-not-exist');
    expect(res.headers['x-request-id']).toMatch(UUID);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('reuses a safe incoming x-request-id', async () => {
    const res = await request(makeApp()).get('/nope').set('x-request-id', 'trace-abc_123.x');
    expect(res.headers['x-request-id']).toBe('trace-abc_123.x');
  });

  // (Newlines can't even be sent: Node's HTTP client rejects them in headers.)
  it.each([
    ['spaces and symbols', 'bad id; rm -rf / <script>'],
    ['too long', 'a'.repeat(200)],
  ])('replaces an unsafe incoming x-request-id (%s)', async (_label, unsafeId) => {
    const res = await request(makeApp()).get('/nope').set('x-request-id', unsafeId);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });
});

describe('errors', () => {
  it('unknown routes return a JSON 404', async () => {
    const res = await request(makeApp()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toMatchObject({ error: 'Route not found', code: 'ROUTE_NOT_FOUND' });
  });

  it('malformed JSON bodies return 400 MALFORMED_JSON', async () => {
    const res = await request(makeApp())
      .post('/admin/campaigns')
      .set('content-type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MALFORMED_JSON');
  });

  it('bodies over the JSON limit return 413', async () => {
    const res = await request(makeApp())
      .post('/admin/campaigns')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ x: 'a'.repeat(JSON_BODY_LIMIT_BYTES) }));
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('security', () => {
  it('sets security headers and hides X-Powered-By', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('allows CORS only for configured origins', async () => {
    const allowed = await request(makeApp()).get('/health').set('Origin', 'http://localhost:5174');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5174');

    const blocked = await request(makeApp()).get('/health').set('Origin', 'https://evil.example');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate-limits /admin and answers 429 in the standard error shape', async () => {
    const app = makeApp({ adminRateLimit: { windowMs: 60_000, limit: 2 } });
    await request(app).get('/admin/x');
    await request(app).get('/admin/x');
    const res = await request(app).get('/admin/x');
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(res.headers['ratelimit']).toBeDefined();
  });

  it('does not rate-limit health checks', async () => {
    const app = makeApp({ adminRateLimit: { windowMs: 60_000, limit: 1 } });
    for (let i = 0; i < 3; i++) {
      expect((await request(app).get('/health')).status).toBe(200);
    }
  });
});
