# Phase 8: Automated tests (coverage, error contract, test design)

**What was done:** most tests were written *alongside* the code in Phases 3–6, so this phase **measured** what was still untested and closed the gaps that matter. It also made testing automatic: coverage thresholds, and a git hook that blocks bad commits.

| | Before | After |
|---|---|---|
| Tests | 92 in 7 files | **136 in 10 files** |
| Line coverage of `src/` | 76% | **96%** |
| Branch coverage | 74% | **86.5%** |
| Enforced automatically | nothing | coverage thresholds + pre-commit hook |

**New files:**

- `tests/error-contract.test.ts`
- `tests/migrations.integration.test.ts`
- `tests/startup.test.ts`
- `tests/transaction.unit.test.ts`
- `src/db/waitForDatabase.ts` (extracted from `server.ts`)
- `.githooks/pre-commit`

---

## 1. The test suite at a glance

| File | Kind | What it proves |
|---|---|---|
| `config-and-migrations.test.ts` | unit | Env parsing, migration planning, `db:reset` guard |
| `startup.test.ts` | unit (fake clock) | Startup retries: backoff, give-up, no retry on wrong password |
| `transaction.unit.test.ts` | unit (fake connection) | Failed rollback → connection destroyed, original error kept |
| `middleware.test.ts` | unit-ish (tiny Express app) | Error handler, `validate()` |
| `app.test.ts` | integration (no DB queries) | Health, request ids, 404/400/413, security headers, CORS, rate limit |
| `db.integration.test.ts` | integration (MySQL) | Transactions, real deadlocks, error mapping, UTC, SQL injection, real ping |
| `migrations.integration.test.ts` | integration (MySQL) | Migrate from an empty database; two migrators at once |
| `read-endpoints.test.ts` | integration (HTTP + MySQL) | The 3 read endpoints, storefront schedule rules |
| `write-endpoints.test.ts` | integration (HTTP + MySQL) | The 4 write endpoints, immutability, **concurrency** |
| `error-contract.test.ts` | integration (HTTP + MySQL) | Every error has one shape and leaks nothing |
| `npm run smoke` | end-to-end (running stack) | The admin's real click path, through the proxy |

### The test pyramid

```
            ▲  few, slow, broad        smoke test (whole running stack)
           ▲▲▲                         HTTP + real MySQL (endpoints, concurrency)
         ▲▲▲▲▲▲▲  many, fast, narrow   unit tests (pure logic, fakes)
```

- **Unit tests** check one piece of logic with **fakes** for everything around it. They run in milliseconds and pinpoint the broken function.
- **Integration tests** check pieces **together with the real thing**. Here that means real MySQL, because the bugs that matter most (locking, constraints, time zones, deadlocks) **only exist in the real database**. A mocked database would have passed every concurrency test even with `FOR UPDATE` removed.
- **End-to-end/smoke tests** check the whole system the way a user uses it.

**Rule of thumb:** test logic with unit tests; test anything involving the database, HTTP or concurrency with integration tests.

---

## 2. Code coverage: what it is and isn't

```bash
npm run test:coverage      # summary in the terminal + services/api-v2/coverage/index.html
```

Vitest's V8 provider asks the JavaScript engine which lines and branches actually **ran** during the tests:

| Metric | Question |
|---|---|
| Lines / statements | Did this line run at all? |
| Functions | Was this function ever called? |
| **Branches** | Did **both** sides of each `if`, `??`, `?:` and `&&` run? (the most revealing one) |

### Coverage is a map, not a grade

The first run said 76%, but **the number wasn't the useful part; the list of uncovered lines was**. Reading them showed:

| Uncovered | Decision |
|---|---|
| `assertOneRow`: the guard that throws when an UPDATE changes 0 rows | **Test it:** last line of defence for immutable published rows |
| `withTransaction` when **rollback itself fails** | **Test it:** returning a broken connection to the pool poisons the next request |
| `runMigrations` applying files, `dropAllTables`, `assertResettable` | **Test it:** `assertResettable` is all that stops `db:reset` from wiping the wrong database |
| Startup retry loop in `server.ts` | **Extract and test it:** it had a real bug in Phase 3 (16 s of retries on a wrong password) |
| `"Pool is closed."` → 503 | **Test it:** cheap, real behaviour during shutdown |
| `process.exit()` on bad config, the dev-only pretty logger, 401/403 classes (Phase 9) | **Leave it:** stated reasons, not worth contorting tests for |

