# Phase 3: Express skeleton (logging, errors, health checks, shutdown)

**What was built:** a production-shaped Express server that has **no features yet**. Everything every endpoint will need is in place: request ids and structured logs, one consistent error format, input validation, security headers, CORS, rate limiting, health checks, a database connection pool, safe startup, graceful shutdown, and automated tests.

**Files**

| File | Purpose |
|---|---|
| `src/server.ts` | Process entry point: database check, listen, timeouts, signals, graceful shutdown |
| `src/app.ts` | Builds the Express app (middleware order, routes) **without** starting it |
| `src/lib/errors.ts` | `AppError` and its subclasses (404, 409, 429, ...) |
| `src/lib/logger.ts` | The pino logger (JSON in production, pretty in development) |
| `src/middleware/requestLogger.ts` | Request ids, plus one log line per request |
| `src/middleware/errorHandler.ts` | Turns **every** error into the standard JSON error response |
| `src/middleware/notFound.ts` | JSON 404 for unknown routes |
| `src/middleware/validate.ts` | Zod validation of params, query and body |
| `src/middleware/rateLimit.ts` | Limits requests per IP |
| `src/modules/health/health.routes.ts` | `/health`, `/health/live`, `/health/ready` |
| `src/db/pool.ts` | The MySQL connection pool (planned for Phase 4, needed now) |
| `src/config/env.ts` | Changed: `TRUST_PROXY`, and TLS required for remote databases in production |
| `src/db/connection.ts` | Changed: the fix for MySQL 9 logins after a restart (section 12) |
| `vitest.config.ts`, `tests/*.test.ts` | Test setup, plus 33 automated tests |

**Commands**

```bash
npm run dev:api2                     # from the repo root: start on http://localhost:4001, restarts on save
npm -w services/api-v2 test          # run the 33 tests
npm -w services/api-v2 run test:watch  # re-run tests on every save
```

---

## 1. The life of a request

Every request flows **top to bottom** through the middleware registered in `app.ts`, until something sends a response:

```
 HTTP request
     │
     ▼
 1. requestLogger   gives the request an id, sets the x-request-id header, starts a timer
 2. helmet          adds security headers to the response
 3. cors            adds CORS headers (or not) based on the Origin header
 4. express.json    parses the JSON body into req.body (400/413 if bad or too big)
 5. routes          /health/*  → health router
                    /admin/*   → rate limiter → (Phase 5: campaign routes)
 6. notFound        nothing matched → throws NotFoundError
 7. errorHandler    ANY error from steps 1–6 ends up here → JSON error response
     │
     ▼
 HTTP response   (requestLogger writes the log line when it finishes)
```

### What middleware is

A middleware is a function `(req, res, next) => ...`. It can:

- **do something and pass the request on** by calling `next()` (e.g. `helmet` adds headers),
- **answer the request** with `res.json(...)`, which stops the chain, or
- **report an error** by calling `next(error)` or (in Express 5) by throwing. Express then **skips** all normal middleware and jumps to the error middleware.

**Order matters:**

- `requestLogger` is first so everything after it can log with the request id.
- `express.json()` must come before routes that read `req.body`.
- `notFound` must come after all routes.
- `errorHandler` must be **last**.

Express recognises error middleware by its **four** parameters: `(err, req, res, next)`.

---

## 2. `app.ts` vs `server.ts`, and dependency injection

| `app.ts`: `createApp()` | `server.ts` |
|---|---|
| Builds the app: middleware and routes | Owns the **process**: port, timeouts, signals, shutdown |
| Never calls `listen()` | Calls `listen()` |
| Imported by **tests** | Never imported by tests |

**Why split them?** Tests can create the app and send it requests in memory (supertest), with no port, no real server and no signal handlers.

**Dependency injection:** `createApp()` doesn't import the database pool. It *receives* what it needs:

