# NordCart Studio: Backend Build Plan (Node.js + Express + MySQL)

You will rebuild the backend yourself, to production standards, as a new service called `services/api-v2`.
The old API in `services/api` keeps running on port 4000 the whole time, so the admin and storefront apps keep working.
In Phase 7 you switch the front ends over to your API.

How to use this plan:

- Do the phases in order. Each one ends with a **Done when** checklist. Don't start the next phase until every box is ticked.
- Read the **Learn first** topics before you write code for that phase.
- Try every task yourself first. Some phases have a reference answer inside a collapsed `<details>` block. Open it only to check your work or when you're truly stuck.
- After each phase, commit to git and ask Claude to review the phase.
- **Study notes:** each finished phase gets a study guide in [`docs/learning/`](docs/learning/README.md), explaining everything built and why, with exercises, self-check questions and interview answers.

---

## The target

### What you are building

The same features the old API has, with the bugs fixed and production practices added:

| Area | Old API (`services/api`) | Your API (`services/api-v2`) |
|---|---|---|
| Database user | `root` with no password | Separate least-privilege users for the app and for migrations |
| Config | `process.env` read anywhere, with silent defaults | One validated config module; the app refuses to start if config is wrong |
| Schema changes | `CREATE TABLE IF NOT EXISTS` on every startup | Versioned migration files run by a separate command |
| Data model | One table, version numbers computed with `MAX()+1` | `campaigns` + `campaign_versions` + `users`, with unique keys and foreign keys |
| Concurrency | Two requests can create duplicate versions | Transactions plus row locks; the database rejects duplicates |
| Publish | INSERT, then DELETE, with no transaction | One transaction; the draft is promoted in place |
| Scheduling | `starts_at` and `ends_at` ignored | The storefront only shows campaigns inside their schedule window |
| Errors | `try/catch` copy-pasted in every route | Typed errors and one central error handler |
| Logging | `console.log` | Structured JSON logs (pino) with a request ID on every line |
| Structure | All logic inside route files | routes → controller → service → repository |
| Shutdown | Process killed mid-request | Graceful shutdown: stop accepting requests, finish in-flight ones, close the pool |
| Tests | None | Integration tests against a real test database, including concurrency tests |
| Auth | None | Login, hashed passwords, sessions, roles |

### API contract (must not break the front ends)

The admin app (`apps/admin/src/api/campaigns.ts`) and the storefront (`apps/storefront/src/App.tsx`) already call these endpoints.
Your API must return the same JSON shapes. The types are in `packages/shared/src/types.ts`.

| Method | Path | Body | Success response |
|---|---|---|---|
| GET | `/admin/campaigns` | – | `CampaignSummary[]`: `{ campaignId, name, latestVersion, latestStatus, createdAt, updatedAt }` |
| GET | `/admin/campaigns/:campaignId/versions` | – | `CampaignVersion[]`: `{ id, campaignId, name, version, status, startsAt, endsAt, configJson, createdBy, createdAt }` |
| POST | `/admin/campaigns` | `{ name }` | `201 { campaignId, name, version, status }` |
| POST | `/admin/campaigns/:campaignId/draft` | `{ name?, configJson }` | `200` (updated) or `201` (created) `{ campaignId, version, status, message }` |
| POST | `/admin/campaigns/:campaignId/publish` | – | `200 { campaignId, version, status: 'published', message }` |
| DELETE | `/admin/campaigns/:campaignId` | – | `200 { message }` |
| GET | `/storefront/campaigns/active` | – | `200 { campaignId, name, version, configJson, publishedAt }` or `404` |
| GET | `/health` | – | `200 { status: 'ok' }` |

Error responses must always look like `{ "error": "human readable message", ... }`. The admin client reads `body.error`.
You may add extra fields such as `code`, `details` and `requestId`.

> Note: `CampaignSummary` in the shared types includes `updatedAt`, but the old API never sends it. Your API should.

### Final folder structure

```
services/api-v2/
  .env                      # your real secrets (never committed)
  .env.example              # the same keys with fake values (committed)
  package.json
  tsconfig.json
  migrations/
    001_create_users.sql
    002_create_campaigns.sql
    003_create_campaign_versions.sql
  scripts/
    migrate.ts              # runs migration files
    seed.ts                 # inserts demo data
  src/
    config/env.ts           # loads and validates environment variables
    db/pool.ts              # mysql2 connection pool
    db/transaction.ts       # withTransaction() helper
    db/errors.ts            # maps MySQL error codes to app errors
    lib/logger.ts           # pino logger
    lib/errors.ts           # AppError, NotFoundError, ConflictError, ...
    middleware/
      errorHandler.ts
      notFound.ts
      validate.ts           # zod validation for body, params and query
      requireAuth.ts        # Phase 9
    modules/
      health/health.routes.ts
      campaigns/
        campaign.routes.ts
        campaign.controller.ts
        campaign.service.ts
        campaign.repository.ts
        campaign.schemas.ts
        campaign.mapper.ts  # DB row (snake_case) to API object (camelCase)
      storefront/
        storefront.routes.ts
        storefront.service.ts
      auth/                 # Phase 9
    app.ts                  # builds and returns the Express app (no listen); tests import this
    server.ts               # starts listening and handles graceful shutdown
  tests/
    setup.ts
    campaigns.test.ts
    storefront.test.ts
    concurrency.test.ts
```

What each layer does:

- **routes**: URL + HTTP method + middleware. Nothing else.
- **controller**: reads the validated input, calls the service, sends the HTTP response. It knows about `req` and `res`.
- **service**: business rules ("only one draft", "publish needs a valid config"). It owns transactions. It knows nothing about HTTP.
- **repository**: SQL only. Each function takes a connection so it works inside or outside a transaction.

---

## Phase 0: Project setup (about half a day)

**Goal:** an empty but well-configured TypeScript service, plus version control.

**Learn first:** npm workspaces, `package.json` scripts, ES modules (`"type": "module"`), `tsconfig` strict mode, and git basics.

**Tasks**