**What coverage can't tell you:** a line can run in a test that checks nothing about it. 100% coverage with weak assertions is worthless. That's why section 5 plants bugs.

### Thresholds: coverage as a ratchet

```ts
// services/api-v2/vitest.config.ts
coverage: {
  include: ['src/**/*.ts'],
  exclude: ['src/server.ts'],   // process wiring; its logic moved into testable modules
  thresholds: { statements: 94, branches: 85, functions: 95, lines: 95 },
}
```

- Set **just under** today's numbers, so new untested code makes the run fail: `ERROR: Coverage for lines (96.07%) does not meet global threshold (99%)`, exit code 1.
- **Raise them as tests improve; never lower them to get green.** That's why it's called a ratchet.
- Every exclusion is written down with its reason. Quietly excluding files to raise the number is cheating yourself.

---

## 3. Designing for testability

Two small refactors made safety code testable **without changing behaviour**:

**1. Inject what you can't control.** The startup check used to live inside `server.ts`, which starts a real server on import, and used real `sleep`. Now:

```ts
export async function waitForDatabase(
  ping: () => Promise<void>,
  options: { attempts?, baseDelayMs?, isShuttingDown?, sleep? } = {},
): Promise<boolean>
```

The test passes a **fake sleep** that just records the requested waits:

```ts
const { waits, sleep } = fakeSleep();
await waitForDatabase(flakyPing(ECONNREFUSED, ECONNREFUSED, ETIMEDOUT), { sleep });
expect(waits).toEqual([1000, 2000, 4000]);      // 7 seconds of backoff tested in ~1 ms
```

**2. Parameters with defaults.** `assertResettable(settings = env)` behaves exactly as before for real callers, but a test can ask "would this refuse production?" without touching the process environment.

That's the same idea as Phase 3's `createApp({ pool })` and Phase 5's injectable clock. **Code that takes its dependencies as parameters is code you can test.**

After the refactor, the real server was checked too: normal startup logs `database connection OK`, and a wrong password exits in **1 second** with `ER_ACCESS_DENIED_ERROR`, no retries.

---

## 4. The error contract

Error responses have two readers:

- **The client** (the admin shows `body.error`), which needs a stable shape.
- **An attacker**, who must learn nothing: no SQL, table names, MySQL codes, stack traces or file paths.

`tests/error-contract.test.ts` checks both, for **every** kind of error:

```ts
function expectCleanError(res, status, code) {
  // only the documented keys
  for (const key of Object.keys(res.body)) expect(['error', 'code', 'details', 'requestId']).toContain(key);
  // the id in the body = the id in the header = the id in the logs
  expect(res.body.requestId).toBe(res.headers['x-request-id']);
  // nothing internal
  for (const leak of [/select|insert|update|delete from/i, /internal_table_xyz|campaign_versions/i,
                      /ER_[A-Z_]+|sqlMessage/i, /\bat \S+ \(|\.ts:\d+|node_modules/i])
    expect(JSON.stringify(res.body)).not.toMatch(leak);
}
```

**The key trick: use a REAL dangerous error.** The test runs `SELECT secret_column FROM internal_table_xyz` against real MySQL and captures the error mysql2 throws. Its `message` and `sql` properties contain exactly what must never leak. A pool that throws that error is given to `createApp()`, and six real endpoints are called: all six must return a generic `500 INTERNAL_ERROR`. A made-up error might not have the same fields as a real one.

Also covered: 400 (validation, malformed JSON), 404 (route, campaign, no active campaign), 409 (no draft, invalid draft, duplicate key), 413, 415, and 503 (closed pool).

**A surprise along the way:** `Content-Type: application/json; charset=utf-7` was **accepted** (201). Express's JSON parser allows any `utf-*` charset and decodes it. Not a bug, but a reminder to check assumptions against reality; `charset=iso-8859-1` gets the expected 415.

---

