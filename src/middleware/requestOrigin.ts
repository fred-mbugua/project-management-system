// ══════════════════════════════════════════════════════════════════════
// Cross-Site Request Forgery Guard (Fetch Metadata + Origin verification)
// Rejects state-changing browser requests that come from another site,
// covering every form post and fetch() without per-form tokens:
//  1. Sec-Fetch-Site (sent by all current browsers, unaffected by the
//     no-referrer policy): only "same-origin" and "none" are accepted
//  2. Older browsers: the Origin header must match APP_URL / the host
// Server-to-server webhooks (M-Pesa, Paystack, WhatsApp) live under /api/
// and authenticate with their own secrets, so they are exempt.
// Complements the SameSite=Lax session cookie.
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import appConfig from '../config/app';
import logger from '../utils/logger';

const originLogger = logger.child('RequestOrigin');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const EXEMPT_PREFIXES = ['/api/', '/subscription/mpesa-callback'];

function originOf(url: string): string | null {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return null;
  }
}

const trustedOrigins = new Set(
  [appConfig.appUrl, ...(process.env.TRUSTED_ORIGINS || '').split(',')]
    .map((o) => originOf(o.trim()))
    .filter((o): o is string => Boolean(o))
);

function requestOwnOrigin(req: Request): string | null {
  const host = req.get('host');
  return host ? `${req.protocol}://${host}`.toLowerCase() : null;
}

function isTrustedOrigin(origin: string, req: Request): boolean {
  const o = origin.toLowerCase();
  return trustedOrigins.has(o) || o === requestOwnOrigin(req);
}

export function crossSiteRequestGuard(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method) || EXEMPT_PREFIXES.some((p) => req.path.startsWith(p))) {
    next();
    return;
  }

  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';

  let allowed: boolean;
  if (fetchSite) {
    // "same-site" (a sibling subdomain) is only allowed when its origin is explicitly trusted.
    allowed =
      fetchSite === 'same-origin' ||
      fetchSite === 'none' ||
      (fetchSite === 'same-site' && Boolean(origin) && origin !== 'null' && isTrustedOrigin(origin, req));
  } else if (origin && origin !== 'null') {
    allowed = isTrustedOrigin(origin, req);
  } else {
    // No browser metadata at all: a non-browser client, which cannot ride a victim's cookies.
    allowed = true;
  }

  if (allowed) {
    next();
    return;
  }

  originLogger.warn('Blocked cross-site state-changing request', {
    method: req.method,
    path: req.path,
    fetchSite: fetchSite || undefined,
    origin: origin || undefined,
  });
  const accept = String(req.headers.accept || '');
  if (req.xhr || (accept.includes('application/json') && !accept.includes('text/html'))) {
    res.status(403).json({ success: false, message: 'Request blocked: it did not come from this application.' });
    return;
  }
  res.status(403).type('text/plain').send('Request blocked: it did not come from this application.');
}
