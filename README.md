# NordCart Studio

Campaign management system with a block-based editor, versioned publishing, and storefront rendering.
Full stack: React + Vite front ends, a Node.js/Express 5 API, and MySQL 8+.

## Services

| Service    | Port | Code                 | Description                                             |
|------------|------|----------------------|---------------------------------------------------------|
| Admin      | 5173 | `apps/admin`         | Block-based campaign editor (proxies `/admin` → API)    |
| Storefront | 5174 | `apps/storefront`    | Shows the active published campaign                     |
| API        | 4001 | `services/api-v2`    | Express 5 + TypeScript + mysql2, layered, fully tested  |
| MySQL      | 3306 | (local install)      | Databases `nordcart_dev` and `nordcart_test`            |

## Setup (first time)

**Needs:** Node.js 22+ and MySQL 8.0+ (e.g. `brew install mysql && brew services start mysql`).

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Create the databases and the two database users** (`mysql -uroot -p`). The app never uses root.

   ```sql
   CREATE DATABASE nordcart_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE DATABASE nordcart_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

   -- Runs migrations: may change table structure
   CREATE USER 'nordcart_migrator'@'localhost' IDENTIFIED BY '<password 1>';
   GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE ON nordcart_dev.*  TO 'nordcart_migrator'@'localhost';
   GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE ON nordcart_test.* TO 'nordcart_migrator'@'localhost';

   -- Used by the running API: rows only, no table changes
   CREATE USER 'nordcart_app'@'localhost' IDENTIFIED BY '<password 2>';
   GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_dev.*  TO 'nordcart_app'@'localhost';
   GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_test.* TO 'nordcart_app'@'localhost';
   ```

   Generate passwords with `openssl rand -base64 24`. Background: [docs/learning/phase-1-mysql-setup.md](docs/learning/phase-1-mysql-setup.md).

3. **Create the environment files.** Real values are never committed; only the `.env.example` files are.

   ```bash
   cp services/api-v2/.env.example services/api-v2/.env        # fill in both passwords
   cp services/api-v2/.env.example services/api-v2/.env.test   # same, but DB_NAME=nordcart_test, NODE_ENV=test
   cp apps/storefront/.env.example apps/storefront/.env.development
   chmod 600 services/api-v2/.env services/api-v2/.env.test
   ```

4. **Create the tables and some sample data**

   ```bash
   npm run db:migrate
   npm run db:seed
   ```

5. **Create your login.** You'll be asked for a password (12+ characters, not shown while typing):

   ```bash
   npm run user:create -- --email you@example.com --role admin    # or --role editor
   ```

   Admins can do everything; editors can do everything except delete. For `npm run smoke`, put an admin's email and password in `services/api-v2/.env` as `SMOKE_EMAIL` and `SMOKE_PASSWORD`.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the API, admin and storefront together (Ctrl+C stops all three) |
| `npm run smoke` | With `dev` running: replays the admin's create → save → publish → delete flow and checks the storefront |
| `npm test` | API test suite against the real `nordcart_test` database |
| `npm run test:coverage` | Tests plus a coverage report (`services/api-v2/coverage/index.html`); fails below the thresholds |
| `npm run check` | Typecheck + tests: the same thing the pre-commit hook runs |
| `npm run typecheck` | Type-checks the API and both front ends |
| `npm run db:migrate` | Applies new migrations (`services/api-v2/migrations/*.sql`) |
| `npm run db:seed` | Inserts sample campaigns (safe to run twice) |
| `npm run user:create -- --email … --role admin\|editor` | Creates a login (password asked for, stored as an argon2id hash) |
| `npm run db:reset` | Drops every table in the **dev** database, then re-runs migrations (refuses on anything not named `*_dev`/`*_test`) |
| `npm run build -w services/api-v2` | Production bundle in `services/api-v2/dist/` (plain JavaScript, `@nordcart/shared` included) |
| `npm start -w services/api-v2` | Runs the bundle with plain `node` |
| `npm run sessions:cleanup -w services/api-v2` | Deletes expired sessions in batches (run it on a schedule in production) |

