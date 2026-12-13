# Phase 2: Schema design and migrations

**What was built:**

- the database **tables** (the schema)
- a **migration runner** that creates and changes those tables safely and repeatably
- a **seed script** that fills the database with demo data
- a **reset script** for development
- the **config module** that reads and validates all settings. It was planned for Phase 3, but built now because the scripts needed it.

**Files**

| File | Purpose |
|---|---|
| `migrations/001_create_users.sql` | The `users` table (used from Phase 9) |
| `migrations/002_create_campaigns.sql` | The `campaigns` table |
| `migrations/003_create_campaign_versions.sql` | The `campaign_versions` table |
| `src/config/env.ts` | Reads and validates every environment variable. The only file that touches `process.env`. |
| `src/db/connection.ts` | Connection settings shared by every MySQL connection |
| `src/db/migrations.ts` | The migration runner (the logic) |
| `scripts/migrate.ts` | Command: `npm run migrate`, `migrate:status`, `migrate:test` |
| `scripts/db-reset.ts` | Command: `npm run db:reset` (drop everything, re-migrate) |
| `scripts/seed.ts` | Command: `npm run seed` (demo data) |

**Commands you now have** (run inside `services/api-v2`, or add `-w services/api-v2` from the root):

```bash
npm run migrate:status   # what's applied, what's pending (changes nothing)
npm run migrate          # apply pending migrations to nordcart_dev
npm run migrate:test     # same, for nordcart_test
npm run db:reset         # DROP all tables in nordcart_dev, then migrate (dev/test only)
npm run seed             # insert demo campaigns (safe to run twice)
```

---

## 1. The schema at a glance

```
users                       campaigns                         campaign_versions
─────────────────           ─────────────────────────         ───────────────────────────────────
id          PK  ◄──┐        id          PK  ◄──────────┐       id           PK
email       UNIQUE │        public_id   UNIQUE (UUID)  └──────  campaign_id  FK → campaigns.id (RESTRICT)
password_hash      ├─────── created_by  FK → users.id          version      ┐ UNIQUE together
role               │        name                               status       ┘ ('draft'|'published')
created_at         │        created_at                         config_json  JSON (the blocks)
updated_at         │        updated_at                         starts_at, ends_at  (schedule)
                   │        deleted_at  (soft delete)          published_at
                   └─────────────────────────────────────────  created_by   FK → users.id (SET NULL)
                                                               created_at, updated_at
                                                               draft_guard  (computed) UNIQUE
```

**Relationships:**

- **One** campaign has **many** versions (one-to-many). `campaign_versions.campaign_id` points to `campaigns.id`.
- **One** user creates **many** campaigns and versions. Both `created_by` columns point to `users.id`.

Plus a fourth table, `schema_migrations`, which the migration runner creates for itself (section 7).

---

## 2. Why two tables for campaigns? (normalization)

The **old** API used one table: every version row repeated the campaign's `name`.

```
old: campaign_versions
campaign_id | name             | version | status
abc         | Winter Sale      | 1       | published
abc         | Winter Sale      | 2       | published
abc         | Winter Sale 2026 | 3       | draft      ← renamed... so what IS the campaign's name?
```

Problems with this:

- **Duplicated data** can disagree with itself (which row holds the real name?).
- There's no place for campaign-level facts such as "deleted" or "created by".
- **Nothing in the database says the campaign exists.** It only exists implicitly, as long as some version rows mention it.

**Normalization** means storing each fact **once**, in the table it belongs to:

- facts about **the campaign** (name, deleted, creator) go in `campaigns`: one row per campaign
- facts about **one version** (blocks, status, schedule) go in `campaign_versions`: one row per version

The cost is a `JOIN` when you need both, which is cheap with the right indexes.

---

## 3. Keys

### Primary key (`PRIMARY KEY (id)`)

Every table has one. It's the unique identity of a row: never `NULL`, never duplicated.

