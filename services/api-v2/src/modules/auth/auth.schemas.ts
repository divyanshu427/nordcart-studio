import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from './crypto.js';

/**
 * POST /auth/login. Deliberately loose: only shape and size are checked.
 * Rules like "at least 12 characters" apply when a password is CREATED;
 * checking them at login would tell an attacker about the password policy and
 * lock out older accounts.
 */
export const loginBody = z.object({
  email: z
    .string({ required_error: 'email is required' })
    .trim()
    .toLowerCase()
    .min(1, 'email is required')
    .max(255),
  password: z
    .string({ required_error: 'password is required' })
    .min(1, 'password is required')
    .max(PASSWORD_MAX_LENGTH),
});
export type LoginBody = z.infer<typeof loginBody>;
