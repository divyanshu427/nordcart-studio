/**
 * Logs one line per HTTP request, and gives every request an id.
 *
 * The id is:
 *   - taken from the incoming `x-request-id` header if a proxy/client sent a safe one
 *     (so one id can follow a request across several services), otherwise
 *   - a fresh random UUID.
 * It is sent back in the `x-request-id` response header and included in every
 * log line for that request (req.log), and in error responses: so a user can
 * report "request id abc-123 failed" and you can find exactly what happened.
 */
import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import { logger } from '../lib/logger.js';

/** Only short, plain ids are accepted: stops attackers injecting junk into logs. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * The full path. Inside a mounted router (app.use('/admin', router)) Express
 * strips the mount point from req.url ('/campaigns'); originalUrl keeps it
 * ('/admin/campaigns').
 */
const fullUrl = (req: { url?: string }): string => (req as { originalUrl?: string }).originalUrl ?? req.url ?? '';

export const requestLogger = pinoHttp({
  logger,

  // Lines logged DURING a request (req.log.info(...)) carry just { reqId }
  // instead of a copy of the whole request. The final "GET /x 200 3ms" line
  // still has req, res and responseTime.
  quietReqLogger: true,

  genReqId(req, res) {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', id);
    return id;
  },

  // 5xx = error (a bug or outage), 4xx = warn (client mistake), everything else = info.
  customLogLevel(_req, res, error) {
    if (error || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },

  customSuccessMessage: (req, res, responseTime) =>
    `${req.method} ${fullUrl(req)} ${res.statusCode} ${Math.round(responseTime)}ms`,
  customErrorMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode} failed`,

  // Keep request logs small: no headers (they can contain cookies/tokens).
  serializers: {
    req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
    res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
  },

  // Load balancers call health checks every few seconds; logging them all is noise.
  autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
});