- `BIGINT UNSIGNED`: 0 up to 18 quintillion. Effectively it never runs out. (`INT` tops out at about 4 billion.)
- `AUTO_INCREMENT`: MySQL assigns 1, 2, 3, ... automatically.
- In InnoDB, the table is physically **stored in primary key order** (a "clustered index"). That makes lookups by `id` the fastest possible query.

### Internal id + public id

`campaigns` has **two** identifiers:

| | `id` (internal) | `public_id` (external) |
|---|---|---|
| Type | `BIGINT` (8 bytes) | `CHAR(36)` UUID, e.g. `5eed0000-0000-4000-8000-000000000001` |
| Used for | Joins and foreign keys inside the database | The `campaignId` in API URLs and JSON |
| Visible to users | **Never** | Yes |

Why not expose the auto-increment `id`?

- **Guessable.** If campaign 41 exists, an attacker tries 40, 42, 43, ... This is called an **enumeration attack**.
- **Leaks business info.** "Campaign 41" tells competitors how many campaigns you've made.

Why not use the UUID **everywhere**? A 36-character string is bigger and slower as a key, and random UUIDs scatter inserts all over the clustered index. So the best of both: a small integer inside, a random id outside.

### Foreign keys (`FOREIGN KEY ... REFERENCES`)

A foreign key is a promise that **"this value must exist in that other table"**. The database enforces it:

```sql
INSERT INTO campaign_versions (campaign_id, ...) VALUES (999, ...);
-- ERROR 1452: Cannot add or update a child row: a foreign key constraint fails
```

Without it, a bug could create versions that belong to nothing ("orphan rows").

**What happens when the parent is deleted?** You choose with `ON DELETE`:

| Option | Meaning | Where we used it | Why |
|---|---|---|---|
| `RESTRICT` | **Block** the delete while children exist | `campaign_versions.campaign_id` | Published versions are history. Losing them by accident must be impossible. Campaigns are soft-deleted instead (section 6). |
| `SET NULL` | Keep the child, but set the reference to `NULL` | Both `created_by` columns | If a user account is deleted, keep their campaigns and just forget who made them |
| `CASCADE` | Delete the children too | Not used | Dangerous for history: one `DELETE` could wipe hundreds of versions |

We proved `RESTRICT` works:

```sql
DELETE FROM campaigns WHERE id = 1;
-- ERROR 1451: Cannot delete or update a parent row: a foreign key constraint fails
--   (... CONSTRAINT `fk_cv_campaign` ... ON DELETE RESTRICT)
```

### Unique keys (`UNIQUE KEY`)

These say "no two rows may have the same value(s) here". They give you an index **and** a rule:

| Unique key | Rule it enforces |
|---|---|
| `uq_users_email (email)` | One account per email (case-insensitive, because of the collation) |
| `uq_campaigns_public_id (public_id)` | Public ids never collide |
| `uq_cv_campaign_version (campaign_id, version)` | A campaign can't have two "version 2"s. **This fixes the old API's race-condition bug at the database level.** |
| `uq_cv_one_draft_per_campaign (draft_guard)` | At most one draft per campaign (section 5) |

---

## 4. Indexes, and the leftmost-prefix rule

An **index** is a sorted lookup structure (a B-tree), like the index at the back of a book. Without one, MySQL has to read **every row** to find matches (a "full table scan"). That's fine for 10 rows and terrible for 10 million.

A **composite index** covers several columns, **sorted by the first column, then by the second within it**, like a phone book sorted by last name, then first name.

**Leftmost-prefix rule:** a composite index can be used for any **leading** set of its columns.

`uq_cv_campaign_version (campaign_id, version)` can serve:

