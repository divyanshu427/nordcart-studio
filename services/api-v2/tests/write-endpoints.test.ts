/**
 * The Phase 6 write endpoints, end to end against REAL MySQL (nordcart_test):
 * create, save draft, publish, soft delete, and what happens when requests
 * for the same campaign arrive at the same moment.
 */
import { MAX_BLOCKS, type CampaignConfig } from '@nordcart/shared';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, JSON_BODY_LIMIT_BYTES } from '../src/app.js';
import { MAX_REPORTED_ISSUES } from '../src/middleware/errorHandler.js';
import * as repository from '../src/modules/campaigns/campaign.repository.js';
import { clearTables, countRows, createCampaign, insertVersion, openTestDatabase } from './helpers/db.js';
import { asUser, loginAs } from './helpers/auth.js';

let pool: Pool;
/** An admin's session cookie, fresh for every test. */
let cookie: string;

beforeAll(async () => {
  pool = await openTestDatabase();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await clearTables(pool);
  ({ cookie } = await loginAs(pool, 'admin'));
});

/** Real clock: published_at comes from the database's clock in these tests. */
const app = () => createApp({ pool });

const heroConfig = (title: string): CampaignConfig => ({
  blocks: [{ id: 'b1', type: 'hero', data: { title, imageUrl: 'https://example.com/hero.png' } }],
});