**Pre-commit hook:** `npm install` enables `.githooks/pre-commit`, which blocks a commit if the typecheck or any test fails (MySQL must be running). Emergency only: `git commit --no-verify`.

**CI:** every push runs `.github/workflows/ci.yml`: tests on Node 22 and 24 against MySQL 8.4, then a Docker build of the whole stack with an end-to-end smoke test and a backup/restore drill.

## Production (Docker)

```bash
sh docker/init-env.sh                  # once: .env with random passwords
docker compose up -d --build --wait    # MySQL 8.4 → migrations → API on 127.0.0.1:4001
```

Configuration, upgrades, backups and restores: **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## API

| Method | Path | Success |
|---|---|---|
| POST | `/auth/login` | `200 { email, role }` + `httpOnly` session cookie (`401` wrong email/password, `429` after 5 failures) |
| POST | `/auth/logout` | `200`, session deleted on the server |
| GET | `/auth/me` | `200 { email, role }` or `401` |
| GET | `/admin/campaigns?limit=&after=` | `200` live campaigns, newest first, with their latest version. 50 per page (max 100); the next page's URL is in the `Link: <…>; rel="next"` header |
| GET | `/admin/campaigns/:campaignId/versions` | `200` all versions, newest first |
| POST | `/admin/campaigns` | `201` new campaign with an empty draft v1 |
| POST | `/admin/campaigns/:campaignId/draft` | `200` draft updated / `201` new draft version created |
| POST | `/admin/campaigns/:campaignId/publish` | `200` draft promoted to published (`409` if there's no draft) |
| DELETE | `/admin/campaigns/:campaignId` | `200` soft-deleted (**admins only**: `403` for editors) |
| GET | `/storefront/campaigns/active` | `200` the campaign shoppers see now, or `404` |
| GET | `/health/live`, `/health/ready` | liveness / readiness (database reachable) |

Every `/admin` route needs a login (`401` otherwise). State-changing requests from any origin other than the admin app get `403` (CSRF defence). The storefront endpoint is public.

Errors always look like `{ "error": "...", "code": "...", "details"?: [...], "requestId": "..." }`.

## Project structure

```
nordcart-studio/
  apps/
    admin/              React + Vite: schema-driven campaign editor
    storefront/         React + Vite: renders the active campaign
  services/
    api-v2/             Express API: src/ (config, db, lib, middleware, modules), migrations/, scripts/, tests/
  packages/
    shared/             Shared TypeScript types + Zod schemas (the API contract)
  docs/learning/        Study notes for every build phase
  docs/DEPLOY.md        Production runbook: configuration, upgrades, backups, restore
  docker/               MySQL init script (users + grants) and .env generator for compose
  Dockerfile            Multi-stage production image for the API
  compose.yaml          MySQL + migrations + API, in the right order
  .github/workflows/    CI: tests (Node 22 + 24) and a full Docker stack check
  archive/old-api/      The original API, kept for reference only
  BACKEND_PLAN.md       The phase-by-phase plan this backend was built from
```

## Architecture

- **Block registry:** each block type (hero, coupon, productGrid) is defined by a schema, defaults, an inspector and a renderer.
- **Versioning:** a campaign has at most one draft (enforced by a unique index). Publishing promotes the draft in place; published versions are immutable. The storefront shows each campaign's latest published version inside its schedule window.
- **Schema-driven:** the same Zod schemas validate block data in the admin editor and in the API, on save and again before publishing.
- **API layers:** routes → controller → service → repository → mapper. Writes run in transactions that lock the campaign row (`SELECT ... FOR UPDATE`), so concurrent saves and publishes stay correct.
- **Auth:** argon2id password hashes; server-side sessions in MySQL (only a SHA-256 of each token is stored) in an `httpOnly`, `SameSite=Lax` cookie; identical answers for unknown email / wrong password; login rate limit; Origin check against CSRF; `admin`/`editor` roles.
- **Production-minded:** least-privilege database users, migrations with checksums and a lock, structured JSON logs with request ids, graceful shutdown, health checks, rate limiting, security headers.