- [x] Put the project in git. This folder isn't a git repository yet. Run `git init`, add a `.gitignore` (`node_modules`, `dist`, `.env`, `.DS_Store`), and make a first commit of the existing project.
- [x] Push it to GitHub. Recruiters will look at your commit history. (Public repo: https://github.com/divyanshu427/nordcart-studio. Commits use the GitHub noreply email, so your personal email isn't exposed.)
- [x] Create `services/api-v2` with `package.json` (name `@nordcart/api-v2`, `"type": "module"`, `"private": true`).
- [x] Add a `tsconfig.json` that extends `../../tsconfig.base.json`. Keep `strict: true` and don't use `any`.
- [x] Install the runtime dependencies: `express@5`, `mysql2`, `zod@^3.24` (**version 3, to match `@nordcart/shared`**; two zod copies break `instanceof ZodError`), `pino`, `pino-http`, `helmet`, `cors`, `express-rate-limit`.
- [x] Install the dev dependencies: `typescript`, `tsx`, `@types/node`, `@types/express`, `@types/cors`, `pino-pretty`, `vitest`, `supertest`, `@types/supertest`.
- [x] Add `"@nordcart/shared": "*"` as a dependency so you can reuse `campaignConfigSchema`. Add it to `package.json` **by hand**, then run `npm install` from the **repo root**. `npm install @nordcart/shared` fails, because npm looks for it on the public registry.
- [x] Add the scripts `dev`, `typecheck` (`tsc --noEmit`) and `test`. The `migrate` and `seed` scripts are added in Phase 2, when their files exist.
- [x] Add a root script: `"dev:api2": "npm -w services/api-v2 run dev"`.

Why these choices:

- **Express 5** passes errors thrown in `async` handlers to your error middleware automatically. Express 4 didn't, which is why the old code has `try/catch` everywhere.
- **No `uuid` package.** Node has `crypto.randomUUID()` built in.
- **No `dotenv` package.** Node has a built-in `--env-file-if-exists=.env` flag, and `tsx` passes it through: `tsx watch --env-file-if-exists=.env src/server.ts`. The "if exists" variant matters in production: there, variables come from the hosting platform and there is no `.env` file.

**Done when**

- [x] `npm -w services/api-v2 run typecheck` passes.
- [x] Your first commit is on GitHub.

---

## Phase 1: Create the MySQL databases and users (about half a day)

**Goal:** databases and users set up the way a production team would.

**Learn first:** what a database server, a database (schema) and a user are; `GRANT` and the principle of least privilege; character sets; time zones.

### Requirements

| # | Requirement | Why | Your machine |
|---|---|---|---|
| 1 | MySQL 8.0 or newer | `CHECK` constraints (8.0.16+), the `JSON` type, generated columns | 9.3.0, OK |
| 2 | InnoDB storage engine | Transactions, foreign keys, row-level locks | Default, OK |
| 3 | `utf8mb4` character set, `utf8mb4_0900_ai_ci` collation | Full Unicode, including emoji. MySQL's old `utf8` can't store all characters. | Default, OK |
| 4 | Strict SQL mode (`STRICT_TRANS_TABLES`) | Bad data is rejected instead of silently cut short | On, OK |
| 5 | Store and compare all times in UTC | Users and servers are in different time zones | Server uses `SYSTEM`. You'll set UTC per connection in Phase 4. |
| 6 | Separate dev and test databases | Tests delete data. They must never touch your dev data. | Done |
| 7 | Separate users for the app and for migrations | If the app is ever hacked, the attacker can't `DROP` tables | Done |
| 8 | No password-less `root` | Anyone on the machine can do anything | **Your `root` has no password.** See the warning below. |
| 9 | Pool size × number of app instances below `max_connections` (default 151) | Otherwise new connections are refused under load | Remember this in Phase 4 |

### How to create them

1. Generate two strong passwords in your terminal:

   ```bash
   openssl rand -base64 24   # run twice: one for the migrator user, one for the app user
   ```

2. Open MySQL as root:

   ```bash
   mysql -uroot
   ```

3. Run the following, replacing the two password placeholders:

   ```sql
   -- 1. Databases: one for development, one that tests can wipe freely
   CREATE DATABASE nordcart_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE DATABASE nordcart_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

   -- 2. Two users, each only able to connect from this machine
   CREATE USER 'nordcart_migrator'@'localhost' IDENTIFIED BY 'PASTE_PASSWORD_1';
   CREATE USER 'nordcart_app'@'localhost'      IDENTIFIED BY 'PASTE_PASSWORD_2';

   -- 3. The migrator can change table structure (DDL) and data
   GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE
     ON nordcart_dev.*  TO 'nordcart_migrator'@'localhost';
   GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE
     ON nordcart_test.* TO 'nordcart_migrator'@'localhost';

   -- 4. The app can only read and write rows (DML). It can't create or drop tables.
   GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_dev.*  TO 'nordcart_app'@'localhost';
   GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_test.* TO 'nordcart_app'@'localhost';
   ```

4. Prove that least privilege works:

   ```bash
   mysql -unordcart_app -p nordcart_dev -e "CREATE TABLE hack (id INT)"
   # Expected: ERROR 1142 (42000): CREATE command denied to user 'nordcart_app'
   ```

   Then check the grants:

   ```sql
   SHOW GRANTS FOR 'nordcart_app'@'localhost';
   ```

5. Create `services/api-v2/.env` (never committed) and `.env.example` (committed, with fake values):

   ```bash
   NODE_ENV=development
   PORT=4001
   LOG_LEVEL=debug
   CORS_ORIGINS=http://localhost:5173,http://localhost:5174

   DB_HOST=127.0.0.1
   DB_PORT=3306
   DB_NAME=nordcart_dev
   DB_USER=nordcart_app
   DB_PASSWORD=PASTE_PASSWORD_2
   DB_POOL_SIZE=10
   DB_SSL=false

   MIGRATOR_USER=nordcart_migrator
   MIGRATOR_PASSWORD=PASTE_PASSWORD_1
   ```

   Also create `.env.test`. It's the same file with `DB_NAME=nordcart_test`.

> **Warning about the root password.** Your old API (`services/api`) connects as `root` with an empty password. If you set a root password now, the old API stops working.
> Do it at the end of Phase 7, after the front ends use your API:
> `ALTER USER 'root'@'localhost' IDENTIFIED BY '<strong password>';`
> Check first that nothing else on your machine relies on password-less root. There's also an existing `cruduser` from another project; leave it alone.

Leave the existing `nordcart` database alone. The old API uses it.

**Done when**

- [x] Both databases exist.
- [x] `nordcart_app` is denied `CREATE TABLE`.
- [x] `.env` is in `.gitignore`. `git status` must not show it.
- [x] Node (mysql2) can connect as `nordcart_app` with MySQL 9's default `caching_sha2_password` login.

---

## Phase 2: Schema design and migrations (1–2 days)

**Goal:** a real relational schema, created by versioned migration files.

**Learn first:**

- Primary keys, foreign keys, and `UNIQUE` vs non-unique indexes
- Composite indexes and the "leftmost prefix" rule
- `CHECK` constraints, the `JSON` column type, `DATETIME(3)` vs `TIMESTAMP`
- Generated columns
- Normalization: why campaign-level data (`name`) should live in its own table instead of being repeated on every version row
- Soft delete vs hard delete

### Schema requirements

Write the SQL yourself from these requirements.

**`users`** (used from Phase 9)

- Auto-increment `BIGINT UNSIGNED` id
- `email`: unique
- `password_hash`, and a `role` that is either `admin` or `editor`
- `created_at` and `updated_at`, where `updated_at` changes automatically on update

**`campaigns`** (one row per campaign)

- Internal `BIGINT UNSIGNED` id. Foreign keys use this; it's small and fast.
- `public_id CHAR(36)`: a unique UUID. This is the `campaignId` the API exposes. Never expose internal auto-increment ids: they leak how many rows you have, and people can guess them.
- `name`
- `created_by`: points to `users`, and becomes `NULL` if that user is deleted
- `created_at`, `updated_at`, and `deleted_at` (soft delete: `NULL` means the campaign is live)

**`campaign_versions`** (one row per version)

- Points to `campaigns.id`. Deleting a campaign that still has versions must be **blocked** (`RESTRICT`). We soft-delete instead, and we never want to lose published history by accident.
- `version`: the pair `(campaign_id, version)` must be **unique**. This makes the old duplicate-version bug impossible at the database level.
- `status`: `draft` or `published`
- `config_json` (JSON, required), `starts_at` and `ends_at` (optional), `created_by`, `created_at`, `updated_at`, `published_at`
- **At most one draft per campaign.** The database must enforce this, not only the code.
  - Hint: MySQL has no "partial unique index". Use a generated column that equals `campaign_id` when `status = 'draft'` and `NULL` otherwise, then put a `UNIQUE` index on it. `UNIQUE` allows many `NULL`s.
- Check constraint: if both dates are set, `ends_at` must be after `starts_at`
- Check constraint: `published_at` is set if and only if the status is `published`
- An index that helps the storefront query "published versions, newest first"
- All times are `DATETIME(3)`, which stores milliseconds. Always write UTC to them.

<details>
<summary>Reference answer: try it yourself first! (tested on your MySQL 9.3)</summary>

```sql
-- migrations/001_create_users.sql
CREATE TABLE users (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(255)    NOT NULL,
  password_hash VARCHAR(255)    NOT NULL,
  role          ENUM('admin','editor') NOT NULL DEFAULT 'editor',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

```sql
-- migrations/002_create_campaigns.sql
CREATE TABLE campaigns (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id   CHAR(36)        NOT NULL,
  name        VARCHAR(255)    NOT NULL,
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at  DATETIME(3)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_campaigns_public_id (public_id),
  KEY idx_campaigns_deleted_created (deleted_at, created_at),
  CONSTRAINT fk_campaigns_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

```sql
-- migrations/003_create_campaign_versions.sql
CREATE TABLE campaign_versions (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  campaign_id  BIGINT UNSIGNED NOT NULL,
  version      INT UNSIGNED    NOT NULL,
  status       ENUM('draft','published') NOT NULL DEFAULT 'draft',
  config_json  JSON            NOT NULL,
  starts_at    DATETIME(3)     NULL,
  ends_at      DATETIME(3)     NULL,
  created_by   BIGINT UNSIGNED NULL,
  created_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  published_at DATETIME(3)     NULL,
  -- equals campaign_id only for drafts, so the UNIQUE key below allows one draft per campaign
  draft_guard  BIGINT UNSIGNED AS (IF(status = 'draft', campaign_id, NULL)) VIRTUAL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cv_campaign_version (campaign_id, version),
  UNIQUE KEY uq_cv_one_draft_per_campaign (draft_guard),
  KEY idx_cv_status_published (status, published_at),
  CONSTRAINT fk_cv_campaign   FOREIGN KEY (campaign_id) REFERENCES campaigns (id) ON DELETE RESTRICT,
  CONSTRAINT fk_cv_created_by FOREIGN KEY (created_by)  REFERENCES users (id)     ON DELETE SET NULL,
  CONSTRAINT chk_cv_schedule  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CONSTRAINT chk_cv_published CHECK ((status = 'published') = (published_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

What these constraints do (verified):

- A second draft for the same campaign fails with `ERROR 1062 ... uq_cv_one_draft_per_campaign`.
- A duplicate `(campaign_id, version)` fails with `ERROR 1062 ... uq_cv_campaign_version`.
- `status='published'` without `published_at` fails with `ERROR 3819 ... chk_cv_published`.
- `ends_at` before `starts_at` fails with `ERROR 3819 ... chk_cv_schedule`.

`campaign_id` is the first column of `uq_cv_campaign_version`, so that unique key also serves as the index for the foreign key and for "all versions of campaign X". No separate index is needed. That's the leftmost-prefix rule.

</details>

### Migration runner requirements (`scripts/migrate.ts`)

Real teams often use a tool for this (Knex, dbmate, Flyway). Write your own once, so you understand what those tools do.

- [x] Files live in `migrations/` as `NNN_description.sql` and are applied in filename order.
- [x] A `schema_migrations` table records `(filename PRIMARY KEY, checksum, applied_at)`. Create it if it's missing.
- [x] Skip files that are already applied. **Refuse to run** if an applied file's checksum has changed. The rule is: never edit an applied migration; write a new one instead. Use `node:crypto` for a SHA-256 checksum.
- [x] Connect as `MIGRATOR_USER`, not the app user.
- [x] Only the migrator connection may use `multipleStatements: true`. **Never** turn it on for the app pool: it makes SQL injection far more dangerous.
- [x] Print each applied migration, and exit with code 1 on failure.
- [x] Add scripts `migrate` (dev) and `migrate:test` (uses `.env.test`).
- [x] Add a `db:reset` script for dev that drops all tables and re-migrates. It must refuse to run when `NODE_ENV=production`. (Also refuses any database whose name doesn't end in `_dev` or `_test`.)
- [x] Extras built: `migrate:status`; a MySQL named lock (`GET_LOCK`) so two runs can't migrate at once; refusal when an applied file is deleted, when a new file is numbered before an applied one, and on duplicate or badly named files.

Important MySQL fact: **DDL statements (`CREATE`, `ALTER`, `DROP`) commit automatically and can't be rolled back.** A failed migration halfway through a file can leave your schema half-changed. That's why each file above creates only one table.

Why not run migrations when the server starts, like the old API? Two reasons:

1. With several server instances, they would all race to migrate at once.
2. The app user (rightly) has no permission to create tables.

### Seed script (`scripts/seed.ts`)

- [x] Insert one campaign with a published version that contains a hero, a coupon and a product grid block. Its `config_json` must pass `campaignConfigSchema` from `@nordcart/shared`, so validate it before inserting.
- [x] Insert one campaign that has only a draft.
- [x] Make the script safe to run twice: skip if the seed data already exists.

**Done when**

- [x] `npm run migrate` on an empty database creates all four tables (including `schema_migrations`).
- [x] Running it again prints "nothing to migrate".
- [x] Manual SQL tests in the `mysql` CLI show each constraint rejecting bad data.
- [ ] You can explain every index and every constraint out loud. (your job: use `docs/learning/phase-2-schema-migrations.md`)

---

## Phase 3: Express skeleton (1–2 days)

**Goal:** a server that is production-shaped before it has a single feature.

**Learn first:**

- The Node event loop
- The Express middleware chain and the order middleware runs in
- Error-handling middleware: the 4-argument `(err, req, res, next)`
- Process signals (`SIGTERM`, `SIGINT`)
- Liveness vs readiness checks

**Tasks**

- [x] *(Built early, in Phase 2, because the migration script needed it.)* **`config/env.ts`**: parse `process.env` with a zod schema. Coerce numbers, split `CORS_ORIGINS` into an array, and make `NODE_ENV` an enum. If anything is invalid, print which keys are wrong and `process.exit(1)`. Export a frozen, typed `env` object.
  - Rule: **no other file reads `process.env`.**
- [x] **`lib/logger.ts`**: a pino logger. Use `pino-pretty` only in development; production logs stay as JSON. Redact `req.headers.authorization`, `req.headers.cookie` and any `password` field.
- [x] **`lib/errors.ts`**: an `AppError` class with `statusCode`, a `code` (for example `'CAMPAIGN_NOT_FOUND'`) and optional `details`. Add subclasses: `NotFoundError` (404), `ValidationError` (400), `ConflictError` (409), `UnauthorizedError` (401), `ForbiddenError` (403).
- [x] **`app.ts`**: export `createApp()`, which builds the app **without** calling `listen`. This lets tests use it with supertest. Register middleware in this order:
  1. `pino-http` request logger, with `genReqId` using the incoming `x-request-id` header or `crypto.randomUUID()`. Also set the `x-request-id` response header.
  2. `helmet()`: security headers.
  3. `cors({ origin: env.CORS_ORIGINS })`
  4. `express.json({ limit: '1mb' })`
  5. `express-rate-limit` on `/admin` (for example 300 requests per 15 minutes per IP).
  6. Routers.
  7. The `notFound` handler: 404 as `{ error: 'Route not found' }`.
  8. The `errorHandler`.
- [x] **`middleware/errorHandler.ts`**:
  - `AppError` becomes its own status code and `{ error, code, details?, requestId }`.
  - A `ZodError` becomes 400.
  - A JSON body parse error (`err.type === 'entity.parse.failed'`) becomes 400.
  - Anything else gets logged with its stack and becomes 500 with `{ error: 'Internal server error', requestId }`.
  - **Never send a stack trace or SQL error text to the client.**
- [x] **`middleware/validate.ts`**: `validate({ body?, params?, query? })` takes zod schemas, parses the request, and puts the parsed values in `res.locals.validated`.
  - Express 5 gotcha: `req.query` is read-only in Express 5, so don't assign to it.
- [x] **`server.ts`**:
  - Create the app and call `listen(env.PORT)`.
  - On `SIGTERM` or `SIGINT`: log it, call `server.close()` (stop accepting new connections and let in-flight requests finish), then `pool.end()`, then exit 0.
  - Add a 10-second timeout that forces exit 1 if shutdown hangs.
  - Handle `unhandledRejection` and `uncaughtException`: log them at `fatal` level and exit. A process in an unknown state should restart, not limp on.
- [x] **Health routes**:
  - `GET /health` returns `{ status: 'ok' }`. Keep it for compatibility.
  - `GET /health/live` returns 200 if the process is up.
  - `GET /health/ready` runs `SELECT 1`. It returns 200 if the database is reachable and 503 if not.

- [x] Extras built in Phase 3:
  - `TooManyRequestsError` (429) and rate limiting that answers in the standard error shape
  - Request ids: an incoming `x-request-id` is reused only if it's safe, otherwise a new UUID
  - Health check requests aren't logged (noise)
  - `/health/ready` answers 503 while shutting down, and times out after 2 s
  - HTTP timeouts: `headersTimeout` 15 s, `requestTimeout` 30 s
  - Startup retries the database with backoff (1, 2, 4, 8 s) for temporary errors, but fails immediately on a wrong password or unknown database
  - `TRUST_PROXY` setting
  - 413 for bodies over 1 MB
  - Test setup (`vitest.config.ts` reads `.env.test`; `tests/setup.ts` refuses any database not ending in `_test`) and 33 tests
- [x] **Found and fixed: MySQL 9 login after a restart.** With `caching_sha2_password`, once the server's password cache is empty (after a restart or `FLUSH PRIVILEGES`), mysql2 rejected even the **correct** password (`PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`) on non-TLS connections. Fix: `allowPublicKeyRetrieval` only for loopback hosts, and the config **refuses** production with a remote database unless `DB_SSL=true`.

**Done when**

- [x] `npm run dev:api2` starts on port 4001 and logs JSON (pretty in dev).
- [x] Every log line for a request has the same request id.
- [x] `curl -i localhost:4001/nope` returns a 404 JSON response with an `x-request-id` header.
- [x] Removing `DB_PASSWORD` from `.env` makes startup fail with a clear message. (Verified in Phase 2 with the migration script.)
- [x] Ctrl+C prints "shutting down" and exits cleanly.

---

## Phase 4: Production database layer (1 day)

**Goal:** a correct, safe and reusable way to talk to MySQL.

**Learn first:**

- Connection pools: why you don't open a connection per request
- Prepared statements (`execute`) vs `query`, and how they prevent SQL injection
- Transactions, `COMMIT` and `ROLLBACK`
- InnoDB's default isolation level (`REPEATABLE READ`)
- `SELECT ... FOR UPDATE` row locks
- Deadlocks

**Tasks**

- [x] *(Built early, in Phase 3: readiness checks and shutdown need it.)* **`db/pool.ts`**: create the pool with mysql2/promise, using values from `env`. The important options:

  | Option | Value | Why |
  |---|---|---|
  | `connectionLimit` | `env.DB_POOL_SIZE` (10) | Maximum open connections from this process |
  | `waitForConnections` | `true` | Queue requests when all connections are busy, instead of failing |
  | `queueLimit` | e.g. `100` | Fail fast instead of queueing forever under overload |
  | `maxIdle`, `idleTimeout` | `10`, `60000` | Close idle connections |
  | `enableKeepAlive`, `keepAliveInitialDelay` | `true`, `10000` | Detect connections the network silently dropped |
  | `connectTimeout` | `10000` | Don't hang forever if MySQL is down |
  | `timezone` | `'Z'` | mysql2 converts JS `Date` values as UTC |
  | `charset` | `'UTF8MB4_0900_AI_CI'` | Matches the tables' collation. **Not** `'utf8mb4'`: mysql2 maps that to the older `utf8mb4_general_ci`. Already set in `src/db/connection.ts`; reuse `baseConnectionOptions()`. |
  | `namedPlaceholders` | `true` | Lets you write `WHERE id = :id` (optional, but readable) |
  | `multipleStatements` | `false` (the default) | **Must stay false** for the app pool |
  | `ssl` | `env.DB_SSL ? { rejectUnauthorized: true } : undefined` | Encrypts traffic to a remote database in production. Never set `rejectUnauthorized: false`: that turns off the check that you're talking to the real server. |

  - On each new connection, set the session to UTC, so `CURRENT_TIMESTAMP` and `NOW()` are UTC too. **Gotcha (found in Phase 3):** on a *promise* pool, the `'connection'` event passes a *callback-style* connection, even though the TypeScript types say otherwise. So `pool.ts` builds the pool with the core API, listens there, then calls `.promise()`.
  - Export a `verifyDatabaseConnection()` function that runs `SELECT 1`. Call it in `server.ts` **before** `listen`: if the database is unreachable at startup, fail fast with a clear log message. *(Done in Phase 3 as `pingDatabase()` plus `waitForDatabase()` in `server.ts`.)*
- [x] **`db/transaction.ts`**: `withTransaction<T>(fn: (conn) => Promise<T>): Promise<T>`.
  - Get a connection, `beginTransaction`, run `fn`, then `commit`.
  - On any error, `rollback` and re-throw.
  - **Always** `release()` the connection in `finally`. A leaked connection eventually freezes the whole app once the pool is empty.
- [x] **A shared type for "something you can run SQL on"** (`Queryable` in `db/transaction.ts`): a `Queryable` type covering both the pool and a single connection. Every repository function takes it as its first argument, so the same function works inside and outside a transaction.
- [x] **`db/errors.ts`**: map MySQL error codes to your errors.
  - `ER_DUP_ENTRY` (1062) → `ConflictError`
  - `ER_NO_REFERENCED_ROW_2` (1452) → `ValidationError`
  - `ER_CHECK_CONSTRAINT_VIOLATED` (3819) → `ValidationError`
  - `ER_LOCK_DEADLOCK` (1213) is **retryable**. `withTransaction` should retry it up to 3 times.
- [x] **Rules for all SQL from now on** (adopted; Phase 5 applies them in the repositories):
  - Always use placeholders (`?` or `:name`). **Never build SQL with string concatenation or template literals containing user input.**
  - Select explicit columns, never `SELECT *`.
  - Type the results with `RowDataPacket` / `ResultSetHeader` from mysql2, then convert rows to API objects in `campaign.mapper.ts` (`snake_case` to `camelCase`, `Date` to an ISO string).
  - mysql2 returns `JSON` columns already parsed into objects.

- [x] Extras built in Phase 4:
  - `ServiceUnavailableError` (503)
  - More mappings: `ER_ROW_IS_REFERENCED_2` → 409, too-long or invalid data → 400 `INVALID_DATA`, unreachable database or full pool queue → 503 `DATABASE_UNAVAILABLE`, deadlock or lock-wait timeout → 503 `DATABASE_BUSY`
  - `duplicateKeyName()` to tell which unique key was hit (Phase 6 uses it for "already has a draft")
  - A rollback failure destroys the connection instead of returning it to the pool
  - Jittered retry delays
  - 20 integration tests against real MySQL: commit, rollback, leak, a real deadlock plus retry, every mapping, UTC and collation per connection, millisecond `Date` round-trips, JSON parsing, and a SQL injection demo
- [x] Checked: `LIMIT ?` with `execute()` works in mysql2 3.26 + MySQL 9.3 (older combinations rejected numeric LIMIT parameters).

**Done when**

- [x] `/health/ready` returns 200, and returns 503 when the database is unusable. (Tested by locking the `nordcart_app` account and killing its connections instead of stopping MySQL, so the old app kept running. Liveness stayed 200, and readiness recovered to 200 after unlocking, without a restart.)
- [x] A tiny test transaction that throws leaves no row in the database (rollback works). Automated in `tests/db.integration.test.ts`.
- [ ] You can explain why `release()` must be in `finally`. (Your job: `docs/learning/phase-4-database-layer.md`.)

---

## Phase 5: Read endpoints (1–2 days)

**Goal:** the three read endpoints, with the response shapes from the contract.

**Learn first:** `JOIN`s, `GROUP BY` and aggregates, subqueries vs window functions (`ROW_NUMBER() OVER (...)`), and reading `EXPLAIN` output.

**Tasks**

- [x] **`campaign.schemas.ts`**: a zod schema for the `campaignId` param. It must be a UUID. An invalid id returns 400, not a database query.
- [x] **`GET /admin/campaigns`**: list campaigns that aren't deleted, newest first, each with its latest version number and status.
  - Try writing it twice: once with a subquery and `MAX(version)`, and once with `ROW_NUMBER() OVER (PARTITION BY campaign_id ORDER BY version DESC)`.
  - Run `EXPLAIN` on both and compare.
  - Return `updatedAt` too.
- [x] **`GET /admin/campaigns/:campaignId/versions`**: all versions, newest first. Return 404 if the campaign doesn't exist or is deleted. An empty list is not an error, but a missing campaign is.
- [x] **`GET /storefront/campaigns/active`**: the single campaign to show now. It must be:
  - not deleted
  - its **latest published** version
  - inside its schedule window (`starts_at IS NULL OR starts_at <= UTC_TIMESTAMP(3)`, and `ends_at IS NULL OR ends_at > UTC_TIMESTAMP(3)`)
  - the most recently published one, if several qualify
  - Return 404 `{ error: 'No active campaign' }` if none match.
- [x] Add `Cache-Control: public, max-age=30` to the storefront response. It's public and read-heavy. Explain why the admin endpoints must not be cached.
- [x] Run `EXPLAIN` on the storefront query and confirm it uses `idx_cv_status_published`.

- [x] Results and extras from Phase 5:
  - **Query choice measured** on 5,000 campaigns / 25,000 versions with `EXPLAIN ANALYZE`. Full list: `GROUP BY` derived table 21 ms, window function 31 ms, correlated subquery 35 ms. **First page (`LIMIT 20`): correlated subquery 0.24 ms vs 20–30 ms for the others.** Kept the correlated subquery, because the list will be paginated.
  - The storefront query takes 0.27 ms on 25,000 versions, walking `idx_cv_status_published` in reverse.
  - `updatedAt` = the later of the campaign's and its latest version's `updated_at` (saving a draft changes the version row).
  - Versions also return `name` (the editor reads it) and `publishedAt`; `createdBy` = the creator's email via `LEFT JOIN users`.
  - Admin responses get `Cache-Control: no-store`; only successful storefront responses are cached.
  - The storefront takes an injectable clock. Rule: only a campaign's **latest** published version counts, so an older version never comes back.
  - `createApp({ pool })` now builds the services (dependency injection).
  - 17 end-to-end tests on real MySQL. Four planted bugs (missing soft-delete filter, inclusive `ends_at`, any published version, wrong sort order) were each caught.
  - The old API's list also sent `startsAt`/`endsAt`. They aren't in the shared types and the admin never reads them, so they were dropped.

**Done when**

- [x] After `npm run seed`, all three endpoints return the documented shapes. Compare them with the old API on port 4000.
- [x] `GET /admin/campaigns/not-a-uuid/versions` returns 400.
- [x] A random valid UUID returns 404.

---

## Phase 6: Write endpoints with transactions (2–3 days)

**Goal:** create, save draft, publish and delete, correct even under concurrent requests.

**Learn first:**

- Race conditions
- Lost updates
- Pessimistic locking (`SELECT ... FOR UPDATE`) vs optimistic locking (a version column)
- Idempotency
- Soft delete

**The locking pattern used everywhere below:** start a transaction, then lock the campaign's row:

```sql
SELECT id FROM campaigns WHERE public_id = ? AND deleted_at IS NULL FOR UPDATE
```

Any other request touching the **same** campaign now waits until you commit. Requests for **other** campaigns aren't blocked. This one line fixes the old API's race conditions. The unique keys from Phase 2 are the safety net if you ever forget it.

**Tasks**

- [x] **`POST /admin/campaigns`**:
  - Validate the body: `name` is a trimmed string of 1–255 characters, defaulting to `'Untitled Campaign'`.
  - In one transaction, insert the campaign (with `public_id = crypto.randomUUID()`) and version 1 as a draft with `{ blocks: [] }`.
  - Return 201.
- [x] **`POST /admin/campaigns/:campaignId/draft`**:
  - Validate the body: `configJson` must pass `campaignConfigSchema`, `name` is optional, and `startsAt`/`endsAt` are optional ISO datetimes with `endsAt > startsAt`. Invalid input returns 400 with zod's `details`.
  - In one transaction:
    1. Lock the campaign (404 if missing).
    2. If `name` was given, update `campaigns.name`.
    3. If a draft exists, update its `config_json`, `starts_at` and `ends_at`. Return 200 "Draft updated".
    4. Otherwise compute `COALESCE(MAX(version), 0) + 1` **while holding the lock** and insert a new draft. Return 201 "Draft created".
- [x] **`POST /admin/campaigns/:campaignId/publish`**:
  - In one transaction:
    1. Lock the campaign.
    2. Find its draft. Return 409 `'No draft to publish'` if there isn't one.
    3. Re-validate `config_json` with `campaignConfigSchema`. Data in the database may predate a schema change.
    4. **Promote the draft in place:** `UPDATE ... SET status = 'published', published_at = UTC_TIMESTAMP(3)`.
  - This replaces the old INSERT + DELETE and keeps the version number stable.
  - Rule: published rows are **immutable**. Make sure no code path ever updates a published row.
- [x] **`DELETE /admin/campaigns/:campaignId`**:
  - **Soft delete**: set `deleted_at = UTC_TIMESTAMP(3)`.
  - Deleting an already-deleted campaign returns 404.
  - The campaign disappears from the list and from the storefront. Its history stays in the database for audits.
- [x] Every write returns exactly the contract shapes. Check with the admin UI in Phase 7.

- [x] Results and extras from Phase 6:
  - **Concurrency measured.** 20 simultaneous saves on a campaign with no draft gave 1 × 201 and 19 × 200, with exactly one new draft. 10 simultaneous publishes gave 1 × 200 and 9 × 409 `NO_DRAFT`.
  - **Without `FOR UPDATE`** the data stayed correct thanks to the safety nets, but users got errors. The unique key rejected parallel inserts (409 `DUPLICATE_ENTRY`), and publishes that lost the race hit the "expected 1 row" guard (500).
  - **"Lock first, then read" proven.** One plain `SELECT` placed *before* the lock fixes InnoDB's REPEATABLE READ snapshot too early: waiting publishes then see a stale draft and fail with 500. A test catches this.
  - **Immutability of published rows:** every `UPDATE` on versions has `AND status = 'draft'`, plus an `affectedRows === 1` assertion. A database trigger was tried, but `CREATE TRIGGER` needs SUPER while binary logging is on (`ER_BINLOG_CREATE_ROUTINE_NEED_SUPER`). Granting that would break least privilege, so the trigger was dropped.
  - `published_at` and `deleted_at` use the **database** clock (`UTC_TIMESTAMP(3)`), one clock for every API instance.
  - Schedule fields: omitted = keep, `null` = clear. `endsAt > startsAt` is checked against the *stored* value too. Times need a time zone and are stored in UTC.
  - A stored draft that fails `campaignConfigSchema` gets 409 `DRAFT_INVALID` with details, and stays a draft.
  - Unknown body fields are stripped (`status: 'published'` in a draft body does nothing).
  - 22 new tests (92 in total), stable across 5 runs. Five planted bugs (no lock, read before lock, no re-validation, schedule cleared, delete twice) were each caught.
  - **Not solved yet (by design):** lost updates between two editors (last save wins; fix: optimistic locking with `If-Match`), and a double-click on "Create" makes two campaigns (fix: an `Idempotency-Key` header). Both are explained in the Phase 6 notes.

**Done when**

- [x] Create → edit → save draft → publish → edit again works with `curl`. The new draft gets version N+1.
- [x] After publishing, the storefront endpoint returns the new version.
- [x] You can explain step by step what happens when two people click "Publish" at the same moment.

---

## Phase 7: Connect the front ends (half a day)

**Goal:** the admin app and storefront run on your API, and the old one is retired.

**Tasks**

- [x] Admin: in `apps/admin/vite.config.ts`, change the `/admin` proxy target to `http://localhost:4001`.
- [x] Storefront: replace the hard-coded `API_URL` in `apps/storefront/src/App.tsx` with `import.meta.env.VITE_API_URL`. Add `apps/storefront/.env` containing `VITE_API_URL=http://localhost:4001`. Hard-coded URLs are a production smell.
- [x] Update the root `dev` script to run `api-v2` instead of `api`.
- [ ] Click through everything in the browser (**your manual check**; the same request sequence is automated by `npm run smoke`, which passes):
  - Create a campaign, add each block type, save, publish.
  - Check the versions page.
  - Check that the storefront shows the published campaign.
  - Delete a campaign.
- [x] Watch your API logs while you click. Each request should be one tidy log line with a status and duration.
- [x] Set the root MySQL password now (see Phase 1).
- [x] Delete `services/api`, or move it to an `archive/` folder. Update the README: ports, setup steps, the `migrate` and `seed` commands.

- [x] Results and extras from Phase 7:
  - **Contract fix:** the admin had 2 type errors because the shared `CampaignVersion` type lacked `name`. Added `name` and `publishedAt` to the shared type, so the API and both front ends now typecheck against one contract (`npm run typecheck`).
  - The admin proxy target can be overridden with `API_PROXY_TARGET`. The storefront throws a clear error if `VITE_API_URL` is missing. `.env.development` isn't committed; `.env.example` is. (`VITE_` variables are public: they're inlined into the browser bundle.)
  - **`npm run smoke`**: replays the admin's real request sequence through the Vite proxy (list → create → load editor → save every block type → publish → storefront with CORS → edit to v2 → versions → delete), cleans up after itself, and exits 1 on failure.
  - **Logs:** one line per request in development (`GET /admin/campaigns 200 3ms · req <id>`), via `quietReqLogger` and pino-pretty's `messageFormat`. Production JSON keeps `req`, `res`, `responseTime` and `reqId`. Fixed the message showing `/campaigns` instead of `/admin/campaigns` (`req.originalUrl`).
  - **Root password set.** It's stored in a mode-600 file for you to move into a password manager. No password → `ERROR 1045`. API, migrations and all 92 tests are unaffected (they never used root). The study guides now say `mysql -uroot -p`.
  - The old API and its `docker-compose.yml` moved to `archive/old-api/` (not a workspace; removing it also removed `uuid` from the lockfile).
  - New root scripts: `dev` (API v2), `db:migrate`, `db:seed`, `db:reset`, `test`, `typecheck`, `smoke`. README rewritten.

**Done when**

- [x] The whole app works end to end on your backend (smoke test), with `root` password-protected. Visual browser check: pending, yours.

---

## Phase 8: Automated tests (2 days)

**Goal:** proof that your API works, including under concurrency. Interviewers love this.

**Learn first:** unit vs integration tests, test isolation, Vitest basics, and Supertest.

**Tasks**

- [x] Run tests against **`nordcart_test`** using `.env.test`. Add a guard in `tests/setup.ts` that **throws if `DB_NAME` doesn't end in `_test`**. That protects your dev data.
- [x] Before the test run, migrate the test database. Before each test, clear the tables with `DELETE`, children first: `campaign_versions`, then `campaigns`, then `users`. The app user can't `TRUNCATE`.
- [x] Use `createApp()` with supertest. No real port needed.
- [x] Write tests for:
  - Every endpoint's happy path, checked against the contract shapes
  - Validation: invalid UUID → 400, invalid `configJson` → 400 with `details`, malformed JSON body → 400
  - 404s: unknown campaign, deleted campaign, no active storefront campaign
  - Publish with no draft → 409
  - Storefront scheduling: a future `starts_at` is not shown, a past `ends_at` is not shown
  - **Concurrency:** fire 10 parallel `POST /draft` requests at a new campaign with `Promise.all`. Expect no 500s and exactly one draft row in the database.
  - **Concurrency:** fire 2 parallel publishes. Expect one 200 and one 409, and exactly one new published row.
  - Error responses never contain SQL text or stack traces.
- [x] Add a `test` script, and run `typecheck` + `test` before every commit.

- [x] Results and extras from Phase 8:
  - Most of this list was already built alongside Phases 3–6, so this phase **measured** what was missing. It added `@vitest/coverage-v8` and `npm run test:coverage`. Line coverage of `src/` went from **76% → 96%**, branches **74% → 86.5%**.
  - **Thresholds** (statements 94, branches 85, functions 95, lines 95) fail the run if coverage drops. `src/server.ts` is excluded with a written reason: its logic moved into testable modules.
  - Gaps closed:
    - **Error contract** (`tests/error-contract.test.ts`): a *real* `ER_NO_SUCH_TABLE` error carrying SQL text, pushed through 6 real endpoints → clean 500s. Every error type (400/404/409/413/415/500/503) has the same shape, leaks no SQL, table names, `ER_` codes or stack traces, and its `requestId` matches the header.
    - **Migrations from an empty database**, and two migrators racing (the lock makes each file run once).
    - **`db:reset` guard** (`assertResettable`).
    - **Startup retry** (`waitForDatabase`, extracted from `server.ts`, tested with a fake clock).
    - **Rollback failure** destroys the connection (fake connection).
    - **Repository immutability guard** called directly with a published row's id.
    - **Real database ping** in `/health/ready`.
  - **136 tests in 10 files** (from 92).
  - Seven planted bugs, including the plan's "remove `FOR UPDATE`", were each caught. One of them (a closed pool returning 500 instead of 503) was caught **only** by a new test.
  - **Pre-commit hook** (`.githooks/pre-commit`, enabled by `npm install` via `prepare`) runs typecheck + tests. It was proven to block a commit containing a type error. There's also `npm run check`.
  - Surprise: Express's JSON parser accepts `charset=utf-7` (any `utf-*`); `iso-8859-1` gets 415.

**Done when**

- [x] `npm -w services/api-v2 test` is green.
- [x] Temporarily removing the `FOR UPDATE` line makes a concurrency test fail. Put it back afterwards. That shows your tests catch real bugs.

---

## Phase 9: Authentication and authorization (2–3 days)

**Goal:** only logged-in users can use `/admin`. Only admins can delete.

**Learn first:**

- Password hashing (argon2 or bcrypt; never plain hashes like SHA-256)
- Sessions vs JWT
- `httpOnly`, `secure` and `sameSite` cookies
- CSRF
- 401 vs 403

**Recommended approach:** server-side sessions stored in MySQL, using an `httpOnly` cookie.

- The admin app talks to the API through the Vite proxy (same origin), so cookies just work. No CORS credential setup is needed.
- Sessions are also easy to revoke, which JWTs are not.

**Tasks**

- [x] Migration `004_create_sessions.sql`:
  - Columns: `id` (random token, stored **hashed**), `user_id` (foreign key, cascade on delete), `expires_at`, `created_at`
  - An index on `expires_at` for cleaning up old sessions
- [x] A `scripts/create-admin.ts` command that creates a user with an argon2-hashed password (`@node-rs/argon2`, or `bcrypt`).
- [x] `POST /auth/login`:
  - Validate the body. Look up the user and verify the password.
  - On failure, return **the same 401 message whether the email or the password was wrong**. Don't reveal which emails exist.
  - Create a session and set the cookie: `httpOnly`, `sameSite: 'lax'`, `secure` in production.
  - Add a stricter rate limit (for example 5 attempts per 15 minutes per IP).
- [x] `POST /auth/logout` deletes the session. `GET /auth/me` returns the current user.
- [x] `requireAuth` middleware: read the cookie, load a valid session, and put the user on `res.locals.user`. Otherwise return 401.
- [x] `requireRole('admin')` middleware: returns 403 for editors. Apply it to `DELETE`.
- [x] Fill in `created_by` on campaigns and versions from the logged-in user.
- [x] Front-end work (small):
  - A login page in the admin app
  - Redirect to it when any API call returns 401
  - A logout button

- [x] Results and extras from Phase 9:
  - **Passwords:** argon2id with OWASP's minimum written out explicitly (19 MiB, t=2, p=1), not left to library defaults. Rules on creation: 12–128 characters. `npm run user:create` takes the password from a hidden prompt or stdin, never the command line.
  - **Sessions:** 256-bit random token in the cookie; only its **SHA-256** in `sessions.id` (`CHAR(64) ascii_bin`). Expiry is set and checked with the database clock (12 h, `SESSION_TTL_HOURS`). Logout deletes the row, so a copied cookie dies at once. Re-login **rotates** the session (no session fixation). Deleting a user cascades to their sessions.
  - **Cookie:** `HttpOnly; SameSite=Lax; Path=/`, plus `Secure` and the `__Host-` name prefix in production.
  - **No account enumeration:** identical 401 body for unknown email and wrong password, **and similar timing** (a dummy argon2 check runs for unknown emails). A test compares the median response times.
  - **Brute force:** 5 *failed* logins per 15 min per IP (`skipSuccessfulRequests`).
  - **CSRF:** `SameSite=Lax` isn't enough here. Cookies ignore ports, so the storefront (`localhost:5174`) is the *same site* as the admin. Writes therefore also check `Origin` against a new `ADMIN_ORIGINS` (admin only), separate from `CORS_ORIGINS`, which includes the storefront. Login is covered too (login CSRF).
  - `created_by` is recorded on campaigns and on each new version. The versions page shows the creator's email.
  - **Front end:** login page (with an open-redirect-safe `?next=`), a `RequireAuth` route wrapper, any 401 redirects to login, account menu with logout, Delete hidden for editors.
  - `npm run smoke` now checks the anonymous 401, logs in through the proxy, and checks that logout kills the cookie.
  - **170 tests** (34 new in `tests/auth.test.ts`). Existing endpoint tests log in through a helper that inserts a session directly (fast). Ten planted security bugs were each caught. Coverage rose (branches 86.5% → 89.5%) and thresholds were ratcheted up.
  - **Later:** expired sessions are cleaned per user at login only; a periodic `DELETE ... WHERE expires_at < now` job belongs with deployment (Phase 10). The rate limit is per process (Redis with several instances).

**Done when**

- [x] `/admin/*` without a cookie returns 401. Editors get 403 on delete.
- [x] The `users` table contains no plain-text passwords.
- [x] There are tests for all of the above.

---

## Phase 10: Production readiness and deployment (2–3 days)

**Goal:** the API can be built, shipped and run anywhere.

**Tasks**

- [x] **Production build.** `@nordcart/shared` exports raw TypeScript (`"main": "./src/index.ts"`), which plain `node` can't run.
  - Bundle the API with `tsup` or `esbuild` into `dist/server.js`. The bundle includes the shared package.
  - Add `"build"` and `"start": "node dist/server.js"` scripts.
- [x] **Dockerfile** (multi-stage):
  - Build stage: install dependencies and build.
  - Runtime stage: production dependencies only, run as a non-root `node` user, `NODE_ENV=production`.
  - Add a `HEALTHCHECK` on `/health/live`.
- [x] **docker-compose**: MySQL 8.4 (with a healthcheck), plus a one-off `migrate` service, plus the API. The API starts only after MySQL is healthy and migrations have finished.
- [x] **Pagination** on `GET /admin/campaigns` (`?limit=20&cursor=...`). Explain cursor vs offset pagination.
- [x] **Request timeouts**: set `server.requestTimeout` and `server.headersTimeout`.
- [x] **CI**: a GitHub Actions workflow that starts a MySQL service container, then runs migrate, typecheck and tests on every push.
- [x] **Backups:**
  - `mysqldump --single-transaction nordcart_dev > backup.sql`
  - Practice restoring into a new database. A backup you've never restored isn't a backup.
- [ ] **Deploy** (optional): Railway, Render or Fly.io for the API, with a managed MySQL. Put secrets in the platform's secret store, never in the repo. *(Not done: written up as steps in `docs/DEPLOY.md`.)*

- [x] Results and extras from Phase 10:
  - **Build:** esbuild bundles 4 entry points (server, migrate, create-user, cleanup-sessions) with `@nordcart/shared` inlined and npm packages external, plus source maps. The migrations folder is now found from `src/` or `dist/`.
  - **Image:** multi-stage; `npm ci --ignore-scripts`; production stage has 107 packages and no dev tools; non-root `node`; exec-form CMD (SIGTERM reaches Node); `HEALTHCHECK` on **`/health/ready`** (not `/live`: Compose uses health for start-up order, so it should include the database). Rehearsed without Docker; the production bundle passed the full smoke test in `NODE_ENV=production`.
  - **Compose:** `mysql` (TCP healthcheck, no published port) → `migrate` (must exit 0) → `api` (127.0.0.1 only). Only `migrate` gets the migrator password. `docker/init-env.sh` generates passwords; the init script validates them before building SQL. New `DB_ALLOW_PLAINTEXT` = explicit opt-out of "TLS in production" for a private network.
  - **Pagination:** keyset on `(created_at, id)` with the public `campaignId` as the cursor (`?limit=&after=`), next page in a `Link` header, body unchanged. `EXPLAIN ANALYZE` on 20k rows: 0.40 ms / 51 rows at row 15,000, vs 90.1 ms / 15,051 rows with OFFSET. Admin uses `useInfiniteQuery` + "Load more".
  - **Request timeouts:** already set in Phase 3 (`headersTimeout` 15 s, `requestTimeout` 30 s).
  - **Session cleanup:** `npm run sessions:cleanup` deletes expired sessions in batches of 1,000 (the open item from Phase 9).
  - **Dependency audit (6 → 1 advisories), and three bugs in our own code:**
    - Express 4 was hidden in the tree via `express-rate-limit`'s peer dependency → `overrides` + `npm dedupe`.
    - Open redirect in `safeNext()` (`/\evil.com`) → resolve with `new URL()` and compare origins. `react-router-dom` → 7.18.7.
    - zod 3 array DoS, measured at ~320 MB heap per 1 MB request, which through HTTP became a **500** (`push(...spread)` stack overflow) → 256 KB body limit, `maxLengthFirst` (length checked before elements; `MAX_BLOCKS = 30`), at most 20 reported issues. Now 413/400 in ~35 ms. zod 3 stays flagged: accepted risk, zod 4 is a follow-up.
  - **CI:** `test` job (Node 22 + 24, MySQL 8.4 service, generated masked passwords, typecheck + coverage + build); `docker` job (compose up, non-root check, smoke test against the container, cleanup job, idempotent migrate, backup/restore drill, graceful stop). Runs with `pipefail`.
  - **Backups:** the drill's first restore **failed** (`LOCK TABLES` needs a privilege the migrator doesn't have) and left a half-restored database. Fixed with `--skip-add-locks`; all 5 tables matched by `CHECKSUM TABLE`. Runbook in `docs/DEPLOY.md`.
  - **186 tests** (16 new); coverage 96.0 / 89.7 / 98.8 / 97.1 %; thresholds ratcheted up to 96 / 89 / 98 / 97.