/** The raw version rows of a campaign, straight from MySQL (bypassing the API). */
async function versionRows(publicId: string) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT v.id, v.version, v.status, v.config_json, v.starts_at, v.ends_at, v.published_at, v.updated_at
       FROM campaign_versions v JOIN campaigns c ON c.id = v.campaign_id
      WHERE c.public_id = ? ORDER BY v.version`,
    [publicId],
  );
  return rows;
}

async function createViaApi(name?: string): Promise<string> {
  const res = await asUser(app(), cookie)
    .post('/admin/campaigns')
    .send(name === undefined ? {} : { name });
  expect(res.status).toBe(201);
  return res.body.campaignId as string;
}

const saveDraft = (campaignId: string, body: object) =>
  asUser(app(), cookie).post(`/admin/campaigns/${campaignId}/draft`).send(body);
const publish = (campaignId: string) => asUser(app(), cookie).post(`/admin/campaigns/${campaignId}/publish`);

// ---------------------------------------------------------------- create

describe('POST /admin/campaigns', () => {
  it('creates the campaign AND version 1 as an empty draft (201, contract shape)', async () => {
    const res = await asUser(app(), cookie).post('/admin/campaigns').send({ name: '  Summer Launch  ' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      campaignId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Summer Launch', // trimmed
      version: 1,
      status: 'draft',
    });
    const rows = await versionRows(res.body.campaignId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, status: 'draft', config_json: { blocks: [] }, published_at: null });

    const list = await asUser(app(), cookie).get('/admin/campaigns');
    expect(list.body[0]).toMatchObject({ campaignId: res.body.campaignId, latestVersion: 1, latestStatus: 'draft' });
  });

  it('works with no body at all: name defaults to "Untitled Campaign"', async () => {
    const res = await asUser(app(), cookie).post('/admin/campaigns');
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Untitled Campaign');
  });

  it.each([
    ['blank', '   ', 'name must not be empty'],
    ['too long', 'x'.repeat(256), 'name must be at most 255 characters'],
    ['not a string', 42, 'name must be a string'],
  ])('rejects a %s name with 400 and writes nothing', async (_label, name, message) => {
    const res = await asUser(app(), cookie).post('/admin/campaigns').send({ name });
    expect(res.status).toBe(400);
    expect(res.body.details).toEqual([{ location: 'body', path: 'name', message }]);
    expect(await countRows(pool, 'campaigns')).toBe(0);
  });
});

// ------------------------------------------------------------ save draft

describe('POST /admin/campaigns/:campaignId/draft', () => {
  it('UPDATES the existing draft (200): same version, new content, campaign renamed', async () => {
    const id = await createViaApi('Old name');
    const res = await saveDraft(id, { name: 'New name', configJson: heroConfig('Hello') });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ campaignId: id, version: 1, status: 'draft', message: 'Draft updated' });
    const rows = await versionRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.config_json).toEqual(heroConfig('Hello'));

    const versions = await asUser(app(), cookie).get(`/admin/campaigns/${id}/versions`);
    expect(versions.body[0].name).toBe('New name');
  });

  it('saving identical content twice still succeeds (affectedRows counts MATCHED rows)', async () => {
    const id = await createViaApi();
    expect((await saveDraft(id, { configJson: heroConfig('Same') })).status).toBe(200);
    expect((await saveDraft(id, { configJson: heroConfig('Same') })).status).toBe(200);
  });

  it('CREATES version N+1 when there is no draft (201), leaving the published row untouched', async () => {
    const id = await createViaApi();
    await saveDraft(id, { configJson: heroConfig('v1') });
    await publish(id);
    const [publishedBefore] = await versionRows(id);

    const res = await saveDraft(id, { configJson: heroConfig('v2') });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ campaignId: id, version: 2, status: 'draft', message: 'Draft created' });
    const rows = await versionRows(id);
    expect(rows.map((r) => `${r.version}:${r.status}`)).toEqual(['1:published', '2:draft']);
    expect(rows[0]).toEqual(publishedBefore); // byte-for-byte unchanged, including updated_at
  });

  it('schedule: stored in UTC; omitted = keep; null = clear', async () => {
    const id = await createViaApi();
    await saveDraft(id, {
      configJson: heroConfig('x'),
      startsAt: '2027-06-01T09:00:00+02:00',
      endsAt: '2027-06-30T00:00:00Z',
    });
    let [row] = await versionRows(id);
    expect(row?.starts_at.toISOString()).toBe('2027-06-01T07:00:00.000Z');
    expect(row?.ends_at.toISOString()).toBe('2027-06-30T00:00:00.000Z');

    await saveDraft(id, { configJson: heroConfig('y') }); // no schedule fields → unchanged
    [row] = await versionRows(id);
    expect(row?.starts_at.toISOString()).toBe('2027-06-01T07:00:00.000Z');

    await saveDraft(id, { configJson: heroConfig('z'), startsAt: null }); // explicit null → cleared
    [row] = await versionRows(id);
    expect(row?.starts_at).toBeNull();
    expect(row?.ends_at.toISOString()).toBe('2027-06-30T00:00:00.000Z');
  });

  it('rejects endsAt <= startsAt, whether both are in the body or one is already stored', async () => {
    const id = await createViaApi();
    const bothInBody = await saveDraft(id, {
      configJson: heroConfig('x'),
      startsAt: '2027-06-01T00:00:00Z',
      endsAt: '2027-06-01T00:00:00Z',
    });
    expect(bothInBody.status).toBe(400);
    expect(bothInBody.body.details).toEqual([
      { location: 'body', path: 'endsAt', message: 'endsAt must be after startsAt' },
    ]);

    await saveDraft(id, { configJson: heroConfig('x'), startsAt: '2027-06-01T00:00:00Z' });
    const againstStored = await saveDraft(id, { configJson: heroConfig('CHANGED'), endsAt: '2027-05-01T00:00:00Z' });
    expect(againstStored.status).toBe(400);
    expect(againstStored.body.details[0].path).toBe('endsAt');
    // the transaction rolled back: content not changed either
    expect((await versionRows(id))[0]?.config_json).toEqual(heroConfig('x'));
  });

  it('reports every problem at once, with exact paths', async () => {
    const id = await createViaApi();
    const res = await saveDraft(id, {
      name: '',
      configJson: { blocks: [{ id: 'b', type: 'hero', data: { title: '' } }] },
      startsAt: '2027-01-01 09:00', // no time zone
    });
    expect(res.status).toBe(400);
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual([
      'name',
      'configJson.blocks.0.data.title',
      'configJson.blocks.0.data.imageUrl',
      'startsAt',
    ]);
  });

  it('ignores fields it does not know: sending status "published" publishes nothing', async () => {
    const id = await createViaApi();
    const res = await saveDraft(id, { configJson: heroConfig('x'), status: 'published', version: 99 });
    expect(res.body).toMatchObject({ version: 1, status: 'draft' });
    expect((await versionRows(id))[0]).toMatchObject({ version: 1, status: 'draft', published_at: null });
  });

  it('404 for unknown or deleted campaigns, 400 for a malformed id', async () => {
    const deleted = await createCampaign(pool, { deletedAt: new Date() });
    await insertVersion(pool, deleted.id, { version: 1 });

    expect((await saveDraft('00000000-0000-4000-8000-000000000000', { configJson: heroConfig('x') })).status).toBe(404);
    const res = await saveDraft(deleted.publicId, { configJson: heroConfig('x') });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CAMPAIGN_NOT_FOUND');
    expect((await saveDraft('not-a-uuid', { configJson: heroConfig('x') })).status).toBe(400);
  });
});

// ------------------------------------------- big bodies stay cheap (Phase 10)

describe('oversized configs are rejected cheaply', () => {
  const product = (i: number) => ({
    id: `sku-${String(i).padStart(6, '0')}`,
    name: `Product number ${i} with a fairly long marketing name`.padEnd(80, '.'),
    price: 1999.99,
    imageUrl: `https://cdn.example.com/images/products/${'x'.repeat(120)}/${i}.webp`,
    badge: 'Bestseller',
  });
  const grid = (b: number) => ({
    id: `block-${b}`,
    type: 'productGrid' as const,
    data: { title: `Grid ${b}`, layout: 3 as const, maxItems: 12, products: Array.from({ length: 12 }, (_, i) => product(b * 100 + i)) },
  });

  it('the largest realistic campaign (MAX_BLOCKS grids x 12 long products) fits under the body limit and saves', async () => {
    const id = await createViaApi();
    const configJson = { blocks: Array.from({ length: MAX_BLOCKS }, (_, b) => grid(b)) };
    expect(JSON.stringify({ configJson }).length).toBeLessThan(JSON_BODY_LIMIT_BYTES);

    expect((await saveDraft(id, { configJson })).status).toBe(200);
  });

  it('too many blocks or products: ONE issue (the length), no per-element issues', async () => {
    const id = await createViaApi();
    // The extra blocks are junk on purpose: they must never be validated.
    const blocks = await saveDraft(id, { configJson: { blocks: Array.from({ length: MAX_BLOCKS + 1 }, () => ({})) } });
    expect(blocks.status).toBe(400);
    expect(blocks.body.details).toEqual([
      { location: 'body', path: 'configJson.blocks', message: `Maximum ${MAX_BLOCKS} blocks` },
    ]);

    const tooMany = grid(0);
    tooMany.data.products = Array.from({ length: 5000 }, () => ({}) as ReturnType<typeof product>);
    const products = await saveDraft(id, { configJson: { blocks: [tooMany] } });
    expect(products.status).toBe(400);
    expect(products.body.details).toEqual([
      { location: 'body', path: 'configJson.blocks.0.data.products', message: 'Maximum 12 products' },
    ]);
  });

  it('a body of junk just under the limit is a quick 400, never a 500', async () => {
    const id = await createViaApi();
    const junkBlocks = Array.from({ length: MAX_BLOCKS }, (_, b) => ({
      ...grid(b),
      data: { layout: 3, products: Array.from({ length: 12 }, () => ({})) },
    }));
    const started = performance.now();
    const res = await saveDraft(id, { configJson: { blocks: junkBlocks } });

    expect(res.status).toBe(400);
    expect(res.body.details.length).toBeLessThanOrEqual(MAX_REPORTED_ISSUES);
    expect(performance.now() - started).toBeLessThan(1000); // was 600+ ms of pure CPU for 1 MB
  });
});

