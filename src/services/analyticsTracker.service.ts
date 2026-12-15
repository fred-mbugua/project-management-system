// ══════════════════════════════════════════════════════════════════════
// Analytics Tracker - privacy-aware page view collection
//
// Records one row per successfully rendered HTML page. Writes are buffered
// in memory and flushed in batches so tracking never slows a request down.
//
// Visitor identity (used only for unique-visitor counts):
//   - Cookie notice accepted  -> hashed long-lived first-party cookie id
//   - No choice made yet      -> daily-rotating keyed hash of IP + user agent
//                                (no cookie is set, raw IP is never stored)
//   - Cookie notice declined  -> no identifier at all (page view still counted)
// Signed-in app usage is attributed to the user and tenant from the session.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { insertPageViews, insertConsentEvent } from '../models/analytics.model';
import appConfig from '../config/app';
import { extractCountryCodeFromHeaders } from '../utils/pricingCurrency';
import logger from '../utils/logger';

const trackerLogger = logger.child('AnalyticsTracker');

export const CONSENT_COOKIE = 'pm_cookie_consent';
export const VISITOR_COOKIE = 'pm_vid';
const CONSENT_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

export type ConsentState = 'ACCEPTED' | 'DECLINED' | 'UNSET';
export type TrafficSection = 'WEB' | 'APP' | 'PORTAL';

interface PageViewRow {
  occurredAt: Date;
  section: TrafficSection;
  path: string;
  visitorKey: string | null;
  consent: ConsentState;
  userId: string | null;
  tenantId: string | null;
  userRole: string | null;
  referrerHost: string | null;
  utmSource: string | null;
  device: string;
  browser: string;
  country: string | null;
  region: string | null;
  regionCode: string | null;
  statusCode: number;
  durationMs: number;
}

const FLUSH_INTERVAL_MS = 5000;
const FLUSH_BATCH_SIZE = 200;
const MAX_BUFFER = 5000;

const BOT_PATTERN =
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|whatsapp|telegram|preview|monitor|uptime|pingdom|lighthouse|headless|curl|wget|python-requests|axios|node-fetch|go-http-client|java\/|httpclient|postman|semrush|ahrefs|mj12|dataforseo/i;

// Paths that are public marketing / auth pages even for signed-in users
const PUBLIC_PREFIXES = ['/auth', '/pricing', '/privacy-policy', '/terms-of-service', '/free-'];

const SKIP_PREFIXES = ['/api/', '/health', '/css/', '/js/', '/vendor/', '/icons/', '/images/', '/uploads/', '/obfuscated/', '/analytics/'];

let buffer: PageViewRow[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;

// ──────────────────────────────────────────────
// Classification helpers
// ──────────────────────────────────────────────

export function readConsent(req: Request): ConsentState {
  const raw = String(req.cookies?.[CONSENT_COOKIE] || '').toLowerCase();
  if (raw === 'accepted') return 'ACCEPTED';
  if (raw === 'declined') return 'DECLINED';
  return 'UNSET';
}

function sha(value: string): string {
  return crypto.createHmac('sha256', appConfig.sessionSecret).update(value).digest('hex').slice(0, 32);
}

function clientIp(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || '');
}

function resolveVisitorKey(req: Request, consent: ConsentState): string | null {
  if (consent === 'DECLINED') return null;
  if (consent === 'ACCEPTED') {
    const vid = String(req.cookies?.[VISITOR_COOKIE] || '');
    if (/^[0-9a-f-]{36}$/i.test(vid)) return 'c:' + sha('vid:' + vid);
  }
  // Cookieless: rotates every UTC day, so the same person cannot be followed across days
  const day = new Date().toISOString().slice(0, 10);
  return 'd:' + sha(`${day}|${clientIp(req)}|${req.get('user-agent') || ''}`);
}

/**
 * Collapse identifiers so pages aggregate and public tokens never land in the
 * analytics table: UUIDs, long hex/base64 tokens and numeric ids become ":id".
 */
