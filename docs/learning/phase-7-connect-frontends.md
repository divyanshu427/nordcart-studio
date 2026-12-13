# Phase 7: Connecting the front ends

**What was done:** the admin app and storefront now run on the new API (port 4001). The old API is retired, MySQL `root` has a password, and there's a one-command smoke test for the whole stack. A short phase, but it's where "my backend works" becomes "the **product** works".

| Change | File(s) |
|---|---|
| Admin proxy → 4001 | `apps/admin/vite.config.ts` |
| Storefront URL from env | `apps/storefront/src/App.tsx`, `src/vite-env.d.ts`, `.env.example` |
| Contract fix: `name`, `publishedAt` on versions | `packages/shared/src/types.ts` |
| One log line per request; full URLs | `services/api-v2/src/middleware/requestLogger.ts`, `src/lib/logger.ts` |
| Smoke test | `services/api-v2/scripts/smoke.ts` (`npm run smoke`) |
| Old API archived | `archive/old-api/` |
| Root scripts, README | `package.json`, `README.md` |

---

## 1. Two ways a browser reaches an API

The two front ends reach the API in **different** ways on purpose, and it's worth understanding both.

### Admin: a dev-server proxy (same origin)

```
browser ──GET /admin/campaigns──▶ Vite :5173 ──forwards──▶ API :4001
          (same origin as the page)
```

```ts
// apps/admin/vite.config.ts
proxy: { '/admin': process.env.API_PROXY_TARGET ?? 'http://localhost:4001' }
```

- The admin code calls a **relative** path (`/admin/...`), so it has no API URL in it at all.
- To the browser it's the **same origin** as the page, so **CORS doesn't apply**.
- In production, a reverse proxy (nginx, a load balancer) plays the same role, sending `/admin/*` to the API.

### Storefront: a direct cross-origin call (CORS)

```
browser on :5174 ──GET http://localhost:4001/storefront/...──▶ API :4001
                   Origin: http://localhost:5174
API ──▶ Access-Control-Allow-Origin: http://localhost:5174   (allowed by CORS_ORIGINS)
```

- The storefront calls a **different origin**, so the browser asks the API "may this page read your response?". That's CORS (Phase 3).
- The API's address must be **configured**, not hard-coded.

---

## 2. Front-end environment variables are PUBLIC

```ts
// apps/storefront/src/App.tsx
const API_URL = import.meta.env.VITE_API_URL;
if (!API_URL) throw new Error('VITE_API_URL is not set. Copy apps/storefront/.env.example to .env.development.');
```

| | Backend `.env` | Frontend `VITE_` variables |
|---|---|---|
| Read when | At runtime, on the server | At **build** time |
| Ends up | Only in server memory | **Inlined into the JavaScript every visitor downloads** |
| May contain secrets? | Yes (that's what it's for) | **Never** |

Vite only exposes variables whose names start with `VITE_`, exactly so you can't leak `DB_PASSWORD` by accident. An API **URL** is fine to expose; an API **key** isn't.

Vite loads `.env.development` for `vite` (dev) and `.env.production` for `vite build`. Following the same rule as the API, only `.env.example` is committed.

**Fail fast:** a missing URL throws a clear error at startup, instead of quietly calling `undefined/storefront/...` and showing a confusing "No active campaign".

`src/vite-env.d.ts` tells TypeScript which variables exist, so a typo like `VITE_API_ULR` is a compile error.

---

## 3. The shared contract caught a real bug

Running `tsc` on the admin **before** changing anything showed:

```
CampaignEditorPage.tsx(28,22): error TS2339: Property 'name' does not exist on type 'CampaignVersion'.
VersionsPage.tsx(12,39):        error TS2339: Property 'name' does not exist on type 'CampaignVersion'.
```

The admin read `version.name`, but the **shared type** (the contract between API and front ends) didn't declare it. It worked at runtime only because the old API happened to send it. Phase 5 discovered the same thing by reading the React code; Phase 7 fixed it at the source:

```ts
// packages/shared/src/types.ts
export interface CampaignVersion {
  id: number;
  campaignId: string;
  name: string;                 // added: the editor reads it
  ...
  publishedAt: string | null;   // added: the API sends it
}
```

Now the API's mapper returns exactly `CampaignVersion`, and **API + admin + storefront all typecheck against one definition** (`npm run typecheck`). If the API stops sending `name`, the build fails instead of the editor showing "Untitled Campaign".

**Lesson:** always take a **baseline** (typecheck, tests) before changing anything, so you know which errors were already there.

---

## 4. Smoke testing

A **smoke test** asks "is anything on fire?". It's fast, broad and shallow. It comes from hardware: switch it on and see if smoke comes out.

`npm run smoke` (with `npm run dev` running) replays what a person does in the admin, **using the same requests the React code sends, in the same order**:

```
  ✓  1. list page loads (2 campaigns)
  ✓  2. create campaign → 201, v1
  ✓  3. editor loads draft v1 with the campaign name
  ✓  4. save draft with hero + coupon + productGrid → 200, v1
  ✓  5. publish → 200, v1 published
  ✓  6. storefront shows it, with every block, CORS OK
  ✓  7. edit after publish → v2 draft; versions page lists v2 draft, v1 published
  ✓  8. delete → 200, gone from the list
All good.
```

Design choices:

- **Through the real proxy** (5173), so the Vite config is tested too.
- **With the storefront's `Origin` header**, so CORS is tested too.
- **Blocks built like the editor builds them:** `{ id: crypto.randomUUID(), type, data: structuredClone(BLOCK_DEFAULTS[type]) }`. That also proves the editor's default blocks pass the API's validation.
- **Cleans up** in `finally`, even after a failure, so no test campaign is left on the storefront.
- **Fails loudly:** exit code 1 plus a hint ("Is the stack running?"), so CI or a deploy script can rely on it (Phase 10).

| | Unit/integration tests (`npm test`) | Smoke test (`npm run smoke`) |
|---|---|---|
| Runs against | Test database, app in memory | The **real running stack** |
| Checks | Every rule and edge case | "The main path works end to end" |
| When | Every change | After starting/deploying |

**It doesn't replace looking at the screen:** it can't tell you a button is hidden or a layout is broken. That's the manual browser check.

---

## 5. Logs: one line per request

**Before** (development), each request printed about 10 lines, and the path was wrong:

```
INFO: GET /campaigns 200 1ms
    req: { "id": "4d64...", "method": "GET", "url": "/admin/campaigns" }
    res: { "statusCode": 200 }
    responseTime: 1
```

**After:**

```
INFO: GET /admin/campaigns 200 21ms · req 25f75541-9192-42ae-b668-94f692183b47
INFO: POST /admin/campaigns 201 18ms · req 659cdc40-...
INFO: POST /admin/campaigns/f78b.../publish 200 5ms · req fc015e50-...
WARN: GET /admin/campaigns/not-a-uuid/versions 400 1ms · req 19bc6652-...
```

What changed:

1. **`req.originalUrl`, not `req.url`.** Inside `app.use('/admin', router)`, Express strips the mount point from `req.url` while the router runs. `originalUrl` always has the full path.
2. **`quietReqLogger: true`** (pino-http). Lines logged *during* a request carry only `{ reqId }` instead of a copy of the request.
3. **pino-pretty `messageFormat: '{msg}{if reqId} · req {reqId}{end}'`** and `ignore: '...,req,res,responseTime,reqId'` fold the id into the line and hide the bulk, **in development only**.

**Production loses nothing.** It still writes one JSON object per line, with every field:

```json
{"level":"info","time":"2026-12-13T15:45:37.039Z","service":"nordcart-api","env":"production",
 "reqId":"2968...","req":{"id":"2968...","method":"GET","url":"/admin/campaigns"},
 "res":{"statusCode":200},"responseTime":13,"msg":"GET /admin/campaigns 200 13ms"}
```