```ts
createApp({ pingDatabase: () => pingDatabase(pool), isShuttingDown: () => shuttingDown });
```

So a test can pass a **fake** that fails or hangs:

```ts
createApp({ pingDatabase: () => Promise.reject(new Error('db down')) });  // → /health/ready must answer 503
createApp({ pingDatabase: () => new Promise(() => {}), readinessTimeoutMs: 50 });  // never answers → timeout
```

You can test "the database is down" without turning off MySQL.

---

## 3. Error handling

### One error shape for the whole API

```json
{ "error": "Route not found", "code": "ROUTE_NOT_FOUND", "requestId": "f3f1c87f-..." }
```

| Field | For whom | Why |
|---|---|---|
| `error` | Humans | The admin app shows it (`body.error`). May be reworded later. |
| `code` | Programs | **Stable**: front-end code can check `code === 'CAMPAIGN_NOT_FOUND'` without depending on the wording |
| `details` | Both | Optional, e.g. a list of invalid fields |
| `requestId` | Support | A user reports it, and you search the logs for that id |

### The error classes (`src/lib/errors.ts`)

```ts
throw new NotFoundError('Campaign not found', { code: 'CAMPAIGN_NOT_FOUND' });
throw new ConflictError('No draft to publish');
```

| Class | Status | When |
|---|---|---|
| `ValidationError` | 400 | The input is wrong |
| `UnauthorizedError` | 401 | Not logged in (Phase 9) |
| `ForbiddenError` | 403 | Logged in but not allowed (Phase 9) |
| `NotFoundError` | 404 | The thing doesn't exist |
| `ConflictError` | 409 | It clashes with the current state (e.g. publishing with no draft) |
| `TooManyRequestsError` | 429 | Rate limit hit |
| `InternalServerError` | 500 | A bug. The message is always the generic "Internal server error". |

Two details in the class:

- `this.name = new.target.name` makes logs say `NotFoundError` instead of just `Error`.
- `cause` keeps the original error (for example the MySQL error) attached for logging.

### What the error handler does (`toAppError`)

| Incoming error | Response |
|---|---|
| An `AppError` | Its own status, message and code |
| A `ZodError` | 400 `VALIDATION_ERROR` with `details` |
| JSON parse failure (`type: 'entity.parse.failed'`) | 400 `MALFORMED_JSON` |
| Body too big (`type: 'entity.too.large'`) | 413 `PAYLOAD_TOO_LARGE` |
| **Anything else** | **500 `INTERNAL_ERROR` with a generic message.** The real error is logged, never sent. |

**Why hide 500 details?** A raw error like `ER_NO_SUCH_TABLE: Table 'nordcart_dev.campaigns' doesn't exist at /srv/app/repo.ts:42` tells an attacker your database name, table names, file paths and stack. A test proves none of that leaks.

### Express 5: async errors just work

```ts
router.post('/publish', async (req, res) => {
  const result = await service.publish(id);   // if this throws...
  res.json(result);
});                                            // ...Express 5 sends it to errorHandler automatically
```

In **Express 4**, an error thrown inside an `async` handler was **lost**: the request hung forever, or the process crashed. That's why the old API wraps every route in `try/catch`. Express 5 catches rejected promises itself. There's a test for this: "catches errors thrown in ASYNC handlers".

### `res.headersSent`

If part of the response was already sent, you can't change the status code any more. The handler then passes the error to Express's built-in handler, which closes the connection.

---

## 4. Validation middleware

```ts
router.post('/campaigns/:campaignId/draft',
  validate({ params: campaignIdParams, body: saveDraftBody }),   // Phase 5/6
  controller.saveDraft);
```

- Checks `params`, `query` and `body` against Zod schemas.
- Reports **all** problems at once, each with its location. Users fix everything in one go instead of one error per attempt:

  ```json
  { "error": "Invalid request", "code": "VALIDATION_ERROR", "details": [
      { "location": "params", "path": "id",   "message": "Invalid uuid" },
      { "location": "body",   "path": "name", "message": "String must contain at least 1 character(s)" } ] }
  ```

