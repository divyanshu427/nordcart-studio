# Phase 5: Read endpoints (layers, the API contract, query performance)

**What was built:** the first real features, the three **read** endpoints the front ends use. They return exactly the JSON the admin app and storefront already expect, and they're built in clean layers. A performance experiment with 25,000 rows decided how the main query is written.

| Endpoint | Used by | Returns |
|---|---|---|
| `GET /admin/campaigns` | Admin: campaign list page | Live campaigns, newest first, each with its latest version |
| `GET /admin/campaigns/:campaignId/versions` | Admin: editor and version history | All versions of one campaign, newest first |
| `GET /storefront/campaigns/active` | Storefront | The one campaign shoppers should see right now, or 404 |

**Files**

| File | Layer | Job |
|---|---|---|
| `modules/campaigns/campaign.routes.ts` | Routes | URL + method → validation → controller; sets `Cache-Control: no-store` |
| `modules/campaigns/campaign.controller.ts` | Controller | HTTP ↔ service: read validated input, send JSON |
| `modules/campaigns/campaign.service.ts` | Service | Business rules (e.g. "unknown campaign = 404") |
| `modules/campaigns/campaign.repository.ts` | Repository | All SQL |
| `modules/campaigns/campaign.mapper.ts` | Mapper | Database rows → API objects |
| `modules/campaigns/campaign.schemas.ts` | Validation | Zod schema for `:campaignId` |
| `modules/storefront/storefront.service.ts`, `storefront.routes.ts` | Service + routes | The storefront's own rules and caching |
| `app.ts`, `server.ts` | Wiring | `createApp({ pool })` builds the services |
| `tests/read-endpoints.test.ts` | Tests | 17 end-to-end tests against real MySQL |

---

## 1. Following one request through the layers

`GET /admin/campaigns/5eed0000-.../versions`:

```
app.ts               app.use('/admin', rateLimiter, createCampaignRouter(campaignService))
  │
campaign.routes.ts   router.get('/campaigns/:campaignId/versions', validate({ params: campaignIdParams }), controller.listVersions)
  │                     validate → is :campaignId a UUID?  no → 400 VALIDATION_ERROR (the database is never touched)
  │
campaign.controller  const { params } = getValidated(res);  res.json(await service.listVersions(params.campaignId))
  │
campaign.service     campaign = repository.findCampaignByPublicId(pool, id)   → none? throw NotFoundError (404)
  │                  rows = repository.listVersions(pool, campaign.id)
  │                  return rows.map(row => toCampaignVersion(campaign, row))
  │
campaign.repository  SELECT ... FROM campaign_versions ... WHERE v.campaign_id = ? ORDER BY v.version DESC
  │
campaign.mapper      { id, campaignId: public_id, name, version, status, startsAt: ISO|null, ..., configJson }
  │
  ▼
JSON response (any error at any step → errorHandler → JSON error)
```

### What each layer may and may not know

| Layer | Knows about | Must NOT know about |
|---|---|---|
| Routes | URLs, middleware order | SQL, business rules |
| Controller | `req`/`res`, status codes | SQL |
| Service | Business rules, transactions (Phase 6) | `req`/`res`, HTTP |
| Repository | SQL, tables, columns | HTTP, business rules |
| Mapper | Both row shape and API shape | Anything else |

### Why bother with layers?

- **Change in one place.** Rename a column → change the repository and mapper only. Change the URL → change the routes only.
- **Test at the right level.** Services have no HTTP in them; repositories can be tested against the database alone.
- **Reuse.** The storefront service reuses the campaign **repository** but has its **own rules**.
- **Readable.** Every file has one job.

**The trade-off:** more files. For a tiny script that's overkill. For an API that will grow (Phase 6 adds four write operations, Phase 9 adds auth), it pays off quickly. In an interview, say both sides.

---

## 2. Dependency injection and the "composition root"

