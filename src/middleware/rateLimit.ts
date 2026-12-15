// ══════════════════════════════════════════════════════════════════════
// Rate Limiting
//  - "db" store: fixed-window counters in PostgreSQL (UNLOGGED table),
//    shared by every web instance; used for security-sensitive endpoints
//    (login, registration, payments, outbound messaging)
//  - "memory" store: per-process counters for the cheap global flood guard
// Keys are SHA-256 hashed, so emails / IPs are never stored in clear.
// The limiter fails open on database errors: an outage must not lock
// every user out.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { RateLimitModel } from '../models/rateLimit.model';
import logger from '../utils/logger';
import { getClientIp } from '../utils/clientIp';

const rlLogger = logger.child('RateLimit');

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

function hashKey(name: string, key: string): string {
  return `${name}:${crypto.createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
}

// ── PostgreSQL store ────────────────────────────────────────────────

export async function hitRateLimit(name: string, key: string, windowSeconds: number, max: number): Promise<RateLimitResult> {
  try {
    const { count, retryAfterSeconds } = await RateLimitModel.hit(hashKey(name, key), windowSeconds);
    return { allowed: count <= max, count, limit: max, retryAfterSeconds };
  } catch (err: any) {
    rlLogger.warn('Rate limit store unavailable; allowing request', { name, error: err?.message });
    return { allowed: true, count: 0, limit: max, retryAfterSeconds: 0 };
  }
}

/** Clear a counter, e.g. after a successful login. */
export async function resetRateLimit(name: string, key: string): Promise<void> {
  await RateLimitModel.reset(hashKey(name, key)).catch(() => undefined);
}

// ── Memory store ────────────────────────────────────────────────────

const memoryBuckets = new Map<string, { count: number; resetAt: number }>();
const MEMORY_MAX_KEYS = 100_000;

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of memoryBuckets) if (v.resetAt <= now) memoryBuckets.delete(k);
}, 60_000).unref();

function hitMemory(name: string, key: string, windowSeconds: number, max: number): RateLimitResult {
  const now = Date.now();
  const k = `${name}:${key}`;
  let bucket = memoryBuckets.get(k);
  if (!bucket || bucket.resetAt <= now) {
    if (!bucket && memoryBuckets.size >= MEMORY_MAX_KEYS) {
      return { allowed: true, count: 0, limit: max, retryAfterSeconds: 0 };
    }
    bucket = { count: 0, resetAt: now + windowSeconds * 1000 };
    memoryBuckets.set(k, bucket);
  }
  bucket.count += 1;
  return {
    allowed: bucket.count <= max,
    count: bucket.count,
    limit: max,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

// ── Middleware ──────────────────────────────────────────────────────

export interface RateLimitOptions {
  name: string;
  windowSeconds: number;
  max: number;
  /** Bucket key; return null to skip limiting for this request. Defaults to the client IP. */
  key?: (req: Request) => string | null;
  store?: 'db' | 'memory';
  message?: string;
  /** For HTML form posts: flash the message and redirect here instead of a bare 429. */
  redirectTo?: string | ((req: Request) => string);
}

function wantsJson(req: Request): boolean {
  if (req.xhr || req.path.startsWith('/api/')) return true;
  const accept = String(req.headers.accept || '');
  const contentType = String(req.headers['content-type'] || '');
  return (accept.includes('application/json') && !accept.includes('text/html')) || contentType.includes('application/json');
}

export function formatRetryAfter(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, seconds)} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const store = options.store || 'db';
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = options.key ? options.key(req) : getClientIp(req);
    if (!key) return next();

    const result =
      store === 'memory'
        ? hitMemory(options.name, key, options.windowSeconds, options.max)
        : await hitRateLimit(options.name, key, options.windowSeconds, options.max);

    res.setHeader('RateLimit-Limit', String(result.limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, result.limit - result.count)));
    if (result.allowed) return next();

    rlLogger.warn('Rate limit exceeded', { limiter: options.name, path: req.path, method: req.method });
    const message =
      options.message || `Too many requests. Please wait ${formatRetryAfter(result.retryAfterSeconds)} and try again.`;
    res.setHeader('Retry-After', String(result.retryAfterSeconds));

    if (wantsJson(req)) {
      res.status(429).json({ success: false, message });
      return;
    }
    if (options.redirectTo && typeof (req as any).flash === 'function') {
      req.flash('error', message);
      res.redirect(typeof options.redirectTo === 'function' ? options.redirectTo(req) : options.redirectTo);
      return;
    }
    res.status(429).type('text/plain').send(message);
  };
}

// ── Ready-made limiters ─────────────────────────────────────────────

const ipKey = (req: Request) => getClientIp(req);
const emailKey = (req: Request) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  return email ? email.slice(0, 254) : null;
};
const tenantKey = (req: Request) => (req as any).tenantId || (req as any).user?.tenantId || (req as any).user?.id || getClientIp(req);

export const limiters = {
  /** Coarse per-instance flood guard for all state-changing requests. */
  globalWrites: rateLimit({
    name: 'global-writes',
    store: 'memory',
    windowSeconds: 60,
    max: parseInt(process.env.RATE_LIMIT_WRITES_PER_MIN || '240', 10),
  }),
  /** Brute force: per IP across all accounts. */
  loginByIp: rateLimit({
    name: 'login-ip',
    windowSeconds: 15 * 60,
    max: 30,
    key: ipKey,
    redirectTo: '/auth/login',
    message: 'Too many sign-in attempts from your network. Please wait a few minutes and try again.',
  }),
  /** Credential stuffing / password guessing: per targeted account. */
  loginByAccount: rateLimit({
    name: 'login-account',
    windowSeconds: 15 * 60,
    max: 10,
    key: emailKey,
    redirectTo: '/auth/login',
    message: 'Too many sign-in attempts for this account. Please wait 15 minutes and try again.',
  }),
  register: rateLimit({
    name: 'register-ip',
    windowSeconds: 60 * 60,
    max: 10,
    key: ipKey,
    redirectTo: '/auth/register',
    message: 'Too many sign-up attempts from your network. Please try again later.',
  }),
  /** STK pushes hit real phones: cap them per IP to stop prompt-bombing. */
  paymentInitiation: rateLimit({
    name: 'payment-init-ip',
    windowSeconds: 10 * 60,
    max: 15,
    key: ipKey,
    message: 'Too many payment requests. Please wait a few minutes before trying again.',
  }),
  /** Manual client messaging (reminders, receipts, test messages) per workspace. */
  outboundMessaging: rateLimit({
    name: 'outbound-msg-tenant',
    windowSeconds: 60,
    max: parseInt(process.env.RATE_LIMIT_MESSAGES_PER_MIN || '30', 10),
    key: tenantKey,
    message: 'You are sending messages too quickly. Please wait a minute and try again.',
  }),
  /** Spreadsheet imports parse untrusted files: cap them per workspace. */
  fileImport: rateLimit({
    name: 'file-import-tenant',
    windowSeconds: 10 * 60,
    max: parseInt(process.env.RATE_LIMIT_IMPORTS_PER_10MIN || '20', 10),
    key: tenantKey,
    message: 'Too many imports in a short time. Please wait a few minutes and try again.',
  }),
  /** Bulk exports read whole tables: cap them per workspace. */
  dataExport: rateLimit({
    name: 'data-export-tenant',
    windowSeconds: 10 * 60,
    max: parseInt(process.env.RATE_LIMIT_EXPORTS_PER_10MIN || '40', 10),
    key: tenantKey,
    message: 'Too many exports in a short time. Please wait a few minutes and try again.',
  }),
};
