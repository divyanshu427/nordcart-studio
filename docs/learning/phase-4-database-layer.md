# Phase 4: Database layer (transactions, deadlocks, error mapping)

**What was built:** the tools every feature will use to talk to MySQL safely:

- a **transaction helper** that always cleans up and automatically retries deadlocks
- a **`Queryable` type**, so one function can run on the pool or inside a transaction
- **error mapping**, which turns MySQL rejections into proper API errors (409, 400, 503) instead of 500s
- **20 integration tests** against the real test database

(The connection pool itself was built early, in Phase 3.)

**Files**

| File | Purpose |
|---|---|
| `src/db/transaction.ts` | `withTransaction()` and the `Queryable` type |
| `src/db/errors.ts` | `mapDatabaseError()`, `duplicateKeyName()`, `isRetryableTransactionError()` |
| `src/lib/errors.ts` | New `ServiceUnavailableError` (503) |
| `src/middleware/errorHandler.ts` | Now calls `mapDatabaseError()` before falling back to 500 |
| `tests/helpers/db.ts` | Test helpers: migrate and open the test database, clear tables, insert rows |
| `tests/db.integration.test.ts` | 20 tests against real MySQL |
| `vitest.config.ts` | `fileParallelism: false` (the tests share one database) |

```bash
npm -w services/api-v2 test     # 53 tests in total (MySQL must be running)
```

---

## 1. Transactions and ACID

A **transaction** groups several SQL statements so they **succeed or fail together**.

Example from Phase 6. Creating a campaign is two inserts:

```sql
INSERT INTO campaigns (public_id, name) VALUES (...);               -- 1
INSERT INTO campaign_versions (campaign_id, version, ...) VALUES (...); -- 2
```

Without a transaction, if insert 2 fails (bad data, a crash, a lost connection), you're left with a campaign that has **no versions**. The data is corrupt. With a transaction, insert 1 is **undone** too.

The four guarantees, **ACID**:

| Letter | Means | In this project |
|---|---|---|
| **A**tomicity | All statements happen, or none do | A campaign never exists without its first version |
| **C**onsistency | The data always satisfies the rules (keys, constraints) | Constraints are checked inside the transaction too |
| **I**solation | Concurrent transactions don't see each other's half-finished work | Another request never sees the campaign before its version exists |
| **D**urability | Once committed, it survives a crash | InnoDB writes it to its log on disk before `COMMIT` returns |

In SQL:

```sql
START TRANSACTION;   -- (mysql2: connection.beginTransaction())
  ...statements...
COMMIT;              -- make it all permanent
-- or
ROLLBACK;            -- undo everything since START TRANSACTION
```

---

## 2. `withTransaction()`: how to use it

```ts
const campaign = await withTransaction(pool, async (connection) => {
  const [result] = await connection.execute('INSERT INTO campaigns ...', [...]);
  await connection.execute('INSERT INTO campaign_versions ...', [result.insertId, ...]);
  return { id: result.insertId };
});
```

### Rule 1: inside, use `connection`, never `pool`

A transaction belongs to **one connection**. The pool holds 10. Using `pool.execute()` inside the callback borrows **a different connection**, and that statement runs **outside** the transaction. It won't be rolled back, and it can't see the transaction's uncommitted rows. This is one of the most common transaction bugs.

```ts
await withTransaction(pool, async (connection) => {
  await connection.execute('INSERT INTO campaigns ...');   // in the transaction
  await pool.execute('INSERT INTO campaign_versions ...'); // WRONG: different connection, not rolled back
});
```

### Rule 2: no side effects inside

On a deadlock the callback **runs again** (section 5), so it must be safe to repeat: database statements only. Send emails, call other APIs or write files **after** the transaction succeeds.

### What it does inside (`runOnce`)

```ts
const connection = await pool.getConnection();   // borrow one connection from the pool
try {
  await connection.beginTransaction();
  const result = await work(connection);
  await connection.commit();
  return result;
} catch (error) {
  try { await connection.rollback(); }           // undo everything
  catch { reusable = false; }                    // rollback failed: the connection is broken
  throw error;                                   // re-throw the ORIGINAL error
} finally {
  if (reusable) connection.release();            // ALWAYS give it back...
  else connection.destroy();                     // ...or throw it away if it's broken
}
```

---

## 3. Why `release()` must be in `finally`: connection leaks

`finally` runs **no matter what**: after `return`, after `throw`, after an error inside `catch`.