**Done when**

- [x] `docker compose up` on a clean machine brings up a working, migrated API. *(CI's `docker` job: mysql → migrate → api all healthy, 11/11 smoke steps against the container, 246 MB image.)*
- [x] CI is green on GitHub. *(Green on the third run. The first two found real problems: tests depending on a local `.env.test`, and `set -u` in a sourced MySQL init script.)*

---

## Interview preparation

### 30-second pitch

> "NordCart Studio is a campaign management platform. Marketers build landing pages from blocks in a React admin, publish versioned snapshots, and a storefront renders whichever campaign is currently active.
> I built the backend in Node.js, Express 5 and TypeScript on MySQL. It uses a layered architecture with versioned SQL migrations and least-privilege database users. Writes are transactional, with row-level locking, so concurrent edits can't corrupt version history. The database itself enforces one draft per campaign and unique version numbers.
> The block config is validated with Zod schemas shared between the front end and back end. It also has session auth with roles, structured logging with request IDs, graceful shutdown, and integration tests including concurrency tests, running in CI."

### Design decisions you must be able to defend

| Decision | Why | Trade-off |
|---|---|---|
| Separate `campaigns` and `campaign_versions` tables | Campaign data isn't repeated per version; version history is clean | One extra join |
| Internal `BIGINT` id + public UUID | Fast joins and small indexes; ids can't be guessed or enumerated | Two id columns |
| Generated column + `UNIQUE` for "one draft" | The database enforces the rule even if the code has a bug | Less obvious to readers, so comment it |
| `SELECT ... FOR UPDATE` on the campaign row | Serializes writes per campaign; no duplicate versions | Concurrent writes to the same campaign wait |
| Promote the draft in place on publish | One statement, version numbers stay stable | None worth worrying about |
| Soft delete | Audit trail; recovery from mistakes | Every query must filter `deleted_at IS NULL` |
| `config_json` as a JSON column | Flexible block structure; validated by a shared Zod schema | Can't easily query inside blocks |
| Migrations as a separate step | Safe with many instances; the app user has no DDL rights | One more deploy step |
| Sessions instead of JWT | Easy to revoke; `httpOnly` cookies are safe from XSS token theft | Needs a database lookup per request |

### Questions to practise answering

1. What is a connection pool? What happens when it's exhausted?
2. How do you prevent SQL injection? Why is `execute` safer than building strings?
3. Walk me through what happens when two users publish the same campaign at the same time.
4. What's the difference between a `UNIQUE` index and a normal index? Explain the leftmost-prefix rule.
5. Why store times in UTC? Why `DATETIME(3)` instead of `TIMESTAMP`?
6. How does Express find your error handler? What changed in Express 5?
7. What does graceful shutdown mean, and why does it matter with Kubernetes or Docker?
8. How would you scale this to many API instances? Which parts are already safe, and which aren't (for example the in-memory rate limiter)?
9. How do you change the database schema with zero downtime?
10. Liveness vs readiness: what's the difference, and what does each one check?

---

## Learning resources

- **Node.js:** the official docs (nodejs.org/docs): Event loop, Modules, Process signals
- **Express 5:** expressjs.com: "Using middleware", "Error handling", "Migrating to Express 5"
- **mysql2:** the README and documentation on GitHub (sidorares/node-mysql2): pools, prepared statements, the promise API
- **MySQL Reference Manual (8.4 / 9.x):** "InnoDB Locking", "Transaction Isolation Levels", "CREATE INDEX", "Generated Columns", "CHECK Constraints"
- **use-the-index-luke.com:** the best free guide to SQL indexing
- **zod:** zod.dev
- **Practice:** write every query in the `mysql` CLI first and run `EXPLAIN` on it, then move it into code

## Rough timeline

About 3–4 weeks part-time.

| Week | Phases |
|---|---|
| 1 | 0, 1, 2 |
| 2 | 3, 4, 5 |
| 3 | 6, 7, 8 |
| 4 | 9, 10, interview practice |
