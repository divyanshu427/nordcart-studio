/**
 * The ONLY place in the codebase that reads process.env.
 *
 * Every environment variable is parsed and validated here, once, at startup.
 * If anything is missing or invalid the process exits immediately with a clear
 * message ("fail fast"), instead of crashing later in the middle of a request.
 *
 * Everything else imports the typed, frozen `env` object:
 *   import { env } from '../config/env.js';
 */
import { z } from 'zod';

/** "true"/"false" strings → real booleans. (Boolean("false") would be `true`!) */
const booleanString = z
  .enum(['true', 'false'], { message: 'must be "true" or "false"' })
  .transform((value) => value === 'true');

/** "a, b,c" → ["a", "b", "c"] */
const commaSeparatedUrls = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().url('each origin must be a full URL, e.g. http://localhost:5173')));

/** Addresses that never leave this machine. */
export function isLoopbackHost(host: string): boolean {
  return ['127.0.0.1', 'localhost', '::1'].includes(host);
}

const envSchema = z
  .object({
  // --- App ---
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGINS: commaSeparatedUrls.default(''),
  // How many proxies/load balancers sit in front of the app. 0 locally. Needed so
  // req.ip is the real client (rate limiting!) and not the load balancer's address.
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),

  // --- Database (the running app connects as DB_USER) ---
  DB_HOST: z.string().min(1),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  // Restricted to safe characters because the name is also used in lock names and log output.
  DB_NAME: z.string().regex(/^[A-Za-z0-9_]+$/, 'only letters, digits and underscores'),
  DB_USER: z.string().min(1),
  DB_PASSWORD: z.string().min(1),
  DB_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  DB_SSL: booleanString.default('false'),
  // Explicit opt-out of the "TLS in production" rule, for a database reachable
  // ONLY over a private network on the same machine (docker compose's network).
  // Never set it for a database across a real network: use DB_SSL=true there.
  DB_ALLOW_PLAINTEXT: booleanString.default('false'),

  // --- Authentication (Phase 9) ---
  // Origins allowed to send state-changing requests (login, save, publish,
  // delete) with the session cookie: the ADMIN app only. Deliberately separate
  // from CORS_ORIGINS, which also lists the storefront (it may READ the
  // storefront endpoint, but must never be able to publish).
  ADMIN_ORIGINS: commaSeparatedUrls.default('http://localhost:5173'),
  // How long a login lasts. Absolute: the session ends this long after login,
  // however active the user is.
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),

  // --- Migrations only. Optional here; scripts that need them call requireMigratorCredentials(). ---
  MIGRATOR_USER: z.string().min(1).optional(),
  MIGRATOR_PASSWORD: z.string().min(1).optional(),
})
  // Rules that involve SEVERAL variables at once.
  .superRefine((config, ctx) => {
    // Passwords must never cross a real network unencrypted.
    if (
      config.NODE_ENV === 'production' &&
      !config.DB_SSL &&
      !config.DB_ALLOW_PLAINTEXT &&
      !isLoopbackHost(config.DB_HOST)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DB_SSL'],
        message:
          'must be "true" in production when the database is on another host ' +
          '(or set DB_ALLOW_PLAINTEXT=true if it is only reachable over a private network)',
      });
    }
  });

export type Env = Readonly<z.infer<typeof envSchema>>;

/**
 * Parses an environment object. Exported separately from `env` so tests can
 * call it with fake values without touching the real process.env.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    // Print WHICH variables are wrong and why, but never their values: they may be secrets.
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }

  return Object.freeze(result.data);
}

function loadEnv(): Env {
  try {
    return parseEnv(process.env);
  } catch (error) {
    console.error(`[config] ${(error as Error).message}`);
    console.error('[config] Copy services/api-v2/.env.example to .env and fill in the values.');
    process.exit(1);
  }
}

export const env: Env = loadEnv();

/** For migration scripts: the migrator credentials must be present. */
export function requireMigratorCredentials(): { user: string; password: string } {
  if (!env.MIGRATOR_USER || !env.MIGRATOR_PASSWORD) {
    console.error('[config] MIGRATOR_USER and MIGRATOR_PASSWORD are required for migrations.');
    process.exit(1);
  }
  return { user: env.MIGRATOR_USER, password: env.MIGRATOR_PASSWORD };
}
