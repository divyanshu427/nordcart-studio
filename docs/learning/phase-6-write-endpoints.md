# Phase 6: Write endpoints (transactions, locking, concurrency)

**What was built:** the four endpoints that change data. They stay correct even when many requests for the same campaign arrive at the same moment, and that was proven with measured experiments, not just claimed.

| Endpoint | Does | Success | Main errors |
|---|---|---|---|
| `POST /admin/campaigns` | Creates a campaign plus version 1 (empty draft) | 201 | 400 bad name |
| `POST /admin/campaigns/:id/draft` | Updates the draft, or creates version N+1 | 200 updated / 201 created | 400, 404 |
| `POST /admin/campaigns/:id/publish` | Promotes the draft to published, in place | 200 | 404, 409 `NO_DRAFT`, 409 `DRAFT_INVALID` |
| `DELETE /admin/campaigns/:id` | Soft delete | 200 | 404 |

**Files changed:** `campaign.schemas.ts` (request validation), `campaign.repository.ts` (write SQL), `campaign.service.ts` (rules and transactions), `campaign.controller.ts` + `campaign.routes.ts`, `campaign.mapper.ts` (response types). New tests: `tests/write-endpoints.test.ts` (22 tests).

---

## 1. Why this phase matters: what was wrong in the old API

The old `services/api/src/routes/admin.ts` (now in `archive/old-api/`) "worked" when one person clicked one button at a time. Under real conditions it didn't:

| Old code | Problem |
|---|---|
| Save draft: `SELECT` draft → if none, `SELECT MAX(version)` → `INSERT` | **Check-then-act race.** Two saves can both see "no draft" and both insert. |
| Publish: `INSERT` published copy → `DELETE` draft, **no transaction** | A crash between the two leaves **both** rows. Two publishes at once create **two** new versions. |
| Publish gives the published copy a **new** version number | The draft "v3" becomes published "v4": confusing history. |
| Delete: `DELETE FROM campaign_versions` | **Hard delete:** published history gone forever, no audit trail. |
| Any error → `500 'Failed to ...'` | The client can't tell "your input is wrong" from "server broke". |

---

## 2. Race conditions and "check-then-act"

A **race condition** is a bug whose outcome depends on timing. The classic form is **check-then-act**: read something, decide, then write, while someone else does the same in between.

Two editors save the same campaign (published v1, no draft) **without** a lock:

```
time   Request A                              Request B
 │     SELECT draft      → none
 │                                            SELECT draft      → none
 │     SELECT MAX(version) → 1
 │                                            SELECT MAX(version) → 1
 │     INSERT version 2 (draft)  ✓
 │                                            INSERT version 2 (draft)  ✗ duplicate key!
 ▼
```

Each request is correct **on its own**. The bug only exists **between** them, which is why it never shows up when you click around alone, and why it needs a deliberate test.

---

## 3. The fix: pessimistic locking with `SELECT ... FOR UPDATE`

Every write on an existing campaign starts like this:

```ts
return withTransaction(this.pool, async (tx) => {
  const campaign = await repository.lockCampaign(tx, publicId);   // SELECT ... FOR UPDATE
  if (!campaign) throw campaignNotFound();
  // ...read, decide, write: no one else can touch this campaign until we commit
});
```

```sql
SELECT id, public_id, name, created_at, updated_at
  FROM campaigns
 WHERE public_id = ? AND deleted_at IS NULL
   FOR UPDATE
```

The same two requests **with** the lock:

```
time   Request A                              Request B
 │     BEGIN; lock campaign 7  ✓
 │                                            BEGIN; lock campaign 7  … WAITS …
 │     no draft → MAX = 1 → INSERT v2
 │     COMMIT (lock released)
 │                                            … gets the lock ✓
 │                                            draft v2 exists → UPDATE it → 200
 ▼
```

### Why lock the **campaign** row, not the versions?

When there's no draft, **there is no row to lock**: you can't lock something that doesn't exist yet. The campaign row always exists, so it works as a **"mutex row"**: everyone agrees to lock it before touching that campaign's versions.

### What `FOR UPDATE` does and doesn't do

