# Phase 9: Authentication and authorization

**What was built:** only logged-in users can use the admin. Admins can do everything; editors can do everything except delete. Every security decision below was tested, and ten planted security bugs were each caught by a test.

**Authentication** = *who are you?* (login). **Authorization** = *what may you do?* (roles).

| Piece | File |
|---|---|
| Sessions table | `migrations/004_create_sessions.sql` |
| Password hashing, session tokens | `src/modules/auth/crypto.ts` |
| SQL for users and sessions | `src/modules/auth/auth.repository.ts` |
| Login / logout / "who is this?" | `src/modules/auth/auth.service.ts` |
| `requireAuth`, `requireRole`, CSRF origin check, cookie settings | `src/modules/auth/auth.middleware.ts` |
| `/auth/login`, `/auth/logout`, `/auth/me` | `src/modules/auth/auth.routes.ts` |
| Create users | `scripts/create-user.ts` (`npm run user:create`) |
| Login page, route guard, logout | `apps/admin/src/features/auth/*`, `apps/admin/src/api/{client,auth}.ts` |
| Tests | `tests/auth.test.ts` (34), `tests/helpers/auth.ts` |

---

## 1. Storing passwords: slow on purpose

Never store passwords; store a **hash**. But **not** SHA-256:

| | SHA-256 | argon2id (what we use) |
|---|---|---|
| Designed to be | Fast | **Slow and memory-hungry** |
| Guesses per second on one GPU | ~10 billion | a few thousand |
| Why it matters | When the `users` table leaks, attackers guess passwords offline. Every guess must cost them as much as possible. | |

```ts
// src/modules/auth/crypto.ts
const ARGON2_OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
```

- **19 MiB of memory per guess** is what defeats GPUs and custom chips: they have lots of cores but little memory per core. These are OWASP's minimum settings, **written out** so a library upgrade can't silently weaken them.
- **Salt:** every hash gets a new random salt, so two people with the same password get different hashes, and precomputed "rainbow tables" are useless.
- **The hash describes itself:**

  ```
  $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>
  ```

  `verify()` reads the settings from the stored hash, so you can raise the settings later and old hashes still verify.
- `verify` compares in **constant time** (see section 4). Never compare hashes with `===`.
- **Length limits:** at least 12 characters when a password is *created*; at most 128 always, because hashing a 10 MB "password" would be a cheap way to tie up the CPU.

**Proof:** `SELECT LEFT(password_hash, 31) FROM users` shows `$argon2id$v=19$m=19456,t=2,p=1$`, and a test checks that no hash contains the password.

### Creating users without leaking the password

```bash
npm run user:create -- --email ana@example.com --role admin     # asks twice, hidden
printf '%s\n' "$PASSWORD" | npm run user:create -- --email ...  # scripts: from stdin
```

The password is **never a command-line argument**: those end up in shell history and are visible to every program through `ps`. That's the same rule as with the root password in Phase 7.

---

## 2. Sessions vs JWT

After login, every request must prove "I'm still that user". There are two common designs:

| | Server-side session (chosen) | JWT |
|---|---|---|
| The browser holds | A random id (meaningless by itself) | A signed token containing the user's data |
| Each request | Looks the id up in the database | Checks the signature, no lookup |
| Logout / "kick this user out" | **Delete the row: instant** | Hard: the token stays valid until it expires (unless you add a blocklist, which is a lookup again) |
| Changing someone's role | Takes effect immediately | Only after their token expires |
| Cost | One indexed lookup per request (~0.1 ms) | None |

For an admin tool with a handful of users, **revocability beats the saved lookup**. JWTs shine when many independent services must verify identity without sharing a database.

### The session token is stored hashed

```
browser cookie:  nordcart_session=Qm9vb2s4...  (43 chars = 256 random bits)
sessions.id:     SHA-256 of that = 64 hex chars
```

If the `sessions` table leaks (a backup, an injection bug), the attacker gets hashes, and **a hash can't be put in a cookie**. Why SHA-256 here, when section 1 said "never SHA-256"? Passwords are chosen by humans and are guessable. Tokens are 256 random bits: there's nothing to guess, so a fast hash is enough.

```sql
id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
```

`ascii_bin` means byte-for-byte comparison (no case-insensitive matching) and one byte per character instead of up to four.

### The session's lifecycle

