# Phase 10: Production readiness and deployment

**What was built:** the API now builds to plain JavaScript, ships as a Docker image, and starts as a complete stack (MySQL → migrations → API) with one command. Every push is checked by CI on a clean machine. Along the way, a security review of the dependencies found **three real problems in our own code**, and each was fixed, measured and locked in with a test.

| Piece | File |
|---|---|
| Production build (esbuild) | `services/api-v2/scripts/build.ts` (`npm run build`, `npm start`) |
| Docker image | `Dockerfile`, `.dockerignore` |
| The whole stack | `compose.yaml`, `docker/mysql-init/01-users.sh`, `docker/init-env.sh` |
| CI | `.github/workflows/ci.yml` |
| Runbook: config, upgrades, backups, restore | `docs/DEPLOY.md` |
| Pagination | `campaign.{schemas,repository,service,controller}.ts`, admin `api/client.ts`, `api/campaigns.ts`, `CampaignListPage.tsx` |
| Expired-session cleanup | `deleteExpiredSessions` in `auth.repository.ts`, `scripts/cleanup-sessions.ts` |
| DoS limits | `maxLengthFirst` in `packages/shared/src/schemas.ts`, `JSON_BODY_LIMIT_BYTES` in `app.ts`, `MAX_REPORTED_ISSUES` in `errorHandler.ts` |
| Open-redirect fix | `apps/admin/src/features/auth/safeNext.ts` |

---

## 1. The production build

In development, `tsx` strips TypeScript types on the fly. In production you run plain `node`, which can't run `.ts` files, and `@nordcart/shared` *exports* raw `.ts` (`"main": "./src/index.ts"`).

**Fix:** bundle with **esbuild**. `scripts/build.ts` turns four entry points (server, migrate, create-user, cleanup-sessions) into `dist/*.js`:

- **Our code and `@nordcart/shared` are bundled** (copied into the output). That's 4 files from `shared`.
- **npm packages stay external** (`import 'express'` stays an import). They're installed normally, and native modules like argon2 *can't* be bundled anyway.
- **Source maps** plus `node --enable-source-maps`: stack traces point at `src/...ts:42`, not at line 1 of a bundle.

One bug only showed up in the bundle. `migrations.ts` found the `migrations/` folder relative to *its own file*, but in the bundle "its own file" is `dist/migrate.js`, one level higher. Now it walks up from wherever it is until it finds a folder that contains both `package.json` and `migrations/`.

**Verified with plain node** (not tsx): `node dist/migrate.js --status` showed "4 applied, 0 pending"; `dist/server.js` reached ready, enforced auth, and shut down cleanly on SIGTERM.

---

## 2. The Docker image

A **container image** is a frozen file system plus a start command. Same image on your laptop, in CI and on the server, so "works on my machine" stops being a question.

```
Stage 1 "build":   npm ci (all deps)  →  copy source  →  npm run build  →  dist/
Stage 2 "runtime": npm ci --omit=dev  →  copy dist/ + migrations/  →  USER node  →  CMD node dist/server.js
```

| Line in the `Dockerfile` | Why |
|---|---|
| **Multi-stage** | Compilers and test tools stay in stage 1. The final image has **107 packages (18 MB of node_modules), and no TypeScript, vitest, esbuild or tsx.** |
| `COPY package*.json` **before** the source | Docker caches each step. `npm ci` re-runs only when the dependencies change, not on every code edit. |
| `npm ci` (not `install`) | Installs exactly the lockfile, and fails if it's out of date. |
| `--ignore-scripts` | No package may run code at install time (supply-chain defence). argon2 ships prebuilt binaries. |
| Files owned by root, `USER node` | The app runs without root and **can't modify its own code**. |
| `HEALTHCHECK` with `node -e fetch(...)` | The slim image has no `curl`; Node 18+ has `fetch`. It checks `/health/ready` (includes the database), because Compose uses health to decide start-up order. |
| `CMD ["node", ...]` (JSON form) | Node is PID 1 and receives `SIGTERM` itself, so `docker stop` triggers our graceful shutdown. The shell form (`CMD node ...`) puts `/bin/sh` in between, which doesn't forward signals: you get a hard kill after 10 s. |
| `.dockerignore` | Every `.env` stays out of the build. Anything sent to the builder could end up in an image layer, and layers are forever. |

