# Phase 1: MySQL databases, users and privileges

**What was built:** two databases (`nordcart_dev` for development, `nordcart_test` for automated tests) and two MySQL user accounts with deliberately limited permissions. Their passwords are stored in local `.env` files that are never committed.

**Files created or changed**

| File | Committed? | Purpose |
|---|---|---|
| `services/api-v2/.env` | **No** (ignored) | Real settings and passwords for development |
| `services/api-v2/.env.test` | **No** (ignored) | The same, but pointing at `nordcart_test` |
| `services/api-v2/.env.example` | Yes | A template showing every setting, with fake values |
| `BACKEND_PLAN.md` | Yes | Phase 1 ticked off; `DB_SSL` added for Phase 4 |

Nothing in the MySQL server itself is stored in git. That's why this guide records the exact SQL, so you (or a teammate) can recreate it.

---

## 1. How MySQL is organised

```
MySQL server (one program, running on your Mac at 127.0.0.1:3306)
├── database: nordcart        ← used by the OLD api (left untouched)
├── database: nordcart_dev    ← NEW: your development data
│   └── tables (created in Phase 2)
├── database: nordcart_test   ← NEW: wiped and refilled by tests
└── user accounts (stored in the special `mysql` database)
    ├── root@localhost                 ← all-powerful admin
    ├── nordcart_migrator@localhost    ← NEW: can change table structure
    └── nordcart_app@localhost         ← NEW: can only read/write rows
```

- **Server:** the MySQL program itself. One server can hold many databases.
- **Database** (MySQL also calls it a **schema**): a named container of tables. Think of it as one project's data.
- **Table:** rows and columns, like a strict spreadsheet. Created in Phase 2.
- **User account:** a login. In MySQL, an account is **`'name'@'host'`**: the same name connecting from a different place is a different account.
  - `'nordcart_app'@'localhost'` can only log in from **this machine**. Even someone who stole the password couldn't use it from another computer.

### Why a separate test database

Automated tests (Phase 8) delete all rows before every test, so each test starts clean. If tests ever pointed at your dev database, they'd wipe your data. A separate `nordcart_test` database makes that mistake much harder. Phase 8 adds a second safety guard: tests refuse to run unless the database name ends in `_test`.

---

## 2. Checking the server before changing anything

A professional habit: **look before you change**. We first checked the server's settings:

```sql
SELECT VERSION(), @@max_connections, @@skip_name_resolve,
       @@require_secure_transport, @@bind_address, @@port;
```

| Setting | Value | What it means for us |
|---|---|---|
| `VERSION()` | 9.3.0 | New enough for `CHECK` constraints, `JSON` and generated columns (needs 8.0.16+) |
| `@@bind_address` | 127.0.0.1 | The server **only accepts connections from this machine**. Nobody on your Wi-Fi can reach it. Good. |
| `@@port` | 3306 | MySQL's standard port |
| `@@max_connections` | 151 | At most 151 connections at once. Our pool will use 10, leaving room for other tools. |
| `@@skip_name_resolve` | 0 (off) | MySQL turns the IP `127.0.0.1` back into the name `localhost`, so our `@'localhost'` accounts match TCP connections too |
| `@@require_secure_transport` | 0 (off) | Unencrypted connections are allowed. Fine locally (see section 8). |
| character set / collation | utf8mb4 / utf8mb4_0900_ai_ci | The modern defaults (see the next section) |
| `sql_mode` | includes `STRICT_TRANS_TABLES` | Bad data is **rejected** instead of silently changed |

We also confirmed that no `nordcart_dev` database or `nordcart_*` user already existed, so nothing would be overwritten.

> Small gotcha we hit: `SELECT @@have_ssl AS ssl` failed with a syntax error, because `ssl` is a **reserved word** in MySQL and can't be used as a plain alias. Either pick another name or wrap it in backticks: `` AS `ssl` ``.

---

## 3. Creating the databases: character set and collation

```sql
CREATE DATABASE nordcart_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE nordcart_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
```

### Character set: *which characters can be stored*

