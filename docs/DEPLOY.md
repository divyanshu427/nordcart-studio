# Deploying the NordCart API

How to build, run, configure, back up and upgrade `services/api-v2` in production.
CI (`.github/workflows/ci.yml`, job `docker`) runs the start-up, user creation, session cleanup, backup and restore commands below on every push. Upgrades and the platform section are not exercised by CI.

## What gets shipped

| Artifact | Built by | Contains |
|---|---|---|
| `dist/*.js` | `npm run build -w services/api-v2` (esbuild) | The API, the migration runner, `create-user`, `cleanup-sessions`. `@nordcart/shared` is bundled in. |
| Docker image | `Dockerfile` (repo root) | `node:24-bookworm-slim` + production dependencies + `dist/` + `migrations/`. Runs as user `node`. |
| The stack | `compose.yaml` | MySQL 8.4 → one-off `migrate` → `api` |

## Run it with Docker Compose (one server)

```bash
sh docker/init-env.sh                          # once: .env with random passwords (mode 600, git-ignored)
docker compose up -d --build --wait            # mysql healthy → migrate exits 0 → api healthy
printf '%s\n' "$PASSWORD" | docker compose exec -T api \
  node dist/create-user.js --email you@example.com --role admin   # password via stdin, never argv
curl -s localhost:4001/health/ready            # {"status":"ready","checks":{"database":"ok"}}
docker compose logs -f api                     # JSON logs, one line per request
```

- MySQL has **no published port**. Only containers on the compose network can reach it.
- The API is published on **127.0.0.1:4001** only. Put a TLS-terminating reverse proxy (Caddy, nginx, a cloud load balancer) in front, and set `TRUST_PROXY=1` so rate limiting sees real client IPs.
- `docker compose down` keeps the data volume. `down -v` **deletes the database**.
- `docker/mysql-init/` runs **only on an empty volume**. If the first start fails partway (for example `migrate` says "Access denied" because the users were never created), a restart will *not* retry it. On a fresh install, run `docker compose down -v` and start again.

## Configuration

All settings are environment variables, validated at start-up (`src/config/env.ts`). A bad value stops the process with a message naming the variable, never its value.

| Variable | Production value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | JSON logs; `Secure` + `__Host-` session cookie; TLS rule below |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | your database | |
| `DB_USER`, `DB_PASSWORD` | the **app** user (DML only) | the API can't `CREATE`/`ALTER`/`DROP` |
| `MIGRATOR_USER`, `MIGRATOR_PASSWORD` | the **migrator** user (DDL) | give these to the migrate job **only**, never to the API |
| `DB_SSL` | `true` for any database across a network | verifies the server certificate (`rejectUnauthorized: true`) |
| `DB_ALLOW_PLAINTEXT` | `true` **only** on a private network on one host (compose) | explicit opt-out of the TLS rule |
| `ADMIN_ORIGINS` | the admin app's URL | origins allowed to log in and write (CSRF defence) |
| `CORS_ORIGINS` | admin + storefront URLs | origins allowed to *read* from a browser |
| `TRUST_PROXY` | `1` behind one proxy | otherwise every client looks like the proxy |
| `SESSION_TTL_HOURS` | `12` | absolute session lifetime |

**TLS to the database.** In production, a non-loopback `DB_HOST` *requires* `DB_SSL=true` (or the explicit `DB_ALLOW_PLAINTEXT=true`). Managed databases (RDS, Cloud SQL, Azure) often use their own certificate authority. Add it with Node's standard variable `NODE_EXTRA_CA_CERTS=/path/to/ca-bundle.pem` instead of ever turning verification off. *(Not covered by CI: CI uses the compose network.)*

**Secrets.** On a platform (Render, Railway, Fly.io, Kubernetes), put the passwords in its secret store. Never put them in the image, the repo or a command line. `.dockerignore` keeps every `.env` out of the build context.

## Operations

### Upgrading (and rolling back)

```bash
git pull && docker compose up -d --build --wait
```

Compose rebuilds the image and runs `migrate` (one at a time, thanks to a MySQL `GET_LOCK`). The API container is replaced only after `migrate` **exits 0** (`depends_on: service_completed_successfully`).

If a migration fails, stop and look. MySQL DDL **auto-commits and can't be rolled back**, so a file can be half-applied. Check the schema by hand before you retry (the runner prints this warning).

Migrations only go forward. For a zero-downtime change, use **expand → migrate code → contract**: add the new column (old code ignores it), deploy code that uses it, and drop the old column in a *later* release. Rolling back the *code* is then always safe.

### Expired sessions

Logins clean up that user's expired sessions. Everything else needs a periodic job, for example cron every hour:

```bash
docker compose exec -T api node dist/cleanup-sessions.js   # deletes in batches of 1,000; logs {"removed": n}
```

It runs inside the `api` container with the app user's DML rights. It needs nothing more.

### Backups

```bash
mkdir -p backups && umask 077
docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot \
  --single-transaction --skip-add-locks --no-tablespaces --hex-blob nordcart' \
  | gzip > "backups/nordcart-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
```

| Flag | Why |
|---|---|
| `--single-transaction` | a consistent snapshot of all InnoDB tables **without locking** them: the API keeps working |
| `--skip-add-locks` | no `LOCK TABLES` in the file, so a least-privilege user can restore it (found in the Phase 10 drill) |
| `--no-tablespaces` | doesn't need the `PROCESS` privilege |
| `--hex-blob` | binary data survives any character-set conversion |

- The password stays inside the container (`MYSQL_PWD` from the container's own environment).
- A dump contains **password hashes and session hashes**. Store it encrypted, with access control, off the server.
- Nightly dumps lose up to a day of writes. For a smaller loss window, also keep the **binary log** (point-in-time recovery) or use a managed database's automated backups.

### Restore drill (do it before you need it)

Restore into a **new** database, never over the live one. A failed restore leaves a half-written database (the Phase 10 drill proved it).

```bash
sql() { docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N "$@"' sh "$@"; }
sql -e 'CREATE DATABASE nordcart_restore'
gunzip -c backups/nordcart-<time>.sql.gz | sql nordcart_restore
for t in users campaigns campaign_versions sessions schema_migrations; do
  echo "$t $(sql -e "CHECKSUM TABLE nordcart.$t" | cut -f2) $(sql -e "CHECKSUM TABLE nordcart_restore.$t" | cut -f2)"
done   # the two numbers must be equal (on a quiet database)
```

To actually recover: stop the API, restore into a new database, point `DB_NAME` at it, and start the API again. Then rename or drop the old database.

## Deploying to a platform (optional, not done here)

Render, Railway and Fly.io can all build this `Dockerfile` directly.

1. A managed MySQL 8.4: create the app and migrator users with the grants from `docker/mysql-init/01-users.sh`. Set `DB_SSL=true`.
2. A web service from the Dockerfile. The health check path is `/health/ready`.
3. A **release / pre-deploy command** `node dist/migrate.js`, with the migrator credentials available to that step only.
4. A scheduled job running `node dist/cleanup-sessions.js`.
5. Set `ADMIN_ORIGINS`, `CORS_ORIGINS` and `TRUST_PROXY` to the real URLs and proxy count.