Humans read dev logs; **machines** read production logs (search, alerts, dashboards). Format each for its reader. Errors (`err` with its stack) are still printed in full in both.

---

## 6. Locking down `root`

### Before changing it: what depends on it?

Setting a password on `root` affects the **whole MySQL server**, not just this project. So first:

- `SHOW DATABASES` revealed other projects' databases (`demo`, `divy1`, `employee_management`, `cruddb`).
- A search of the other projects found that the **original** `nordcart-studio` (not this copy) still logs in as passwordless root, and would break.
- **This** project no longer needs root at all: the API uses `nordcart_app`, migrations use `nordcart_migrator`.

That's a habit worth having: **find out what depends on something before you change it**.

### How it was set without exposing it

```bash
( umask 077; openssl rand -base64 33 | tr -d '/+=\n' | cut -c1-32 > ~/nordcart-mysql-root-password.txt )
printf "ALTER USER 'root'@'localhost' IDENTIFIED BY '%s';\n" "$(cat ~/nordcart-mysql-root-password.txt)" | mysql -uroot
```

- **`umask 077`**: the file is created readable only by you (`-rw-------`), so there's never even a moment when it's readable by others.
- **Letters and digits only**: no quote can break the SQL string.
- **Piped through stdin with the shell's built-in `printf`**: the password never appears on the screen, in shell history, or in the process list (`ps`). `mysql -p<password>` on the command line would expose it in all three.

### Proof

```
root, no password      → ERROR 1045 (28000): Access denied for user 'root'@'localhost' (using password: NO)
root, with password    → logged in as root@localhost
API /health/ready      → {"status":"ready","checks":{"database":"ok"}}
npm test               → 92 passed
```

The app was completely unaffected. That's the payoff of Phase 1's **least privilege**: the running system never depended on the most powerful account.

**Now:** move the password into a password manager, then delete the file (`rm ~/nordcart-mysql-root-password.txt`). Use `mysql -uroot -p` from now on.

---

## 7. Retiring the old API

`services/api` moved to `archive/old-api/`, together with its `docker-compose.yml`. That file started a MySQL container with root password `nordcart` for the old API; Phase 10 builds a proper one.

- **Moved, not deleted:** the study notes compare against its code, and moving is easy to undo. Git history would keep it anyway.
- `archive/` **isn't** an npm workspace (`apps/*`, `services/*`, `packages/*`), so `npm install` no longer installs its dependencies. The lockfile lost `uuid` and `@types/uuid`, and the API v2 uses Node's built-in `crypto.randomUUID()`.
- Before archiving, I checked that **nothing referenced port 4000** anymore. The admin's error message ("Is the API running on port 4000?") was updated too.

---

## 8. Things that went wrong (and what they teach)

| What happened | Lesson |
|---|---|
| `pkill -f "src/server.ts" -n` meant to stop a throwaway production instance, but stopped the **dev API**. When it exited, the whole `npm run dev` group went down. | Kill by **exact PID** (`lsof -t -iTCP:4002 -sTCP:LISTEN`), not by a name pattern that several processes share. Bonus: graceful shutdown worked as designed ("finishing in-flight requests → shutdown complete"). |
| `npm install` warned that esbuild's install script was skipped (npm 11 requires approval for install scripts). | Don't ignore it, and don't blindly approve it: **check**. esbuild's platform binary comes from an optional package, and a one-line `esbuild.transform(...)` proved it works. |

---

## Try it yourself

1. **The manual check (do this one!):** `npm run dev`, then open http://localhost:5173.
   - Create a campaign. Add a hero, a coupon and a product grid; edit their fields. Save, then publish.
   - Open the versions page.
   - Open http://localhost:5174: your campaign should be there. It may take up to 30 s (the storefront response is cached for `max-age=30`), or open it in a new private window.
   - Edit and save again: the editor shows v2. Delete the campaign from the list.
   - Watch the `[api]` lines in the terminal while you click: one line per request.