If `release()` only ran on success, every **failed** transaction would keep its connection forever. That's a **connection leak**:

```
pool size 10
fail #1  → 9 left
...
fail #10 → 0 left
request #11 → waits for a free connection... forever. The whole API freezes.
```

We proved the test catches it. The `release()` line was removed on purpose, and the leak test (30 failed transactions, then one query) **hung**:

```
× never leaks connections: 30 failed transactions on a pool of 10, then the pool still works  5015ms
TestTimeoutError: Test timed out in 5000ms.
```

With `release()` restored: all 53 tests pass. Leaks are nasty in production because the app works fine **until** enough errors pile up, then freezes completely with no clear error.

### `release()` vs `destroy()`

- `release()` returns the connection to the pool for the next request.
- `destroy()` closes it for good. We use it when **rollback itself failed**, for example because the network dropped mid-transaction. That connection's state is unknown (maybe still inside a half-finished transaction), and handing it to the next request could corrupt *their* work. The pool opens a fresh connection when needed.

---

## 4. Isolation levels (background)

When two transactions run at the same time, what can each one see of the other? The **isolation level** decides. InnoDB's default is **REPEATABLE READ**:

| Level | Can see uncommitted data? ("dirty read") | Same query twice gives the same rows? |
|---|---|---|
| READ UNCOMMITTED | Yes | No |
| READ COMMITTED | No | No |
| **REPEATABLE READ** (MySQL default) | No | Yes (a consistent snapshot) |
| SERIALIZABLE | No | Yes, plus locks every row it reads (slowest) |

Plain `SELECT`s in REPEATABLE READ read a **snapshot**. They don't block, and nobody blocks them. When you need "read this row and stop anyone else changing it until I commit", you use a **locking read**:

```sql
SELECT id FROM campaigns WHERE public_id = ? FOR UPDATE;
```

Phase 6 relies on exactly this to make "two people publish at the same time" safe.

---

## 5. Deadlocks

### What a deadlock is

Two transactions each hold a lock the other one needs:

```
time   Transaction T1                       Transaction T2
 1     lock row A (FOR UPDATE)              lock row B (FOR UPDATE)
 2     wants row B → waits for T2...        wants row A → waits for T1...
 3     ...waits forever                     ...waits forever        ← DEADLOCK
```

Neither can continue. **InnoDB detects the cycle** almost instantly. It picks one transaction as the **victim**, rolls it back and returns `ER_LOCK_DEADLOCK` (errno 1213) to it. The other transaction gets its lock and continues.

### Why retrying is the right answer

The victim did nothing wrong: its timing was just unlucky. Running it again a moment later almost always works, because the other transaction has finished by then. So `withTransaction` retries **only** deadlocks, up to 3 attempts in total, with a small **random** delay ("jitter"). If both waited exactly the same time, they could collide again.

### Proof: a real deadlock in the tests

The test makes two real transactions lock rows A and B in **opposite orders**, with a "barrier" so each holds its first lock before asking for the second, which guarantees the deadlock:

```ts
transfer(a, b)  // T1: lock A, wait for T2, then update B
transfer(b, a)  // T2: lock B, wait for T1, then update A
expect(attempts).toBe(3);   // 2 first tries + 1 retry of the victim. Both finished successfully.
```

A second test sets `maxAttempts: 1` (no retry). Exactly one transaction fails, and its error maps to **503 `DATABASE_BUSY`**. Both tests passed four runs in a row.

**Avoiding deadlocks in the first place:** always lock rows in the **same order** everywhere (for example "always lock the campaign row first"). Phase 6 does this.

---

## 6. `Queryable`: one function, two contexts

```ts
export type Queryable = Pick<PoolConnection, 'query' | 'execute'>;
```

Both the **pool** and a **single connection** have `query` and `execute`. They inherit from the same base class in mysql2's types (we checked `promise.d.ts`). So a repository function can be written once:

```ts
async function insertCampaign(db: Queryable, name: string) { await db.execute('INSERT ...', [name]); }

await insertCampaign(pool, 'A');                    // on its own
await withTransaction(pool, (c) => insertCampaign(c, 'B'));  // inside a transaction
```

The test helpers already work this way (`insertCampaign(connection, ...)` inside `withTransaction`). Phase 5's repositories use the same pattern.

---

## 7. Mapping MySQL errors to API errors