- `WHERE campaign_id = 5`: yes (the first column)
- `WHERE campaign_id = 5 AND version = 2`: yes (both columns)
- `WHERE campaign_id = 5 ORDER BY version DESC`: yes (it's already sorted by version within the campaign)
- `WHERE version = 2`: **no**, because `version` isn't the leftmost column. A phone book doesn't help you find everyone named "John".

That's why `campaign_versions` has **no separate index on `campaign_id`**: this unique key already starts with it. MySQL needs an index on every foreign-key column, and this one counts.

**Every index has a query it exists for:**

| Index | Serves |
|---|---|
| `campaigns.idx_campaigns_deleted_created (deleted_at, created_at)` | The admin list: `WHERE deleted_at IS NULL ORDER BY created_at DESC` |
| `campaign_versions.uq_cv_campaign_version` | "All versions of campaign X, newest first" and "the next version number" |
| `campaign_versions.idx_cv_status_published (status, published_at)` | The storefront: `WHERE status = 'published' ORDER BY published_at DESC` |

**Indexes aren't free.** Every `INSERT` and `UPDATE` has to update every index, and indexes use disk space. Add an index for a real query, not "just in case". In Phase 5 you'll use `EXPLAIN` to prove these are actually used.

---

## 5. The trickiest part: "one draft per campaign" in the database

**The rule:** a campaign can have many published versions, but **at most one draft**.

You could enforce that in JavaScript ("check whether a draft exists before inserting one"). But two requests arriving at the same moment could both check, both see "no draft", and both insert. That's a **race condition**. The database must enforce it.

PostgreSQL would use a **partial unique index** (`UNIQUE ... WHERE status = 'draft'`). **MySQL doesn't have those.** The workaround:

```sql
draft_guard BIGINT UNSIGNED AS (IF(status = 'draft', campaign_id, NULL)) VIRTUAL,
UNIQUE KEY uq_cv_one_draft_per_campaign (draft_guard),
```

1. `draft_guard` is a **generated column**: MySQL computes it from other columns, and you never write it. `VIRTUAL` means it's computed when read rather than stored, but it can still be indexed.
2. For a **draft** row it equals `campaign_id`. For a **published** row it's `NULL`.
3. A `UNIQUE` index **allows any number of `NULL`s** (`NULL` means "unknown", and unknown ≠ unknown).
4. So published rows never conflict, while two drafts of the same campaign would both have `draft_guard = campaign_id`, and that's a duplicate.

Our seed data shows it:

```
name             | version | status    | draft_guard
Winter Sale 2026 | 1       | published | NULL
Winter Sale 2026 | 2       | draft     | 1
Spring Preview   | 1       | draft     | 2
```

Then trying to add a second draft for Winter Sale:

```
ERROR 1062: Duplicate entry '1' for key 'campaign_versions.uq_cv_one_draft_per_campaign'
```

---

## 6. Columns and types

### `CHECK` constraints: rules about values

```sql
CONSTRAINT chk_cv_schedule  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
CONSTRAINT chk_cv_published CHECK ((status = 'published') = (published_at IS NOT NULL))
```

- `chk_cv_schedule`: if both dates are set, the end must come after the start.
- `chk_cv_published`: compares two true/false values. "Is it published?" must equal "does it have a publish time?". So you can't publish without recording when, and a draft can't have a publish time.

Both were proven: `ERROR 3819: Check constraint 'chk_cv_published' is violated.`

### `ENUM('draft', 'published')`

The column can only hold one of the listed values. A typo like `'publised'` is rejected (because of strict mode). Adding a value later (for example `'archived'`) needs a migration.

### `JSON` for `config_json`

- MySQL **validates** that the text is real JSON (`ERROR 3140: Invalid JSON text` for `'{not json'`) and stores it in an efficient binary format.
- You can query inside it: `JSON_EXTRACT(config_json, '$.blocks[0].data.title')`, `JSON_LENGTH(config_json, '$.blocks')`.
- MySQL checks that it's **valid JSON**, but **not** that it has the right **shape** (that a hero has a title, for example). That's Zod's job (`campaignConfigSchema`), in the API **and** in the seed script.
- **Trade-off:** flexible (new block types need no migration), but you can't easily index or join on data inside it. That's fine here, because we always load a whole page at once.

### `DATETIME(3)` vs `TIMESTAMP`

| | `DATETIME(3)` (our choice) | `TIMESTAMP` |
|---|---|---|
| Range | Years 1000–9999 | 1970 to **2038** (the "Year 2038 problem") |
| Time zone | Stores exactly what you give it | Converts from the session's time zone to UTC and back. Surprising when sessions differ. |
| `(3)` | Millisecond precision (`14:45:29.136`), so events in the same second still sort correctly | |

Our rule: **every time is UTC**. Each connection runs `SET time_zone = '+00:00'`, so `CURRENT_TIMESTAMP` and `UTC_TIMESTAMP()` are UTC, and mysql2 converts JavaScript `Date`s as UTC (`timezone: 'Z'`). The browser converts to the user's local time only for display. Proof: the migrations ran at 20:14 on your Mac (IST), and `applied_at` says `14:44` (UTC).

### Automatic timestamps

```sql
created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
```

MySQL fills these in by itself. `ON UPDATE` refreshes `updated_at` whenever the row changes. That's the `updatedAt` the admin app's types expect, and the old API never provided it.

### Soft delete (`deleted_at`)

"Deleting" a campaign sets `deleted_at = now` instead of removing the row.

- **Pros:** history is kept (audits, "who published what, when"), mistakes can be undone, and the `RESTRICT` foreign key is never triggered.
- **Cons:** **every** query must remember `WHERE deleted_at IS NULL`. Forgetting it shows deleted data. Phase 5's repository functions put that filter in one place.

---

## 7. Migrations

### What they are

A **migration** is a numbered file describing **one change** to the database structure. Applied in order, the files rebuild the exact same schema on any machine: your laptop, a teammate's, the test database, production.

```
001_create_users.sql
002_create_campaigns.sql
003_create_campaign_versions.sql
004_...                          ← the next change (Phase 9 adds sessions)
```

**Why not just edit the tables by hand?** Nobody else (and no other environment) would get the change, and there'd be no record of it. Migrations are **schema changes as code**: reviewed, committed and repeatable.

**Why not `CREATE TABLE IF NOT EXISTS` at startup, like the old API?**

1. It can only *create* tables. It can't *change* one (add a column, add an index).
2. Every app instance would race to run it at startup.
3. The app would need DDL rights, which breaks least privilege (Phase 1).

### The golden rule

> **Never edit a migration that has already been applied anywhere. Add a new one.**

The database that already ran `001` will never run it again, so your edit would silently exist only on new databases, and environments would drift apart.

### How our runner works

1. **Read the files** in `migrations/` and sort them by name. Reject bad names (they must match `NNN_lowercase_words.sql`) and duplicate numbers.
2. **Compute a checksum** (SHA-256 fingerprint) of each file. Changing even one character changes it completely. Windows line endings (`\r\n`) are normalised first, so the same file has the same checksum on every operating system.
3. **Take a lock** (`GET_LOCK`, see below).
4. **Create `schema_migrations`** if it's missing, and read which files were already applied:

   ```
   filename                          | checksum     | applied_at              | execution_ms
   001_create_users.sql              | 5fad06e38ca5…| 2026-12-13 14:44:44.181 | 164
   ```

5. **Plan:** compare disk with database. Refuse if anything is inconsistent (see the table below).
6. **Apply** each pending file in order, and record it in `schema_migrations`.
7. **Release the lock and close the connection** (in `finally`, so it happens even on errors).

### Safety checks, each proven by breaking it on purpose

| Situation | What the runner said |
|---|---|
| Edited an applied file | `001_create_users.sql was edited after it was applied. Never edit an applied migration...` |
| New file numbered before an applied one (`000_too_early.sql`) | `...is older than the already-applied 003_... Renumber it...` |
| Bad filename (`4_Bad-Name.sql`) | `Badly named migration file(s)... Use NNN_lowercase_words.sql` |
| Two files numbered `003` | `Two migrations share number 003...` |
| An applied file deleted | `003_create_campaign_versions.sql was applied but the file no longer exists.` |

All five exit with code **1**. In a deploy pipeline, that stops the deploy before the app starts against the wrong schema.

### The lock: `GET_LOCK`

```sql
SELECT GET_LOCK('nordcart_migrate_nordcart_dev', 30);   -- 1 = got it, 0 = timed out after 30 s
...apply migrations...
SELECT RELEASE_LOCK('nordcart_migrate_nordcart_dev');
```

A MySQL **named lock**: only one connection can hold a given name at a time. Others **wait**. If two servers deploy at the same moment, the second waits, then sees "nothing to migrate". Without the lock, both could try to `CREATE TABLE` and one would crash.

We proved it: another session held the lock for 4 seconds, and `npm run migrate` waited about 3 seconds, then ran normally.

### DDL can't be rolled back in MySQL

`CREATE`, `ALTER` and `DROP` **commit automatically**. A transaction can't undo them. If a file has three statements and the second fails, the first has **already happened**. That's why:

- each of our files does **one** thing (creates one table)
- the runner's error message warns: *"MySQL DDL can't be rolled back. Check the schema by hand before retrying."*

(PostgreSQL *can* roll back DDL. This is a real difference between databases, and interviewers like asking about it.)

### `multipleStatements`: only for the migrator

A migration file may contain several SQL statements separated by `;`. To send a whole file in one `query()`, the connection needs `multipleStatements: true`.

**On the app's connections this must stay off.** With it on, a SQL injection bug lets an attacker append a whole extra statement (`...; DROP TABLE users`). Only the migrator connection, which only runs trusted files from the repo, enables it. See `openConnection(..., { multipleStatements: true })` in `migrations.ts`.

---

## 8. The config module (`src/config/env.ts`)

**One file reads `process.env`. Everything else imports `env`:**

```ts
import { env } from '../config/env.js';
env.DB_PORT      // number (not the string "3306")
env.DB_SSL       // boolean (not the string "false")
env.CORS_ORIGINS // string[]
```

What it does:

1. **Validates** every variable with a Zod schema, **once, at startup**.
2. **Converts types.** `z.coerce.number()` turns `"3306"` into `3306`. `booleanString` turns `"true"`/`"false"` into real booleans. Remember from Phase 1: `Boolean("false") === true`!
3. **Applies defaults** (`PORT` defaults to 4001, `DB_POOL_SIZE` to 10).
4. **Fails fast** with a clear message, and **never prints the values** (they may be secrets):

   ```
   [config] Invalid environment configuration:
     - CORS_ORIGINS.0: each origin must be a full URL, e.g. http://localhost:5173
     - DB_PORT: Expected number, received nan
     - DB_SSL: must be "true" or "false"
   ```

5. **Freezes** the result (`Object.freeze`), so no code can change config while the app runs.
6. **Exports `parseEnv()` separately**, so tests can check it with fake values without touching the real environment.

**Fail fast** matters because a missing password otherwise shows up minutes later as a confusing "access denied" in the middle of a request. Crashing at startup with "DB_PASSWORD is missing" makes the cause obvious.

`MIGRATOR_USER`/`MIGRATOR_PASSWORD` are **optional** in the schema. The running app doesn't need them (in production it shouldn't even have them!). Only the migration scripts call `requireMigratorCredentials()`.

