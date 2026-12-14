/**
 * Creates a user who can log in to the admin app.
 *
 *   npm run user:create -- --email ana@example.com --role admin
 *
 * The password is NEVER a command-line argument (it would end up in your shell
 * history and be visible to other programs via `ps`):
 *   - in a terminal, you're asked for it twice, without it being shown;
 *   - in a script, it's read from standard input:
 *       printf '%s\n' "$PASSWORD" | npm run user:create -- --email ... --role editor
 *
 * Only the argon2id HASH is stored. Runs as the app's database user (it only
 * needs INSERT on users).
 */
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { env } from '../src/config/env.js';
import { isDatabaseError } from '../src/db/errors.js';
import { createPool } from '../src/db/pool.js';
import { insertUser } from '../src/modules/auth/auth.repository.js';
import { hashPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../src/modules/auth/crypto.js';

const { values } = parseArgs({
  options: { email: { type: 'string' }, role: { type: 'string', default: 'editor' } },
});

const input = z
  .object({
    email: z.string({ required_error: '--email is required' }).trim().toLowerCase().email('--email must be an email address').max(255),
    role: z.enum(['admin', 'editor'], { message: '--role must be admin or editor' }),
  })
  .safeParse(values);
if (!input.success) {
  for (const issue of input.error.issues) console.error(`[user:create] ${issue.message}`);
  process.exit(1);
}

/** Asks for a line of input without echoing it to the screen. */
async function askHidden(prompt: string): Promise<string> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
  process.stdout.write(prompt);
  const answer = await rl.question('');
  rl.close();
  process.stdout.write('\n');
  return answer;
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? '';
  }
  const first = await askHidden('Password: ');
  const second = await askHidden('Repeat password: ');
  if (first !== second) throw new Error('the two passwords are different');
  return first;
}

const password = await readPassword().catch((error: Error) => {
  console.error(`[user:create] ${error.message}`);
  process.exit(1);
});
if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
  console.error(`[user:create] the password must be ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters`);
  process.exit(1);
}

const pool = createPool();
try {
  await insertUser(pool, { ...input.data, passwordHash: await hashPassword(password) });
  console.log(`[user:create] created ${input.data.role} ${input.data.email} in ${env.DB_NAME}`);
} catch (error) {
  if (isDatabaseError(error) && error.code === 'ER_DUP_ENTRY') {
    console.error(`[user:create] ${input.data.email} already exists`);
  } else {
    console.error('[user:create] failed:', (error as Error).message);
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