The database enforces our rules (Phase 2). When it rejects something, the client deserves a useful answer, not "500 Internal server error".

| MySQL error | Example | API response |
|---|---|---|
| `ER_DUP_ENTRY` (1062) | Second draft for a campaign | **409** `DUPLICATE_ENTRY` |
| `ER_NO_REFERENCED_ROW_2` (1452) | A version for a missing campaign | **400** `INVALID_REFERENCE` |
| `ER_ROW_IS_REFERENCED_2` (1451) | Hard-deleting a campaign that has versions | **409** `STILL_REFERENCED` |
| `ER_CHECK_CONSTRAINT_VIOLATED` (3819) | `ends_at` before `starts_at` | **400** `CONSTRAINT_VIOLATION` |
| `ER_DATA_TOO_LONG`, `ER_INVALID_JSON_TEXT`, ... | 256-character name, `{not json` | **400** `INVALID_DATA` |
| `ER_LOCK_DEADLOCK`, `ER_LOCK_WAIT_TIMEOUT` | Retries exhausted | **503** `DATABASE_BUSY` |
| `ECONNREFUSED`, `PROTOCOL_CONNECTION_LOST`, "Queue limit reached." ... | Database down, or the pool queue full | **503** `DATABASE_UNAVAILABLE` |
| anything else | – | **500** (a real bug) |

All of these were produced by **real** MySQL in the tests, not faked.

### Three rules in the mapping

1. **Never leak the MySQL message.** `Duplicate entry '2222...' for key 'campaigns.uq_campaigns_public_id'` reveals table names, constraint names and even data. A test checks the HTTP response contains none of it. The original error is kept as `cause`, so it's still **logged**.
2. **503, not 500, when the database is down.** 500 means "our code has a bug". 503 means "temporarily unavailable, try again". Monitoring and clients treat them differently.
3. **Mapping is a safety net.** Services should catch the cases they expect and throw a **specific**, friendly error:

   ```ts
   if (duplicateKeyName(error) === 'uq_cv_one_draft_per_campaign') {
     throw new ConflictError('This campaign already has a draft');
   }
   ```

   `duplicateKeyName()` pulls the key name out of the MySQL message. The test proves it identifies both `uq_campaigns_public_id` and `uq_cv_one_draft_per_campaign`.

---

## 8. SQL injection, and `execute` vs `query`

### The attack, demonstrated

The test inserts a campaign called "Secret campaign", then searches with this "name": `nothing' OR '1'='1`.

**Unsafe: building SQL with a template string:**

```ts
pool.query(`SELECT name FROM campaigns WHERE name = '${input}'`)
// becomes: SELECT name FROM campaigns WHERE name = 'nothing' OR '1'='1'
//                                                          ↑ the quote ends the string; the rest is now SQL
// → returns ['Secret campaign']   LEAKED
```

**Safe: a placeholder:**

```ts
pool.execute('SELECT name FROM campaigns WHERE name = ?', [input])
// MySQL looks for a campaign literally named "nothing' OR '1'='1"
// → returns []
```

With a placeholder, the SQL **structure** and the **data** travel separately. The input can never become SQL code. This is why the rule is absolute: **every value goes through `?`. No exceptions, even for values you think are safe.**

### `execute()` vs `query()`

| | `execute(sql, params)` | `query(sql, params)` |
|---|---|---|
| How | **Server-side prepared statement**: MySQL parses the SQL once, and values are sent separately in a binary format | mysql2 **escapes** the values and builds one SQL string on the client |
| Safe from injection with `?` | Yes | Yes (escaping) |
| Reuse | mysql2 caches the prepared statement per connection, so repeated queries skip parsing | – |
| Use for | All normal queries with values | Statements that can't be prepared, e.g. `SET time_zone`, multi-statement migration files |

**Identifiers can't be placeholders.** `?` works for **values** only, not table or column names. If a name must vary, use `mysql.escapeId(name)` (Phase 2's `db:reset`), or better, choose from a fixed list in code (the `countRows` test helper only accepts three table names, enforced by its TypeScript type).

### Checked: `LIMIT ?`

Older combinations of mysql2 and MySQL 8 rejected `execute('... LIMIT ?', [2])` with a number. We tested it with mysql2 3.26 and MySQL 9.3, and all forms work. Phase 10's pagination can use `LIMIT ?` safely. (Lesson: check claims you read online against *your* versions.)

---

## 9. What happens when the database disappears at runtime