---

## 9. Shared connection settings (`src/db/connection.ts`)

Every connection (migrator, seed, and in Phase 4 the app's pool) uses `baseConnectionOptions()`, so they all behave the same:

| Option | Value | Why |
|---|---|---|
| `charset` | `'UTF8MB4_0900_AI_CI'` | Must match the tables' collation (see the gotcha below) |
| `timezone` | `'Z'` | mysql2 converts JavaScript `Date`s as UTC |
| `connectTimeout` | 10 s | Don't hang forever if MySQL is down |
| `ssl` | from `DB_SSL` | TLS in production (Phase 1) |
| after connecting | `SET time_zone = '+00:00'` | `NOW()` and `CURRENT_TIMESTAMP` are UTC too |

### Gotcha found by reading the library's source

The plan originally said `charset: 'utf8mb4'`. Reading mysql2's code (`lib/constants/charsets.js`) showed:

```js
exports.UTF8MB4 = exports.UTF8MB4_GENERAL_CI;   // 'utf8mb4' means the OLD general_ci collation
```

So `'utf8mb4'` would give the connection **`utf8mb4_general_ci`** while our tables use **`utf8mb4_0900_ai_ci`**. Mismatched collations can cause `Illegal mix of collations` errors and different comparison results. With `'UTF8MB4_0900_AI_CI'` we verified: `@@collation_connection = utf8mb4_0900_ai_ci`.

**Lesson:** when a library option matters, check what it *actually* does, not just what its name suggests.

---

## 10. The seed script

`npm run seed` inserts realistic demo data:

```
[seed] inserted "Winter Sale 2026" (v1 published, v2 draft)
[seed] inserted "Spring Preview" (v1 draft)
```

Design decisions:

- **Validate first, then touch the database.** Each config is checked with `campaignConfigSchema`, the same schema the admin app and API use, so seed data can never be something the app couldn't produce.
- **Idempotent** (safe to run many times). Campaigns use **fixed** public ids (`5eed0000-...`, "seed"), and any that already exist are skipped. Second run: `skip "Winter Sale 2026" (already exists)`.
- **One transaction per campaign.** The campaign row and its version rows are inserted all-or-nothing (`beginTransaction` → `commit`, or `rollback` on any error). You never get a campaign with half its versions.
- **Runs as the app user**, not the migrator. Seeding only inserts rows (DML), so it gets the smallest permissions that work.
- **Refuses to run in production.**
- **Placeholders everywhere** (`?`), never values pasted into SQL strings. More on this in Phase 4.
- `ResultSetHeader.insertId` gives the `AUTO_INCREMENT` id MySQL just assigned, which is needed to link the versions to their campaign.

---

## 11. The reset script

`npm run db:reset` drops every table and re-runs all migrations: a clean, empty schema in seconds.

Destructive commands need **independent** safety checks. `assertResettable()` has two:

1. `NODE_ENV` must not be `production`.
2. The database name must end in `_dev` or `_test`.

Either one alone could be misconfigured. Both together make accidents very unlikely. We proved both: `NODE_ENV=production` → refused, and `DB_NAME=nordcart` → refused, with the old database's table untouched.

Two other details:

- `SET FOREIGN_KEY_CHECKS = 0` lets the tables be dropped in any order. It only affects **this connection's session**, not other users.
- `mysql.escapeId(name)` safely quotes table names (`` `campaigns` ``). Values use `?` placeholders, but **identifiers** (table and column names) can't, so they must be escaped.

---

## 12. Small Node.js patterns used in the scripts

- **Top-level `await`.** In ES modules you can `await` at the top of a file, outside any function. Great for scripts.
- **`process.exitCode = 1` instead of `process.exit(1)`.** It sets the failure code but lets Node finish closing connections and flushing output first. `process.exit()` stops immediately.
- **`try { ... } finally { await connection.end(); }`** always closes the connection, even after an error. Otherwise the script hangs or leaks connections.
- **`new URL('../../migrations/', import.meta.url)`** finds a folder relative to **this source file**, not to wherever you ran the command from.

---

## 13. The database's guarantees: defense in depth

The API will validate requests with Zod. The database **also** enforces the rules. Why both?

- Bugs happen. A future endpoint, a script or a manual fix might skip the app's checks.
- Race conditions can't be prevented in app code alone.
- Each layer catches what the others miss. This is **defense in depth**.

Everything below was proven as the **app user**, inside a transaction that was rolled back:

| Bad write | Error | Protected by |
|---|---|---|
| Second draft for a campaign | 1062 | `uq_cv_one_draft_per_campaign` (generated column) |
| Duplicate version number | 1062 | `uq_cv_campaign_version` |
| Publish without `published_at` | 3819 | `chk_cv_published` |
| `ends_at` before `starts_at` | 3819 | `chk_cv_schedule` |
| Hard-delete a campaign with versions | 1451 | `fk_cv_campaign ... ON DELETE RESTRICT` |
| Version for a non-existent campaign | 1452 | `fk_cv_campaign` |
| Same email in different case | 1062 | `uq_users_email` + case-insensitive collation |
| Invalid JSON | 3140 | the `JSON` column type |
| Emoji in a name | **works** | `utf8mb4` |
| Publish draft properly, then create the next draft | **works** | |

In Phase 4, `db/errors.ts` will turn these MySQL errors into API responses: 1062 becomes **409 Conflict**, 1452 and 3819 become **400**.

---

## Try it yourself

1. **Look at the real schema MySQL stores:**

   ```bash
   mysql -uroot -p nordcart_dev -e "SHOW CREATE TABLE campaign_versions\G"
   ```

   Find each constraint and index from this guide.
2. **Query inside the JSON:**

   ```sql
   SELECT version, status,
          JSON_UNQUOTE(JSON_EXTRACT(config_json, '$.blocks[0].data.title')) AS hero_title,
          JSON_LENGTH(config_json, '$.blocks') AS block_count
   FROM campaign_versions;
   ```

3. **Watch `draft_guard`:**
   - Run `SELECT id, campaign_id, version, status, draft_guard FROM campaign_versions;`
   - As root, publish the Spring Preview draft: `UPDATE campaign_versions SET status='published', published_at=UTC_TIMESTAMP(3) WHERE campaign_id=2;`
   - Run the `SELECT` again. Its `draft_guard` became `NULL`.
   - Restore everything with `npm run db:reset && npm run seed`.
4. **See the leftmost-prefix rule in `EXPLAIN`:**

   ```sql
   EXPLAIN SELECT * FROM campaign_versions WHERE campaign_id = 1;  -- key: uq_cv_campaign_version
   EXPLAIN SELECT * FROM campaign_versions WHERE version = 1;      -- key: NULL (full scan)
   ```

5. **Write your first new migration** (practice, then delete it):
   - Create `migrations/004_add_campaigns_description.sql` containing `ALTER TABLE campaigns ADD COLUMN description VARCHAR(500) NULL;`
   - Run `npm run migrate:status`, then `npm run migrate`.
   - Then delete the file and run `npm run db:reset`. (Why is a reset needed? Because the database recorded 004 as applied, and the runner now refuses: "applied but the file no longer exists".)
6. **Break the config:** run `DB_POOL_SIZE=0 npm run migrate:status` and read the message.
7. **Trip the lock yourself:**
   - In one terminal: `mysql -uroot -p -e "SELECT GET_LOCK('nordcart_migrate_nordcart_dev', 60); SELECT SLEEP(20);"`
   - In another: `npm run migrate` and watch it wait.

## Self-check questions

<details><summary>1. Why are campaigns and versions in separate tables?</summary>

Normalization: each fact is stored once. Campaign-level data (name, deleted, creator) belongs to the campaign, not to every version. With one table, the name was duplicated per version and could disagree, and there was nowhere to record that a campaign exists or was deleted.
</details>

<details><summary>2. Why have both <code>id</code> and <code>public_id</code>?</summary>

`id` (BIGINT) is small and fast for joins and foreign keys. `public_id` (a UUID) is what the API exposes: it can't be guessed or enumerated, and it doesn't reveal how many campaigns exist.
</details>

<details><summary>3. What is the leftmost-prefix rule? Why is there no separate index on <code>campaign_versions.campaign_id</code>?</summary>

A composite index on (a, b) can be used for queries on `a`, or on `a` and `b`, but not on `b` alone. The unique key `(campaign_id, version)` starts with `campaign_id`, so it already serves lookups by campaign and the foreign key.
</details>

<details><summary>4. How does the database guarantee at most one draft per campaign?</summary>

A generated column `draft_guard = IF(status='draft', campaign_id, NULL)` with a UNIQUE index. Published rows have NULL, and UNIQUE allows many NULLs, so only drafts can collide. Two drafts of the same campaign would share the same `draft_guard` value: error 1062.
</details>

<details><summary>5. RESTRICT, SET NULL or CASCADE: which did we choose where, and why?</summary>

RESTRICT on versions → campaigns, so published history can never be deleted by accident (we soft-delete campaigns). SET NULL on `created_by` → users, so deleting a user keeps their campaigns. CASCADE wasn't used, because one delete could silently wipe history.
</details>

<details><summary>6. Why <code>DATETIME(3)</code> rather than <code>TIMESTAMP</code>?</summary>

TIMESTAMP ends in 2038 and silently converts between time zones based on session settings. DATETIME stores exactly what we give it. We always give it UTC, and `(3)` keeps milliseconds.
</details>

<details><summary>7. What is the golden rule of migrations, and how does our runner enforce it?</summary>

Never edit an applied migration; add a new one. The runner stores a SHA-256 checksum of each applied file and refuses to run if a file's current checksum differs.
</details>

<details><summary>8. Why does the runner take a <code>GET_LOCK</code>?</summary>

So two deploys or servers running migrations at the same moment can't both apply the same file. The second waits for the lock, then finds nothing pending.
</details>

<details><summary>9. Why must each migration file do only one thing in MySQL?</summary>

MySQL DDL statements auto-commit and can't be rolled back. If the second of three statements fails, the first has already been applied, leaving a half-migrated schema to fix by hand.
</details>

<details><summary>10. Why is <code>multipleStatements</code> allowed for the migrator but never for the app?</summary>

It lets one call run several statements. The migrator only runs trusted files from the repo. On the app, which handles user input, it would let a SQL injection bug append extra statements like `DROP TABLE`.
</details>

<details><summary>11. What does "idempotent" mean, and how is the seed idempotent?</summary>

Running it several times has the same effect as running it once. The seed uses fixed public ids and skips campaigns that already exist.
</details>

<details><summary>12. If Zod already validates input, why add database constraints?</summary>

Defense in depth. Other code paths (scripts, future endpoints, manual fixes) may skip the app's validation, and race conditions can't be prevented in app code alone. The database is the last line of defense.
</details>

## Interview answers to practise

**"Walk me through your database design."**

> "There are three main tables. `campaigns` holds campaign-level data like the name, and supports soft delete. `campaign_versions` holds each version's block config as a JSON column, with a status of draft or published and an optional schedule window. `users` is for authentication. Campaigns have an internal BIGINT id for joins and a UUID public id for the API, so ids can't be enumerated. The database enforces the business rules too: a unique key on `(campaign_id, version)` so version numbers can't be duplicated, check constraints for the schedule and publish state, and a foreign key with RESTRICT so published history can't be deleted."

**"Tell me about something tricky you solved."**

> "I needed 'at most one draft per campaign' enforced by the database, not just the code, because two simultaneous requests could both pass an app-level check. PostgreSQL has partial unique indexes for this, but MySQL doesn't. So I added a virtual generated column that equals the campaign id for drafts and NULL otherwise, with a unique index on it. Unique indexes allow multiple NULLs, so only drafts collide. I verified that a second draft fails with a duplicate-key error."

**"How do you handle database schema changes?"**

> "With versioned SQL migration files and a runner I wrote. It records each applied file with a SHA-256 checksum in a `schema_migrations` table. It refuses to run if an applied file was edited or deleted, or if a new file is numbered before an applied one. It holds a MySQL named lock so concurrent deploys can't both migrate, and it runs as a separate migration user, because the app's database user has no DDL rights. Migrations run as a deploy step, not at app startup."

**"How do you manage configuration?"**

> "One module reads `process.env`, validates everything with Zod at startup, converts types (since env vars are always strings), and exits immediately with a list of what's wrong, without printing secret values. The rest of the code imports a typed, frozen config object."