**Docker isn't installed on this laptop.** The npm and Node parts of both stages were rehearsed in empty folders, copying exactly what each `COPY` copies. Then the result ran in `NODE_ENV=production`:
- migrations were found;
- the `HEALTHCHECK` command exited with 0;
- the cookie became `__Host-nordcart_session ... HttpOnly; Secure; SameSite=Lax`;
- logs were JSON;
- **the full 11-step smoke test passed**.

The real Docker build runs in CI.

---

## 3. Compose: start-up order that is enforced, not hoped for

```
mysql (healthy)  →  migrate (runs, EXITS 0)  →  api (starts)  →  api (healthy)
```

```yaml
api:
  depends_on:
    mysql:   { condition: service_healthy }
    migrate: { condition: service_completed_successfully }
```

If a migration fails, the API never starts against a half-migrated database.

- **MySQL's healthcheck uses TCP (`-h 127.0.0.1`), on purpose.** On first start, the mysql image runs its init scripts with networking **off**. A socket-based ping would report "healthy" while users were still being created.
- **`docker/mysql-init/01-users.sh`** runs once, on an empty volume. It creates the same two least-privilege users as Phase 1, for host `'%'` (any container on the network). It **rejects passwords containing anything but `[A-Za-z0-9_-]`** before building SQL, because the password goes inside a SQL string literal. Tested: `x'; DROP USER root; --` was refused.
- **A sourced script shares the caller's shell.** The first CI run failed here: `01-users.sh` began with `set -euo pipefail`, and because the entrypoint *sources* it, `set -u` switched on in the entrypoint's own shell. Its helper read an unset `"$1"`, so the root password was never passed (`Access denied for user 'root' (using password: NO)`). MySQL then **restarted, saw an existing data directory, skipped initialisation, and reported healthy with no app users**. `migrate` failed with "Access denied", which is the start-up order doing its job. The fix: no `set` in a sourced script. It was verified by sourcing the real entrypoint with a fake `mysql` on `PATH`, before and after.
- **`docker/init-env.sh`** generates the passwords (`/dev/urandom`, 48 hex characters), writes `.env` with `umask 077` (mode 600), never prints them, and refuses to overwrite an existing `.env`.
- **`${APP_DB_PASSWORD:?run "sh docker/init-env.sh" first}`**: a missing variable stops Compose with that message, instead of starting MySQL with an empty password.
- **Least privilege across containers.** Only `migrate` gets `MIGRATOR_PASSWORD`. The long-running API can't `ALTER` or `DROP`, even if it's compromised.
- **Nothing is exposed by accident.** MySQL has no `ports:`. The API is published on `127.0.0.1:4001`, meant to sit behind a TLS reverse proxy.

### `DB_ALLOW_PLAINTEXT`: an explicit opt-out, not a silent default

`env.ts` (Phase 3) refuses to start in production when the database host isn't loopback and `DB_SSL` is off. In Compose the host is `mysql`, so the rule fires.

Real TLS here would need certificates with `mysql` as their hostname, because MySQL's auto-generated certificate has none that Node accepts. Inside one host's private Docker network, the usual choice is to allow plaintext, **but only when someone says so in writing**: `DB_ALLOW_PLAINTEXT=true`.

Production with a remote host now needs `DB_SSL=true` **or** that flag, and the error message names both. For managed databases with their own certificate authority, `NODE_EXTRA_CA_CERTS` adds the CA without turning verification off.

---

## 4. Pagination: keyset, not OFFSET

`GET /admin/campaigns` returned *every* campaign. A list endpoint must never do that: the response, the memory and the query all grow forever.