- Stores the **parsed** values (strings trimmed, defaults applied) in `res.locals.validated`. Handlers read them with `getValidated(res)`, never the raw `req.body`.
- **Express 5 gotcha:** `req.query` is now a read-only getter, so you can't write parsed values back onto `req`. That's why they go in `res.locals`.

---

## 5. Structured logging

### Why not `console.log`?

| `console.log('user saved')` | `logger.info({ campaignId }, 'draft saved')` |
|---|---|
| Plain text | **JSON**: every field is searchable |
| No level | Levels: `fatal`, `error`, `warn`, `info`, `debug`, `trace` |
| No context | Includes time, service, host, pid, **request id** |
| Always printed | Filtered by `LOG_LEVEL` |

The same line in production (one JSON object per line):

```json
{"level":"warn","time":"2026-12-13T14:58:22.810Z","service":"nordcart-api","env":"production","pid":47992,
 "hostname":"Divyanshu.local","req":{"id":"d7e03fd8-...","method":"GET","url":"/nope"},"res":{"statusCode":404},
 "responseTime":3,"msg":"GET /nope 404 3ms"}
```

…and in development (`pino-pretty`):

```
[20:24:24.173] WARN: GET /admin/x 404 6ms
    req: { "id": "bd098606-...", "method": "GET", "url": "/admin/x" }
```

Log platforms (Datadog, CloudWatch, Grafana Loki) can then answer questions like "show all 5xx for `/admin/campaigns` in the last hour".

### Log levels per response

`customLogLevel`:

- **5xx → `error`**: a bug or outage. Someone should look.
- **4xx → `warn`**: the client did something wrong. Worth watching, not urgent.
- **everything else → `info`**.

### Request ids (correlation ids)

- Every request gets an id. It's returned in the `x-request-id` header, included in error bodies, and attached to **every log line** written while handling that request (`req.log`).
- If a proxy or another service already sent an `x-request-id`, it's **reused**. One id can then follow a request across several services ("distributed tracing").
- It's only reused if it matches `^[A-Za-z0-9._-]{1,128}$`. Otherwise an attacker could fill your logs with junk or fake-looking lines (**log injection**). Tests cover spaces and symbols, and an over-long id.

### Redaction

`redact` replaces `authorization` and `cookie` headers and any `password` or `password_hash` field with `[REDACTED]` **before** the line is written. That's defense in depth: even if someone later logs a whole user object, no hash leaks. We also keep request logs small (method, url, id), so headers aren't logged at all.

### Health checks aren't logged

Load balancers call `/health/*` every few seconds. Logging each call would bury the real logs, so `autoLogging.ignore` skips them.

---

## 6. Security middleware

### `helmet()`: security headers

| Header | Protects against |
|---|---|
| `X-Content-Type-Options: nosniff` | The browser "guessing" that a JSON response is a script |
| `Strict-Transport-Security` | Downgrading HTTPS to HTTP (in production behind HTTPS) |
| `X-Frame-Options` / CSP `frame-ancestors` | Embedding the site in an invisible frame (clickjacking) |
| *removes* `X-Powered-By: Express` | Advertising your framework to attackers |

### CORS (Cross-Origin Resource Sharing)

Browsers stop JavaScript on **site A** from reading responses from **site B**, unless site B says it's allowed. That's the **same-origin policy**.

- The storefront runs at `http://localhost:5174` and calls the API at `http://localhost:4001`. Those are different origins (different port), so the API must answer with `Access-Control-Allow-Origin: http://localhost:5174`.
- `CORS_ORIGINS` lists exactly who is allowed. An unknown origin gets **no** allow header (tested).
- The admin app goes through Vite's proxy, so the browser sees **the same origin**, and CORS doesn't apply to it.

**Important:** CORS is **not** authentication.

