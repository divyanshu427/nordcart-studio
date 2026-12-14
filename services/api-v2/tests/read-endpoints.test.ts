/**
 * The Phase 5 read endpoints, end to end: HTTP request → app → service →
 * repository → REAL MySQL (nordcart_test) → JSON response.
 */
import { campaignConfigSchema, type CampaignConfig } from '@nordcart/shared';
import type { Pool } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { clearTables, createCampaign, insertVersion, openTestDatabase } from './helpers/db.js';
import { asUser, loginAs } from './helpers/auth.js';

let pool: Pool;
/** An admin's session cookie, fresh for every test. */
let cookie: string;
let now = new Date('2027-03-01T12:00:00.000Z');

beforeAll(async () => {
  pool = await openTestDatabase();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await clearTables(pool);
  ({ cookie } = await loginAs(pool, 'admin'));
  now = new Date('2027-03-01T12:00:00.000Z');
});

/** A fixed, controllable clock for the storefront schedule. */
const app = () => createApp({ pool: pool, clock: () => now });

const hours = (n: number) => n * 60 * 60 * 1000;
const at = (offsetHours: number) => new Date(now.getTime() + hours(offsetHours));

const heroConfig = (title: string): CampaignConfig => ({
  blocks: [{ id: 'b1', type: 'hero', data: { title, imageUrl: 'https://example.com/hero.png' } }],
});

describe('GET /admin/campaigns', () => {
  it('returns [] when there are no campaigns', async () => {
    const res = await asUser(app(), cookie).get('/admin/campaigns');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('lists live campaigns newest first, each with its LATEST version (draft beats older published)', async () => {
    const older = await createCampaign(pool, { name: 'Older', createdAt: at(-48) });
    await insertVersion(pool, older.id, { version: 1, status: 'published' });

    const newer = await createCampaign(pool, { name: 'Newer', createdAt: at(-24) });
    await insertVersion(pool, newer.id, { version: 1, status: 'published' });
    await insertVersion(pool, newer.id, { version: 2, status: 'draft' });

    const deleted = await createCampaign(pool, { name: 'Deleted', createdAt: at(-1), deletedAt: at(-1) });
    await insertVersion(pool, deleted.id, { version: 1 });

    const res = await asUser(app(), cookie).get('/admin/campaigns');
    expect(res.body.map((c: { name: string }) => c.name)).toEqual(['Newer', 'Older']);
    expect(res.body[0]).toMatchObject({ campaignId: newer.publicId, latestVersion: 2, latestStatus: 'draft' });
    expect(res.body[1]).toMatchObject({ campaignId: older.publicId, latestVersion: 1, latestStatus: 'published' });
  });

  it('matches the CampaignSummary contract exactly: no internal ids, ISO dates', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1 });
    const res = await asUser(app(), cookie).get('/admin/campaigns');

    expect(Object.keys(res.body[0]).sort()).toEqual(
      ['campaignId', 'createdAt', 'latestStatus', 'latestVersion', 'name', 'updatedAt'].sort(),
    );
    expect(res.body[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('updatedAt reflects edits to the latest VERSION, not just the campaign row', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1 });
    // simulate a later draft edit
    await pool.execute("UPDATE campaign_versions SET updated_at = '2030-01-01 00:00:00.000' WHERE campaign_id = ?", [c.id]);
    const res = await asUser(app(), cookie).get('/admin/campaigns');
    expect(res.body[0].updatedAt).toBe('2030-01-01T00:00:00.000Z');
  });
});