| Event | What happens |
|---|---|
| Login | New random token. Row inserted with `expires_at = UTC_TIMESTAMP(3) + INTERVAL 12 HOUR` (database clock). Old expired sessions of this user are deleted. |
| Each request | `requireAuth`: hash the cookie, `SELECT ... JOIN users WHERE s.id = ? AND s.expires_at > UTC_TIMESTAMP(3)` |
| Login while holding a session | The old session is deleted (**rotation**: prevents *session fixation*, where an attacker plants a known session id in your browser before you log in) |
| Logout | Row deleted: the token is worthless even if someone copied it. Cookie cleared. |
| Expiry | The query no longer finds it: 401, and the dead cookie is cleared |
| User deleted | `ON DELETE CASCADE` removes all their sessions: logged out everywhere |

A malformed cookie (wrong length, SQL in it) is rejected by a format check **before** any query.

---

## 3. The cookie

```
Set-Cookie: nordcart_session=<token>; Max-Age=43200; Path=/; HttpOnly; SameSite=Lax
```

| Attribute | Protects against |
|---|---|
| `HttpOnly` | **XSS stealing the session:** JavaScript (including injected scripts) can't read `document.cookie` for it |
| `SameSite=Lax` | **Most CSRF:** the cookie isn't sent on cross-site POST/DELETE, but still is when you follow a link to the admin |
| `Secure` (production) | The cookie never travels over plain HTTP |
| `__Host-` name prefix (production) | Browsers only accept it with `Secure`, `Path=/` and no `Domain`, so a sibling subdomain can't overwrite it |
| `Max-Age` | Matches the server-side expiry |

The admin talks to the API through the Vite proxy, which is the **same origin**. So `fetch` sends the cookie automatically, and no CORS credentials setup is needed.

---

## 4. Login failures that reveal nothing

```json
{ "error": "Invalid email or password", "code": "INVALID_CREDENTIALS" }
```

The **same** answer for "no such email" and "wrong password". Otherwise an attacker learns which emails have accounts (**account enumeration**) and can focus on them.

**But the message isn't the only clue; time is too.** Checking a wrong password runs argon2 (~15 ms). An unknown email would return after just the database lookup (~1 ms). A stopwatch reveals the difference. So for unknown emails we still run a full argon2 check against a dummy hash:

```ts
if (!user) {
  await burnPasswordCheck(password);   // same time cost as a real check
  throw invalidCredentials();
}
```

A test measures the median of 7 attempts each and requires the unknown-email time to be at least half the wrong-password time. With the dummy check removed, that test fails.

### Brute force: rate limiting

```ts
LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, limit: 5, skipSuccessfulRequests: true };
```

That allows 5 **failed** attempts per 15 minutes per IP, then 429, even with the right password. Successful logins don't count, so someone who logs in often is never locked out.

Limits of this design:
- It's **per IP**: an attacker with many IPs gets more tries, which is where per-account limits or CAPTCHAs come in.
- It's **per process**: with several API instances, use a shared store like Redis (Phase 10).

---

## 5. CSRF, and why `SameSite` wasn't enough here

**CSRF** (cross-site request forgery): a page on another site makes *your* browser send a request to *our* API, and the browser attaches *your* cookie.

`SameSite=Lax` blocks that **from other sites**. But:

| | Example |
|---|---|
| **Origin** = scheme + host + **port** | `http://localhost:5173` ≠ `http://localhost:5174` |
| **Site** = scheme + registrable domain, **no port** | both are `http://localhost` → **same site** |

Cookies ignore ports. So the storefront (5174) is the **same site** as the admin (5173), and `SameSite=Lax` would happily send the admin's cookie with a POST from a storefront page. If the storefront ever had an XSS bug, it could **publish or delete campaigns**. In production, the same applies to subdomains (`shop.example.com` vs `admin.example.com`).

**The fix: check `Origin` on every state-changing request.** Browsers always send it on POST, PUT, PATCH and DELETE.

```ts
// ADMIN_ORIGINS = http://localhost:5173 (deliberately NOT the storefront)
if (SAFE_METHODS.has(req.method) || origin === undefined || allowedOrigins.includes(origin)) next();
else throw new ForbiddenError('Request origin not allowed', { code: 'ORIGIN_NOT_ALLOWED' });
```

- It uses its own list, **`ADMIN_ORIGINS`**, separate from `CORS_ORIGINS`. CORS lists the storefront because it may **read** the storefront endpoint; that must not mean it may **write**. A planted bug that reused `CORS_ORIGINS` was caught by the "POST from the storefront → 403" test.
- **No `Origin` at all** (curl, scripts) is allowed: those don't carry a victim's browser cookies.
- **Reads** aren't checked: CORS already prevents other sites from reading responses.
- **Login is protected too.** "Login CSRF" logs a victim into the *attacker's* account, so anything the victim then enters lands in the attacker's hands.

