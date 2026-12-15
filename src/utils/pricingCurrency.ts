// ══════════════════════════════════════════════════════════════════════
// Global Pricing Display Currency Resolver (KES for Kenya, USD globally)
// Priority: ?currency= query -> Cookie -> Cloudflare CF-IPCountry / Nginx
// Geo header -> Client timezone hint fallback
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';

export type PricingCurrency = 'KES' | 'USD';
export type PricingCurrencySource = 'query' | 'cookie' | 'geo' | 'default';

export const PRICING_CURRENCY_COOKIE = 'pmerp_pricing_currency';
const COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Strictly normalize any untrusted input to 'KES' | 'USD' | null.
 */
export function normalizePricingCurrency(value: unknown): PricingCurrency | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  if (upper === 'KES' || upper === 'USD') return upper;
  return null;
}

/**
 * Extract 2-letter ISO country code from Cloudflare / Nginx / proxy headers.
 * Ignores Cloudflare sentinel values 'XX' (unknown) and 'T1' (Tor).
 */
export function extractCountryCodeFromHeaders(headers: Request['headers']): string | null {
  const candidates = [
    headers['cf-ipcountry'],
    headers['x-country-code'],
    headers['x-vercel-ip-country'],
  ];

  for (const raw of candidates) {
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (typeof val !== 'string') continue;
    const code = val.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1') {
      return code;
    }
  }
  return null;
}

/**
 * Resolve pricing display currency for a request using layered detection:
 * 1. Explicit ?currency=KES|USD query override
 * 2. Saved pmerp_pricing_currency cookie
 * 3. Cloudflare CF-IPCountry (or Nginx X-Country-Code): KE -> KES, all others -> USD
 * 4. Default KES with needsTimezoneHint=true so client script can refine on first visit
 */
export function resolvePricingCurrencyForRequest(req: Request): {
  currency: PricingCurrency;
  source: PricingCurrencySource;
  countryCode: string | null;
  needsTimezoneHint: boolean;
} {
  const countryCode = extractCountryCodeFromHeaders(req.headers);

  const queryCurrency = normalizePricingCurrency(req.query?.currency);
  if (queryCurrency) {
    return {
      currency: queryCurrency,
      source: 'query',
      countryCode,
      needsTimezoneHint: false,
    };
  }

  const cookieCurrency = normalizePricingCurrency(req.cookies?.[PRICING_CURRENCY_COOKIE]);
  if (cookieCurrency) {
    return {
      currency: cookieCurrency,
      source: 'cookie',
      countryCode,
      needsTimezoneHint: false,
    };
  }

  if (countryCode) {
    return {
      currency: countryCode === 'KE' ? 'KES' : 'USD',
      source: 'geo',
      countryCode,
      needsTimezoneHint: false,
    };
  }

  return {
    currency: 'KES',
    source: 'default',
    countryCode: null,
    needsTimezoneHint: true,
  };
}

/**
 * Resolve effective USD price for a plan or pay-per-doc fee:
 * Uses explicit USD price when configured (> 0), otherwise converts KES using
 * the platform exchange rate (default 130 KES/USD).
 */
export function resolveUsdPrice(
  kesAmount: number | string | null | undefined,
  explicitUsdAmount: number | string | null | undefined,
  exchangeRate: number = 130,
  minUsd: number = 0.5
): number {
  const explicitNum =
    explicitUsdAmount !== null && explicitUsdAmount !== undefined && String(explicitUsdAmount).trim() !== ''
      ? parseFloat(String(explicitUsdAmount))
      : NaN;

  if (Number.isFinite(explicitNum) && explicitNum > 0) {
    return Math.round(explicitNum * 100) / 100;
  }

  const kesNum = parseFloat(String(kesAmount ?? 0)) || 0;
  if (kesNum <= 0) return 0;

  const safeRate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : 130;
  const converted = Math.round((kesNum / safeRate) * 100) / 100;
  return Math.max(minUsd, converted);
}

/**
 * Format a pricing amount cleanly for display cards (e.g. "$5", "$4.99", "KES 500").
 */
export function formatPlanPrice(
  amount: number | string | null | undefined,
  currency: PricingCurrency = 'KES',
  forceDecimals: boolean = false
): string {
  const num = parseFloat(String(amount ?? 0)) || 0;
  if (currency === 'USD') {
    const hasCents = forceDecimals || Math.abs(num - Math.round(num)) > 0.001;
    const formatted = num.toLocaleString('en-US', {
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: 2,
    });
    return `$${formatted}`;
  }

  const hasKesCents = forceDecimals || Math.abs(num - Math.round(num)) > 0.001;
  const formatted = num.toLocaleString('en-KE', {
    minimumFractionDigits: hasKesCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `KES ${formatted}`;
}

/**
 * Express middleware attaching pricing currency locals to every view and persisting
 * explicit ?currency=KES|USD query overrides in a cookie.
 */
export function pricingCurrencyMiddleware(isProduction: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const resolved = resolvePricingCurrencyForRequest(req);

    if (resolved.source === 'query') {
      res.cookie(PRICING_CURRENCY_COOKIE, resolved.currency, {
        maxAge: COOKIE_MAX_AGE_MS,
        sameSite: 'lax',
        secure: isProduction,
        httpOnly: false, // Allow client switcher pill to stay in sync without page reload
        path: '/',
      });
    }

    res.locals.pricingCurrency = resolved.currency;
    res.locals.pricingCurrencySource = resolved.source;
    res.locals.visitorCountryCode = resolved.countryCode;
    res.locals.needsTimezoneCurrencyHint = resolved.needsTimezoneHint;
    res.locals.formatPlanPrice = formatPlanPrice;
    res.locals.resolveUsdPrice = resolveUsdPrice;

    // Ensure CDNs/caches (Cloudflare) vary cached HTML by country & currency cookie
    res.vary('CF-IPCountry');

    next();
  };
}

/**
 * USD amount for a subscription invoice. A fixed USD plan price covers only the plan, so any
 * platform SMS charges on the invoice (stored in KES) are converted and added on top.
 */
export function resolveSubscriptionInvoiceUsd(
  kesTotal: number | string | null | undefined,
  invoice: { plan_price_usd?: number | string | null; sms_charges_amount?: number | string | null },
  exchangeRate: number = 130,
  minUsd: number = 0.5
): number {
  const smsKes = parseFloat(String(invoice?.sms_charges_amount ?? 0)) || 0;
  const fixedUsd = parseFloat(String(invoice?.plan_price_usd ?? ''));
  if (Number.isFinite(fixedUsd) && fixedUsd > 0 && smsKes > 0) {
    const safeRate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : 130;
    return Math.round((fixedUsd + smsKes / safeRate) * 100) / 100;
  }
  return resolveUsdPrice(kesTotal, invoice?.plan_price_usd, exchangeRate, minUsd);
}