- Locks **only the rows it returns**, here one campaign. Writes to **other campaigns aren't slowed down at all**. A test proves it: while campaign A is locked, a save to B completes immediately and A's save waits.
- The lock lasts until **COMMIT or ROLLBACK**, so keep transactions short. No HTTP calls or emails inside one.
- It's a **locking read**: it always reads the **latest committed** data (see section 5).
- It's **pessimistic**: it assumes conflicts are likely and makes others wait. The alternative, *optimistic* locking, is in section 10.

---

## 4. Measured, not assumed

A script fired 20 simultaneous saves at a campaign with no draft, then 10 simultaneous publishes:

| | With `FOR UPDATE` | `FOR UPDATE` removed |
|---|---|---|
| 20 parallel saves | **1 × 201, 19 × 200** | 1 × 201, 10 × 200, **9 × 409 `DUPLICATE_ENTRY`** |
| 10 parallel publishes | **1 × 200, 9 × 409 `NO_DRAFT`** | 1 × 200, **9 × 500** |
| Data in MySQL afterwards | correct | **still correct** |

Without the lock, the data **stayed correct** but users got errors. That's because two other layers caught it:

- The 409s came from the **unique key** `uq_cv_campaign_version` from Phase 2: two inserts of "version 2" can't both win.
- The 500s came from the `assertOneRow` guard. All 10 publishes read the draft, then queued at the `UPDATE`. The losers found `status` already `'published'`, so `WHERE ... AND status = 'draft'` matched 0 rows, and the guard refused to report a fake success.

### Defence in depth

| Layer | Where | If it's missing… |
|---|---|---|
| 1. Lock (`FOR UPDATE`) | Service, via repository | …users see random 409/500 errors under load |
| 2. SQL guards (`AND status = 'draft'`, affectedRows check) | Repository | …a wrong id could silently change a published row |
| 3. Database constraints (unique keys, `draft_guard`, `CHECK`) | Schema (Phase 2) | …a bug anywhere could corrupt data permanently |

Layer 1 gives **correct behaviour**. Layers 2 and 3 make sure **data can't be corrupted** even if layer 1 is forgotten. One mistake shouldn't be fatal.

---

## 5. The subtle one: "lock FIRST, then read"

InnoDB's default isolation level is **REPEATABLE READ**. In it:

- A **plain `SELECT`** is a *consistent read*: it sees a **snapshot** of the database. The snapshot is taken at the transaction's **first plain read** (not at `BEGIN`!) and reused for every plain read after.
- A **locking read** (`FOR UPDATE`), `UPDATE` and `DELETE` always see the **latest committed** data.

Verified with two connections:

```
A: START TRANSACTION
A: plain read (snapshot taken now)       Original
B: UPDATE ... SET name = 'Changed by B'  (commits)
A: plain read again                      Original        ← the snapshot
A: locking read (FOR UPDATE)             Changed by B    ← the latest data
A: plain read after that                 Original        ← STILL the snapshot!
```

The same transaction gets **two different answers** for the same row.

**Why our code is safe:** the lock is the **first** statement in every write transaction. A request that waited for the lock takes its snapshot (at `findDraft`) **after** the previous request committed, so it sees the fresh data.

**Proof by experiment:** one harmless `SELECT COUNT(*) FROM campaigns` added *before* the lock in `publish()`:

```
10 parallel publish : { '200': 1, '500 INTERNAL_ERROR': 9 }
```

The waiting requests had already frozen their snapshot. After getting the lock, `findDraft` still "saw" the draft that had just been published, the `UPDATE` matched 0 rows, and the guard threw. The test "10 simultaneous publishes" fails if anyone does this.

**Other ways to solve it** (good for interviews):

- Use **locking reads everywhere** in the transaction.
- Run these transactions in **READ COMMITTED**, where each plain read takes a fresh snapshot.

We kept REPEATABLE READ, put the lock first, and pinned the rule with a test.

---

## 6. Publish: promote in place, published rows are immutable

```sql
UPDATE campaign_versions
   SET status = 'published', published_at = UTC_TIMESTAMP(3)
 WHERE id = ? AND status = 'draft'
```