```ts
// server.ts: the only place real resources are created
const pool = createPool();
const app = createApp({ pool, isShuttingDown: () => shuttingDown });

// app.ts: builds the object graph from what it's given
const campaignService = new CampaignService(deps.pool);
const storefrontService = new StorefrontService(deps.pool, deps.clock);
```

The place where everything is wired together is called the **composition root**. Nothing deeper creates its own pool or reads the clock by itself, so tests can substitute anything:

```ts
createApp({ pool: testPool, clock: () => new Date('2027-03-01T12:00:00Z') });  // "pretend it's 1 March"
```

**A note on the Phase 3 tests:** they now pass a real pool. Creating a pool **doesn't connect**: it only connects on the first query. The health tests never query, so they still don't need MySQL.

---

## 3. The API contract: read the front-end code, not just the types

The shared TypeScript types (`packages/shared/src/types.ts`) describe the responses. But reading what the front ends **actually do** found details the types miss:

| Found in | Detail | Consequence |
|---|---|---|
| `CampaignEditorPage.tsx` | `versions.find(v => v.status === 'draft') ?? versions[0]` | Versions **must be newest first**. A test guards this. |
| `CampaignEditorPage.tsx` | `latest.name ?? 'Untitled Campaign'` | Each version must carry the campaign's `name`, which isn't in the `CampaignVersion` type |
| `CampaignListPage.tsx` | `new Date(c.updatedAt ?? c.createdAt)` | The old API never sent `updatedAt` (hence the fallback). We now do. |
| `CampaignListPage.tsx` | Never reads `startsAt`/`endsAt` | The old list sent them but the type doesn't have them, so safe to drop |
| `storefront/App.tsx` | Reads `campaign.name`, `.version`, `.configJson.blocks`; treats 404 as "No active campaign" | Exact shape plus 404 semantics |

We then compared key-by-key against the old API running on port 4000: versions are identical plus `publishedAt`, and the list has `updatedAt` instead of the unused `startsAt`/`endsAt`.

### What the mapper guarantees