export function normalizePath(rawPath: string): string {
  const clean = (rawPath.split('?')[0] || '/').toLowerCase();
  const segments = clean
    .split('/')
    .map((seg, idx, all) => {
      if (!seg) return seg;
      // Payment portal links carry a secret token: always mask it
      if (idx === 2 && all[1] === 'pay') return ':token';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
      if (/^\d+$/.test(seg)) return ':id';
      if (seg.length >= 16 && /^[a-z0-9_-]+$/i.test(seg) && /\d/.test(seg)) return ':token';
      if (seg.length >= 24 && /^[a-z0-9_-]+$/i.test(seg)) return ':token';
      return seg;
    });
  let joined = segments.join('/');
  if (joined.length > 1 && joined.endsWith('/')) joined = joined.slice(0, -1);
  return joined.slice(0, 255) || '/';
}

function detectDevice(ua: string): string {
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(ua)) return 'TABLET';
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) return 'MOBILE';
  return 'DESKTOP';
}

function detectBrowser(ua: string): string {
  if (/edg\//i.test(ua)) return 'Edge';
  if (/opr\/|opera/i.test(ua)) return 'Opera';
  if (/samsungbrowser/i.test(ua)) return 'Samsung Internet';
  if (/firefox|fxios/i.test(ua)) return 'Firefox';
  if (/chrome|crios/i.test(ua)) return 'Chrome';
  if (/safari/i.test(ua)) return 'Safari';
  return 'Other';
}

function referrerHost(req: Request): string | null {
  const ref = req.get('referer') || req.get('referrer');
  if (!ref) return null;
  try {
    const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, '');
    const ownHost = new URL(appConfig.appUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === ownHost || host === String(req.hostname || '').toLowerCase().replace(/^www\./, '')) {
      return null;
    }
    return host.slice(0, 255);
  } catch {
    return null;
  }
}

/**
 * Reads a header that may carry UTF-8 bytes decoded as latin1 by Node
 * (e.g. Cloudflare's cf-region "MÃ¼nchen" -> "München").
 */
function readGeoHeader(req: Request, names: string[], maxLength: number): string | null {
  for (const name of names) {
    const raw = req.headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string') continue;
    let text = value.trim();
    if (!text) continue;
    if (/[\u0080-ÿ]/.test(text)) {
      const decoded = Buffer.from(text, 'latin1').toString('utf8');
      if (!decoded.includes('�')) text = decoded;
    }
    // Keep printable text only; never trust header content
    text = text.replace(/[\u0000-\u001f\u007f<>"]/g, '').trim();
    if (text) return text.slice(0, maxLength);
  }
  return null;
}

/**
 * Approximate location from CDN / proxy geo headers. No IP lookup happens here.
 * Cloudflare sends cf-region / cf-region-code when the "Add visitor location
 * headers" managed transform is enabled; nginx GeoIP2 setups can send X-Region.
 */
function resolveRegion(req: Request): { region: string | null; regionCode: string | null } {
  const region = readGeoHeader(req, ['cf-region', 'x-region', 'x-geo-region', 'x-geoip-region'], 100);
  let regionCode = readGeoHeader(req, ['cf-region-code', 'x-region-code', 'x-geo-region-code'], 10);
  if (regionCode && !/^[A-Za-z0-9-]{1,10}$/.test(regionCode)) regionCode = null;
  return { region, regionCode: regionCode ? regionCode.toUpperCase() : null };
}

function resolveSection(req: Request, path: string): TrafficSection {
  if (path === '/pay' || path.startsWith('/pay/')) return 'PORTAL';
  if (path === '/' || PUBLIC_PREFIXES.some((p) => path.startsWith(p))) return 'WEB';
  return req.user ? 'APP' : 'WEB';
}

function shouldTrack(req: Request, res: Response, fullPath: string): boolean {
  if (req.method !== 'GET') return false;
  if (res.statusCode !== 200) return false;
  const type = String(res.getHeader('content-type') || '');
  if (!type.includes('text/html')) return false;
  if (req.xhr) return false;
  const purpose = String(req.get('sec-purpose') || req.get('purpose') || '').toLowerCase();
  if (purpose.includes('prefetch')) return false;
  if (SKIP_PREFIXES.some((p) => fullPath.startsWith(p))) return false;
  const ua = req.get('user-agent') || '';
  if (!ua || BOT_PATTERN.test(ua)) return false;
  return true;
}

// ──────────────────────────────────────────────
// Buffered persistence
// ──────────────────────────────────────────────

async function flush(): Promise<void> {
  if (flushing || buffer.length === 0) return;
  flushing = true;
  const batch = buffer.splice(0, FLUSH_BATCH_SIZE * 5);
  try {
    for (let i = 0; i < batch.length; i += FLUSH_BATCH_SIZE) {
      await insertPageViews(batch.slice(i, i + FLUSH_BATCH_SIZE));
    }
  } catch (error) {
    // Analytics must never break the app: drop the batch and log once
    trackerLogger.warn('Failed to persist page views', { error: String(error), dropped: batch.length });
  } finally {
    flushing = false;
  }
}

function enqueue(row: PageViewRow): void {
  if (buffer.length >= MAX_BUFFER) buffer.shift();
  buffer.push(row);
  if (buffer.length >= FLUSH_BATCH_SIZE) void flush();
  if (!flushTimer) {
    flushTimer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
    flushTimer.unref();
  }
}

export async function flushAnalyticsBuffer(): Promise<void> {
  while (buffer.length > 0 && !flushing) {
    await flush();
  }
}

// ──────────────────────────────────────────────
// Express middleware
// ──────────────────────────────────────────────

export function analyticsTrackerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = process.hrtime.bigint();
  const consent = readConsent(req);
  res.locals.cookieConsent = consent;
  // Capture the full path now: mounted routers strip their prefix from req.path
  // (e.g. /dashboard becomes /) and the response may finish before it is restored.
  const fullPath = (req.originalUrl || req.url || '/').split('?')[0] || '/';

  res.on('finish', () => {
    try {
      if (!shouldTrack(req, res, fullPath)) return;
      const path = normalizePath(fullPath);
      const ua = req.get('user-agent') || '';
      const section = resolveSection(req, fullPath.toLowerCase());
      const utm = typeof req.query?.utm_source === 'string' ? req.query.utm_source.trim().slice(0, 100) : '';
      enqueue({
        occurredAt: new Date(),
        section,
        path,
        visitorKey: req.user ? 'u:' + sha('user:' + req.user.id) : resolveVisitorKey(req, consent),
        consent,
        userId: req.user?.id || null,
        tenantId: req.user?.tenantId || null,
        userRole: req.user?.role || null,
        referrerHost: referrerHost(req),
        utmSource: utm ? utm.replace(/[^\w .:-]/g, '') || null : null,
        device: detectDevice(ua),
        browser: detectBrowser(ua),
        country: extractCountryCodeFromHeaders(req.headers),
        ...resolveRegion(req),
        statusCode: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - startedAt) / BigInt(1_000_000)),
      });
    } catch (error) {
      trackerLogger.debug('Skipped page view', { error: String(error) });
    }
  });

  next();
}