- **`utf8mb4`** stores **every** Unicode character: all languages, plus emoji (which take 4 bytes each, hence "mb4" = up to 4 bytes per character).
- MySQL's old **`utf8`** (now called `utf8mb3`) only stores up to 3 bytes per character, so emoji and some rare characters **fail**. We proved it:

```sql
CREATE TABLE t3 (s VARCHAR(10)) CHARACTER SET utf8mb3;
INSERT INTO t3 VALUES ('hi 😀');
-- ERROR 1366: Incorrect string value: '\xF0\x9F\x98\x80' for column 's'

CREATE TABLE t4 (s VARCHAR(10)) CHARACTER SET utf8mb4;
INSERT INTO t4 VALUES ('hi 😀');   -- works
```

Marketing campaigns (headlines, coupon text) **will** contain emoji, so `utf8mb4` is required.

### Collation: *how text is compared and sorted*

`utf8mb4_0900_ai_ci` breaks down as:

- `0900`: Unicode 9.0 sorting rules
- **`ai`**: accent-insensitive, so `'cafe' = 'café'`
- **`ci`**: case-insensitive, so `'abc' = 'ABC'`

We checked it:

```sql
SELECT 'abc' = 'ABC';                       -- 1 (true)
SELECT 'cafe' = 'café';                     -- 1 (true)
SELECT 'abc' = 'ABC' COLLATE utf8mb4_bin;   -- 0 (false): "bin" compares exact bytes
```

**Why this matters later:**

- **Good:** in Phase 9, `UNIQUE(email)` treats `Ana@x.com` and `ana@x.com` as the same email, which is what we want.
- **Watch out:** a `UNIQUE` index on coupon codes would also treat `SAVE10` and `save10` as duplicates. Our Zod schema already forces coupon codes to be uppercase, so it doesn't bite here, but always ask yourself "should this comparison care about case?"

---

## 4. User accounts and the principle of least privilege

**Principle of least privilege:** every account gets **only** the permissions it needs, nothing more. Then if something is compromised, the damage is limited.

We created two accounts for two different jobs:

```sql
CREATE USER 'nordcart_migrator'@'localhost' IDENTIFIED BY '<generated password>';
CREATE USER 'nordcart_app'@'localhost'      IDENTIFIED BY '<generated password>';

-- The migrator changes table STRUCTURE (DDL) and may touch data
GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE
  ON nordcart_dev.*  TO 'nordcart_migrator'@'localhost';
GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE
  ON nordcart_test.* TO 'nordcart_migrator'@'localhost';

-- The app only reads and writes ROWS (DML)
GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_dev.*  TO 'nordcart_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON nordcart_test.* TO 'nordcart_app'@'localhost';
```

### DDL vs DML

| | DDL: Data **Definition** Language | DML: Data **Manipulation** Language |
|---|---|---|
| Changes | The **structure**: tables, columns, indexes | The **data**: rows |
| Statements | `CREATE`, `ALTER`, `DROP` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |
| Who runs it | Migrations (`nordcart_migrator`), only during deploys | The running app (`nordcart_app`), on every request |

### Each privilege explained

| Privilege | Allows | App | Migrator |
|---|---|---|---|
| `SELECT` | Read rows | Yes | Yes |
| `INSERT` | Add rows | Yes | Yes |
| `UPDATE` | Change rows | Yes | Yes |
| `DELETE` | Remove rows | Yes | Yes |
| `CREATE` | Create tables | No | Yes |
| `ALTER` | Change tables (add a column, ...) | No | Yes |
| `DROP` | Delete whole tables (also needed for `TRUNCATE`) | No | Yes |
| `INDEX` | Create and remove indexes | No | Yes |
| `REFERENCES` | Create foreign keys | No | Yes |

**`ON nordcart_dev.*`** means "every table in the `nordcart_dev` database" and nothing outside it. Neither user can see the old `nordcart` database, any other project's database, or MySQL's own `mysql` system database.

**Deliberately *not* granted** to either user: creating databases, managing users, `GRANT OPTION` (passing permissions on to others), `FILE` (reading and writing files on the server), and `SUPER`. Only `root` can do those.

`SHOW GRANTS` also lists `GRANT USAGE ON *.*`. That's MySQL's way of saying "this account may log in", with no actual privileges.