### Offset vs keyset (cursor)

| | `LIMIT 50 OFFSET 15000` | Keyset: "continue after this row" |
|---|---|---|
| How it works | Read 15,050 rows, throw 15,000 away | Jump straight to the position in the index |
| Deep pages | Get slower and slower | Cost the same as page 1 |
| Rows inserted while you page | Everything shifts: you **see a row twice** (or skip one) | No duplicates, no gaps |
| Jump to page 37 | Easy | Not possible (only next) |

**Measured** on 20,000 campaigns with `EXPLAIN ANALYZE`:

| Query | Time | Rows read |
|---|---|---|
| Page 1, keyset | 0.53 ms | 51 |
| Row 15,000, keyset | **0.40 ms** | **51** |
| Row 15,000, `OFFSET 15000` | **90.1 ms** | **15,051** |

The keyset plan: `Index range scan on c using idx_campaigns_deleted_created (reverse)`, with no filesort. The index we created in Phase 2, `(deleted_at, created_at)`, already fits, because InnoDB appends the primary key to every secondary index. So it's really `(deleted_at, created_at, id)`, exactly our `ORDER BY`.

### The details that make it correct

```sql
WHERE c.deleted_at IS NULL
  AND (c.created_at < ? OR (c.created_at = ? AND c.id < ?))
ORDER BY c.created_at DESC, c.id DESC
LIMIT 51          -- page size + 1
```

- **The sort key must be unique.** Two campaigns can share a `created_at`. With `created_at` alone, a page boundary in the middle of a tie skips rows. `id` breaks ties. A test creates three campaigns with the **same timestamp** and pages through them two at a time.
- **`limit + 1`**: the extra row only answers "is there a next page?", which is far cheaper than `COUNT(*)`.
- **The cursor is the public `campaignId`, not `created_at`+`id`.** Many APIs base64-encode the sort key, but base64 isn't encryption, and internal ids never leave our API (Phase 2). The server looks up the cursor campaign's position, **including deleted campaigns**, so "Load more" still works if the last row was deleted in the meantime (tested).
- **The response body didn't change.** It's still `CampaignSummary[]`, so no client broke. The next page is in a standard header, like GitHub's API:

  ```
  Link: </admin/campaigns?limit=50&after=6f1c…>; rel="next"
  ```

  No header means last page. `limit` is 1-100 (default 50). A bad `limit` or an unknown `after` returns 400.

**Admin:** `useInfiniteQuery` follows the `Link` URL (the client never builds cursors) and shows a **Load more** button. Invalidating `['campaigns']` after a save still refetches the loaded pages. Verified through the Vite proxy: the header passes through, and following it visits every campaign exactly once.

---

## 5. A dependency audit that found bugs in our code

`npm audit --omit=dev` (production dependencies only) reported 6 advisories. The lesson: **don't just run `npm audit fix`. Ask "does this affect *us*, and how?"** Each answer led somewhere useful.

### 5a. A second Express hidden in the tree

`npm ls express` showed **Express 4.22** next to our Express 5. `express-rate-limit` was hoisted to the root `node_modules`, so npm satisfied its `express` *peer dependency* there with a fresh copy. That copy can't see the Express 5 inside `services/api-v2`. It brought in the vulnerable `body-parser`, `path-to-regexp` and `qs`.

Our code never ran it, but it shipped in the image and every scanner would flag it. The fix was `"overrides": { "express": "^5.3.0" }` in the root `package.json`, plus `npm dedupe` to rebuild the tree. Now there's one Express 5, and the lockfile is 362 lines shorter (674 removed, 312 added).

> **Mistake:** reinstalling packages underneath the *running* dev server made its next login fail with a 500. It was lazily loading files that had moved. A fresh process worked. **After changing `node_modules`, restart running servers.**

### 5b. An open redirect we wrote ourselves

The `react-router` advisory included "open redirect via backslash". That made us re-test our Phase 9 `safeNext()`:

