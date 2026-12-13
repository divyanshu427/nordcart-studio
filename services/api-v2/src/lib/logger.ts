/**
 * The application logger (pino).
 *
 * - Production/test: one JSON object per line, e.g.
 *     {"level":"info","time":"2026-12-13T15:00:00.000Z","service":"nordcart-api","msg":"listening"}
 *   Log platforms (Datadog, CloudWatch, Loki...) can search and filter these by field.
 * - Development: piped through pino-pretty for colourful, human-readable lines.
 *
 * Never use console.log in the app: it has no levels, no structure, and no request id.
 */
import { hostname } from 'node:os';
import pino, { type LoggerOptions } from 'pino';
import { env } from '../config/env.js';

const isDevelopment = env.NODE_ENV === 'development';

const options: LoggerOptions = {
  level: env.LOG_LEVEL,
  base: { service: 'nordcart-api', env: env.NODE_ENV, pid: process.pid, hostname: hostname() },
  timestamp: pino.stdTimeFunctions.isoTime,
  // Defence in depth: even if some code logs a whole request or user object,
  // these fields are replaced before the line is written.
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'password',
      'passwordHash',
      'password_hash',
      '*.password',
      '*.passwordHash',
      '*.password_hash',
    ],
    censor: '[REDACTED]',
  },
};

if (isDevelopment) {
  options.transport = {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:HH:MM:ss.l',
      // One line per request: "GET /admin/campaigns 200 3ms · req 4d6455bb…".
      // The details hidden here (req, res, responseTime) are still in the JSON
      // logs of every other environment; errors (err) are still printed in full.
      ignore: 'pid,hostname,service,env,req,res,responseTime,reqId',
      messageFormat: '{msg}{if reqId} · req {reqId}{end}',
    },
  };
} else {
  // "level":"info" instead of "level":30 (easier to read and query in log tools).
  options.formatters = { level: (label) => ({ level: label }) };
}

export const logger = pino(options);
