/**
 * Phase 9: authentication (who are you?) and authorization (what may you do?),
 * end to end against real MySQL.
 */
import { createHash } from 'node:crypto';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { deleteExpiredSessions } from '../src/modules/auth/auth.repository.js';
import { asUser, createUser, loginAs, sessionCookieFor, TEST_PASSWORD } from './helpers/auth.js';
import { clearTables, countRows, openTestDatabase } from './helpers/db.js';

let pool: Pool;

beforeAll(async () => {
  pool = await openTestDatabase();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await clearTables(pool);
});

const app = () => createApp({ pool });
const ADMIN_ORIGIN = 'http://localhost:5173';

const login = (server: ReturnType<typeof app>, email: string, password: string) =>
  request(server).post('/auth/login').send({ email, password });

/** The session token from a Set-Cookie header. */
function sessionTokenFrom(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return cookies.join(';').match(/nordcart_session=([^;]*)/)?.[1];
}

async function sessionIds(): Promise<string[]> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id FROM sessions');
  return rows.map((row) => String(row.id));
}

// ------------------------------------------------------------------ login

describe('POST /auth/login', () => {
  it('right password → 200, user info, and a hardened session cookie', async () => {
    const user = await createUser(pool, { role: 'admin' });
    const res = await login(app(), user.email, TEST_PASSWORD);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: user.email, role: 'admin' }); // no internal id, no hash
    expect(res.headers['cache-control']).toBe('no-store');

    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/^nordcart_session=[A-Za-z0-9_-]{43};/);
    expect(setCookie).toContain('HttpOnly'); // JavaScript can't read it
    expect(setCookie).toContain('SameSite=Lax'); // not sent on cross-site POSTs
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=43200'); // 12 hours
    expect(setCookie).not.toContain('Secure'); // plain http in tests; production adds it
  });

  it('the database stores only the SHA-256 of the token, never the token itself', async () => {
    const user = await createUser(pool);
    const token = sessionTokenFrom(await login(app(), user.email, TEST_PASSWORD));

    const ids = await sessionIds();
    expect(ids).toEqual([createHash('sha256').update(token ?? '').digest('hex')]);
    expect(ids).not.toContain(token);
  });

  it('email is matched case- and whitespace-insensitively', async () => {
    const user = await createUser(pool, { email: 'ana@test.local' });
    expect((await login(app(), '  ANA@Test.Local ', TEST_PASSWORD)).status).toBe(200);
    expect(user.email).toBe('ana@test.local');
  });

  it('wrong password and unknown email get IDENTICAL answers (no account enumeration)', async () => {
    const user = await createUser(pool);
    const wrongPassword = await login(app(), user.email, 'not the password');
    const unknownEmail = await login(app(), 'nobody@test.local', 'not the password');

    for (const res of [wrongPassword, unknownEmail]) {
      expect(res.status).toBe(401);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    const { requestId: _a, ...a } = wrongPassword.body;
    const { requestId: _b, ...b } = unknownEmail.body;
    expect(a).toEqual(b);
    expect(a).toEqual({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
  });

  it('...and take a similar TIME (unknown emails still run a full argon2 check)', async () => {
    const user = await createUser(pool);
    const server = createApp({ pool, loginRateLimit: { windowMs: 60_000, limit: 1000 } });
    const median = async (email: string) => {
      const times: number[] = [];
      for (let i = 0; i < 7; i++) {
        const start = performance.now();
        await login(server, email, 'not the password');
        times.push(performance.now() - start);
      }
      return times.sort((x, y) => x - y)[3] ?? 0;
    };
    const wrongPassword = await median(user.email);
    const unknownEmail = await median('nobody@test.local');
    // Without the dummy check, unknown emails answer ~10x faster: a stopwatch would reveal who has an account.
    expect(unknownEmail / wrongPassword).toBeGreaterThan(0.5);
  });

  it('a missing password is a 400 (validation), not a 401', async () => {
    const res = await request(app()).post('/auth/login').send({ email: 'a@test.local' });
    expect(res.status).toBe(400);
    expect(res.body.details[0]).toMatchObject({ path: 'password' });
  });

  it('5 FAILED attempts per 15 minutes, then 429, even with the right password', async () => {
    const user = await createUser(pool);
    const server = app(); // one app = one rate-limit memory
    for (let i = 0; i < 5; i++) expect((await login(server, user.email, 'guess ' + i)).status).toBe(401);

    const sixth = await login(server, user.email, TEST_PASSWORD);
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe('TOO_MANY_REQUESTS');
  });

  it('successful logins do not use up attempts', async () => {
    const user = await createUser(pool);
    const server = app();
    for (let i = 0; i < 8; i++) expect((await login(server, user.email, TEST_PASSWORD)).status).toBe(200);
  });

  it('logging in again REPLACES the session the browser already had', async () => {
    const user = await createUser(pool);
    const oldCookie = await sessionCookieFor(pool, user.id);
    expect(await countRows(pool, 'sessions')).toBe(1);

    const res = await request(app()).post('/auth/login').set('Cookie', oldCookie).send({
      email: user.email,
      password: TEST_PASSWORD,
    });

    expect(res.status).toBe(200);
    expect(await countRows(pool, 'sessions')).toBe(1); // old one gone, new one created
    expect((await asUser(app(), oldCookie).get('/auth/me')).status).toBe(401);
  });

  it('the users table never contains a plain password', async () => {
    await createUser(pool, { role: 'admin' });
    await createUser(pool, { role: 'editor' });
    const [rows] = await pool.query<RowDataPacket[]>('SELECT password_hash FROM users');
    for (const row of rows) {
      expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      expect(row.password_hash).not.toContain(TEST_PASSWORD);
    }
  });
});

// --------------------------------------------------------------- sessions

describe('sessions: /auth/me and /auth/logout', () => {
  it('/auth/me → who you are with a valid cookie, 401 without', async () => {
    const { user, cookie } = await loginAs(pool, 'editor');
    expect((await asUser(app(), cookie).get('/auth/me')).body).toEqual({ email: user.email, role: 'editor' });

    const anonymous = await request(app()).get('/auth/me');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('UNAUTHENTICATED');
  });

  it('logout deletes the session SERVER-side: a copied cookie stops working', async () => {
    const { cookie } = await loginAs(pool);
    const res = await asUser(app(), cookie).post('/auth/logout');

    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/nordcart_session=;.*Expires=Thu, 01 Jan 1970/);
    expect(await countRows(pool, 'sessions')).toBe(0);
    expect((await asUser(app(), cookie).get('/auth/me')).status).toBe(401);
    expect((await asUser(app(), cookie).get('/admin/campaigns')).status).toBe(401);
  });

  it('logging out in one browser leaves the other logged in', async () => {
    const user = await createUser(pool);
    const laptop = await sessionCookieFor(pool, user.id);
    const phone = await sessionCookieFor(pool, user.id);
    await asUser(app(), laptop).post('/auth/logout');
    expect((await asUser(app(), phone).get('/auth/me')).status).toBe(200);
  });

  it('an EXPIRED session → 401, and the dead cookie is cleared', async () => {
    const { cookie } = await loginAs(pool);
    await pool.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND');

    const res = await asUser(app(), cookie).get('/admin/campaigns');
    expect(res.status).toBe(401);
    expect(String(res.headers['set-cookie'])).toContain('Expires=Thu, 01 Jan 1970');
  });

  it.each([
    ['made-up token', 'nordcart_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
    ['wrong format', 'nordcart_session=hello'],
    ['SQL in the cookie', "nordcart_session=' OR '1'='1"],
  ])('%s → 401', async (_label, cookie) => {
    expect((await asUser(app(), cookie).get('/admin/campaigns')).status).toBe(401);
  });

  it('deleting a user logs them out everywhere (ON DELETE CASCADE)', async () => {
    const { user, cookie } = await loginAs(pool);
    await pool.execute('DELETE FROM users WHERE id = ?', [user.id]);
    expect(await countRows(pool, 'sessions')).toBe(0);
    expect((await asUser(app(), cookie).get('/auth/me')).status).toBe(401);
  });

  it('cleanup deletes ONLY expired sessions, in batches (npm run sessions:cleanup)', async () => {
    const user = await createUser(pool);
    const cookies = [];
    for (let i = 0; i < 7; i++) cookies.push(await sessionCookieFor(pool, user.id));
    // Expire cookies 0-4 (by token hash: the session id is random, so "ORDER BY id" would pick random rows).
    const hashes = cookies.slice(0, 5).map((c) => createHash('sha256').update(c.split('=')[1]!).digest('hex'));
    await pool.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id IN (?)', [hashes]);

    // Batch size 2 → DELETEs of 2, 2, then 1 (fewer than a batch = done).
    expect(await deleteExpiredSessions(pool, 2)).toBe(5);
    expect(await countRows(pool, 'sessions')).toBe(2);
    expect((await asUser(app(), cookies[5]!).get('/auth/me')).status).toBe(200);
    expect((await asUser(app(), cookies[6]!).get('/auth/me')).status).toBe(200);

    expect(await deleteExpiredSessions(pool)).toBe(0); // nothing left to do: safe to run any time
  });
});

// ---------------------------------------------------------- authorization

describe('/admin requires a login; DELETE requires an admin', () => {
  const ID = '5eed0000-0000-4000-8000-000000000001';

  it.each([
    ['GET', '/admin/campaigns'],
    ['GET', `/admin/campaigns/${ID}/versions`],
    ['POST', '/admin/campaigns'],
    ['POST', `/admin/campaigns/${ID}/draft`],
    ['POST', `/admin/campaigns/${ID}/publish`],
    ['DELETE', `/admin/campaigns/${ID}`],
  ])('%s %s without a cookie → 401, nothing written', async (method, path) => {
    const res = await request(app())[method.toLowerCase() as 'get'](path).send({});
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    expect(await countRows(pool, 'campaigns')).toBe(0);
  });

  it('the storefront stays public', async () => {
    expect((await request(app()).get('/storefront/campaigns/active')).status).toBe(404); // no campaign, but no 401
  });

  it('an EDITOR can create, save and publish, but gets 403 on delete', async () => {
    const { cookie } = await loginAs(pool, 'editor');
    const editor = asUser(app(), cookie);
    const { campaignId } = (await editor.post('/admin/campaigns').send({ name: 'Mine' })).body;
    expect((await editor.post(`/admin/campaigns/${campaignId}/publish`)).status).toBe(200);

    const res = await editor.delete(`/admin/campaigns/${campaignId}`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', error: 'Only admin users can do this' });
    expect((await editor.get('/admin/campaigns')).body).toHaveLength(1); // still there
  });

  it('an ADMIN can delete', async () => {
    const { cookie } = await loginAs(pool, 'admin');
    const admin = asUser(app(), cookie);
    const { campaignId } = (await admin.post('/admin/campaigns').send({})).body;
    expect((await admin.delete(`/admin/campaigns/${campaignId}`)).status).toBe(200);
  });

  it('records WHO created the campaign and each version', async () => {
    const editor = await loginAs(pool, 'editor');
    const admin = await loginAs(pool, 'admin');
    const { campaignId } = (await asUser(app(), editor.cookie).post('/admin/campaigns').send({})).body;
    await asUser(app(), admin.cookie).post(`/admin/campaigns/${campaignId}/publish`);
    await asUser(app(), admin.cookie)
      .post(`/admin/campaigns/${campaignId}/draft`)
      .send({ configJson: { blocks: [] } }); // v2, started by the admin

    const [[campaign]] = await pool.query<RowDataPacket[]>('SELECT created_by FROM campaigns');
    expect(campaign?.created_by).toBe(editor.user.id);
    const versions = (await asUser(app(), admin.cookie).get(`/admin/campaigns/${campaignId}/versions`)).body;
    expect(versions.map((v: { version: number; createdBy: string }) => [v.version, v.createdBy])).toEqual([
      [2, admin.user.email],
      [1, editor.user.email],
    ]);
  });
});

// ------------------------------------------------------------------- CSRF

describe('CSRF: state-changing requests must come from the admin app', () => {
  it.each([
    ['the admin app', ADMIN_ORIGIN, 201],
    ['no Origin (curl, scripts: no browser cookies to abuse)', undefined, 201],
    ['a foreign site', 'https://evil.example', 403],
    // Same SITE as the admin (cookies ignore ports), so SameSite=Lax would NOT stop this one.
    ['the storefront', 'http://localhost:5174', 403],
  ])('POST from %s → %s', async (_label, origin, status) => {
    const { cookie } = await loginAs(pool);
    const req = asUser(app(), cookie).post('/admin/campaigns');
    if (origin) req.set('Origin', origin);
    const res = await req.send({});

    expect(res.status).toBe(status);
    if (status === 403) {
      expect(res.body.code).toBe('ORIGIN_NOT_ALLOWED');
      expect(await countRows(pool, 'campaigns')).toBe(0);
    }
  });

  it('reads are not origin-checked (CORS already stops other sites reading the response)', async () => {
    const { cookie } = await loginAs(pool);
    expect((await asUser(app(), cookie).get('/admin/campaigns').set('Origin', 'https://evil.example')).status).toBe(200);
  });

  it('login itself is protected too (login CSRF: logging a victim into the attacker\'s account)', async () => {
    const user = await createUser(pool);
    const res = await request(app())
      .post('/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: user.email, password: TEST_PASSWORD });
    expect(res.status).toBe(403);
  });
});