```
"/\evil.com"   → allowed by startsWith('/') && !startsWith('//')  → browser goes to http://evil.com/
```

Browsers treat `\` like `/`, so `/login?next=/%5Cevil.com` would send a user who just logged in to a phishing page. **Fix:** stop pattern-matching strings. Resolve the URL the way the browser will, and keep it only if it's still our origin:

```ts
const url = new URL(next, origin);
return url.origin === origin ? url.pathname + url.search + url.hash : '/';
```

12 cases checked, including `//evil.com`, `/\/evil.com`, `https://evil.com`, `javascript:alert(1)`. `react-router-dom` was also updated to 7.18.7.

### 5c. One request, 320 MB: a denial of service in three layers

The `zod` advisory (fixed only in zod 4): validating an array checks `.max()` *after* validating every element. We **measured** it on our real schema instead of guessing:

| 1 MB body of `{}` products | Before | After |
|---|---|---|
| Bare `safeParse` | 612 ms of CPU, **~320 MB heap, 1,333,069 issues** | |
| Through HTTP | **500** (crash, see below) | **413** in 35 ms |
| 256 KB of junk | (same) | **400** in 34 ms, 1 issue |

The HTTP 500 was a **second bug**: `issues.push(...hugeArray)` passes 1.3 million *function arguments*, which overflows the call stack (`RangeError`). A bad request became a server error, and that would page someone at night.

Each layer got its own limit, because each one is the backstop for the others (defence in depth):

1. **Body limit 1 MB → 256 KB** (`JSON_BODY_LIMIT_BYTES`). Chosen with data: the largest *realistic* campaign (30 grids × 12 products with long URLs and names) fits, and a test checks that it saves.
2. **Check array length before the elements** (`maxLengthFirst` in the shared schema). A `z.custom` length check, then `.pipe(z.array(...))`. `.pipe()` never runs its second schema if the first one fails, so an oversized array costs one `.length` read. `blocks` got a maximum it never had (`MAX_BLOCKS = 30`). Input and output types stayed identical; the admin's forms compiled unchanged.
3. **At most 20 issues in an error response**, built with `concat` instead of spread. A test sends 200,000 bad values, expects 400 with 20 details, **and fails with 500 if the spread comes back** (checked by putting the old line back).

zod 3 is still flagged by `npm audit`. That's an **accepted risk, written down**: the three limits bound the cost, and moving to zod 4 (shared by API and admin) is a follow-up, not a quick fix.

> **Mistake:** the first HTTP measurement "took over 2 minutes". The server was idle at 1% CPU. The slow part was **my script**: it called `JSON.stringify` on a growing array in every loop iteration, which is O(n²). Before blaming the system, check the measuring tool.

---

## 6. Smaller production items

- **Request timeouts** were already in place from Phase 3: `headersTimeout` 15 s (slow-loris defence) and `requestTimeout` 30 s.
- **Expired sessions.** Login cleans up that user's expired sessions. `npm run sessions:cleanup` (`dist/cleanup-sessions.js` in the image) deletes the rest **in batches of 1,000** (`DELETE ... ORDER BY expires_at LIMIT ?`, using the `expires_at` index). One giant `DELETE` would hold locks on millions of rows at once and bloat the undo log. The test expires 5 of 7 sessions, deletes them in batches of 2 (2+2+1), and checks that the two valid sessions still work.

  > **Mistake (in the test):** the first version expired "the first 5 by `ORDER BY id`". But `sessions.id` is a SHA-256 hash, so that's *random* order. The test now expires exactly the sessions it means, by hashing their tokens.

---

## 7. CI: a clean machine on every push

`.github/workflows/ci.yml` has two jobs.

**`test`**, on Node 22 and 24 (`engines: >=22`):
1. A MySQL 8.4 service container. Users are created with **generated passwords**, masked in logs with `::add-mask::`.
2. Typecheck for all three packages, then tests with coverage thresholds, then the build.