- It only restricts what *browsers* let JavaScript read.
- `curl`, scripts and Postman ignore CORS completely.
- Protecting `/admin` needs login (Phase 9).

### Rate limiting

At most 300 requests per 15 minutes per IP on `/admin`. Clients see their budget in standard headers:

```
RateLimit: "300-in-15min"; r=299; t=900        (r = remaining, t = seconds until reset)
```

When exceeded, the response is `429` in our usual error shape (`handler` → `TooManyRequestsError`).

Two limits to know:

1. **The count lives in memory.** With 3 API instances, each one counts separately, so a client effectively gets 3×. Multi-instance setups use a shared store such as Redis (Phase 10).
2. **`TRUST_PROXY`.** Behind a load balancer, every request arrives *from the load balancer's IP*. The real client IP is in the `X-Forwarded-For` header, but Express only believes that header if told how many proxies to trust. Set it wrong and either everyone shares one limit, or attackers can fake their IP. Locally it's `0`.

### Body size limit and HTTP timeouts

- `express.json({ limit: '1mb' })`: a 2 MB body gets `413` without being fully processed. This stops "send a 500 MB JSON body" memory attacks.
- `server.headersTimeout = 15 s`, `server.requestTimeout = 30 s`: Node's default allows **5 minutes** per request. A **Slowloris** attack opens thousands of connections and sends data very slowly, tying the server up. The timeouts cut such clients off.

---

## 7. Health checks: liveness vs readiness

| Endpoint | Question | Checks the database? | If it fails, the platform... |
|---|---|---|---|
| `/health/live` | "Is the process alive?" | **No** | **restarts** the container |
| `/health/ready` | "Can it serve traffic right now?" | Yes (`SELECT 1`, 2 s timeout) | **stops sending traffic** here, without restarting |
| `/health` | (compatibility with the old API) | No | – |

**Why liveness must not check the database:** if MySQL goes down, *every* instance's liveness check would fail. The platform would then restart **all** of them, again and again. That doesn't fix MySQL, it causes a restart storm, and recovery takes longer. Readiness is the right signal: "don't send me traffic until the database is back".

Other readiness details:

- **Timeout (2 s):** a hung database must not hang the health check too. The load balancer would treat that as "no answer".
- **During shutdown:** it answers `503 { status: 'shutting_down' }`, so the load balancer moves traffic away *before* the process stops.
- **It never says why:** `{ "database": "unavailable" }` goes to the caller, and the real error goes to the log.
- **`Cache-Control: no-store`:** a cached "ready" answer would be dangerous.

---

## 8. The connection pool

Opening a MySQL connection costs a network round trip, the login handshake, and possibly TLS. That's far too slow to do for every request. A **pool** keeps up to 10 connections open and **lends** one to each query.

| Option | Value | Meaning |
|---|---|---|
| `connectionLimit` | 10 | At most 10 connections from this process |
| `waitForConnections` | true | If all 10 are busy, **queue** the query... |
| `queueLimit` | 100 | ...but at most 100 waiting. Beyond that, fail fast: the server is overloaded. |
| `maxIdle` / `idleTimeout` | 10 / 60 s | Close connections nobody used for a minute |
| `enableKeepAlive` | true | Detect connections a firewall silently cut |
| `multipleStatements` | false | **Never** on the app pool (Phase 2) |

### Gotcha: the types don't match what actually happens at runtime

We need to run `SET time_zone = '+00:00'` on every **new** connection, using the pool's `'connection'` event. On a *promise* pool, mysql2's TypeScript types say the event gives a promise-style connection. Reading the library's source (`lib/promise/inherit_events.js`) showed it actually passes the **callback-style** connection. Code trusting the types (`await connection.query(...)`) would silently not wait.

**Fix:** create the pool with the **core** API, where the types are correct, attach the listener there, then convert with `.promise()`:

