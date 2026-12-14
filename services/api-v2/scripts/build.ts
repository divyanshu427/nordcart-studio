/**
 * Production build: TypeScript → plain JavaScript that `node` runs directly.
 *
 *   npm run build   →   dist/server.js, dist/migrate.js, dist/create-user.js, dist/cleanup-sessions.js
 *   npm start       →   node dist/server.js
 *
 * What goes INTO the bundle: our own code and @nordcart/shared (a workspace
 * package that only ships raw .ts, which node can't run).
 * What stays OUTSIDE: every real npm package (express, mysql2, @node-rs/argon2...).
 * They're installed normally in production (npm ci --omit=dev). Some can't be
 * bundled at all: argon2 is a native binary, pino starts worker threads from files.
 */
import { build, type Plugin } from 'esbuild';
import { rm } from 'node:fs/promises';

const externalNpmPackages: Plugin = {
  name: 'external-npm-packages',
  setup(b) {
    // Bare imports ("express", "@node-rs/argon2") are external, EXCEPT our workspace packages.
    b.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith('@nordcart/') ? undefined : { path: args.path, external: true },
    );
  },
};

await rm('dist', { recursive: true, force: true });

const result = await build({
  entryPoints: {
    server: 'src/server.ts',
    migrate: 'scripts/migrate.ts',
    'create-user': 'scripts/create-user.ts',
    'cleanup-sessions': 'scripts/cleanup-sessions.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22', // the oldest Node in package.json "engines"
  sourcemap: true, // stack traces point at the .ts lines (run with --enable-source-maps)
  plugins: [externalNpmPackages],
  logLevel: 'info',
  metafile: true,
});

const bundled = Object.keys(result.metafile.inputs).filter((file) => file.includes('packages/shared'));
console.log(`[build] bundled ${bundled.length} file(s) from @nordcart/shared`);