**`docker`**, after `test` passes. It runs the deployment exactly as `docs/DEPLOY.md` describes:
1. `init-env.sh`, then `docker compose up --build --wait`.
2. Check that it runs as user `node` and contains no dev tools.
3. Create an admin (password via stdin), then run **the smoke test against the container**.
4. Run session cleanup, and a second `migrate` (it must apply nothing).
5. **Back up, restore into a new database, and compare checksums.**
6. `SIGTERM`: "shutdown complete" with exit code 0, then `down -v`.

Three shell traps found while writing it, each one checked:

| Trap | Effect | Fix |
|---|---|---|
| `! cmd` under `set -e` | **Never fails the step**: bash ignores negated commands for `-e` | an explicit `if ...; then exit 1; fi` |
| Default `bash -e` has no `pipefail` | a failing `mysqldump \| gzip` passes; only the last command counts | `defaults: run: shell: bash` (= `-eo pipefail`) |
| `... \| grep -q` **with** pipefail | grep exits at the first match, the writer gets SIGPIPE, **exit 141** even on success | capture the output first, then `grep -q <<<"$out"` |

**What the first CI runs found** (this is why CI exists):
1. Two CORS tests passed only because of the **local, git-ignored `.env.test`**. CI has none. The origins the tests assert are now pinned in `vitest.config.ts`. The fix was verified by hiding `.env.test` and running with only CI's variables.
2. The `set -u` in a sourced init script (section 3).

Other settings: `permissions: contents: read` (least privilege for the CI token); `concurrency` cancels outdated runs; `timeout-minutes` stops a hung job from burning hours.

---

## 8. Backups: a drill that failed the first time

A backup you've never restored is a hope, not a backup. The drill dumped `nordcart_dev` as the **migrator** (a temporary mode-600 credentials file), restored it into `nordcart_test`, and compared every table.

**First attempt:** `ERROR 1044: Access denied ... at line 54`. Line 54 was `LOCK TABLES campaign_versions WRITE`. By default `mysqldump` wraps inserts in `LOCK TABLES`, which our least-privilege user correctly isn't allowed to do. **And the failed restore left the test database half-restored**: tables recreated, some empty. That's why you restore into a new database, never over the live one.

The fix was **not** to grant more privilege. Those locks only speed up old MyISAM restores, so `--skip-add-locks` removes them. Second attempt:

| Table | Checksum (dev) | Checksum (restored) | Rows |
|---|---|---|---|
| users | 3901252382 | 3901252382 | 2 |
| campaigns | 2036005776 | 2036005776 | 7 |
| campaign_versions | 39740569 | 39740569 | 13 |
| sessions | 1514225447 | 1514225447 | 2 |
| schema_migrations | 2607246317 | 2607246317 | 4 |

The migration runner then accepted the restored database ("4 applied, 0 pending": the file checksums matched). The dump was deleted right away, because it contains password hashes. CI now repeats this drill against the container on every push.

| `mysqldump` flag | Why |
|---|---|
| `--single-transaction` | consistent snapshot of InnoDB tables **without locking** them; the API keeps working |
| `--skip-add-locks` | restorable by a least-privilege user |
| `--no-tablespaces` | doesn't need the `PROCESS` privilege |
| `--hex-blob` | binary data survives charset conversion |

**RPO** (how much data you can lose) is about a day with nightly dumps. Shrinking it needs the binary log (point-in-time recovery) or a managed database's backups.

---

## 9. Results

- **186 tests** (16 new). Coverage: statements 96.0%, branches 89.7%, functions 98.8%, lines 97.1%. Thresholds ratcheted up to 96/89/98/97.
- `npm audit --omit=dev`: 6 advisories → 1 (zod 3, accepted and mitigated, see 5c).
- The production bundle passes the full smoke test in `NODE_ENV=production`.
- **CI green on the third run.** The `docker` job on a clean Linux machine: image **246 MB**; mysql → migrate → api all healthy; **11/11 smoke steps against the container**; a second migrate applied nothing; backup → restore gave identical checksums on all 5 tables; `SIGTERM` gave "shutdown complete" with exit code 0.

