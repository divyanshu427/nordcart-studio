# NordCart Studio: Learning Notes

These notes explain **everything that was built in this project and why**, phase by phase, so you can study it later and explain it in interviews.

The build plan itself (what to do) is in [`BACKEND_PLAN.md`](../../BACKEND_PLAN.md). These notes cover the *why* and the *how*.

## How to study from these notes

For each phase:

1. **Read the phase file top to bottom.** Every concept is explained with the actual code or command from this project.
2. **Do the "Try it yourself" exercises.** Break things on purpose and see what happens. That's how it sticks.
3. **Answer the self-check questions out loud** before opening the answers. If you can't explain it simply, re-read that section.
4. **Practise the interview answers** until you can say them without reading.

## Phases

| Phase | Notes | Status |
|---|---|---|
| 0 | [Project setup: git, npm, workspaces, TypeScript](phase-0-setup.md) | Done |
| 1 | [MySQL databases, users and privileges](phase-1-mysql-setup.md) | Done |
| 2 | [Schema design and migrations](phase-2-schema-migrations.md) | Done |
| 3 | [Express skeleton: logging, errors, health checks, shutdown](phase-3-express-skeleton.md) | Done |
| 4 | [Database layer: transactions, deadlocks, error mapping](phase-4-database-layer.md) | Done |
| 5 | [Read endpoints: layers, API contract, query performance](phase-5-read-endpoints.md) | Done |
| 6 | [Write endpoints: transactions, locking, concurrency](phase-6-write-endpoints.md) | Done |
| 7 | [Connecting the front ends: proxy, env vars, smoke test, root password](phase-7-connect-frontends.md) | Done |
| 8 | [Automated tests: coverage, error contract, test design](phase-8-automated-tests.md) | Done |
| 9 | [Authentication and authorization: argon2, sessions, cookies, CSRF](phase-9-auth.md) | Done |
| 10 | [Production: build, Docker, CI, pagination, backups, a security audit](phase-10-production.md) | Done |

## Glossary

Short definitions of every term used in the notes. New terms are added as each phase is written.