### Why this matters (the real-world reason)

Suppose a bug in the API allows **SQL injection**: an attacker tricks the app into running their own SQL. With the old API, which connects as `root`, they could `DROP` every table, read every database on the server, or create themselves an admin account. With `nordcart_app`, the worst they can do is touch rows in `nordcart_dev`. That's still bad, but far smaller. This idea is called **reducing the blast radius**.

---

## 5. Handling the passwords like production secrets

```bash
gen() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; }
MIGRATOR_PW="$(gen)"; APP_PW="$(gen)"
```

- **`openssl rand`** uses a cryptographically secure random generator. Never invent passwords like `nordcart123`.
- **`tr -dc 'A-Za-z0-9'`** keeps only letters and digits. Symbols such as `#`, `'`, `$` or `=` can break `.env` files, SQL strings or shell commands. 32 letters and digits is still extremely strong (about 190 bits of randomness).
- The passwords were stored in shell variables and went **straight** into MySQL and the `.env` files. They were **never printed** to the screen, never written in this chat, and never put in a committed file.

### Never put a password on the command line

```bash
mysql -u nordcart_app -pMyPassword    # BAD
```

This is bad for three reasons:

1. Commands are saved in your **shell history** (`~/.zsh_history`).
2. While the command runs, **any user on the machine** can see it with `ps aux`.
3. It shows up in screenshots, screen shares and logs.

Safer options:

- `mysql -u nordcart_app -p`: with nothing after `-p`, MySQL **asks** for the password without showing it. Use this when you type commands yourself.
- An **option file** (`[client]` / `user=` / `password=`) passed with `--defaults-extra-file`. That's what our verification checks did, using a temporary file that existed only for the duration of the command.

### File permissions on `.env`

```bash
umask 077      # every new file is readable and writable by its owner only
ls -l .env     # -rw-------   (600)
```

`-rw-------` means only **your** macOS user can read the file. Other accounts on the machine, and many badly-behaved tools, can't.

---

## 6. `.env`, `.env.test` and `.env.example`

| File | Contains | Committed? |
|---|---|---|
| `.env` | Real settings for development (`DB_NAME=nordcart_dev`) | **Never** |
| `.env.test` | Real settings for tests (`DB_NAME=nordcart_test`, `NODE_ENV=test`) | **Never** |
| `.env.example` | Every setting with **fake** values and a comment explaining it | **Yes** |

`.env.example` is documentation. A new developer copies it to `.env` and fills in values. In Phase 3, `src/config/env.ts` will check that every one of these settings is present and valid at startup.

`git status --short --ignored` shows the two real files as `!!`, meaning "ignored". We verified that before committing.

We also checked that Node's built-in `.env` reader understands comments at the end of a line, such as `DB_SSL=false   # true in production`:

```bash
node -e "console.log(require('util').parseEnv(require('fs').readFileSync('.env.example','utf8')))"
# NODE_ENV: 'development', DB_SSL: 'false', ...  → 13 settings, all clean
```

**Note:** every value read from `.env` is a **string**, so `DB_PORT` is `"3306"`, not `3306`, and `DB_SSL` is `"false"`, which counts as **truthy** in JavaScript! Phase 3's config module converts these properly. Never write `if (process.env.DB_SSL)`.

---

## 7. Proving the permissions work

Creating users isn't enough. **Test that the restrictions actually hold.** We ran:

| # | Test | Result | Meaning |
|---|---|---|---|
| 1 | `SHOW GRANTS` for both users | exactly the privileges listed above | Nothing extra was granted |
| 2 | App user logs in over TCP to `127.0.0.1` | `nordcart_app@localhost`, `nordcart_dev` | Login works |
| 3 | App user runs `CREATE TABLE hack` | **ERROR 1142** "CREATE command denied" | The app can't change structure |
| 4 | App user opens the old `nordcart` database | **ERROR 1044** "Access denied ... to database" | The app is confined to its own databases |
| 5 | Wrong password | **ERROR 1045** "Access denied (using password: YES)" | Passwords are enforced |
| 6 | Migrator creates and drops a table in `nordcart_test` | OK | Migrations will work |
| 7 | Migrator runs `CREATE DATABASE evil` | **ERROR 1044** | Even the migrator can't create databases |