---

## Try it yourself

1. `npm run build -w services/api-v2`, then `cd services/api-v2 && node --env-file=.env dist/migrate.js --status`. Open `dist/server.js.map`: which source files are in it?
2. Log in with `curl`, then call `GET /admin/campaigns?limit=1` with `-i`. Follow the `Link` header by hand until it disappears.
3. In `mysql`, run `EXPLAIN ANALYZE` on the keyset query with and without the `AND (...)` part. Then try `ORDER BY c.created_at DESC` *without* `c.id`. Does the plan change? Does correctness?
4. Change the body limit back to `'1mb'` and `maxLengthFirst` back to a plain `.max(12)`. Run the tests and see which ones fail. Then restore both.
5. Run the safe-redirect cases: `new URL('/\\evil.com', 'http://localhost:5173').href` in `node`. Then try `/%5Cevil.com`. Why is that one safe?
6. Dump the dev database **without** `--skip-add-locks` and restore it as the migrator into `nordcart_test`. Read the error. Then restore it properly.
7. Read `ci.yml` and find every place a password is generated. Where does each one go, and why is none of them ever printed?

## Self-check questions

<details><summary>1. Why bundle the API instead of running it with tsx in production?</summary>

tsx compiles TypeScript on every start, adds a dev tool to production, and hides type errors (it never type-checks). A bundle is plain JavaScript that `node` runs directly. It also includes `@nordcart/shared`, whose package exports raw `.ts` that plain Node can't load.
</details>

<details><summary>2. What do the two stages of the Dockerfile buy you?</summary>

The build stage has everything needed to compile (TypeScript tools, esbuild, dev dependencies). The runtime stage starts fresh with only production dependencies plus the compiled output. The image is smaller and has fewer packages for attackers or CVE scanners to find. Here: 107 packages, no dev tools.
</details>

<details><summary>3. Why <code>CMD ["node", "dist/server.js"]</code> and not <code>CMD node dist/server.js</code>?</summary>

The JSON (exec) form makes Node PID 1, so it receives `SIGTERM` from `docker stop` and runs the graceful shutdown. The shell form starts `/bin/sh -c`, which doesn't forward the signal. Docker waits out the timeout and kills the process, cutting off requests in flight.
</details>

<details><summary>4. How does Compose guarantee the API never runs against an un-migrated database?</summary>

`depends_on` with conditions. MySQL must be `service_healthy` (via a TCP ping that only succeeds after initialisation). `migrate` must be `service_completed_successfully`, meaning it exited 0. If a migration fails, the API isn't started.
</details>

<details><summary>5. Why keyset pagination instead of OFFSET? When would OFFSET still be fine?</summary>

OFFSET reads and discards all earlier rows: 90 ms vs 0.4 ms at row 15,000 here. It also shows duplicates or skips rows when data changes between pages. Keyset jumps to the position through the index, at constant cost, with no duplicates. OFFSET is fine for small, rarely changing tables, or when users need "jump to page N".
</details>

<details><summary>6. Why does the sort key need <code>id</code> as well as <code>created_at</code>?</summary>

A cursor must point to exactly one position. With ties in `created_at`, "after 10:00" either skips the other rows at 10:00 or repeats them. Adding the unique `id` makes the order total.
</details>

<details><summary>7. Why is the cursor a public <code>campaignId</code> rather than base64 of <code>created_at</code> + <code>id</code>?</summary>

Base64 is encoding, not encryption. Anyone can decode it and read the internal id, and this API never exposes internal ids. The server can look up the position from the public id with one unique-index lookup. It also works for a campaign deleted in the meantime.
</details>

<details><summary>8. How can one 1 MB request use 320 MB of memory? Name the three fixes.</summary>