---

## 6. Authorization: 401 vs 403

```ts
app.use('/admin', rateLimiter, trustedOrigin, requireAuth, campaignRouter);
router.delete('/campaigns/:campaignId', requireRole('admin'), validate(...), controller.remove);
```

| Code | Meaning | What the client should do |
|---|---|---|
| **401** `UNAUTHENTICATED` | "I don't know who you are" | Go to the login page |
| **403** `FORBIDDEN` | "I know who you are, and you may not do this" | Logging in again won't help |
| **403** `ORIGIN_NOT_ALLOWED` | "This request didn't come from the admin app" | — |

**Order matters:**
1. The rate limit comes first, so it also slows anyone guessing session tokens.
2. The origin check runs before any database lookup.
3. `requireRole` runs after `requireAuth`, because it needs to know who you are.

**Hiding the Delete button for editors is convenience, not security.** The server checks every request, whatever the browser shows. A test calls `DELETE` as an editor directly and gets 403.

### Recording who did what

`campaigns.created_by` and each new version's `created_by` come from the logged-in user (`currentUser(res).id`), never from the request body. The versions page now shows the creator's email.

---

## 7. The front end

| Piece | Job |
|---|---|
| `api/client.ts` | Any 401 → `/login?next=<current page>` (except the auth calls themselves) |
| `RequireAuth` | Wraps every page but `/login`: asks `/auth/me` once, redirects if not logged in |
| `LoginPage` | Form; shows the server's message; after login goes back to `next` |
| `AccountMenu` | Email, role, Log out (a full page reload clears all cached data) |

**Open redirect:** `?next=` comes from the URL, so an attacker could send `/login?next=https://evil.example`. After a real login, the victim would land on a fake site. `safeNext()` only accepts paths starting with a single `/`.

---

## 8. Tests

```
Test Files  11 passed (11)
     Tests  170 passed (170)       (136 before + 34 in tests/auth.test.ts)
```

Existing endpoint tests now log in through a helper that inserts a user and session **directly**. Argon2 is slow on purpose, so the password is hashed once per file. The real login flow has its own tests.

The auth tests cover:
- **Login:** the cookie flags, token stored only as a hash, case-insensitive email, identical failures and timing, 400 vs 401, the rate limit, and that successful logins don't count.
- **Sessions:** `/auth/me`, logout killing a copied cookie, two devices, expiry, garbage tokens, cascade on user delete.
- **Authorization:** every `/admin` route returns 401 without a cookie and writes nothing; the storefront stays public; editors get 403 on delete, admins don't; `created_by` is recorded.
- **CSRF:** admin origin OK, no origin OK, foreign site 403, **storefront 403**, reads unaffected, login CSRF blocked.

### Ten planted security bugs, ten catches

| Planted bug | Caught by |
|---|---|
| No dummy argon2 check for unknown emails | timing test |
| "No such user" message | identical-answers test (+ timing) |
| Cookie not `HttpOnly` | cookie-flags test |
| Token stored in plain text | "only the SHA-256" test |
| Expiry ignored | expired-session test |
| Editors may delete | editor 403 test |
| Writes trust `CORS_ORIGINS` (includes the storefront) | "POST from the storefront → 403" |
| Logout only clears the cookie | logout + rotation tests |
| Successful logins count toward the limit | "successful logins don't use up attempts" |
| No session rotation on re-login | rotation test |

Coverage rose (branches 86.5% → 89.5%), and the thresholds were ratcheted up to match.

---

## Try it yourself

1. **Log in for real.** Your two dev accounts' passwords are in `services/api-v2/.env` (`SMOKE_PASSWORD` is the admin, `DEV_EDITOR_PASSWORD` the editor). Run `npm run dev`, open http://localhost:5173, and you land on the login page. Log in as the editor: no Delete buttons. Log out, log in as the admin: Delete is back.
2. **Look at the cookie.** DevTools → Application → Cookies → `localhost`: `nordcart_session`, with HttpOnly ✓ and SameSite Lax. In the Console, `document.cookie` does **not** show it.
3. **Compare cookie and database.**
   - Copy the cookie value, then run `printf '%s' '<value>' | shasum -a 256`.
   - In `mysql -uroot -p nordcart_dev`, run `SELECT id, expires_at FROM sessions;`.
   - The hash matches. The token itself is nowhere in the database.
