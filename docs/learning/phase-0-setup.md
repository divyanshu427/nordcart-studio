# Phase 0: Project setup (git, npm, workspaces, TypeScript)

**What was built:** version control for the whole project, plus an empty but properly configured TypeScript service at `services/api-v2`. The new backend will grow inside it.

**Files created or changed**

| File | Purpose |
|---|---|
| `.gitignore` | Tells git which files to never track |
| `services/api-v2/package.json` | Describes the new API: its name, scripts and packages |
| `services/api-v2/tsconfig.json` | TypeScript compiler settings |
| `services/api-v2/src/server.ts` | Temporary placeholder that proves the setup works (replaced in Phase 3) |
| `package.json` (root) | Added the `dev:api2` script |
| `package-lock.json` (root) | Updated automatically by npm with exact package versions |

---

## 1. Git: version control

### What git is

Git records **snapshots** of your project over time. Each snapshot is a **commit**, with a message explaining what changed.

With git you can:

- go back to any earlier version
- see exactly what changed and when (`git log`, `git diff`)
- work on several things at once using branches
- share code through GitHub and collaborate through pull requests

### What we ran

```bash
git init -b main          # turn this folder into a git repository; the first branch is called "main"
git add -A                # "stage" all files: mark them for the next commit
git commit -m "..."       # save the snapshot
git switch -c phase-0/api-v2-setup   # create a new branch and move to it
```

### `.gitignore`: what must never be committed

```gitignore
node_modules/     # 191 MB of downloaded packages. Anyone can rebuild it with `npm install`.
dist/             # build output, generated from source
.env              # secrets (database passwords)
.env.*            # .env.test, .env.production, ...
!.env.example     # ...but DO commit the example file. The "!" means "except".
.DS_Store         # macOS folder clutter
```

Why this matters:

- **Never commit secrets.** Anything pushed to GitHub should be treated as public forever. Bots scan GitHub for leaked passwords within minutes. Deleting the file later doesn't help, because it stays in the git history.
- **Never commit `node_modules`.** It's huge, specific to your operating system, and fully reproducible from `package-lock.json`.

### Branches: why we didn't work on `main`

```
main:                    A (initial commit)
                          \
phase-0/api-v2-setup:      B (phase 0 work)
```

- `main` should always contain working code.
- New work happens on a **branch**. When it's finished and checked, it's **merged** into `main`.
- On a team, the merge happens through a **pull request (PR)**: a page on GitHub where others review the change first.
- We use one branch per phase. Your git history then reads like the story of the project, which recruiters do look at.

### Commit messages

A good commit message has a short summary line, then a body explaining **what** and **why**:

```
Phase 0: scaffold services/api-v2 workspace

- Add root .gitignore (node_modules, dist, .env files, OS clutter)
- Create @nordcart/api-v2 workspace: Express 5, mysql2, zod 3 ...
```

"fixed stuff" or "update" tells nobody anything six months later.

---

## 2. npm and `package.json`

### What npm does

npm (Node Package Manager):

1. **downloads libraries** (packages) from the npm registry into `node_modules/`
2. **records** which ones your project needs, in `package.json`
3. **runs scripts** you define (`npm run dev`, `npm test`)

### Our `package.json`, field by field

```jsonc
{
  "name": "@nordcart/api-v2",   // "@nordcart/" is a scope: it groups our own packages together
  "version": "0.1.0",
  "private": true,              // stops anyone accidentally publishing this to the public npm registry
  "type": "module",             // use modern `import`/`export` (ESM) instead of old `require()`
  "engines": { "node": ">=22" },// documents which Node versions this project supports
  "scripts": {
    "dev": "tsx watch --env-file-if-exists=.env src/server.ts",
    "typecheck": "tsc --noEmit",
    "test": "vitest run --passWithNoTests"
  },
  "dependencies": { ... },      // needed when the app RUNS
  "devDependencies": { ... }    // needed only while DEVELOPING
}
```

### `dependencies` vs `devDependencies`

| Runtime `dependencies` | Why | Development `devDependencies` | Why |
|---|---|---|---|
| `express` | Web framework: routes, middleware | `typescript` | The `tsc` compiler / type checker |
| `mysql2` | Talks to the MySQL database | `tsx` | Runs `.ts` files directly in development |
| `zod` | Validates incoming data | `@types/node`, `@types/express`, ... | Type definitions for libraries written in plain JS |
| `pino`, `pino-http` | Fast structured (JSON) logging | `pino-pretty` | Makes logs human-readable in your terminal only |
| `helmet` | Sets security-related HTTP headers | `vitest` | Test runner |
| `cors` | Controls which websites may call the API | `supertest` | Sends fake HTTP requests to the app in tests |
| `express-rate-limit` | Blocks clients that send too many requests | | |
| `@nordcart/shared` | Our own shared Zod schemas and types | | |