- **camelCase** API fields from **snake_case** columns.
- **No internal ids**: `campaignId` is always the public UUID. (The version `id` is the version row's id, which the admin uses only as a React list key.)
- **ISO 8601 UTC dates**, e.g. `"2026-12-13T14:45:29.136Z"`. Unambiguous, sortable, and `new Date()` parses them in every browser.
- **`configJson` as a parsed object**, not a JSON string (mysql2 parses JSON columns).

### `updatedAt`: a subtle correctness point

"Last edited" should change when someone **saves a draft**. But saving a draft updates the **version** row, not the campaign row. So:

```sql
GREATEST(c.updated_at, v.updated_at) AS updated_at
```

A test proves it: editing the latest version moves `updatedAt`.

---

## 4. The three queries

### List: live campaigns with their latest version

```sql
SELECT c.public_id, c.name,
       v.version AS latest_version, v.status AS latest_status,
       c.created_at, GREATEST(c.updated_at, v.updated_at) AS updated_at
  FROM campaigns c
  JOIN campaign_versions v
    ON v.campaign_id = c.id
   AND v.version = (SELECT MAX(v2.version) FROM campaign_versions v2 WHERE v2.campaign_id = c.id)
 WHERE c.deleted_at IS NULL
 ORDER BY c.created_at DESC, c.id DESC
```

- The **correlated subquery** `(SELECT MAX(...) WHERE v2.campaign_id = c.id)` is "correlated" because it refers to the outer row (`c.id`), so it runs once per campaign.
- `ORDER BY ..., c.id DESC`: a **tie-breaker**. Two campaigns created in the same millisecond still have a stable order.
- Why this form and not two others? Section 5.

### Versions: newest first, with the creator's email

```sql
SELECT v.id, v.version, v.status, v.config_json, v.starts_at, v.ends_at,
       u.email AS created_by_email, v.created_at, v.published_at
  FROM campaign_versions v
  LEFT JOIN users u ON u.id = v.created_by
 WHERE v.campaign_id = ?
 ORDER BY v.version DESC
```

- **`LEFT JOIN`** keeps versions that have **no** creator (`created_by` is NULL until Phase 9 adds login). A plain `JOIN` would drop them.
- The service first looks up the campaign by **public id**, then queries versions by **internal id** (the fast BIGINT key).

### Storefront: the active campaign

```sql
SELECT c.public_id, c.name, v.version, v.config_json, v.published_at
  FROM campaign_versions v
  JOIN campaigns c ON c.id = v.campaign_id AND c.deleted_at IS NULL
 WHERE v.status = 'published'
   AND v.version = (SELECT MAX(p.version) FROM campaign_versions p
                     WHERE p.campaign_id = v.campaign_id AND p.status = 'published')
   AND (v.starts_at IS NULL OR v.starts_at <= ?)       -- ? = now
   AND (v.ends_at   IS NULL OR v.ends_at   >  ?)
 ORDER BY v.published_at DESC, v.id DESC
 LIMIT 1
```

---

## 5. The performance experiment

The plan said "try a subquery and a window function and compare with `EXPLAIN`". With 2 seed campaigns, every query takes 0 ms and tells you nothing, so we generated **realistic volume** in the test database.

### Generating test data with a recursive CTE

```sql
INSERT INTO campaigns (public_id, name, created_at, deleted_at)
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
SELECT UUID(), CONCAT('Campaign ', i), UTC_TIMESTAMP(3) - INTERVAL i MINUTE,
       IF(i % 10 = 0, UTC_TIMESTAMP(3), NULL)          -- every 10th campaign soft-deleted
  FROM n;
-- then 5 versions per campaign with CROSS JOIN → 25,000 versions
ANALYZE TABLE campaigns, campaign_versions;            -- refresh the optimizer's statistics
```

A **recursive CTE** (`WITH RECURSIVE`) generates the numbers 1..5000 without a loop in code.

### The three candidates

1. **Correlated subquery** (above)
2. **Window function:** `ROW_NUMBER() OVER (PARTITION BY campaign_id ORDER BY version DESC) AS rn`, keep `rn = 1`
3. **`GROUP BY` derived table:** `JOIN (SELECT campaign_id, MAX(version) ... GROUP BY campaign_id) m`

All three return **identical results** (same MD5 checksum of the output).

### How to read `EXPLAIN ANALYZE`

`EXPLAIN` shows the **plan**. `EXPLAIN ANALYZE` actually **runs** the query and adds real numbers:

```
-> Index lookup on c using idx_campaigns_deleted_created (deleted_at = NULL) (reverse)
   (actual time=0.393..7.9 rows=4500 loops=1)
```

| Part | Meaning |
|---|---|
| `Index lookup ... using idx_...` | Which index was used (good). `Table scan` = reading every row. |
| `(reverse)` | Walking the index backwards, which gives `DESC` order without sorting |
| `actual time=0.393..7.9` | ms to the first row .. ms to the last row |
| `rows=4500` | Rows this step produced |
| `loops=1` | How many times this step ran. `loops=13500` means it ran 13,500 times! |

Read plans **inside out**: the most indented line runs first.

### Results (best of 5 runs, server-side time)

| Variant | All 4,500 live campaigns | First page (`LIMIT 20`) |
|---|---|---|
| Correlated subquery | 35 ms | **0.24 ms** |
| Window function | 31 ms | 29.5 ms |
| `GROUP BY` derived table | **21 ms** | 20 ms |

What the plans revealed:

- **`GROUP BY`** used a **"covering index skip scan for grouping"**. It reads just **one index entry per campaign** from `(campaign_id, version)` (the last one = the MAX). Fastest for the full list.
- **Window function**: `Table scan on campaign_versions` → `Sort` 25,000 rows → number them → keep 5,000. It always processes everything.
- **Correlated subquery**: no sort at all (it walks `idx_campaigns_deleted_created` in reverse, already in `created_at DESC` order). But `loops=13500` shows the subquery ran **3× per campaign**. Still each run is a tiny index lookup.
- **With `LIMIT 20`**, only the correlated subquery can **stop early**: it reads 20 campaigns in order and does 20 lookups. The other two must compute all 5,000 groups before they know which 20 come first. **About 100× faster.**

### The decision, and the lesson

The list will be **paginated** (Phase 10), so the correlated subquery is the right choice. The full-list cost (35 ms at 4,500 campaigns) is acceptable meanwhile.

**My first code comment claimed this query was efficient "because it uses an index". The measurement showed that was only half true, and the comment was corrected.** The lessons:

1. "Uses an index" doesn't automatically mean "fastest".
2. **Measure with realistic data volume** (2 rows prove nothing).
3. **Measure the realistic query shape** (with `LIMIT`, if the real endpoint will have one).
4. `ORDER BY` + `LIMIT` that can be served **from an index in order** lets MySQL stop early. That's the most powerful optimisation here.

### The storefront query on 25,000 versions: 0.27 ms

```
-> Limit: 1 row(s)  (actual time=0.266..0.266 rows=1 loops=1)
   -> Index lookup on v using idx_cv_status_published (status = 'published') (reverse) ... rows=1
```

It walks `(status, published_at)` **backwards** (newest published first) and stops at the **first** row that passes the filters. This query runs on **every shopper's page view**, so it matters most, and it was designed for this in the Phase 2 migration.

---

## 6. The storefront's business rules

1. Only **live** (not soft-deleted) campaigns.
2. Per campaign, only its **latest published** version counts.
3. That version must be **inside its schedule window** at "now": `starts_at` is **inclusive** (visible from the start moment), `ends_at` is **exclusive** (hidden at the end moment). `NULL` means "no limit".
4. If several campaigns qualify, the **most recently published** wins.

### A business decision worth explaining: rule 2

Say v1 is published (always on), and then v2 is published with `starts_at` tomorrow. What should shoppers see **today**?

| Option | Today | After v2 ends | Problem |
|---|---|---|---|
| A: any published version in its window | v1 | **v1 comes back** | An old version "resurrects" unexpectedly |
| **B: only the latest published version (chosen)** | nothing from this campaign | nothing | Predictable: what you published last is what counts |

We chose **B** because it's predictable, and a test documents it ("an older published version does NOT come back"). Option A is defensible too. The point is to **decide deliberately, write it down, and test it**.

### Testing time-dependent code: inject the clock

`findActiveCampaign(db, now)` takes `now` as a **parameter**, rather than calling `UTC_TIMESTAMP()` inside SQL:

- Tests set any time they like: `now = start` checks "exactly at the start moment".
- One request uses **one** consistent time.
- The service gets its time from an injected `clock` (default `() => new Date()`).

---

## 7. HTTP caching

| Response | `Cache-Control` | Why |
|---|---|---|
| Admin endpoints | `no-store` | Private, changes constantly. A cached list after a save would confuse editors. |
| Storefront `200` | `public, max-age=30` | Identical for every shopper and read on every page view. Browsers and CDNs may reuse it for 30 s. |
| Storefront `404` | *(none)* | Don't cache "nothing published", or a fresh publish would stay invisible |

- **`public`**: shared caches (CDNs, proxies) may store it, not just the browser.
- **`max-age=30`**: fresh for 30 seconds.
- **Trade-off:** a newly published campaign can take up to 30 s to appear. In exchange, 10,000 shoppers a minute cost a handful of database queries instead of 10,000.

---

## 8. 400 vs 404

| Request | Response | Why |
|---|---|---|
| `/admin/campaigns/not-a-uuid/versions` | **400** `VALIDATION_ERROR` | The request is **malformed**. It can never be valid, so we reject it without touching the database. |
| `/admin/campaigns/<valid but unknown uuid>/versions` | **404** `CAMPAIGN_NOT_FOUND` | Well-formed, but the thing doesn't exist |
| `/admin/campaigns/<deleted campaign>/versions` | **404** | Soft-deleted campaigns are invisible everywhere |

An empty **list** (`GET /admin/campaigns` with no campaigns) is **200 `[]`**, not 404. The collection exists; it's just empty.

---

## 9. Tests

```
Test Files  5 passed (5)
     Tests  70 passed (70)        (53 earlier + 17 new)
```

The 17 new tests send real HTTP requests through the whole stack to real MySQL. They cover:

- **Contract:** exact keys, ISO dates, no internal ids, newest-first order, `name` on versions, parsed `configJson`.
- **Rules:** latest version in the list, soft-delete hidden everywhere, `updatedAt` from version edits.
- **Errors:** 400 for a bad id, 404 for unknown or deleted campaigns, `NO_ACTIVE_CAMPAIGN`.
- **Storefront:** draft never shown, most recent publish wins, `starts_at` inclusive, `ends_at` exclusive, no resurrection, fallback to the next campaign, caching only on 200, CORS.
- The returned `configJson` passes the shared `campaignConfigSchema`. The storefront renders it directly, so this protects the front end.

### Mutation check: four planted bugs, four catches

| Planted bug | Caught by |
|---|---|
| Storefront forgot `deleted_at IS NULL` | "a soft-deleted campaign is never shown" |
| `ends_at >= ?` instead of `>` (off-by-one) | "hidden AT the end (exclusive)" |
| Any published version counts, not just the latest | 4 tests, including "older version does NOT come back" |
| Versions sorted oldest first | "NEWEST FIRST" |

Each rule has a test that fails when the rule breaks. That's the standard to aim for.

---

## Try it yourself

1. **Call the endpoints:** `npm run dev:api2`, then:

   ```bash
   curl -s localhost:4001/admin/campaigns | python3 -m json.tool
   curl -s localhost:4001/admin/campaigns/5eed0000-0000-4000-8000-000000000001/versions | python3 -m json.tool | head -30
   curl -si localhost:4001/storefront/campaigns/active | head -12
   ```

2. **Make the storefront switch campaigns:** publish the Spring Preview draft by hand (as root, in `nordcart_dev`):

   ```sql
   UPDATE campaign_versions SET status='published', published_at=UTC_TIMESTAMP(3)
    WHERE campaign_id=2 AND status='draft';
   ```

   Call the storefront endpoint again: Spring Preview now wins (most recently published). Then schedule it for tomorrow with `UPDATE campaign_versions SET starts_at = UTC_TIMESTAMP(3) + INTERVAL 1 DAY WHERE campaign_id = 2;` and watch Winter Sale come back. Restore with `npm -w services/api-v2 run db:reset && npm -w services/api-v2 run seed`.
3. **Repeat the performance experiment.** Copy the data-generation SQL from section 5 into `mysql -uroot -p nordcart_test`, then run `EXPLAIN ANALYZE` on each variant, with and without `LIMIT 20`. Find `loops=` in each plan. Clean up with `DELETE FROM campaign_versions; DELETE FROM campaigns;`.
4. **Plant your own bug:** in `campaign.repository.ts`, change `starts_at <= ?` to `starts_at < ?`. Run `npm -w services/api-v2 test`. Which test fails, and why? Undo it.
5. **See the layers:** put a `console.log` (temporarily!) at the top of the controller, service and repository functions for `listVersions`, call the endpoint, and watch the order. Remove them.

## Self-check questions

<details><summary>1. Name the five layers a request passes through, and what each is NOT allowed to know.</summary>

Routes (no SQL or business rules), controller (no SQL), service (no req/res/HTTP), repository (no HTTP or business rules), mapper (only row shape ↔ API shape).
</details>

<details><summary>2. Why did we read the admin's React code instead of trusting the shared types?</summary>

The types missed real requirements: the editor uses `versions[0]` as the latest (so the order matters) and reads `name` from a version (not in the type). The list page's `updatedAt ?? createdAt` fallback revealed the old API never sent `updatedAt`.
</details>

<details><summary>3. Why is <code>updatedAt</code> computed with <code>GREATEST(...)</code>?</summary>

Saving a draft updates the version row, not the campaign row. "Last edited" must reflect both, so we take the later of the two.
</details>

<details><summary>4. Why <code>LEFT JOIN users</code> and not <code>JOIN</code>?</summary>

`created_by` is NULL until login exists (and becomes NULL if a user is deleted). An inner JOIN would drop those versions. A LEFT JOIN keeps them with a NULL email.
</details>

<details><summary>5. What does <code>loops=13500</code> in an <code>EXPLAIN ANALYZE</code> line tell you?</summary>

That step ran 13,500 times. Here the correlated subquery ran 3 times for each of the 4,500 campaigns.
</details>

<details><summary>6. Which list query is fastest for all rows, which for one page, and why?</summary>

All rows: the GROUP BY derived table, because a covering index skip scan reads one index entry per campaign. One page (LIMIT 20): the correlated subquery, by about 100×, because it walks the campaigns index already in order and stops after 20; the others must process every version first.
</details>

<details><summary>7. Why does the storefront query take <code>now</code> as a parameter?</summary>

So tests can control time ("exactly at the start moment"), and one request uses one consistent time instead of the database clock.
</details>

<details><summary>8. Is <code>starts_at</code> inclusive or exclusive? <code>ends_at</code>? Why does it matter?</summary>

`starts_at` is inclusive (visible from that moment) and `ends_at` is exclusive (hidden at that moment). Without a clear rule, back-to-back campaigns could overlap or leave a gap at the boundary. Tests pin both edges.
</details>

<details><summary>9. Why cache the storefront for 30 s but never the admin, and why not cache the storefront's 404?</summary>

The storefront response is public, identical for everyone and read constantly, so brief caching saves huge database load. Admin data is private and changes constantly. A cached 404 would hide a newly published campaign.
</details>

<details><summary>10. 400 or 404 for <code>/admin/campaigns/not-a-uuid/versions</code>? For an unknown valid UUID?</summary>

400 for the malformed id (it can never be valid, so the database isn't touched). 404 for a well-formed id that doesn't exist (or is soft-deleted).
</details>

## Interview answers to practise

**"How is your API structured?"**

> "In layers. Routes handle URLs and validation; controllers translate HTTP to service calls; services hold the business rules and know nothing about HTTP; repositories contain all the SQL; a mapper converts database rows into API objects. Dependencies are injected from one composition root, so tests can swap the database pool or even the clock. The trade-off is more files, which pays off as soon as the API grows."

**"Tell me about a performance decision you made."**

> "For the campaign list I needed each campaign's latest version. I generated 5,000 campaigns with 25,000 versions and compared three queries with EXPLAIN ANALYZE: a correlated subquery, a window function, and a GROUP BY derived table. For the full list, GROUP BY was fastest at 21 ms, thanks to a covering index skip scan. But the list will be paginated, and with LIMIT 20 the correlated subquery took 0.24 ms against 20–30 ms for the others, because it walks the index in order and stops after one page. So I chose it. My original assumption was only half right, which is why I measure with realistic volume and the real query shape."

**"How do you test time-dependent logic?"**

> "I inject the clock. The storefront query takes `now` as a parameter, and the service gets it from an injectable clock function. Tests set exact times, like 'exactly at the start moment' or 'exactly at the end moment', to pin down that the start is inclusive and the end exclusive."

**"How do you make sure your tests actually catch bugs?"**

> "I plant bugs on purpose: removing the soft-delete filter, making the end time inclusive, sorting the wrong way. Then I check that a test fails for each one. In this phase four planted bugs were each caught by the test written for that rule."