## 5. Mutation testing: do the tests catch bugs?

Coverage says code **ran**. Mutation testing asks whether a test would **notice if it were wrong**. Seven bugs were planted one at a time:

| Planted bug | Caught by |
|---|---|
| 500s return the raw error message | 7 error-contract tests |
| A connection whose rollback failed goes back to the pool | "rollback fails → DESTROYED" |
| Startup retries a wrong password | 3 "does NOT retry" tests |
| `db:reset` guard regex without its `$` anchor (`nordcart_dev_backup` allowed) | "refuses nordcart_dev_backup" |
| `updateDraft` without `AND status = 'draft'` | "published rows are immutable (repository guard)" |
| `"Pool is closed."` not mapped to 503 | "a closed pool → 503" (**before this phase, no test would have noticed**) |
| `FOR UPDATE` removed (the plan's "Done when" check) | 3 concurrency tests |

Look at the regex case:

```ts
/_(dev|test)/    // matches "nordcart_dev_backup": reset would WIPE it
/_(dev|test)$/   // only names ENDING in _dev/_test
```

One character is the difference between "safe" and "deletes the backup database". A test with a deliberately tricky name (`nordcart_dev_backup`) is what protects it.

Tools like **Stryker** automate this (thousands of mutants). On a database-backed suite that's slow, so we did it by hand for the code that matters.

---

## 6. Test isolation and the shared test database

Integration tests share **one** database (`nordcart_test`), so:

| Rule | How |
|---|---|
| Never touch real data | `tests/setup.ts` throws unless `NODE_ENV=test` and `DB_NAME` ends in `_test` |
| Every test starts clean | `beforeEach(clearTables)`: `DELETE` children first (the app user can't `TRUNCATE`) |
| Tests don't depend on each other's order | Each test creates exactly the data it needs (`createCampaign`, `insertVersion`) |
| Test **files** don't run at the same time | `fileParallelism: false`: two files clearing the same tables would collide |
| No real port | `supertest(createApp(...))` uses an in-memory server |
| Concurrency tests aren't flaky | Run repeatedly (5 runs in a row in Phase 6); outcomes are asserted as counts, not timings |

The migrations-from-scratch test **drops every table** in `nordcart_test` and rebuilds it. That's safe only because of the `_test` guard, and it leaves the schema fully migrated for the files after it.

---

## 7. Making it automatic: the pre-commit hook

A rule like "run the tests before committing" gets forgotten. **Git hooks** make it automatic:

```sh
# .githooks/pre-commit  (committed, so everyone gets the same hook)
npm run --silent typecheck
npm test --silent        # prints the log and blocks the commit on failure
```

```json
// package.json: runs on every `npm install`
"prepare": "git config core.hooksPath .githooks || true"
```

- Hooks in `.git/hooks/` aren't committed. Pointing `core.hooksPath` at a committed folder shares them.
- `|| true` keeps `npm install` working where there's no git (e.g. a Docker build).
- **Proven:** staging a file with `const broken: number = 'not a number'` and running `git commit` printed the type error, and the commit **didn't happen**.
- Emergency escape: `git commit --no-verify`. The CI pipeline (Phase 10) runs the same checks, so skipping locally can't sneak broken code into `main`.

---

## Try it yourself

1. **Open the coverage report.** Run `npm run test:coverage`, then `open services/api-v2/coverage/index.html`. Click `src/db/transaction.ts`. Green lines ran, red didn't; a yellow `I`/`E` marks an untaken `if`/`else` branch. Find one remaining red line anywhere and decide: test it, or leave it, and why?
2. **Watch the ratchet.** From `services/api-v2`, run `npx vitest run --coverage --coverage.thresholds.lines=99; echo "exit $?"`. Read the threshold error and the exit code of 1, which is what makes CI fail. (Adding one small untested function wouldn't trip today's thresholds: 130 of 135 functions is still 96%. Thresholds catch *drift*, not single lines.)
3. **Plant your own bug.** In `src/db/waitForDatabase.ts`, change `2 ** (attempt - 1)` to `2 ** attempt`, run `npm test`, and read which test fails and how it shows the wrong waits. Undo it.
4. **Test the hook.** Make a test fail on purpose (e.g. change an expected status code), `git add` it, and try `git commit -m test`. Watch it get blocked. Undo it.
5. **Write a test yourself:** "saving a draft with a name of exactly 255 characters works, 256 fails". Where does it belong (which file, which `describe`)? Run just that file: `npx vitest run tests/write-endpoints.test.ts`.

## Self-check questions

<details><summary>1. What's the difference between a unit test and an integration test? Give one of each from this project.</summary>

A unit test checks one piece of logic with fakes around it (e.g. `waitForDatabase` with a fake ping and sleep). An integration test checks pieces working together with real dependencies (e.g. 20 parallel saves through Express against real MySQL).
</details>

<details><summary>2. Why are the concurrency tests integration tests and not unit tests with a mocked database?</summary>

The behaviour being tested (row locks, unique keys, snapshot timing) lives inside MySQL. A mock would pass even with `FOR UPDATE` removed.
</details>

<details><summary>3. Coverage went to 96%. Does that mean 96% of bugs would be caught?</summary>

No. Coverage only says which lines ran during tests, not whether any assertion would notice a wrong result. Mutation testing (planting bugs) measures that.
</details>

<details><summary>4. Why is branch coverage more revealing than line coverage?</summary>

A line like `if (reusable) release(); else destroy();` or `a ?? b` can run while only one side is ever taken. Branch coverage shows the untested side, which is often the error path.
</details>

<details><summary>5. Why does the error-contract test use a REAL MySQL error rather than <code>new Error('fake')</code>?</summary>

A real mysql2 error carries `sql`, `sqlMessage`, `code` and `errno` with real SQL and table names, which is exactly what could leak. A made-up error might not have those fields, so the test could pass while real errors leak.
</details>

<details><summary>6. How did extracting <code>waitForDatabase</code> make it testable?</summary>

It now takes `ping`, `sleep` and `isShuttingDown` as parameters instead of using the real pool, real timers and a module variable. Tests pass fakes and check the exact waits in milliseconds.
</details>

<details><summary>7. Why <code>fileParallelism: false</code>?</summary>

All integration test files share one test database and empty its tables before each test. Two files running at once would delete each other's data mid-test.
</details>

<details><summary>8. Why set coverage thresholds just below the current numbers?</summary>

So any new untested code (or deleted tests) fails the run. It works like a ratchet: raise them when coverage improves, never lower them to make a failing run pass.
</details>

<details><summary>9. Hooks in <code>.git/hooks</code> aren't committed. How does everyone get this one?</summary>

It lives in the committed `.githooks/` folder, and npm's `prepare` script (run on every `npm install`) sets `git config core.hooksPath .githooks`.
</details>

## Interview answers to practise

**"How do you test your backend?"**

> "In layers. Unit tests cover pure logic, like environment parsing, migration planning and startup retries with a fake clock. Most tests are integration tests: Supertest drives the real Express app against a real MySQL test database. That's where the important bugs live (locking, constraints, time zones), and a mocked database would hide them. On top, a smoke test replays the main user flow against the running stack. 136 tests, about 96% line coverage, and a pre-commit hook runs typecheck and tests."

**"What does code coverage tell you?"**

> "Which code ran, not whether it was checked. I used it as a map: the uncovered lines included the guard that keeps published rows immutable and the path that destroys a connection after a failed rollback, so I tested those. Then I planted bugs to check the tests would fail, like removing the row lock, or dropping a `$` from a regex so `db:reset` would accept a database called `nordcart_dev_backup`. Each was caught. Coverage has thresholds in CI, so it can only go up."

**"How do you make sure errors don't leak information?"**

> "There's a test file just for the error contract. It captures a real MySQL error containing SQL and table names, injects it into six real endpoints, and asserts the response is a generic 500 with only error, code and requestId, and that the request id matches the response header, so support can find the full error in the logs. The same check runs on every error type from 400 to 503."

**"How do you test concurrency?"**

> "With real parallel requests against a real database: 20 simultaneous saves must produce exactly one new draft, and 10 simultaneous publishes exactly one success and nine 409s. To prove the test is meaningful I removed the `FOR UPDATE` lock and watched those tests fail."