/**
 * POST /analytics/consent  { choice: 'accepted' | 'declined' }
 * Stores the visitor's cookie notice choice and (on accept) issues the
 * first-party analytics id cookie. Declining removes any existing id.
 */
export async function handleConsent(req: Request, res: Response): Promise<void> {
  const choice = String(req.body?.choice || '').toLowerCase();
  if (choice !== 'accepted' && choice !== 'declined') {
    res.status(400).json({ success: false, error: 'choice must be "accepted" or "declined"' });
    return;
  }

  const secure = appConfig.nodeEnv === 'production';
  res.cookie(CONSENT_COOKIE, choice, {
    maxAge: CONSENT_MAX_AGE_MS,
    sameSite: 'lax',
    secure,
    httpOnly: false, // readable by the banner script so cached pages stay correct
    path: '/',
  });

  let visitorKey: string | null = null;
  if (choice === 'accepted') {
    let vid = String(req.cookies?.[VISITOR_COOKIE] || '');
    if (!/^[0-9a-f-]{36}$/i.test(vid)) vid = crypto.randomUUID();
    res.cookie(VISITOR_COOKIE, vid, {
      maxAge: CONSENT_MAX_AGE_MS,
      sameSite: 'lax',
      secure,
      httpOnly: true,
      path: '/',
    });
    visitorKey = 'c:' + sha('vid:' + vid);
  } else {
    res.clearCookie(VISITOR_COOKIE, { path: '/' });
  }

  // Only record real changes, so repeated clicks do not inflate consent stats
  if (readConsent(req) === choice.toUpperCase()) {
    res.json({ success: true, choice });
    return;
  }

  try {
    await insertConsentEvent(choice.toUpperCase(), visitorKey);
  } catch (error) {
    trackerLogger.warn('Failed to record consent choice', { error: String(error) });
  }

  res.json({ success: true, choice });
}

// Buffered page views are flushed by the app's graceful shutdown (src/app.ts), which also
// waits for in-flight requests and background jobs before the process exits.