```ts
const corePool = mysql.createPool({ ... });
corePool.on('connection', (connection) => {
  connection.query(SET_UTC_SQL, (error) => { if (error) connection.destroy(); });
});
return corePool.promise();
```

**Lesson:** TypeScript types describe what the authors *intended*. When behaviour matters, read the code.

---

## 9. Startup: fail fast, but retry what can recover

Before accepting traffic, `server.ts` pings the database:

- **Temporary problems** (`ECONNREFUSED`: MySQL is still starting, for example in Docker) → retry with **exponential backoff**: wait 1 s, 2 s, 4 s, 8 s, then give up.
- **Permanent problems** (wrong password `ER_ACCESS_DENIED_ERROR`, unknown database `ER_BAD_DB_ERROR`) → **fail immediately**. Waiting won't fix a typo.

```
before: wrong password → 4 retries → failed after 16 s   (wasted time, misleading "not reachable" logs)
after:  wrong password → FATAL failed to start, code ER_ACCESS_DENIED_ERROR, after 1 s
```

**Exponential backoff** (doubling the wait) avoids hammering a server that's struggling to start, while still recovering quickly when it comes up.

Other startup failures: a port already in use → `EADDRINUSE` → `FATAL failed to start` → exit 1. We tested it by occupying port 4001 first.

---

## 10. Graceful shutdown

Platforms (Docker, Kubernetes, Railway) stop a container by sending **SIGTERM**, then forcibly killing it (SIGKILL) after a grace period. Ctrl+C sends **SIGINT**. On either signal, `server.ts`:

1. sets `shuttingDown = true`, so `/health/ready` answers 503 and the load balancer stops sending new traffic
2. calls `server.close()`: **no new connections**, but **requests already in progress finish**
3. calls `pool.end()`: closes the database connections once running queries complete
4. lets Node exit by itself (`process.exitCode`), so logs are flushed
5. **safety net:** if anything hangs for 10 s, it forces `process.exit(1)`. The timer is `unref()`'d, so it doesn't keep the process alive by itself.

### Proof: a request in progress survived the shutdown

We uploaded a body slowly (5 KB/s, about 4 seconds) and sent SIGTERM one second in:

```
20:25:47.748  INFO: shutting down: finishing in-flight requests     ← SIGTERM arrives
              (new connections refused)
20:25:49.800  WARN: POST /admin/slow 404 3020ms                     ← the in-progress request still finished
20:25:50.694  INFO: shutdown complete
```

Without graceful shutdown, that user's request would have been cut off mid-upload: an error for them, and maybe a half-finished database write.

### Crashes from unexpected errors

`unhandledRejection` (a promise rejected with no `.catch`) and `uncaughtException` mean **a bug escaped**, and the process may now be in a broken state. We log it at `fatal`, shut down, and exit with 1, so the platform starts a **fresh** process. Never just log it and carry on.

---

## 11. Watch mode

`npm run dev:api2` uses `tsx watch`. On every save it restarts the server, and each restart also goes through graceful shutdown:

```
8:35:16 PM [tsx] change in ./src/app.ts Restarting...
[20:35:16.953] INFO: shutting down: finishing in-flight requests
[20:35:16.954] INFO: shutdown complete
[20:35:17.289] INFO: database connection OK
[20:35:17.289] INFO: api-v2 listening on http://localhost:4001
```

---

## 12. The big finding: MySQL 9 logins break after a restart

### What happened