In production you install with `npm ci --omit=dev`. That skips the right-hand column: smaller, faster, and less to attack.

### Version numbers (semver)

`"express": "^5.3.0"` uses **semantic versioning**: `MAJOR.MINOR.PATCH`.

| Part | Bumped when | Example |
|---|---|---|
| MAJOR | Changes that **can break** your code | 4.x to 5.0: Express changed how async errors work |
| MINOR | New features, nothing broken | 5.2 to 5.3 |
| PATCH | Bug fixes only | 5.3.0 to 5.3.1 |

- `^5.3.0` (caret) means "5.3.0 or newer, but **below 6.0.0**". You get fixes and features, but never a breaking change.
- Special case: for `0.x` versions, the caret is stricter. `^0.2.3` means "below 0.3.0", because before 1.0 every minor version may break things.

### `package-lock.json`

`package.json` says "any 5.x". The lockfile records the **exact** version installed (for example `5.3.0`) for every package, including the packages *your* packages depend on (hundreds of them).

- **Commit it.** It guarantees that your laptop, your teammate's laptop and the production server all run identical code.
- `npm install` may update the lockfile. `npm ci` ("clean install") installs **exactly** what the lockfile says and fails if it doesn't match `package.json`. CI servers and Dockerfiles use `npm ci`.

---

## 3. npm workspaces (the monorepo)

The root `package.json` contains:

```json
"workspaces": ["apps/*", "services/*", "packages/*"]
```

Every folder matching those patterns is a **workspace**: its own package, living in one repository. That's why simply creating `services/api-v2/package.json` made it part of the project.

What workspaces give you:

1. **One install for everything.** `npm install` at the root installs every workspace's packages.
2. **Import each other by name.** npm creates a link: `node_modules/@nordcart/shared` points to `packages/shared`. Your API can `import { campaignConfigSchema } from '@nordcart/shared'`, and edits to the shared package show up instantly.
3. **Run commands in one workspace:** `npm -w services/api-v2 run typecheck` (`-w` = `--workspace`).

### Hoisting, and why two Express versions exist

npm saves disk space by putting packages in the **root** `node_modules` when it can ("hoisting"). But the old API needs Express 4 and your API needs Express 5, so the two can't share one copy:

```
node_modules/express                    -> 4.22.1   (hoisted: used by services/api)
services/api-v2/node_modules/express    -> 5.3.0    (nested: used by your API)
```

Node looks for a package in the **nearest** `node_modules` first, walking up the folders. So your API finds 5.3.0, and the old API finds 4.22.1.

**A subtle catch we found.** `npm ls express` shows:

```
@nordcart/api-v2
├─┬ express-rate-limit@8.7.6
│ └── express@4.22.1 deduped     <- not 5.3.0!
├── express@5.3.0
```

`express-rate-limit` was hoisted to the **root** `node_modules`. When it looks for `express`, the nearest copy is the root's 4.22.1.

- `express` is a **peer dependency** of `express-rate-limit`: "I work alongside whatever Express *you* use, I don't bring my own."
- We checked the package's code: only its **type definition** files import `express`. Its runtime code doesn't. So there's no real problem.
- The mismatch disappears completely in Phase 7, when the old API (and Express 4) is removed.

**Lesson:** in a monorepo with mixed versions, always check `npm ls <package>` when something behaves strangely.

### Why `@nordcart/shared` had to be added by hand

`npm install @nordcart/shared` **failed**. npm went looking for it on the public registry, where it doesn't exist. For a local workspace package, you add `"@nordcart/shared": "*"` to `dependencies` yourself, then run `npm install`, and npm creates the link.

---

## 4. The zod version pin: a real bug avoided

We installed `zod@^3.24.0` instead of the latest zod (version 4). Here's why.

- `@nordcart/shared` builds its schemas with **zod 3**.
- If the API installed **zod 4**, the project would contain **two separate copies** of zod.
- In Phase 3, the error handler will check `if (err instanceof ZodError)`.
- `instanceof` checks whether an object was created by **that exact class**. A `ZodError` from zod 3 (thrown by the shared schemas) is **not** an instance of zod 4's `ZodError` class, even though the two look identical.
- The check would silently return `false`. Invalid requests would then return **500 Internal Server Error** instead of **400 Bad Request**.

`npm ls zod` now shows `zod@3.25.76 deduped` everywhere: a single copy.

**Lesson:** when packages share objects or classes across boundaries, keep them on the **same major version** of the library.