// --------------------------------------------------------------- publish

describe('POST /admin/campaigns/:campaignId/publish', () => {
  it('promotes the draft IN PLACE (same row, same version) and the storefront shows it', async () => {
    const id = await createViaApi('Launch');
    await saveDraft(id, { configJson: heroConfig('Live!') });
    const [draft] = await versionRows(id);

    const res = await publish(id);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ campaignId: id, version: 1, status: 'published', message: 'Campaign published' });
    const [row] = await versionRows(id);
    expect(row).toMatchObject({ id: draft?.id, version: 1, status: 'published' });
    expect(row?.published_at).toBeInstanceOf(Date);

    const storefront = await asUser(app(), cookie).get('/storefront/campaigns/active');
    expect(storefront.status).toBe(200);
    expect(storefront.body).toMatchObject({ campaignId: id, name: 'Launch', version: 1, configJson: heroConfig('Live!') });
  });

  it('409 NO_DRAFT when there is nothing to publish', async () => {
    const id = await createViaApi();
    await publish(id);
    const res = await publish(id);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'No draft to publish', code: 'NO_DRAFT' });
  });

  it('re-validates the STORED draft: an invalid one is refused (409) and stays a draft', async () => {
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, {
      version: 1,
      config: { blocks: [{ id: 'b', type: 'hero', data: { title: '' } }] }, // written by "another tool"
    });

    const res = await publish(c.publicId);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DRAFT_INVALID');
    expect(res.body.details).toContainEqual({
      location: 'draft.configJson',
      path: 'blocks.0.data.title',
      message: 'Title is required',
    });
    expect((await versionRows(c.publicId))[0]).toMatchObject({ status: 'draft', published_at: null });
  });

  it('full cycle: create → save → publish → edit → publish gives v1, v2 and the storefront follows', async () => {
    const id = await createViaApi();
    await saveDraft(id, { configJson: heroConfig('First') });
    await publish(id);
    expect((await saveDraft(id, { configJson: heroConfig('Second') })).body.version).toBe(2);
    expect((await publish(id)).body.version).toBe(2);

    const versions = await asUser(app(), cookie).get(`/admin/campaigns/${id}/versions`);
    expect(versions.body.map((v: { version: number; status: string }) => `${v.version}:${v.status}`)).toEqual([
      '2:published',
      '1:published',
    ]);
    expect(versions.body[1].configJson).toEqual(heroConfig('First')); // history preserved
    expect((await asUser(app(), cookie).get('/storefront/campaigns/active')).body.configJson).toEqual(heroConfig('Second'));
  });
});