2. **See the cache in the browser.** In DevTools → Network, click the `active` request on the storefront and find `Cache-Control: public, max-age=30`. Reload: it says "(disk cache)".
3. **Break the contract on purpose.** In `packages/shared/src/types.ts`, rename `name` to `title` in `CampaignVersion`, then run `npm run typecheck`. Count how many places in the API **and** the admin now fail. Undo it.
4. **Break the env var.** Rename `apps/storefront/.env.development`, restart, and open the storefront: read the error in the browser console. Rename it back.
5. **Break the smoke test.** Stop the API (Ctrl+C) and run `npm run smoke`: note the message and `echo $?`, which shows 1.

## Self-check questions

<details><summary>1. Why does the admin need no CORS, but the storefront does?</summary>

The admin calls a relative path on its own origin (5173) and Vite forwards it, so the browser sees a same-origin request. The storefront calls a different origin (4001) directly, so the browser enforces CORS.
</details>

<details><summary>2. Can you put an API key in a <code>VITE_</code> variable?</summary>

No. `VITE_` variables are inlined into the JavaScript bundle that every visitor downloads, so they're public. Only non-secret settings such as URLs belong there.
</details>

<details><summary>3. The admin worked at runtime, so why did the missing <code>name</code> in the shared type matter?</summary>

Without it in the contract, nothing stops the API from dropping the field: the editor would silently show "Untitled Campaign". With it in the shared type, that change becomes a compile error across all three projects.
</details>

<details><summary>4. What's the difference between the smoke test and <code>npm test</code>?</summary>

`npm test` checks every rule and edge case against a test database with the app in memory. The smoke test checks that the main user path works on the real running stack (proxy, CORS, all three services). It's broad and shallow.
</details>

<details><summary>5. Why did logs show <code>/campaigns</code> instead of <code>/admin/campaigns</code>?</summary>

Inside a router mounted with `app.use('/admin', router)`, Express removes the mount path from `req.url`. `req.originalUrl` keeps the full path.
</details>

<details><summary>6. Development logs hide <code>req</code>/<code>res</code>. Did production lose information?</summary>

No. Only the pretty printer (development) hides them. Production writes JSON with `reqId`, `req`, `res` and `responseTime` on every request line.
</details>

<details><summary>7. Why pipe the root password into <code>mysql</code> instead of using <code>mysql -p&lt;password&gt;</code>?</summary>

Command-line arguments are visible in the process list and saved in shell history. Through stdin with a shell built-in, the password never appears anywhere but the file.
</details>

<details><summary>8. Setting the root password didn't affect the API or tests. Why not?</summary>

Least privilege (Phase 1): the API uses `nordcart_app` and migrations use `nordcart_migrator`. Nothing in the running system ever used root.
</details>

## Interview answers to practise

**"How do your front ends talk to the backend?"**

> "The admin uses a dev-server proxy: it calls relative `/admin` paths on its own origin and Vite forwards them, so there's no CORS and no URL in the code. In production a reverse proxy plays that role. The storefront calls the API directly across origins; its URL comes from a build-time `VITE_API_URL` variable, and the API allows that origin through CORS. Front-end env variables are public, so no secrets go there."

**"How do you keep the frontend and backend in sync?"**

> "A shared TypeScript package defines the API contract, and the API's mapper and both front ends compile against it. When I connected the front ends, typechecking showed the admin read a `name` field the shared type didn't declare. It only worked by accident. I added it to the contract, so now if the API ever drops it, the build fails instead of the UI quietly breaking."

**"How do you know the whole system works after a deploy?"**

> "A smoke test replays the main user journey against the running stack: through the real proxy, with the storefront's CORS origin, building blocks exactly like the editor does. It cleans up after itself and exits non-zero on failure, so a deploy script can gate on it. It complements the full test suite; it doesn't replace it."