**MySQL error codes worth remembering:**

| Code | Meaning |
|---|---|
| 1044 | No access to that **database** |
| 1045 | Login failed (wrong user, password or host) |
| 1142 | The **command** isn't allowed on that table |
| 1062 | Duplicate entry (Phase 2) |
| 1366 | Invalid string value (the emoji in `utf8mb3`) |

Testing what **should fail** is just as important as testing what should work. Testers call this **negative testing**.

---

## 8. Connecting from Node.js (mysql2)

The API will connect through the `mysql2` library, so we tested that exact path:

```
127.0.0.1 OK  nordcart_app@localhost nordcart_dev utf8mb4 TLS cipher: (none)
localhost OK  nordcart_app@localhost nordcart_dev utf8mb4 TLS cipher: (none)
```

### MySQL 9's login method: `caching_sha2_password`

MySQL 8+ uses `caching_sha2_password` by default: a secure way to check passwords that never sends the password in plain text. Some old client libraries can't use it, and fail with "authentication method unknown". We confirmed that `mysql2` handles it.

### Why `DB_HOST=127.0.0.1` and not `localhost`

- **For the `mysql` command-line tool,** `localhost` means "use a **Unix socket file**", not the network. So `mysql -h localhost` and `mysql -h 127.0.0.1` actually connect in two different ways.
- **For Node,** `localhost` may resolve to IPv6 (`::1`) first. Our server only listens on IPv4 `127.0.0.1`. It worked in our test because modern Node tries both, but that costs an extra attempt and depends on Node's settings.
- `127.0.0.1` is explicit: one address, always TCP, the same way the API connects in production. **Explicit beats implicit.**

### TLS (encryption): off locally, on in production

`TLS cipher: (none)` means the connection is **not encrypted**. mysql2 only uses TLS when you ask it to.

- **Locally that's fine:** the traffic never leaves your laptop (`127.0.0.1`).
- **In production** the database is on another machine, maybe in another data centre. Unencrypted, anyone on the network path could read passwords and customer data.
- So we added **`DB_SSL`** (`false` locally, `true` in production). Phase 4 turns it into mysql2's `ssl` option. Never use `rejectUnauthorized: false` in production: it encrypts but no longer checks *who* you're talking to.

---

## 9. What we deliberately postponed

| Item | When | Why not now |
|---|---|---|
| Set a password for `root` | End of Phase 7 | The **old API** logs in as `root` with an empty password. Setting one now would break the running app. |
| Use UTC for every connection | Phase 4 | It's set **per connection** in the pool code (`SET time_zone = '+00:00'`), so it doesn't depend on the server's settings. The server currently uses `SYSTEM` (your Mac's time zone). |
| Turn on TLS | Production (Phase 10) | Only needed when the database is on another machine |
| Remove the old `nordcart` database | Phase 7 | The old API still uses it |

Also note: we left the unrelated `cruduser` account alone. It belongs to another project. **Never change things you don't own** without checking first.

---

## Recreate this setup from scratch

If you ever need to rebuild it (a new laptop, or a teammate):

```bash
mysql -uroot -p     # then paste the CREATE DATABASE / CREATE USER / GRANT statements from sections 3 and 4
cp services/api-v2/.env.example services/api-v2/.env         # fill in the passwords you chose
cp services/api-v2/.env.example services/api-v2/.env.test    # same, but DB_NAME=nordcart_test, NODE_ENV=test
chmod 600 services/api-v2/.env services/api-v2/.env.test
```

To undo everything (for practice):

```sql
DROP USER 'nordcart_app'@'localhost', 'nordcart_migrator'@'localhost';
DROP DATABASE nordcart_dev;
DROP DATABASE nordcart_test;
```

---

## Try it yourself