- **Same row, same version number.** Draft v3 becomes published v3. That's simpler than the old copy-and-delete, and it's one statement.
- After this, the row is **immutable**. Every `UPDATE` on versions in the repository has `AND status = 'draft'`, so no code path can change a published row. A test checks that a published row stays byte-for-byte identical (including `updated_at`) after more drafts are saved.
- `published_at` uses the **database clock**. With several API servers, their clocks can drift, but there's only one database, so "most recently published" is always consistent.
- **Re-validate what's stored:** `campaignConfigSchema.safeParse(draft.config_json)` runs again at publish time. The row may predate a schema change or have been written by another tool, and the storefront renders this JSON directly. Invalid → `409 DRAFT_INVALID` with details, and it stays a draft.

### The trigger we tried, and why we didn't keep it

The strongest guarantee would be **inside MySQL**: a trigger that refuses any `UPDATE` on a published row.

```sql
CREATE TRIGGER trg_cv_published_immutable BEFORE UPDATE ON campaign_versions FOR EACH ROW
BEGIN
  IF OLD.status = 'published' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published versions are immutable';
  END IF;
END
```

Trying to create it as the migrator user failed:

```
ER_BINLOG_CREATE_ROUTINE_NEED_SUPER: You do not have the SUPER privilege and binary logging is enabled
```

**Why:** the **binary log** records every change, for replication and point-in-time recovery. A trigger could behave differently when replayed on a replica, so with binlog on, MySQL only lets highly trusted users create triggers. The options were:

| Option | Verdict |
|---|---|
| Give the migrator `SUPER` | No: breaks least privilege (Phase 1). `SUPER` can do almost anything. |
| Set `log_bin_trust_function_creators = 1` server-wide | Possible, and cloud databases (e.g. AWS RDS) use this setting, but it's a server-wide safety switch |
| **Enforce it in the app + test it** | **Chosen:** SQL guards, plus an affectedRows assertion, plus tests |

The lesson: a decision **tried, measured, and explained** is worth more in an interview than a feature that "just works".

---

## 7. Validation details worth knowing

```ts
const campaignName = z.string().trim().min(1).max(255);          // "  Summer  " → "Summer"; "   " → 400
createCampaignBody = z.object({ name: campaignName.default('Untitled Campaign') }).default({});
saveDraftBody = z.object({
  name: campaignName.optional(),
  configJson: campaignConfigSchema,                               // the SAME schema the editor uses
  startsAt: isoDateTimeWithZone.nullable().optional(),
  endsAt:   isoDateTimeWithZone.nullable().optional(),
}).superRefine(/* endsAt > startsAt */);
```