| Term | Meaning | First seen |
|---|---|---|
| **Repository (repo)** | A folder whose full change history is tracked by git | Phase 0 |
| **Commit** | A saved snapshot of the project, with a message saying what changed and why | Phase 0 |
| **Branch** | A separate line of work. You change things on a branch, then merge it into `main` when finished. | Phase 0 |
| **`.gitignore`** | A list of files git should never track (dependencies, build output, secrets) | Phase 0 |
| **npm** | Node's package manager: downloads libraries and runs project scripts | Phase 0 |
| **Package** | A reusable library (e.g. `express`), or your own project, described by a `package.json` | Phase 0 |
| **Dependency** | A package your code needs while it runs in production | Phase 0 |
| **Dev dependency** | A package only needed while developing (compilers, test tools) | Phase 0 |
| **Semantic versioning (semver)** | Version numbers as `MAJOR.MINOR.PATCH`. A MAJOR bump may break your code. | Phase 0 |
| **Lockfile** | `package-lock.json`: the exact version of every installed package, so all machines match | Phase 0 |
| **Monorepo** | One repository holding several related projects (here: admin, storefront, api, shared) | Phase 0 |
| **Workspace** | One project inside an npm monorepo. Workspaces can import each other by name. | Phase 0 |
| **ESM (ES modules)** | Modern JavaScript `import`/`export` syntax, enabled by `"type": "module"` | Phase 0 |
| **TypeScript** | JavaScript with types. Mistakes are caught before the code runs. | Phase 0 |
| **Type check** | Running `tsc` to find type errors without running the code | Phase 0 |
| **tsx** | A tool that runs `.ts` files directly by removing the types. It does **not** type-check. | Phase 0 |
| **Environment variable** | A setting given to a program from outside its code (e.g. a database password) | Phase 0 |
| **Supply-chain attack** | Malicious code delivered through a package you installed | Phase 0 |
| **MySQL server** | The running MySQL program. One server holds many databases. | Phase 1 |
| **Database / schema** | A named container of tables inside the server (e.g. `nordcart_dev`) | Phase 1 |
| **User account** | A MySQL login, written `'name'@'host'`. The host limits where it may connect from. | Phase 1 |
| **Privilege / GRANT** | A permission given to an account (e.g. `SELECT` on `nordcart_dev.*`) | Phase 1 |
| **Principle of least privilege** | Give each account only the permissions it needs, to limit damage if it's compromised | Phase 1 |
| **Blast radius** | How much damage one compromised component can do | Phase 1 |
| **DDL** | Data Definition Language: `CREATE`, `ALTER`, `DROP` (changes structure) | Phase 1 |
| **DML** | Data Manipulation Language: `SELECT`, `INSERT`, `UPDATE`, `DELETE` (changes rows) | Phase 1 |
| **Character set** | Which characters can be stored. `utf8mb4` = all Unicode, including emoji. | Phase 1 |
| **Collation** | The rules for comparing and sorting text (`_ci` = case-insensitive, `_ai` = accent-insensitive) | Phase 1 |
| **SQL injection** | An attack where user input gets run as SQL. Prevented with placeholders (Phase 4). | Phase 1 |
| **TLS** | Encryption for network connections (the "S" in HTTPS). Needed when the database is on another machine. | Phase 1 |
| **`caching_sha2_password`** | MySQL 8+'s default secure login method. The client library must support it (mysql2 does). | Phase 1 |
| **Negative testing** | Testing that things which *should* fail really do fail | Phase 1 |
| **Schema** | The structure of the database: tables, columns, keys, constraints. (MySQL also uses "schema" to mean a database.) | Phase 2 |
| **Normalization** | Storing each fact once, in the table it belongs to, so data can't contradict itself | Phase 2 |
| **Primary key** | A row's unique, never-NULL identity. In InnoDB, rows are stored in primary key order. | Phase 2 |
| **Foreign key** | A column whose value must exist in another table. `ON DELETE` decides what happens when the parent is deleted. | Phase 2 |
| **Unique key** | An index that also forbids duplicate values | Phase 2 |
| **Index (B-tree)** | A sorted lookup structure that avoids reading every row | Phase 2 |
| **Composite index** | An index over several columns, sorted by the first, then the second, ... | Phase 2 |
| **Leftmost-prefix rule** | A composite index on (a, b) helps queries on `a` or `a+b`, but not `b` alone | Phase 2 |
| **Full table scan** | Reading every row because no index fits (`type=ALL` in `EXPLAIN`) | Phase 2 |
| **`EXPLAIN`** | Shows how MySQL will run a query, including which index it uses | Phase 2 |
| **CHECK constraint** | A rule about values the database enforces (e.g. `ends_at > starts_at`) | Phase 2 |
| **Generated column** | A column MySQL computes from other columns (e.g. `draft_guard`) | Phase 2 |
| **Soft delete** | Marking a row deleted (`deleted_at`) instead of removing it | Phase 2 |
| **Enumeration attack** | Guessing ids one by one (1, 2, 3...) to find data. Prevented by random public ids. | Phase 2 |
| **Migration** | A numbered file describing one schema change, applied in order on every environment | Phase 2 |
| **Checksum (SHA-256)** | A fingerprint of a file's contents. Any edit changes it. | Phase 2 |
| **Named lock (`GET_LOCK`)** | A MySQL lock on a name, so only one connection runs a critical section at a time | Phase 2 |
| **Idempotent** | Running it many times has the same effect as running it once | Phase 2 |
| **Seed data** | Demo or sample rows inserted for development | Phase 2 |
| **Fail fast** | Crash immediately with a clear error when something is wrong (e.g. bad config) instead of failing later | Phase 2 |
| **Defense in depth** | Several independent layers of protection (Zod in the app + constraints in the database) | Phase 2 |
| **Race condition** | A bug where the result depends on the timing of two simultaneous operations | Phase 2 |
| **Transaction** | A group of statements that succeed or fail together (`COMMIT` / `ROLLBACK`) | Phase 2 |
| **Middleware** | A function `(req, res, next)` that runs for each request, in registration order | Phase 3 |
| **Error middleware** | Express middleware with 4 parameters `(err, req, res, next)` that handles errors | Phase 3 |
| **Dependency injection** | Passing a component what it needs (e.g. a database ping) instead of it importing it, so tests can pass fakes | Phase 3 |
| **Structured logging** | Logs as JSON objects with fields, not free text, so they can be searched | Phase 3 |
| **Log level** | Severity of a log line: fatal, error, warn, info, debug, trace | Phase 3 |
| **Request id / correlation id** | A unique id attached to one request's response and all its log lines | Phase 3 |
| **Log injection** | Putting fake or garbage content into logs through user-controlled values | Phase 3 |
| **Redaction** | Replacing sensitive fields (passwords, cookies) before logging | Phase 3 |
| **CORS / same-origin policy** | Browser rules for which websites' JavaScript may read another site's responses. Not authentication. | Phase 3 |
| **Security headers (helmet)** | Response headers that turn on browser protections (nosniff, HSTS, frame blocking) | Phase 3 |
| **Rate limiting** | Capping how many requests a client may make per time window (HTTP 429 when exceeded) | Phase 3 |
| **Slowloris** | An attack that ties up a server with many very slow connections. Prevented by timeouts. | Phase 3 |
| **Liveness probe** | "Is the process alive?" If it fails, the platform restarts it. | Phase 3 |
| **Readiness probe** | "Can it serve traffic now?" If it fails, the platform stops routing traffic to it. | Phase 3 |
| **Connection pool** | A set of open database connections lent out per query, instead of connecting per request | Phase 3 |
| **Exponential backoff** | Retrying with doubling waits (1 s, 2 s, 4 s...) | Phase 3 |
| **SIGTERM / SIGINT** | Signals asking a process to stop: SIGTERM from platforms, SIGINT from Ctrl+C | Phase 3 |
| **Graceful shutdown** | Stop taking new work, finish in-flight work, close resources, then exit | Phase 3 |
| **Fake (test double)** | A stand-in for a real dependency in tests (e.g. a database ping that always fails) | Phase 3 |
| **supertest** | A library that sends HTTP requests to an Express app in memory, for tests | Phase 3 |
| **Threat model** | What attackers could realistically do in a given setup. The same option can be safe locally and unsafe across a network. | Phase 3 |
| **ACID** | Atomicity, Consistency, Isolation, Durability: the guarantees of a transaction | Phase 4 |
| **Commit / rollback** | Make a transaction's changes permanent / undo all of them | Phase 4 |
| **Connection leak** | Borrowing a pool connection and never returning it. Eventually the pool is empty and the app freezes. | Phase 4 |
| **Isolation level** | How much concurrent transactions can see of each other. InnoDB default: REPEATABLE READ. | Phase 4 |
| **Locking read (`FOR UPDATE`)** | A SELECT that locks the rows it reads until the transaction ends | Phase 4 |
| **Deadlock** | Two transactions each waiting for a lock the other holds. InnoDB aborts one (error 1213). | Phase 4 |
| **Jitter** | A random delay added to retries, so competing clients don't retry in lockstep | Phase 4 |
| **Prepared statement** | SQL sent and parsed once, with values sent separately (`execute()`). Immune to injection. | Phase 4 |
| **Placeholder (`?`)** | Marks where a value goes in SQL. The value is never treated as SQL code. | Phase 4 |
| **`Queryable`** | Our type for "the pool or one connection", so repository functions work in and out of transactions | Phase 4 |
| **Error mapping** | Translating low-level errors (MySQL codes) into API errors (409, 400, 503) | Phase 4 |
| **503 Service Unavailable** | A dependency is down or overloaded. Not a bug; retry later. | Phase 4 |
| **Integration test** | A test that runs our code against real external systems (here, MySQL) | Phase 4 |
| **Mutation testing** | Deliberately breaking code to check that the tests catch it | Phase 4 |
| **Layered architecture** | Splitting code into routes, controllers, services, repositories and mappers, each with one job | Phase 5 |
| **Controller** | Translates HTTP (req/res) to service calls and back | Phase 5 |
| **Service** | Business rules; knows nothing about HTTP | Phase 5 |
| **Repository** | The only place SQL lives | Phase 5 |
| **Mapper** | Converts database rows (snake_case, internal ids) into API objects (camelCase, public ids) | Phase 5 |
| **Composition root** | The one place where real dependencies are created and wired together (`server.ts` → `createApp`) | Phase 5 |
| **API contract** | The exact request and response shapes clients depend on | Phase 5 |
| **Correlated subquery** | A subquery that refers to the outer row, so it runs once per outer row | Phase 5 |
| **Window function** | `ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...)`: computes values across related rows without grouping them | Phase 5 |
| **Recursive CTE** | `WITH RECURSIVE`: a query that builds rows from itself, e.g. to generate test data | Phase 5 |
| **`EXPLAIN ANALYZE`** | Runs a query and shows the plan with real times, row counts and loops | Phase 5 |
| **Covering index** | An index that contains every column a query needs, so the table itself isn't read | Phase 5 |
| **Tie-breaker** | An extra `ORDER BY` column (e.g. `id`) that makes the order stable when values are equal | Phase 5 |
| **Inclusive / exclusive bound** | Whether the boundary moment itself counts (start: inclusive, end: exclusive) | Phase 5 |
| **Injectable clock** | Passing "now" in from outside so tests can control time | Phase 5 |
| **`Cache-Control`** | An HTTP header telling browsers and CDNs whether and how long to reuse a response | Phase 5 |
| **Race condition** | A bug whose outcome depends on the timing of two concurrent operations | Phase 6 |
| **Check-then-act** | Read a value, decide, then write: a race unless the read and write are protected together | Phase 6 |
| **Lost update** | Two people edit the same thing; the second save silently overwrites the first | Phase 6 |
| **Pessimistic locking** | Lock first (`SELECT ... FOR UPDATE`) so others wait; assumes conflicts are likely | Phase 6 |
| **Optimistic locking** | No lock; each write says which version it started from and fails if it changed (`If-Match`, a version column) | Phase 6 |
| **`SELECT ... FOR UPDATE`** | A locking read: locks the rows it returns until the transaction ends, and always reads the latest committed data | Phase 6 |
| **Consistent read / snapshot** | A plain `SELECT` in REPEATABLE READ sees the database as of the transaction's FIRST plain read | Phase 6 |
| **REPEATABLE READ** | InnoDB's default isolation level: plain reads in one transaction all see the same snapshot | Phase 6 |
| **Idempotency** | Doing an operation twice has the same effect as doing it once | Phase 6 |
| **Idempotency key** | A client-chosen id sent with a request so the server can recognise and ignore retries | Phase 6 |
| **Defence in depth** | Several independent safeguards (lock, SQL guard, unique key) so one mistake isn't fatal | Phase 6 |
| **Trigger** | SQL that MySQL runs automatically on INSERT/UPDATE/DELETE; needs SUPER when binary logging is on | Phase 6 |
| **Binary log (binlog)** | MySQL's log of every change, used for replication and point-in-time recovery | Phase 6 |
| **Dev-server proxy** | The front end's dev server forwards API paths to the backend, so the browser sees one origin (no CORS) | Phase 7 |
| **Reverse proxy** | A server (nginx, a load balancer) in front of the app that forwards requests to it; the production version of the dev proxy | Phase 7 |
| **Build-time env variable** | A value baked into the front-end bundle when it's built (`VITE_*`); public, never secret | Phase 7 |
| **Smoke test** | A fast, broad, shallow check that the main path works on the real running system | Phase 7 |
| **Baseline** | The state before a change (typecheck/test results), so you know which problems were already there | Phase 7 |
| **`umask`** | Default permissions for new files; `umask 077` makes them readable only by you | Phase 7 |
| **Unit test** | Tests one piece of logic in isolation, with fakes for its dependencies (no database, no network) | Phase 8 |
| **Integration test** | Tests pieces working together with real dependencies (here: Express + real MySQL) | Phase 8 |
| **Test pyramid** | Many fast unit tests, fewer integration tests, a few end-to-end/smoke tests | Phase 8 |
| **Test double / fake** | A stand-in for a real dependency (a fake pool, a fake sleep) so a test controls it | Phase 8 |
| **Test isolation** | Each test sets up its own data and doesn't depend on other tests or their order | Phase 8 |
| **Code coverage** | Which lines/branches the tests executed. Shows untested code, but not whether tests check the right things | Phase 8 |
| **Branch coverage** | Whether each side of every `if`/`??`/`?:` was executed | Phase 8 |
| **Coverage threshold** | A minimum coverage that makes the test run fail if it drops | Phase 8 |
| **Mutation testing** | Planting small bugs to check that some test fails; measures test *quality* | Phase 8 |
| **Git hook** | A script git runs at a moment like pre-commit; can block the action | Phase 8 |
| **Authentication** | Proving who you are (login) | Phase 9 |
| **Authorization** | Deciding what you may do (roles) | Phase 9 |
| **401 vs 403** | 401: "we don't know who you are" (log in). 403: "we know, and the answer is no" | Phase 9 |
| **argon2id** | A slow, memory-hard password hashing algorithm; the current first recommendation | Phase 9 |
| **Salt** | Random data mixed into each password hash, so equal passwords get different hashes | Phase 9 |
| **Session** | Server-side record of a login, found via a random token in a cookie | Phase 9 |
| **JWT** | A signed token carrying the user's data itself; no server lookup, but hard to revoke | Phase 9 |
| **`httpOnly` cookie** | A cookie JavaScript can't read, so XSS can't steal it | Phase 9 |
| **`SameSite`** | Cookie attribute controlling whether it's sent on requests from other sites (`Lax`: not on cross-site POSTs) | Phase 9 |
| **Site vs origin** | Origin = scheme + host + **port**. Site = scheme + registrable domain (no port) | Phase 9 |
| **CSRF** | Cross-site request forgery: another page makes your browser send an authenticated request | Phase 9 |
| **Account enumeration** | Learning which emails have accounts from different messages or response times | Phase 9 |
| **Session fixation** | An attacker plants a session id before you log in; prevented by issuing a new one at login | Phase 9 |
| **Open redirect** | Redirecting to a URL taken from the request; must be limited to your own paths | Phase 9 |
| **Bundle** | One JavaScript file built from many source files (here with esbuild), runnable by plain `node` | Phase 10 |
| **Source map** | A file mapping bundled code back to the original source lines, so stack traces stay readable | Phase 10 |
| **Container image** | A frozen file system plus a start command; runs the same on every machine | Phase 10 |
| **Multi-stage build** | A Dockerfile that builds in one stage and copies only the result into a small final stage | Phase 10 |
| **Layer cache** | Docker reuses a build step's result until its inputs change; copy manifests before source | Phase 10 |
| **Healthcheck** | A command the container runtime runs repeatedly to decide whether a container is healthy | Phase 10 |
| **PID 1** | The first process in a container; it must handle signals itself (exec-form `CMD`) | Phase 10 |
| **Docker Compose** | A file describing several containers, their settings and their start-up order | Phase 10 |
| **Peer dependency** | A package a library expects *you* to install (e.g. a plugin's host framework) | Phase 10 |
| **npm overrides** | Forces one version of a package everywhere in the dependency tree | Phase 10 |
| **Offset pagination** | `LIMIT n OFFSET k`: reads and throws away `k` rows; rows shift when data changes | Phase 10 |
| **Keyset (cursor) pagination** | "Continue after this sort key": uses the index, constant cost, no duplicates | Phase 10 |
| **`Link` header** | Standard HTTP header (RFC 8288) carrying related URLs, e.g. `rel="next"` | Phase 10 |
| **Denial of service (DoS)** | Making a service unavailable, e.g. with requests that cost far more to handle than to send | Phase 10 |
| **Accepted risk** | A known issue deliberately left in place, written down with its mitigations and a follow-up | Phase 10 |
| **CI (continuous integration)** | Every push is built and tested automatically on a clean machine | Phase 10 |
| **`pipefail`** | Shell option: a pipeline fails if *any* command in it fails, not just the last | Phase 10 |
| **`mysqldump --single-transaction`** | A consistent backup of InnoDB tables without locking them | Phase 10 |
| **Restore drill** | Actually restoring a backup (into a new database) to prove it works | Phase 10 |
| **RPO** | Recovery point objective: how much recent data you can afford to lose | Phase 10 |
| **Expand / contract migration** | Add new schema first, switch code, remove old schema later; keeps deploys reversible | Phase 10 |