1. **Log in as the app user, the safe way.**
   - Open `services/api-v2/.env` and copy `DB_PASSWORD`.
   - Run `mysql -u nordcart_app -p -h 127.0.0.1 nordcart_dev` and paste the password when asked (nothing appears on screen; that's normal).
   - Run `SELECT CURRENT_USER();` and `SHOW GRANTS;`.
2. **Try to break things as the app user:** `CREATE TABLE x (id INT);`, `DROP DATABASE nordcart_dev;`, `USE nordcart;`. Read each error code and match it to the table in section 7.
3. **See all accounts and their login methods** (as root): `SELECT user, host, plugin FROM mysql.user;`
4. **Collation experiment** (as root): `SELECT 'Hello' = 'hello', 'Hello' = 'hello' COLLATE utf8mb4_bin;`
5. **Why passwords don't belong on the command line:** run `history | tail -20` and look at what your shell remembered.
6. **Look at the file permissions:** `ls -l services/api-v2/.env*`. Which file is readable by others, and is that OK? (`.env.example` is, and that's fine: it has no secrets.)

## Self-check questions

<details><summary>1. What's the difference between a MySQL server, a database and a table?</summary>

The server is the running MySQL program. A database (also called a schema) is a named container inside the server, usually one per application or environment. A table holds rows and columns inside a database.
</details>

<details><summary>2. What is the principle of least privilege, and how did we apply it?</summary>

Give every account only the permissions it needs. The running app (`nordcart_app`) can only read and write rows (DML) in its own two databases. Only the migration user can change structure (DDL). Neither can create databases or manage users.
</details>

<details><summary>3. Why have a separate migration user at all? Why not give the app DDL rights?</summary>

The app runs all the time and handles untrusted input, so it's the account most likely to be abused (for example via SQL injection). Structure changes happen rarely, only during deploys. Splitting them means a compromised app can't drop or alter tables.
</details>

<details><summary>4. Why <code>utf8mb4</code> instead of <code>utf8</code>?</summary>

MySQL's old `utf8` (utf8mb3) stores at most 3 bytes per character, so it can't store emoji and some other characters (ERROR 1366). `utf8mb4` stores all of Unicode.
</details>

<details><summary>5. What do "ai" and "ci" mean in <code>utf8mb4_0900_ai_ci</code>? Give one way it helps and one way it could surprise you.</summary>

Accent-insensitive and case-insensitive comparison. It helps: unique emails ignore case. It could surprise you: a unique index would treat `SAVE10` and `save10` as duplicates, and `WHERE name = 'cafe'` also matches `café`.
</details>

<details><summary>6. Name three places a password typed as <code>-pSecret</code> can leak.</summary>

Shell history (`~/.zsh_history`), the process list (`ps aux`) while the command runs, and screenshots or screen shares or logs of your terminal.
</details>

<details><summary>7. In JavaScript, what is <code>Boolean(process.env.DB_SSL)</code> when the file says <code>DB_SSL=false</code>?</summary>

`true`! Environment variables are always strings, and the non-empty string `"false"` is truthy. Config values must be parsed explicitly (Phase 3 does this with Zod).
</details>

<details><summary>8. Why is TLS off locally but required in production?</summary>

Locally the traffic only travels inside your own machine (127.0.0.1). In production the app and database are on different machines, so the traffic crosses a network where it could be read or tampered with.
</details>

<details><summary>9. Why didn't we set a root password yet?</summary>

The old API connects as root with an empty password. Setting one now would break the running app. It's done at the end of Phase 7, once the front ends use the new API.
</details>

## Interview answers to practise

**"How did you set up the database?"**

> "I created separate databases for development and tests, with `utf8mb4` so all Unicode including emoji is stored correctly. The application connects with a user that only has `SELECT`, `INSERT`, `UPDATE` and `DELETE` on its own databases. Schema changes run through a separate migration user. So even if there were a SQL injection bug, an attacker couldn't drop tables or read other databases. I also tested the restrictions: the app user gets error 1142 if it tries to create a table."

**"How do you manage secrets?"**

> "Passwords are generated with `openssl rand`, never typed or shown, and live only in `.env` files with 600 permissions that are git-ignored. The repo has a `.env.example` documenting every variable with fake values. In production they'd come from the platform's secret manager instead of a file."

**"Is your database connection encrypted?"**

> "Locally, no. The database only listens on 127.0.0.1, so traffic never leaves the machine. I added a `DB_SSL` setting so that in production the connection uses TLS with certificate verification, which matters once the database is on a separate host."