describe('GET /admin/campaigns: keyset pagination (Phase 10)', () => {
  /** Follows Link: rel="next" until there is none, like a client would. */
  async function allPages(firstUrl: string) {
    const pages: string[][] = [];
    for (let url: string | undefined = firstUrl; url; ) {
      const res = await asUser(app(), cookie).get(url);
      expect(res.status).toBe(200);
      pages.push(res.body.map((c: { name: string }) => c.name));
      url = /^<([^>]+)>; rel="next"$/.exec(res.headers.link ?? '')?.[1];
    }
    return pages;
  }

  async function campaignsNamed(names: string[], createdAt: (i: number) => Date) {
    const made = [];
    for (const [i, name] of names.entries()) {
      const c = await createCampaign(pool, { name, createdAt: createdAt(i) });
      await insertVersion(pool, c.id, { version: 1 });
      made.push(c);
    }
    return made;
  }

  it('walks every campaign exactly once, even when created_at TIES (id breaks the tie)', async () => {
    // c2, c3 and c4 share a timestamp: a cursor on created_at alone would skip or repeat them.
    const hoursAgo = [-20, -10, -10, -10, -5]; // c1 oldest, c2-c4 tied, c5 newest
    await campaignsNamed(['c1', 'c2', 'c3', 'c4', 'c5'], (i) => at(hoursAgo[i]!));
    expect(await allPages('/admin/campaigns?limit=2')).toEqual([['c5', 'c4'], ['c3', 'c2'], ['c1']]);
  });

  it('the last page has no Link header; the default page size is 50', async () => {
    await campaignsNamed(Array.from({ length: 51 }, (_, i) => `c${i}`), (i) => at(-100 + i));
    const pages = await allPages('/admin/campaigns');
    expect(pages.map((p) => p.length)).toEqual([50, 1]);
    expect(pages[1]).toEqual(['c0']);
  });

  it('creating a campaign while paging neither repeats nor skips rows (OFFSET would repeat one)', async () => {
    await campaignsNamed(['c1', 'c2', 'c3', 'c4'], (i) => at(-10 + i));
    const first = await asUser(app(), cookie).get('/admin/campaigns?limit=2');
    expect(first.body.map((c: { name: string }) => c.name)).toEqual(['c4', 'c3']);

    await campaignsNamed(['new'], () => at(0)); // the newest: lands on page 1, before the cursor
    const next = /<([^>]+)>/.exec(first.headers.link!)![1]!;
    const second = await asUser(app(), cookie).get(next);
    expect(second.body.map((c: { name: string }) => c.name)).toEqual(['c2', 'c1']);
  });

  it('the cursor still works if that campaign was deleted in the meantime', async () => {
    const [, c2] = await campaignsNamed(['c1', 'c2', 'c3'], (i) => at(-10 + i));
    const first = await asUser(app(), cookie).get('/admin/campaigns?limit=2');
    expect(first.headers.link).toContain(`after=${c2!.publicId}`);

    await asUser(app(), cookie).delete(`/admin/campaigns/${c2!.publicId}`);
    const next = /<([^>]+)>/.exec(first.headers.link!)![1]!;
    expect((await asUser(app(), cookie).get(next)).body.map((c: { name: string }) => c.name)).toEqual(['c1']);
  });

  it.each([
    ['limit=0', 'limit'],
    ['limit=101', 'limit'],
    ['limit=abc', 'limit'],
    ['limit=1.5', 'limit'],
    ['after=42', 'after'],
    ['after=00000000-0000-4000-8000-000000000000', 'after'], // well-formed, but no such campaign
  ])('?%s → 400 on %s', async (query, path) => {
    const res = await asUser(app(), cookie).get(`/admin/campaigns?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.details).toEqual([expect.objectContaining({ location: 'query', path })]);
  });
});

describe('GET /admin/campaigns/:campaignId/versions', () => {
  it('returns all versions NEWEST FIRST with the campaign name and public id', async () => {
    const c = await createCampaign(pool, { name: 'Winter' });
    await insertVersion(pool, c.id, { version: 1, status: 'published', config: heroConfig('v1') });
    await insertVersion(pool, c.id, { version: 2, status: 'draft', config: heroConfig('v2') });

    const res = await asUser(app(), cookie).get(`/admin/campaigns/${c.publicId}/versions`);
    expect(res.status).toBe(200);
    expect(res.body.map((v: { version: number }) => v.version)).toEqual([2, 1]); // editor uses versions[0]
    expect(res.body[0]).toMatchObject({
      campaignId: c.publicId,
      name: 'Winter',
      status: 'draft',
      publishedAt: null,
      configJson: heroConfig('v2'), // a parsed object, not a JSON string
    });
    expect(res.body[1].publishedAt).toMatch(/Z$/);
  });

  it('400 for a malformed id (never reaches the database)', async () => {
    const res = await asUser(app(), cookie).get('/admin/campaigns/not-a-uuid/versions');
    expect(res.status).toBe(400);
    expect(res.body.details[0]).toMatchObject({ location: 'params', path: 'campaignId' });
  });

  it('404 for an unknown campaign', async () => {
    const res = await asUser(app(), cookie).get('/admin/campaigns/11111111-1111-4111-8111-111111111111/versions');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CAMPAIGN_NOT_FOUND');
  });

  it('404 for a soft-deleted campaign', async () => {
    const c = await createCampaign(pool, { deletedAt: new Date() });
    await insertVersion(pool, c.id, { version: 1 });
    const res = await asUser(app(), cookie).get(`/admin/campaigns/${c.publicId}/versions`);
    expect(res.status).toBe(404);
  });
});

describe('GET /storefront/campaigns/active', () => {
  const active = () => asUser(app(), cookie).get('/storefront/campaigns/active');

  it('404 NO_ACTIVE_CAMPAIGN when nothing is published, and the 404 is not cached', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1, status: 'draft' });
    const res = await active();
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NO_ACTIVE_CAMPAIGN');
    expect(res.headers['cache-control']).toBeUndefined();
  });

  it('shows the latest PUBLISHED version, never the draft, with the contract shape', async () => {
    const c = await createCampaign(pool, { name: 'Winter' });
    await insertVersion(pool, c.id, { version: 1, status: 'published', config: heroConfig('live'), publishedAt: at(-2) });
    await insertVersion(pool, c.id, { version: 2, status: 'draft', config: heroConfig('work in progress') });

    const res = await active();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      campaignId: c.publicId,
      name: 'Winter',
      version: 1,
      configJson: heroConfig('live'),
      publishedAt: at(-2).toISOString(),
    });
    // The storefront renders configJson directly: it must satisfy the shared schema.
    expect(campaignConfigSchema.safeParse(res.body.configJson).success).toBe(true);
  });

  it('is cacheable for 30 s and readable by the storefront origin (CORS)', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1, status: 'published' });
    const res = await asUser(app(), cookie).get('/storefront/campaigns/active').set('Origin', 'http://localhost:5174');
    expect(res.headers['cache-control']).toBe('public, max-age=30');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5174');
  });

  it('the most recently PUBLISHED campaign wins', async () => {
    const a = await createCampaign(pool, { name: 'A' });
    await insertVersion(pool, a.id, { version: 1, status: 'published', publishedAt: at(-1) });
    const b = await createCampaign(pool, { name: 'B' });
    await insertVersion(pool, b.id, { version: 1, status: 'published', publishedAt: at(-5) });
    expect((await active()).body.name).toBe('A');
  });

  it('respects starts_at: hidden before the start, visible from the start', async () => {
    const c = await createCampaign(pool);
    const start = at(+3);
    await insertVersion(pool, c.id, { version: 1, status: 'published', startsAt: start });

    expect((await active()).status).toBe(404); // 3 h before start
    now = start;
    expect((await active()).status).toBe(200); // exactly at start (inclusive)
  });

  it('respects ends_at: visible before the end, hidden AT the end (exclusive)', async () => {
    const c = await createCampaign(pool);
    const end = at(+3);
    await insertVersion(pool, c.id, { version: 1, status: 'published', endsAt: end });

    expect((await active()).status).toBe(200);
    now = end;
    expect((await active()).status).toBe(404);
  });

  it('an older published version does NOT come back when the latest one is outside its window', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1, status: 'published', publishedAt: at(-10) }); // always-on
    await insertVersion(pool, c.id, { version: 2, status: 'published', publishedAt: at(-1), startsAt: at(+24) });
    // v2 (the latest) starts tomorrow → the campaign is not live now; v1 must NOT be shown instead.
    expect((await active()).status).toBe(404);
  });

  it('a soft-deleted campaign is never shown', async () => {
    const c = await createCampaign(pool, { deletedAt: new Date() });
    await insertVersion(pool, c.id, { version: 1, status: 'published' });
    expect((await active()).status).toBe(404);
  });

  it('falls back to the next campaign when the newest one is out of its window', async () => {
    const scheduled = await createCampaign(pool, { name: 'Scheduled' });
    await insertVersion(pool, scheduled.id, { version: 1, status: 'published', publishedAt: at(-1), startsAt: at(+5) });
    const running = await createCampaign(pool, { name: 'Running' });
    await insertVersion(pool, running.id, { version: 1, status: 'published', publishedAt: at(-5) });
    expect((await active()).body.name).toBe('Running');
  });
});