---

## 5. TypeScript configuration (`tsconfig.json`)

```jsonc
{
  "extends": "../../tsconfig.base.json",   // inherit the shared settings, including "strict": true
  "compilerOptions": {
    "noEmit": true,                  // only CHECK types; don't write .js files
    "module": "ESNext",
    "moduleResolution": "bundler",   // how `import` paths are resolved (explained below)
    "lib": ["ES2023"],               // which built-in JS features exist
    "types": ["node"],               // load Node's types (process, Buffer); no browser/DOM types
    "noUncheckedIndexedAccess": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true
  },
  "include": ["src", "scripts", "tests"]
}
```

### The important options explained

**`strict: true`** (from the base config) turns on all of TypeScript's main safety checks. The biggest one: `null` and `undefined` must be handled explicitly.

**`noUncheckedIndexedAccess`** is the most useful extra check for a database app. Without it:

```ts
const [rows] = await pool.execute('SELECT ... WHERE id = ?', [id]);
const campaign = rows[0];          // TypeScript says: Campaign
console.log(campaign.name);        // crashes at runtime if no row was found!
```

With it:

```ts
const campaign = rows[0];          // TypeScript says: Campaign | undefined
console.log(campaign.name);        // compile error: "campaign is possibly undefined"
if (!campaign) throw new NotFoundError('Campaign not found');   // forced to handle it
console.log(campaign.name);        // OK
```

The compiler forces you to handle "not found", which is one of the most common sources of bugs.

**`noUnusedParameters`**: Express error handlers must take 4 parameters `(err, req, res, next)`, even if you don't use them all. Prefix unused ones with `_` (`_req`, `_next`) to tell TypeScript "this is intentional".

**`moduleResolution: "bundler"`**: `@nordcart/shared` exports raw `.ts` files and uses imports without file extensions (`./schemas` rather than `./schemas.js`). The stricter `"NodeNext"` mode would reject that. `"bundler"` accepts it, and it matches how we'll build for production in Phase 10 (a bundler, `tsup`).

**`noEmit: true`**: in development, `tsx` runs the code. For production, Phase 10 uses a bundler. So `tsc` is used purely as a **checker**.

---

## 6. tsx vs tsc: running vs checking

This is important, and many beginners get it wrong.

| Tool | What it does | Speed | Finds type errors? |
|---|---|---|---|
| `tsx` | **Strips** the types and runs the JavaScript | Very fast | **No** |
| `tsc --noEmit` | **Checks** all types, runs nothing | Slower | **Yes** |

So `npm run dev` (tsx) will happily run code that has type errors. That's why there's a separate `typecheck` script. Run it before every commit. In Phase 10, CI will run it automatically and block broken code.

`tsx watch` also restarts the server automatically every time you save a file.

---

## 7. Environment variables and `--env-file-if-exists`

Settings that differ between machines (database host, passwords, port) must **not** be written in code. They're passed in as **environment variables** and read from `process.env`.

In development, they live in a `.env` file:

```bash
DB_USER=nordcart_app
DB_PASSWORD=...
```

- Node has this built in: `node --env-file=.env` loads the file. No `dotenv` package needed.
- We use the **`--env-file-if-exists`** variant. In production there **is no `.env` file**: the hosting platform (Docker, Railway, AWS) injects the variables directly. Plain `--env-file` would crash if the file is missing. The "if exists" version just continues.
- That's why you currently see `.env not found. Continuing without it.` It's harmless and goes away once Phase 1 creates the file.

---

## 8. Other things we saw during install

### `npm audit`: 8 vulnerabilities

`npm audit` checks your installed packages against a database of known security holes. It reported 8. **All of them are in old packages used by the existing apps**: Express 4's `body-parser` and `path-to-regexp`, and front-end build tools like `postcss` and `nanoid`. None are in the new API's packages.

We deliberately didn't fix them in Phase 0, because `npm audit fix` changes packages for the other apps too. It's a separate task. Most will disappear when the old Express 4 API is removed in Phase 7.

**Lesson:** read the audit report. Don't blindly run `npm audit fix --force`: "force" allows **major** upgrades, which can break things.

### `install-scripts` warnings

npm printed: `packages have install scripts not yet covered by allowScripts: esbuild ...`.

- Some packages run a script automatically when installed (`postinstall`).
- That script can run **any code on your machine**. This is a common route for **supply-chain attacks**, where a hacked package steals passwords during install.
- Newer npm versions don't run these scripts until you approve them.

Everything still works here, because `esbuild` (used inside `tsx` and `vitest`) also ships its compiled program as a separate platform-specific package.

---

## 9. How we verified Phase 0