describe('published rows are immutable (repository guard)', () => {
  it('updateDraft / publishDraft given a PUBLISHED row\'s id change nothing and throw', async () => {
    // No endpoint can do this (they look the draft up first). This simulates a
    // future bug passing the wrong id: the SQL guard + affectedRows check must stop it.
    const c = await createCampaign(pool);
    await insertVersion(pool, c.id, { version: 1, status: 'published', config: heroConfig('Original') });
    const [before] = await versionRows(c.publicId);

    await expect(
      repository.updateDraft(pool, before?.id, { config: heroConfig('HACKED'), startsAt: null, endsAt: null }),
    ).rejects.toThrow('updateDraft: expected to change 1 row, changed 0');
    await expect(repository.publishDraft(pool, before?.id)).rejects.toThrow(
      'publishDraft: expected to change 1 row, changed 0',
    );

    expect((await versionRows(c.publicId))[0]).toEqual(before); // byte-for-byte unchanged
  });
});

// ---------------------------------------------------------------- delete

describe('DELETE /admin/campaigns/:campaignId', () => {
  it('soft-deletes: hidden everywhere, but every row is kept for history', async () => {
    const id = await createViaApi();
    await saveDraft(id, { configJson: heroConfig('x') });
    await publish(id);

    const res = await asUser(app(), cookie).delete(`/admin/campaigns/${id}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Campaign deleted' });
    expect((await asUser(app(), cookie).get('/admin/campaigns')).body).toEqual([]);
    expect((await asUser(app(), cookie).get(`/admin/campaigns/${id}/versions`)).status).toBe(404);
    expect((await asUser(app(), cookie).get('/storefront/campaigns/active')).status).toBe(404);
    expect((await saveDraft(id, { configJson: heroConfig('y') })).status).toBe(404);
    expect((await publish(id)).status).toBe(404);

    expect(await countRows(pool, 'campaigns')).toBe(1); // still there...
    expect(await countRows(pool, 'campaign_versions')).toBe(1);
    const [[campaign]] = await pool.query<RowDataPacket[]>('SELECT deleted_at FROM campaigns');
    expect(campaign?.deleted_at).toBeInstanceOf(Date); // ...just marked deleted
  });

  it('deleting twice: the second attempt is 404', async () => {
    const id = await createViaApi();
    expect((await asUser(app(), cookie).delete(`/admin/campaigns/${id}`)).status).toBe(200);
    expect((await asUser(app(), cookie).delete(`/admin/campaigns/${id}`)).status).toBe(404);
  });
});

// ----------------------------------------------------------- concurrency

describe('concurrent requests for the same campaign', () => {
  it('20 simultaneous saves with no draft: exactly ONE creates v2, the other 19 update it', async () => {
    const id = await createViaApi();
    await publish(id); // v1 published, no draft

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, n) => saveDraft(id, { configJson: heroConfig(`save ${n}`) })),
    );

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([...Array(19).fill(200), 201]);
    expect(new Set(results.map((r) => r.body.version))).toEqual(new Set([2]));
    const rows = await versionRows(id);
    expect(rows.map((r) => `${r.version}:${r.status}`)).toEqual(['1:published', '2:draft']);
  });

  it('10 simultaneous publishes: exactly ONE succeeds, the rest get a clean 409', async () => {
    const id = await createViaApi();

    const results = await Promise.all(Array.from({ length: 10 }, () => publish(id)));

    const statuses = results.map((r) => r.status).sort();
    // Lock first, read second. If a plain read ever moves BEFORE the lock, the
    // waiting requests read a stale snapshot, still "see" the draft, and fail
    // with 500 instead of 409. This assertion catches that.
    expect(statuses).toEqual([200, ...Array(9).fill(409)]);
    expect((await versionRows(id)).map((r) => `${r.version}:${r.status}`)).toEqual(['1:published']);
  });

  it('a lock on campaign A makes writes to A WAIT, but writes to B go straight through', async () => {
    const a = await createViaApi('A');
    const b = await createViaApi('B');

    // Hold A's lock in a transaction of our own, as a slow request would.
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute('SELECT id FROM campaigns WHERE public_id = ? FOR UPDATE', [a]);

      let aFinished = false;
      const saveA = saveDraft(a, { configJson: heroConfig('A') }).then((res) => {
        aFinished = true;
        return res;
      });

      const saveB = await saveDraft(b, { configJson: heroConfig('B') });
      expect(saveB.status).toBe(200); // B was never blocked...
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(aFinished).toBe(false); // ...while A is still waiting for our lock

      await connection.commit(); // release it
      expect((await saveA).status).toBe(200); // now A completes
    } finally {
      connection.release();
    }
  });
});
