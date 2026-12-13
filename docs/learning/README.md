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
| 1 | MySQL databases, users and privileges | Not started |
| 2 | Schema design and migrations | Not started |
| 3 | Express skeleton: config, logging, errors, shutdown | Not started |
| 4 | Database layer: pool, transactions | Not started |
| 5 | Read endpoints | Not started |
| 6 | Write endpoints and concurrency | Not started |
| 7 | Connecting the front ends | Not started |
| 8 | Automated tests | Not started |
| 9 | Authentication and authorization | Not started |
| 10 | Production build and deployment | Not started |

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