| Check | Command | Result |
|---|---|---|
| Types are valid | `npm -w services/api-v2 run typecheck` | exit code 0 |
| tsx runs, shared package linked | `npx tsx src/server.ts` | `scaffold OK: node v26.8.1, shared schema valid=true` |
| Test runner works | `npm -w services/api-v2 test` | exit code 0 (no tests yet) |
| Old app not broken | `curl localhost:4000/health`, plus the admin and storefront pages | all 200 |
| Secrets are ignored | `git check-ignore -v .env services/api-v2/.env` | both matched by `.gitignore` |

**Exit codes:** every program returns a number when it finishes. `0` means success and anything else means failure. CI systems and scripts rely on this. (We double-checked them, because piping output through `tail` hides the real exit code.)

---

## Try it yourself

1. **Look at the history.** Run `git log --oneline`, then `git show --stat HEAD`. Which files did the Phase 0 commit change?
2. **Prove `tsx` doesn't type-check.**
   - Add `const n: number = "hello";` to `services/api-v2/src/server.ts`.
   - Run `npx tsx services/api-v2/src/server.ts`. It still runs!
   - Now run `npm -w services/api-v2 run typecheck`. It fails.
   - Remove the line again.
3. **See `noUncheckedIndexedAccess` in action.**
   - Add `const arr = [1, 2, 3]; const x: number = arr[5];` and run the type check. Read the error.
   - Remove the line again.
4. **See the two Express versions.** Run `npm ls express`, then `cat services/api-v2/node_modules/express/package.json | grep '"version"'`.
5. **Check what git ignores.** Run `git check-ignore -v node_modules`. Which line of `.gitignore` matched?
6. **Read the lockfile.** Search `package-lock.json` for `"node_modules/zod"`. What exact version is installed?

## Self-check questions

<details><summary>1. Why is <code>node_modules</code> not committed to git?</summary>

It's huge (191 MB here), contains files specific to your operating system, and can be rebuilt exactly from `package-lock.json` with `npm ci`.
</details>

<details><summary>2. What's the difference between <code>dependencies</code> and <code>devDependencies</code>?</summary>

`dependencies` are needed when the app runs in production (express, mysql2). `devDependencies` are only needed while developing (typescript, vitest). Production installs skip dev dependencies with `npm ci --omit=dev`.
</details>

<details><summary>3. What does <code>^5.3.0</code> allow?</summary>

Any version from 5.3.0 up to, but not including, 6.0.0. That means minor and patch updates, but never a new major version that might break things.
</details>

<details><summary>4. <code>npm install</code> vs <code>npm ci</code>?</summary>

`npm install` resolves versions from `package.json` and may update the lockfile. `npm ci` installs exactly what the lockfile says, deletes any existing `node_modules` first, and fails if the lockfile and `package.json` disagree. Use `npm ci` in CI and Docker.
</details>

<details><summary>5. Why did we pin zod to version 3?</summary>

The shared package uses zod 3. A second copy (zod 4) would make `err instanceof ZodError` return false for errors from the shared schemas, so validation errors would become 500s instead of 400s.
</details>

<details><summary>6. Does <code>tsx</code> catch type errors? So what do we do about it?</summary>

No. It only strips types and runs the code. We run `tsc --noEmit` (the `typecheck` script) separately, before committing and in CI.
</details>

<details><summary>7. Why <code>--env-file-if-exists</code> instead of <code>--env-file</code>?</summary>

In production there's no `.env` file: the platform injects environment variables directly. `--env-file` would crash when the file is missing; the "if exists" version carries on.
</details>

<details><summary>8. Why work on a branch instead of <code>main</code>?</summary>

`main` should always work. Work happens on a branch and is merged (on a team, through a reviewed pull request) once it's finished. That keeps history clean and makes changes easy to review or undo.
</details>

## Interview answers to practise

**"How is your project structured?"**

> "It's a monorepo using npm workspaces: two React apps, the Node API, and a shared package with TypeScript types and Zod schemas. The front end and back end validate campaign data with the exact same schemas, so they can't drift apart."

**"Tell me about a tricky problem you ran into."**

> "When I set up the backend, the latest zod was version 4, but our shared schema package used zod 3. Two copies of zod would have meant `instanceof ZodError` failing for errors from the shared schemas, so validation errors would have come back as 500s instead of 400s. I pinned the API to the same major version and checked with `npm ls zod` that only one copy was installed."

**"How do you keep secrets out of your repo?"**

> "Secrets only live in environment variables. Locally they're in a `.env` file that's in `.gitignore`. I commit a `.env.example` with fake values so others know which variables are needed. In production, the platform injects the variables, so the app loads the file only if it exists."