While testing "wrong password fails fast", MySQL's answer **wasn't** "access denied". It was `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. Digging in uncovered a bug that would have broken production.

### How `caching_sha2_password` works (MySQL 8+/9 default)

- **Fast path:** the server keeps a cache of recently verified password hashes. If the user is in it, login is a quick hash exchange.
- **Full path:** the cache is **empty** after a MySQL restart, `FLUSH PRIVILEGES` or a password change, and a wrong password also forces it. The client must then send the password **encrypted with the server's RSA public key**.
- Fetching that key over an **unencrypted** connection is risky: an attacker on the network could swap in their own key and read the password. So mysql2 **blocks it by default**.

### Proof

```
FLUSH PRIVILEGES   (empties the cache, like a restart would)
FAIL  CORRECT password, cache cleared, default options      -> PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED
OK    CORRECT password, allowPublicKeyRetrieval: true
OK    CORRECT password again (cache now warm), default options
```

Everything had worked so far **only because the cache was warm** from our earlier logins. In production, **after every database restart or failover, the API couldn't connect, with the correct password.** An outage, and a confusing one.

### The fix: security depends on the network path

| Situation | Solution | Why it's safe |
|---|---|---|
| Database on the **same machine** (`127.0.0.1`) | `allowPublicKeyRetrieval: true`, **only** for loopback hosts | Loopback traffic never touches a network an attacker could sit on |
| Database on **another machine** | TLS (`DB_SSL=true`). The password travels inside the encrypted connection, so no key fetch is needed. | Encrypted and certificate-verified |
| **Production + remote database + no TLS** | The config module **refuses to start** | Makes the unsafe setup impossible, not just discouraged |

After the fix: a cold cache connects fine, a wrong password now fails in 1 second with the **true** reason (`ER_ACCESS_DENIED_ERROR`), and the production rule is covered by a test.

**Lessons:**

1. When an error message doesn't match what you expect, investigate. It may be hiding a bigger problem.
2. "Works on my machine" can depend on hidden state (here, a warm cache). Test from a **cold** state.
3. Security decisions depend on the threat model: the same option is fine on loopback and dangerous across a network.

---

## 13. Automated tests

```
Test Files  3 passed (3)
     Tests  33 passed (33)        ~350 ms