zod 3 validates every array element and creates an issue object for each, before it checks `.max()`. 1 MB of `{}` produced 1.3 million issues. The fixes: (1) a smaller body limit (256 KB, based on the largest realistic campaign); (2) checking the length *before* the elements (`maxLengthFirst`); (3) reporting at most 20 issues, without spread.
</details>

<details><summary>9. Why did <code>issues.push(...array)</code> crash with "Maximum call stack size exceeded"?</summary>

Spread in a call turns every element into a separate function argument, and arguments live on the stack. Around 100,000+ arguments overflow it. `concat` (or a loop) builds the array without passing each element as an argument.
</details>

<details><summary>10. Why was <code>startsWith('/') && !startsWith('//')</code> not enough for <code>?next=</code>?</summary>

Browsers normalise `\` to `/` in URLs, so `/\evil.com` becomes `//evil.com`, a link to another site. String rules always miss some variant. Resolving with `new URL(next, origin)` and comparing the origin asks the same question the browser will.
</details>

<details><summary>11. What does <code>DB_ALLOW_PLAINTEXT</code> allow, and why is it a separate flag instead of just not setting <code>DB_SSL</code>?</summary>

It allows an unencrypted database connection to a non-loopback host in production. That's acceptable only on a private network inside one machine, like Compose's. As a separate, explicitly named flag, nobody gets plaintext *by forgetting* something: the default is still to refuse to start.
</details>

<details><summary>12. The first restore failed halfway. What two lessons does that teach?</summary>

(1) Run drills: the backup wasn't restorable by a least-privilege user (`LOCK TABLES`), and only a real restore showed it. (2) Restore into a **new** database: a failed restore leaves a half-written database. Over the live one, that would turn a backup problem into an outage.
</details>

<details><summary>13. Why can a CI check written as <code>! docker compose exec ... ls ...</code> never fail?</summary>

Under `set -e`, bash deliberately ignores the exit status of commands negated with `!`. The script keeps going even when the negated command "fails". So the check passes no matter what. Use `if cmd; then exit 1; fi`.
</details>

## Interview answers to practise

**"How do you deploy this?"**
> "The API bundles with esbuild into plain JavaScript, including our shared validation package. A multi-stage Dockerfile produces a small runtime image: production dependencies only, a non-root user, a healthcheck, and exec-form CMD so SIGTERM reaches Node for graceful shutdown. Compose runs MySQL, then a one-off migration container, and starts the API only after migrations exit successfully. Only the migration job gets DDL credentials. CI builds the image on every push, brings the stack up, runs an end-to-end smoke test against the container, and does a backup-and-restore drill with checksum comparison."

**"How do you paginate, and why not OFFSET?"**
> "Keyset pagination on created_at plus id as a tie-breaker, using an existing composite index. A deep page costs the same as the first: I measured 0.4 ms against 90 ms for OFFSET at row 15,000 on 20,000 rows. And rows don't shift when someone inserts while you page. The cursor is the public id of the last row, because internal ids never leave the API. The next page goes in a standard Link header, so the response contract didn't change."

**"Tell me about a security issue you found."**
> "During a dependency audit I measured the zod advisory instead of dismissing it. One 1 MB request to our draft endpoint took 600 ms of CPU and about 320 MB of heap. Through HTTP it actually returned a 500, because a spread of 1.3 million validation issues overflowed the call stack. I fixed it in three layers: a body limit sized from the largest realistic payload, checking array length before validating elements, and capping reported errors. Now it's a 400 in 34 ms, and tests make sure each layer keeps working. The same audit led me to an open redirect in our own login page: a backslash bypassed a string check, so I switched to resolving the URL and comparing origins."

**"How do you know your backups work?"**
> "Because we restore them. The first drill failed: mysqldump's LOCK TABLES needed a privilege our least-privilege user doesn't have, and the failed restore left a half-written database. That's why restores go into a new database. With --skip-add-locks it restored, and checksums matched on every table. CI repeats that drill against the Docker stack on every push."