| Rule | Why |
|---|---|
| **Trim, then check length** | `"   "` is not a name |
| **`undefined` = keep, `null` = clear** (schedule) | The admin never sends schedule fields. If "missing" meant "clear", every save from the editor would wipe the schedule. This is the usual PATCH convention. |
| **`endsAt > startsAt` checked twice** | In the schema when both are in the body; in the service when one comes **from the database**. `chk_cv_schedule` is the last line of defence, but its error message is vague. |
| **Date-times must have a time zone** | `"2027-01-01 09:00"` is ambiguous (whose 09:00?). `+02:00` is accepted and converted, so it's stored as `07:00Z`. |
| **Unknown fields are stripped** | Sending `{ "status": "published", "version": 99 }` does nothing. This prevents **mass assignment** (a client setting fields it shouldn't). |
| **All problems reported at once, with paths** | e.g. `configJson.blocks.0.data.title`, so the UI can point at the exact field |

---

## 8. Soft delete

```sql
UPDATE campaigns SET deleted_at = UTC_TIMESTAMP(3) WHERE public_id = ? AND deleted_at IS NULL
```

- **One statement is already atomic**, so no explicit transaction is needed. If a publish holds this campaign's lock, the `UPDATE` simply waits.
- `affectedRows === 0` means "no live campaign with that id", so 404. Deleting twice gives 200, then 404.
- The campaign disappears from the list, versions, storefront, save and publish, because every query filters `deleted_at IS NULL`. **All rows stay** for audits and could be restored.

---

## 9. Idempotency

An operation is **idempotent** if doing it twice has the same **effect** as doing it once. This matters because networks fail and clients **retry**.

| Endpoint | Idempotent? | Second identical call |
|---|---|---|
| Save draft | Yes | Same content saved again → 200 |
| Publish | Yes (in effect) | Nothing left to publish → 409; state unchanged |
| Delete | Yes (in effect) | 404; state unchanged |
| **Create** | **No** | **A second campaign**. A double-click creates two. |

"Idempotent" is about the **server's state**, not the response code: DELETE returning 404 the second time is fine.

**How to make create idempotent (not built yet):** the client sends a unique `Idempotency-Key: <uuid>` header. The server stores the key with the response in a table (unique key on it). A retry with the same key gets the **stored response** instead of a new campaign. Stripe's API works this way.

---

## 10. What's NOT solved yet: lost updates

The lock protects **one request**. It doesn't protect a **human editing session**:

```
10:00  Alice opens the editor (loads draft v2)
10:01  Bob opens the editor   (loads draft v2)
10:05  Alice saves            → draft = Alice's version
10:06  Bob saves              → draft = Bob's version   ← Alice's work silently lost
```

This is a **lost update**. Both saves were individually correct and serialized by the lock; the problem is that Bob saved changes based on **old** data.

**The fix is optimistic locking:**

- The client sends what it started from, e.g. `If-Match: "<draft updated_at>"` or a version counter.
- The server adds it to the `WHERE` clause: `UPDATE ... WHERE id = ? AND updated_at = ?`.
- 0 rows changed → `412 Precondition Failed` ("someone else changed this, reload").

| | Pessimistic (`FOR UPDATE`) | Optimistic (version check) |
|---|---|---|
| Assumes | Conflicts are likely | Conflicts are rare |
| Cost | Others **wait** | Loser must **retry/reload** |
| Works across | One transaction (milliseconds) | A whole editing session (minutes) |
| Used here | Yes, for every write | Not yet: the admin app doesn't send a version |

Real systems often use **both**, exactly like this: pessimistic inside the transaction, optimistic across the user's session.

---

## 11. Status codes used

| Code | Meaning here |
|---|---|
| 200 | Updated / published / deleted |
| 201 | Something new was created (campaign, or a new draft version) |
| 400 | The request itself is malformed (bad body, bad UUID) |
| 404 | No live campaign with that id |
| 409 | The request is fine, but the **current state** forbids it (no draft; stored draft invalid; duplicate) |
| 500 | A bug (e.g. the affectedRows guard fired). Logged, rolled back, generic message to the client. |

---

## 12. Tests

```
Test Files  6 passed (6)
     Tests  92 passed (92)        (70 earlier + 22 new; 5 runs in a row, all green)
```

They cover:

- **Create:** both rows written, trimmed name, default name, bad names write nothing.
- **Draft:** update vs create N+1, identical re-save, schedule semantics, both `endsAt` checks (with rollback), all errors at once, unknown fields ignored, 404/400.
- **Publish:** in place, storefront follows, `NO_DRAFT`, `DRAFT_INVALID`, full v1 → v2 cycle with history preserved.
- **Delete:** hidden everywhere but rows kept, second delete is 404.
- **Concurrency:** 20 parallel saves, 10 parallel publishes, and "a lock on A doesn't block B".

### Mutation check: five planted bugs, five catches

| Planted bug | Caught by |
|---|---|
| `FOR UPDATE` removed | All 3 concurrency tests |
| A plain read placed before the lock (publish) | "10 simultaneous publishes" (9 × 500 instead of 409) |
| No re-validation at publish | "re-validates the STORED draft" |
| An omitted `startsAt` clears the schedule instead of keeping it | 2 schedule tests |
| Delete ignores `deleted_at IS NULL` | "deleting twice: the second attempt is 404" |

---

## Try it yourself

1. **Walk the full cycle with curl** (`npm run dev:api2` in one terminal):

   ```bash
   ID=$(curl -s -X POST -H 'content-type: application/json' -d '{"name":"My test"}' localhost:4001/admin/campaigns \
        | python3 -c "import sys,json; print(json.load(sys.stdin)['campaignId'])")
   CFG='{"blocks":[{"id":"h1","type":"hero","data":{"title":"Hello","imageUrl":"https://example.com/a.png"}}]}'
   curl -s -H 'content-type: application/json' -d "{\"configJson\":$CFG}" localhost:4001/admin/campaigns/$ID/draft; echo
   curl -s -X POST localhost:4001/admin/campaigns/$ID/publish; echo
   curl -s -X POST localhost:4001/admin/campaigns/$ID/publish; echo        # 409
   curl -s -H 'content-type: application/json' -d "{\"configJson\":$CFG}" localhost:4001/admin/campaigns/$ID/draft; echo   # v2, 201
   curl -s localhost:4001/storefront/campaigns/active | head -c 120; echo
   ```

   zsh tip: put headers in quotes directly. `J='-H content-type:...'; curl $J` does **not** split into two arguments in zsh, so curl sends a broken header and Node answers 400 with an empty body. This happened while building this phase.

2. **Watch a lock wait** with two terminals running `mysql -uroot -p nordcart_dev`:

   ```sql
   -- terminal 1
   START TRANSACTION;
   SELECT id FROM campaigns WHERE id = 1 FOR UPDATE;
   -- terminal 2: this hangs...
   UPDATE campaigns SET name = 'x' WHERE id = 1;
   -- terminal 2 (again, a different campaign): this does NOT hang
   UPDATE campaigns SET name = 'Spring Preview' WHERE id = 2;
   -- terminal 1: release; terminal 2's first UPDATE finishes at once
   ROLLBACK;
   ```

   Undo with `npm -w services/api-v2 run db:reset && npm -w services/api-v2 run seed`.

3. **See the snapshot** (section 5) with the same two terminals: terminal 1 does `START TRANSACTION; SELECT name FROM campaigns WHERE id = 2;`, terminal 2 does `UPDATE campaigns SET name = 'B was here' WHERE id = 2;`, then terminal 1 runs the plain `SELECT` again, then `... FOR UPDATE`. Compare the answers. Then `ROLLBACK;` and reseed.

4. **Race it yourself.** Save this as `race.mjs` anywhere, start the API, and run `node race.mjs`:

   ```js
   const base = 'http://localhost:4001/admin/campaigns';
   const cfg = (n) => ({ blocks: [{ id: 'h', type: 'hero', data: { title: `Save ${n}`, imageUrl: 'https://example.com/x.png' } }] });
   const tally = (a) => a.reduce((t, r) => ((t[r] = (t[r] ?? 0) + 1), t), {});
   const { campaignId } = await (await fetch(base, { method: 'POST' })).json();
   await fetch(`${base}/${campaignId}/publish`, { method: 'POST' });
   const saves = await Promise.all(Array.from({ length: 20 }, (_, n) => fetch(`${base}/${campaignId}/draft`, {
     method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ configJson: cfg(n) }),
   }).then((r) => r.status)));
   console.log('saves', tally(saves));
   const pubs = await Promise.all(Array.from({ length: 10 }, () => fetch(`${base}/${campaignId}/publish`, { method: 'POST' }).then((r) => r.status)));
   console.log('publishes', tally(pubs));
   await fetch(`${base}/${campaignId}`, { method: 'DELETE' });
   ```

   Then remove `FOR UPDATE` from `lockCampaign` (the API restarts in watch mode), run it again, and compare with section 4. **Put it back!**

5. **Plant the snapshot bug:** in `publish()`, add `await tx.query('SELECT 1 FROM campaigns LIMIT 1');` as the first line inside `withTransaction`. Run `npm -w services/api-v2 test` and read which test fails and why. Remove it.

## Self-check questions

<details><summary>1. What is a check-then-act race? Give the example from this project.</summary>

Reading, deciding, then writing, with another request able to do the same in between. Two saves both read "no draft", both read MAX(version) = 1, and both insert version 2.
</details>

<details><summary>2. Why lock the campaign row instead of the draft row?</summary>

When there's no draft, there's no row to lock. The campaign row always exists, so it acts as a mutex that every writer of that campaign agrees to lock first.
</details>

<details><summary>3. Does <code>FOR UPDATE</code> on campaign A slow down writes to campaign B?</summary>

No. It locks only the rows it returns. A test holds A's lock and shows B's save completes at once while A's waits.
</details>

<details><summary>4. Without the lock, the data stayed correct. So why bother?</summary>

Because users got random 409/500 errors under load. The unique keys and SQL guards prevented corruption, but the lock makes the behaviour correct: queued requests succeed or get the right 409.
</details>

<details><summary>5. In REPEATABLE READ, when is a transaction's snapshot taken? Why does it matter here?</summary>

At the first plain (non-locking) read, not at BEGIN. If a plain read happens before the lock, a request that waits for the lock keeps a snapshot from before the other request committed, and sees stale data. So the lock must be the first statement.
</details>

<details><summary>6. A locking read and a plain read of the same row, in the same transaction, can return different values. How?</summary>

The locking read always sees the latest committed data; the plain read sees the transaction's snapshot. If another transaction committed a change after the snapshot was taken, the two differ, even when the plain read comes after the locking read.
</details>

<details><summary>7. Why does every UPDATE on versions include <code>AND status = 'draft'</code>, and why check <code>affectedRows</code>?</summary>

So no statement can ever change a published (immutable) row, even if given the wrong id. Checking affectedRows turns "matched nothing" (which means a bug, like a missing lock) into a loud 500 with rollback instead of a fake success.
</details>

<details><summary>8. Why wasn't a trigger used to make published rows immutable?</summary>

With binary logging on, `CREATE TRIGGER` needs SUPER (or a server-wide trust setting). Giving the migrator SUPER would break least privilege, so it's enforced in the app instead, with SQL guards and tests.
</details>

<details><summary>9. Why does omitting <code>startsAt</code> keep the stored value instead of clearing it?</summary>

The admin editor never sends schedule fields. If "missing" meant "clear", every save from the editor would erase the schedule. Explicit `null` clears it.
</details>

<details><summary>10. Which endpoints are idempotent? How would you fix the one that isn't?</summary>

Save, publish and delete are idempotent in effect. Create isn't: a retry makes a second campaign. Fix: an `Idempotency-Key` header whose response is stored and replayed for retries.
</details>

<details><summary>11. Two editors edit the same draft; the second save overwrites the first. Does <code>FOR UPDATE</code> prevent this?</summary>

No. That's a lost update across an editing session, not a race inside one request. It needs optimistic locking: send the version you started from (`If-Match`) and get 412 if it changed.
</details>

<details><summary>12. Why does <code>published_at</code> come from <code>UTC_TIMESTAMP(3)</code> and not <code>new Date()</code> in Node?</summary>

With several API servers, their clocks can drift. The single database clock gives a consistent order for "most recently published".
</details>

## Interview answers to practise

**"How do you handle concurrent writes?"**

> "Every write on an existing campaign runs in a transaction whose first statement is `SELECT ... FOR UPDATE` on the campaign row. Concurrent writes to the same campaign queue up, while other campaigns aren't affected. I proved it: 20 parallel saves gave exactly one created draft and 19 updates, and 10 parallel publishes gave one success and nine clean 409s. Without the lock, unique keys and SQL guards still kept the data correct, but users saw errors. So it's defence in depth: lock for correct behaviour, constraints so a mistake can't corrupt data."

**"Tell me about a tricky bug or subtlety you found."**

> "In MySQL's default REPEATABLE READ, the snapshot for plain SELECTs is taken at the transaction's first plain read, not at BEGIN, and a locking read sees newer data than plain reads in the same transaction. I showed that adding a single harmless SELECT before the lock made waiting requests read stale data: publishes failed with 500 instead of 409. So the rule is 'lock first, then read', and a concurrency test enforces it."

**"Pessimistic or optimistic locking?"**

> "Both have their place. I use pessimistic locking inside a transaction, because it's short and conflicts on the same campaign are likely. It doesn't prevent lost updates across a user's editing session, though. For that I'd add optimistic locking: the client sends the version it loaded with `If-Match`, the UPDATE includes it in the WHERE clause, and a mismatch returns 412."

**"How do you make sure published content can't change?"**

> "Publishing promotes the draft row in place, and every UPDATE on versions includes `AND status = 'draft'` plus an affected-rows assertion, with tests checking published rows stay byte-for-byte identical. I tried a database trigger too, but with binary logging on that needs SUPER, which would break least privilege for the migration user, so I documented the trade-off and enforced it in the application."