```

| File | Tests |
|---|---|
| `tests/app.test.ts` | Health (200, 503 on failure/timeout/shutdown, no leaks), request ids, JSON 404, malformed JSON, 413, security headers, CORS, rate limit 429, health not rate-limited |
| `tests/middleware.test.ts` | The error handler (AppError, async errors, hidden 500 details, ZodError) and `validate()` (parsed values, all issues reported, missing body) |
| `tests/config-and-migrations.test.ts` | `parseEnv` (type conversion, `"false"` → `false`, secrets never printed, the TLS rule, frozen) and `planMigrations` (edited, deleted, out-of-order files, line endings) |

How they work:

- **supertest** sends real HTTP requests to the app **in memory**, with no port needed.
- **Fakes via dependency injection**: the database is faked, so these tests don't need MySQL and run in milliseconds.
- **The safety guard** (`tests/setup.ts`) refuses to run unless `NODE_ENV=test` and the database name ends in `_test`. `vitest.config.ts` loads `.env.test`.

A lesson from a failing test: our first "unsafe request id" test used a newline, and it failed *before reaching our code*. **Node's HTTP client refuses to send headers containing newlines.** The test was rewritten with characters that *can* be sent (spaces, symbols, 200 characters) but that our filter rejects.

---

## Verified by hand (real server, real curl)

| Check | Result |
|---|---|
| `/health`, `/health/live`, `/health/ready` | 200, `Cache-Control: no-store` |
| Unknown route | JSON 404 with an `x-request-id` header and `requestId` in the body |
| `x-request-id: my-trace-123` | Reused |
| `x-request-id: evil id; rm -rf /` | Replaced with a UUID |
| Malformed JSON / 2 MB body | 400 `MALFORMED_JSON` / 413 `PAYLOAD_TOO_LARGE` |
| CORS from `localhost:5174` / `evil.example` | Allowed / no header |
| `/admin/*` | `RateLimit: "300-in-15min"; r=299; t=900` |
| SIGTERM | Clean shutdown in about 2 ms, port released |
| SIGTERM during a slow upload | The upload finished, then shutdown completed |
| Wrong password | Fails immediately with `ER_ACCESS_DENIED_ERROR` |
| MySQL unreachable | Retries with backoff |
| Port already taken | `EADDRINUSE` → exit 1 |
| Production mode | JSON logs with `"level":"info"` |
| Production + remote database without TLS | Refused at startup |

---

## Try it yourself

1. **Start the server and read its logs:** `npm run dev:api2`. In another terminal: `curl -i localhost:4001/nope`. Find the request id in the response, then find the same id in the server log.
2. **See production logs:** stop the server and run `cd services/api-v2 && NODE_ENV=production npx tsx --env-file=.env src/server.ts`. Make a request and compare the output.
3. **See validation in action:** add this temporary route to `app.ts` before `notFound` (with `import { z } from 'zod';` and `import { getValidated, validate } from './middleware/validate.js';` at the top), then try it with good and bad bodies. Remove it afterwards.

   ```ts
   app.post('/try', validate({ body: z.object({ name: z.string().min(1), age: z.number().int() }) }),
     (_req, res) => { res.json(getValidated(res)); });
   ```

   ```bash
   curl -s -X POST localhost:4001/try -H 'content-type: application/json' -d '{"name":"","age":1.5}'
   ```

4. **Prove async errors are caught:** add `app.get('/boom', async () => { throw new Error('secret details'); });`. Call it, and check that the response says only "Internal server error" while the log shows the stack. Remove it afterwards.
5. **Watch graceful shutdown:** create a test file with `python3 -c "import json; print(json.dumps({'x': 'a'*20000}))" > /tmp/big.json`, start the server, run `curl --limit-rate 2k -X POST -H 'content-type: application/json' --data-binary @/tmp/big.json localhost:4001/admin/x`, press Ctrl+C in the server terminal while it uploads, and watch the order of the log lines.
6. **Break a test on purpose:** in `errorHandler.ts`, temporarily send `error: (error as Error).message` for 500s. Run `npm -w services/api-v2 test` and read which test catches the leak. Undo it.
7. **Run the tests with logs:** `TEST_LOG_LEVEL=debug npm -w services/api-v2 test`.

## Self-check questions

<details><summary>1. What is middleware, and why does the order in <code>app.ts</code> matter?</summary>

A function `(req, res, next)` that runs for each request. It can pass the request on (`next()`), answer it, or report an error. They run top to bottom: the logger must come first (so everything can log with the request id), the JSON parser before routes that read the body, `notFound` after all routes, and `errorHandler` last.
</details>

<details><summary>2. Why are <code>app.ts</code> and <code>server.ts</code> separate?</summary>

So tests can build the app and send it requests in memory without a real port, signal handlers or database. `server.ts` owns process concerns: listening, timeouts, shutdown.
</details>

<details><summary>3. What changed between Express 4 and 5 for async errors?</summary>

Express 5 catches errors thrown (or promises rejected) in async handlers and sends them to the error middleware. In Express 4 they were lost, so requests hung or the process crashed, which is why every route needed try/catch.
</details>

<details><summary>4. Why does a 500 response say only "Internal server error"?</summary>

The real error may contain database names, table names, file paths or library versions, all useful to an attacker. It's logged (with the request id) for developers, never sent to the client.
</details>

<details><summary>5. What's the difference between <code>error</code> and <code>code</code> in an error response?</summary>

`error` is a human-readable message that may be reworded. `code` is a stable identifier that programs can rely on.
</details>

<details><summary>6. What is a request id for, and why validate an incoming one?</summary>

It ties together every log line of one request, and the user can quote it for support. Incoming ids are only reused if they're short and plain, to prevent log injection.
</details>

<details><summary>7. Liveness vs readiness: what does each check, and why must liveness not check the database?</summary>

Liveness: is the process alive? If it fails, the platform restarts the container. Readiness: can it serve now (database reachable, not shutting down)? If it fails, traffic stops but nothing restarts. If liveness checked the database, a database outage would make the platform restart every instance in a loop.
</details>

<details><summary>8. Walk through graceful shutdown step by step.</summary>

SIGTERM → readiness returns 503 → `server.close()` stops new connections while in-flight requests finish → `pool.end()` closes database connections → the process exits by itself. A 10 s timer forces exit if something hangs.
</details>

<details><summary>9. Is CORS a security feature for the API?</summary>

Only partly. It controls which websites' JavaScript, running in a browser, may read responses. It doesn't stop curl, scripts or Postman, and it isn't authentication. Protecting the admin needs login (Phase 9).
</details>

<details><summary>10. Why does the in-memory rate limiter become weaker with several instances? What does <code>TRUST_PROXY</code> fix?</summary>

Each instance keeps its own counts, so a client effectively gets the limit times the number of instances (fix: a shared store like Redis). Behind a load balancer, every request comes from the balancer's IP. `TRUST_PROXY` tells Express how many proxies to trust, so it reads the real client IP from `X-Forwarded-For`.
</details>

<details><summary>11. Why retry an unreachable database at startup, but not a wrong password?</summary>

Unreachable may be temporary (MySQL still starting), so retrying with backoff helps. A wrong password or unknown database never fixes itself, so retrying only delays a certain failure and logs a misleading reason.
</details>

<details><summary>12. Explain the MySQL 9 "correct password rejected after restart" bug and its fix.</summary>

`caching_sha2_password` needs the server's RSA public key whenever its password cache is empty (after a restart, `FLUSH PRIVILEGES` or a password change). mysql2 blocks fetching that key over unencrypted connections, so even the correct password failed. Everything only worked while the cache was warm. Fix: allow key retrieval only on loopback (no network to attack), use TLS for remote databases, and make the config refuse production with a remote database and no TLS.
</details>

## Interview answers to practise

**"How do you handle errors in your API?"**

> "All errors go through one Express error middleware. Known errors are classes like `NotFoundError` or `ConflictError` with a status and a stable error code. Everything else is treated as a bug: the client gets a generic 500 with a request id, and the full error with its stack is logged under that same id. That way I never leak database or file details. Since I'm on Express 5, errors thrown in async handlers reach that middleware automatically, so routes have no try/catch boilerplate."

**"How do you deploy without dropping requests?"**

> "Graceful shutdown. On SIGTERM, the readiness endpoint starts returning 503 so the load balancer stops sending traffic. The HTTP server stops accepting new connections but lets in-flight requests finish, then the database pool closes, with a 10-second forced exit as a safety net. I tested it by sending SIGTERM in the middle of a slow upload: the upload completed, then the process exited."

**"What's the difference between liveness and readiness probes?"**

> "Liveness asks whether the process is alive, and a failure means restart. Readiness asks whether it can take traffic right now, and a failure means stop routing to it. My readiness check pings the database with a timeout and also fails during shutdown. Liveness deliberately doesn't touch the database, otherwise a database outage would make the platform restart every instance in a loop."

**"Tell me about a bug you found."**

> "While testing startup with a wrong password, MySQL returned `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` instead of access denied. I dug in and found that with MySQL 9's default authentication, whenever the server's password cache is empty, as it is after a restart, the client needs the server's RSA public key. My driver blocks fetching that over unencrypted connections, so the API would have failed to reconnect after every database restart, even with the right password. It had only worked because the cache was warm. I reproduced it with `FLUSH PRIVILEGES`. I allowed key retrieval only for loopback connections, required TLS for remote databases, and made the config refuse to start in production with a remote database and no TLS."

**"How do you test this?"**

> "The app is built by a `createApp()` function that takes its dependencies, like the database ping, as parameters. Tests use supertest to send real HTTP requests in memory and inject fakes, for example a database ping that fails or never answers, to check that readiness returns 503. There's also a guard that refuses to run tests unless the database name ends in `_test`."