4. **Revoke a session.** While logged in, run `DELETE FROM sessions;` in MySQL, then click anything in the admin. You're sent to the login page, with `?next=` pointing back.
5. **Be the attacker.** Log in, copy the cookie, then:

   ```bash
   curl -s -X POST -H 'Origin: http://localhost:5174' -H 'Cookie: nordcart_session=<value>' localhost:4001/admin/campaigns
   ```

   You get 403 `ORIGIN_NOT_ALLOWED`. Repeat with `Origin: http://localhost:5173`: 201. (Delete that campaign afterwards.)
6. **Hit the login limit.** Type a wrong password 5 times on the login page; the 6th attempt says "Too many requests". Restart the API to reset it (the counts live in memory).

## Self-check questions

<details><summary>1. Why argon2id for passwords but SHA-256 for session tokens?</summary>

Passwords are human-chosen and guessable, so each guess must be slow and memory-hard. Session tokens are 256 random bits: nothing to guess, so a fast hash is enough. It only stops a leaked table from giving usable cookies.
</details>

<details><summary>2. What is a salt, and where is it stored?</summary>

Random data mixed into each hash, so equal passwords get different hashes and precomputed tables are useless. It's stored inside the argon2 hash string itself.
</details>

<details><summary>3. Why sessions in MySQL instead of JWTs here?</summary>

Instant revocation: logout, role changes and "log out everywhere" take effect immediately by deleting rows. The cost (one indexed lookup per request) is trivial for an admin tool.
</details>

<details><summary>4. Unknown email and wrong password return the same message. Why isn't that enough?</summary>

Response time can differ: without a password check, unknown emails answer much faster. A dummy argon2 check makes both take similar time.
</details>

<details><summary>5. The cookie is <code>SameSite=Lax</code>. Why also check <code>Origin</code>?</summary>

SameSite works per *site*, and sites ignore ports (and treat subdomains alike). The storefront on localhost:5174 is the same site as the admin on :5173, so SameSite wouldn't stop a storefront page from sending a publish request with the admin's cookie.
</details>

<details><summary>6. Why is <code>ADMIN_ORIGINS</code> separate from <code>CORS_ORIGINS</code>?</summary>

CORS_ORIGINS includes the storefront, because it may read the storefront endpoint. Being allowed to read must not mean being allowed to change campaigns.
</details>

<details><summary>7. 401 or 403: an editor deletes a campaign? A request with an expired cookie?</summary>

Editor delete → 403 (we know who you are; not allowed). Expired cookie → 401 (we no longer know who you are; log in).
</details>

<details><summary>8. What is session fixation, and how is it prevented here?</summary>

An attacker plants a known session id in the victim's browser before they log in, then uses it afterwards. Here every login issues a brand-new token and deletes any session the browser already had.
</details>

<details><summary>9. The Delete button is hidden for editors. Is that the security?</summary>

No. It's convenience. The server enforces roles on every request (`requireRole('admin')`); a test calls DELETE directly as an editor and gets 403.
</details>

<details><summary>10. What's an open redirect, and where could it have happened?</summary>

Redirecting to a URL taken from the request. `/login?next=https://evil.example` would send a freshly logged-in user to a fake site. `safeNext()` only allows paths that start with a single `/`.
</details>

## Interview answers to practise

**"How does authentication work in your app?"**

> "Server-side sessions. Passwords are hashed with argon2id at OWASP's settings. On login I generate a 256-bit random token, store only its SHA-256 in a MySQL `sessions` table with an expiry, and put the token in an httpOnly, SameSite=Lax cookie, Secure with the `__Host-` prefix in production. Each request hashes the cookie and does one primary-key lookup. Logout deletes the row, so it's instant, and deleting a user cascades to their sessions. I chose sessions over JWTs because revocation matters more than saving one indexed lookup in an admin tool."

**"How do you protect the login endpoint?"**

> "Same message for unknown email and wrong password, and similar timing too: unknown emails still run a dummy argon2 check, and a test compares median response times. Five failed attempts per 15 minutes per IP, where successful logins don't count. Every login issues a fresh token, which prevents session fixation. Login also has the CSRF origin check, against login CSRF."

**"How do you prevent CSRF?"**

> "Two layers. SameSite=Lax stops cross-site requests from carrying the cookie. But SameSite works per site, and the storefront on another port counts as the same site, so on top of that every state-changing request must carry an Origin from a dedicated admin-origin list, separate from the CORS list that includes the storefront. A test shows a POST from the storefront origin gets 403."

**"Authentication vs authorization?"**

> "Authentication is who you are: requireAuth turns a session cookie into a user, or returns 401. Authorization is what you may do: requireRole('admin') returns 403 for editors on delete. The UI hides the button too, but that's just convenience; the server enforces it, and there's a test for it."