Tested on the running server. We **locked the `nordcart_app` account and killed its connections**, instead of stopping MySQL, so the old app on port 4000 kept working:

| Step | `/health/ready` | `/health/live` |
|---|---|---|
| Normal | 200 | 200 |
| Account locked, connections killed | **503** | **200** |
| Account unlocked | **200**, without restarting the server | 200 |

What this shows:

- **Readiness** correctly said "don't send me traffic", and **liveness** correctly said "don't restart me" (Phase 3's design working for real).
- The real reason (`ER_ACCOUNT_HAS_BEEN_LOCKED`) went **only to the log**.
- **The pool healed itself.** mysql2 drops connections the server closed, and opens fresh ones for the next query. No restart needed after the outage.

---

## 10. Testing lessons from this phase

**Integration tests vs unit tests**

| | Unit tests (Phase 3) | Integration tests (Phase 4) |
|---|---|---|
| Database | Faked | **Real MySQL** (`nordcart_test`) |
| Speed | Milliseconds | About half a second for 20 |
| Proves | Our logic | That our code **and** MySQL behave together as expected |

Transactions, deadlocks and constraint errors are behaviour of **MySQL**. A fake can't prove them, so these need the real thing.

**Test isolation:** before each test, `clearTables()` empties the tables (children first, because of foreign keys). It uses `DELETE`, since the app user can't `TRUNCATE` (that needs the `DROP` privilege). Because every file shares one database, `fileParallelism: false` runs test files one at a time.

**Test your tests:** a test that can't fail is worthless. We temporarily broke the code (removed `release()`) and confirmed the leak test **failed**. Professionals call this idea **mutation testing**.

**Reserved words strike again:** a test used `AS stored` as a column alias, and MySQL rejected it, because `STORED` is a keyword (`AS (...) STORED` for generated columns). Phase 1 hit the same thing with `ssl`. Use descriptive aliases like `stored_value`.

---

## Try it yourself

1. **Feel a transaction by hand.** Open two terminals with `mysql -uroot -p nordcart_dev`.
   - Terminal 1: `START TRANSACTION; UPDATE campaigns SET name = 'changed' WHERE id = 1;`
   - Terminal 2: `SELECT name FROM campaigns WHERE id = 1;` still shows the **old** name (isolation).
   - Terminal 1: `ROLLBACK;`. Terminal 2 again: unchanged.
   - Repeat with `COMMIT;` instead.
2. **Create a deadlock by hand.** Two terminals, both running `START TRANSACTION;`.
   - Terminal 1: `SELECT * FROM campaigns WHERE id = 1 FOR UPDATE;`
   - Terminal 2: `SELECT * FROM campaigns WHERE id = 2 FOR UPDATE;`
   - Terminal 1: `UPDATE campaigns SET name = name WHERE id = 2;` (it waits)
   - Terminal 2: `UPDATE campaigns SET name = name WHERE id = 1;` → `ERROR 1213 (40001): Deadlock found`
   - Then run `SHOW ENGINE INNODB STATUS\G` and find the "LATEST DETECTED DEADLOCK" section. Afterwards, `ROLLBACK;` in both terminals.
3. **See a lock wait.** As in exercise 2, but only terminal 2 tries to lock row 1 while terminal 1 holds it. Watch it wait, then `ROLLBACK` in terminal 1 and see it continue immediately.
4. **Break the leak test yourself.** Remove `connection.release()` in `transaction.ts`, then run `npx vitest run tests/db.integration.test.ts -t "never leaks" --testTimeout=5000` from `services/api-v2`. Restore it afterwards.
5. **Try the injection yourself:** `mysql -uroot -p nordcart_dev -e "SELECT name FROM campaigns WHERE name = 'nothing' OR '1'='1'"`. Now imagine that string came from a search box.
6. **Read the mapping in action:** in `tests/db.integration.test.ts`, change one expected code (e.g. `DUPLICATE_ENTRY` → `DUPLICATE`), run the tests and read the failure message. Undo it.

## Self-check questions

<details><summary>1. What does ACID stand for? Give a NordCart example of atomicity.</summary>

Atomicity, Consistency, Isolation, Durability. Atomicity example: creating a campaign inserts a `campaigns` row and its first `campaign_versions` row. Both happen, or (if the second fails) the first is undone too, so a campaign never exists without a version.
</details>

<details><summary>2. Inside <code>withTransaction</code>, why must you use <code>connection</code> and not <code>pool</code>?</summary>

A transaction lives on one connection. `pool.execute` borrows a different connection, so that statement runs outside the transaction: it isn't rolled back and can't see the transaction's uncommitted rows.
</details>

<details><summary>3. Why must <code>release()</code> be in <code>finally</code>? What happens if it isn't?</summary>

`finally` runs after success and after errors. Without it, each failed transaction keeps its connection forever (a leak). After 10 leaks the pool is empty, and every later query waits forever, freezing the API. The test proved it: the query hung until the timeout.
</details>

<details><summary>4. When does <code>withTransaction</code> destroy a connection instead of releasing it?</summary>

When rollback itself fails (for example the network dropped). The connection's state is unknown and might still be inside a half-finished transaction, so it must not be handed to another request.
</details>

<details><summary>5. What is a deadlock? How does InnoDB resolve it, and what does our code do?</summary>

Two transactions each wait for a lock the other holds. InnoDB detects the cycle, rolls back one (the victim) and returns `ER_LOCK_DEADLOCK`. `withTransaction` retries the victim after a small random delay, up to 3 attempts in total. If that still fails, it maps to 503 `DATABASE_BUSY`.
</details>

<details><summary>6. Why must the transaction callback have no side effects like sending emails?</summary>

On a deadlock it runs again. An email sent on the first attempt would be sent twice, and an email sent before a rollback would describe something that never happened. Do side effects after the transaction commits.
</details>

<details><summary>7. Why is a database outage a 503 and not a 500?</summary>

500 means a bug in our code. 503 means a dependency is temporarily unavailable and retrying later may work. Alerting, dashboards and clients treat them differently.
</details>

<details><summary>8. Why map MySQL errors at all? Why not show the MySQL message?</summary>

So clients get meaningful status codes (409, 400, 503) instead of 500. The raw message would leak table names, constraint names and data, so it's only logged (as `cause`).
</details>

<details><summary>9. How do placeholders prevent SQL injection? Can a table name be a placeholder?</summary>

The SQL structure and the values are sent separately, so a value can never be read as SQL code. Only values can be placeholders. Identifiers like table names must come from a fixed list in code, or be escaped with `escapeId`.
</details>

<details><summary>10. What is <code>Queryable</code> for?</summary>

It's the type for "the pool or a single connection". Repository functions accept it, so the same function works on its own and inside a transaction.
</details>

<details><summary>11. During the account-lock test, why was readiness 503 but liveness 200? Was that correct?</summary>

Yes. Readiness checks the database, so it told the load balancer to stop sending traffic. Liveness deliberately doesn't check the database, so the platform wouldn't restart the instance for a problem a restart can't fix. After unlocking, readiness recovered by itself, because the pool replaces dead connections.
</details>

## Interview answers to practise

**"How do you handle transactions?"**

> "I have a `withTransaction` helper. It borrows a connection, begins a transaction, runs a callback with that connection, and commits, or rolls back on any error. The connection is always released in a `finally`; if the rollback itself fails, the connection is destroyed instead, so no request inherits a broken one. I proved the leak protection with a test that runs 30 failing transactions on a pool of 10, and confirmed that test hangs if I remove the release."

**"Have you dealt with deadlocks?"**

> "Yes. InnoDB detects deadlocks and rolls back one transaction with error 1213. My transaction helper retries only that error, up to three attempts, with a random delay so the two transactions don't collide again. The callback must contain only database work, because it can run more than once. I wrote an integration test that creates a real deadlock: two transactions lock the same two rows in opposite order. It asserts that the victim is retried and both succeed. To avoid deadlocks in the first place, I always lock the campaign row first."

**"How do you prevent SQL injection?"**

> "Every value goes through placeholders, using `execute` for prepared statements, never string building. I have a test that demonstrates it: the input `nothing' OR '1'='1` leaks every row with string concatenation and returns nothing with a placeholder. Table or column names can't be placeholders, so those only ever come from fixed values in code."

**"What does your API return when the database rejects something?"**

> "A central mapper turns MySQL errors into API errors: duplicate key becomes 409, foreign-key or check-constraint violations become 400, and a database that's down or overloaded becomes 503. The raw MySQL message never reaches the client, because it would leak table and constraint names; it's kept as the error's cause and logged. Services catch expected cases first, using a helper that tells which unique key was hit, and give a friendlier message."
