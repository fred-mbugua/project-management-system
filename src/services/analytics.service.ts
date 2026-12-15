// ══════════════════════════════════════════════════════════════════════
// Analytics Service - platform traffic, tenant usage & billing insights
// Parses filters, compares against the previous period, and builds the
// view model and export datasets for /admin/analytics.
// ══════════════════════════════════════════════════════════════════════

import { Request } from 'express';
import * as AnalyticsModel from '../models/analytics.model';
import type {
  Granularity,
  LedgerStatus,
  TenantSort,
  TenantUsageRow,
  RevenueLedgerRow,
  ClientPaymentRow,
  LedgerSummary,
} from '../models/analytics.model';
import { ANALYTICS_TZ } from '../models/analytics.model';
import { buildCsv, buildPdf, buildXlsx, formatMoney, ReportColumn, ReportMeta } from '../utils/reportExport';

export type DatePreset = '7d' | '30d' | '90d' | '12m' | 'ytd' | 'custom';
export type ExportFormat = 'csv' | 'xlsx' | 'pdf';
export type ExportDataset = 'revenue' | 'client-payments' | 'tenant-usage' | 'geography';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 3 * 366;
const EXPORT_ROW_CAP = 100000;
const LEDGER_PAGE_SIZE = 25;

export interface AnalyticsFilters {
  preset: DatePreset;
  startDate: string; // YYYY-MM-DD (inclusive, local)
  endDate: string; // YYYY-MM-DD (inclusive, local)
  from: Date;
  to: Date; // exclusive
  prevFrom: Date;
  prevTo: Date;
  days: number;
  granularity: Granularity;
  granularityParam: 'auto' | Granularity;
  tenantId: string | null;
  search: string;
  sort: TenantSort;
  ledger: 'revenue' | 'client-payments';
  status: LedgerStatus;
  stream: string | null;
  page: number;
  /** ISO 3166-1 alpha-2 code, or 'ZZ' for visits with no known country */
  country: string | null;
  /** State / region name within the selected country */
  region: string | null;
  /** Free-text search over country (and region) names in the Geography section */
  geoSearch: string;
}

// ──────────────────────────────────────────────
// Country names
// ──────────────────────────────────────────────

let regionNames: Intl.DisplayNames | null = null;
try {
  regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionNames = null;
}

/** 'KE' -> 'Kenya'; 'ZZ' / unknown -> 'Unknown' */
export function countryName(code: string | null | undefined): string {
  const c = String(code || '').toUpperCase();
  if (!c || c === 'ZZ') return 'Unknown';
  try {
    const name = regionNames?.of(c);
    return name && name !== c ? name : c;
  } catch {
    return c;
  }
}

export function regionLabel(region: string | null | undefined): string {
  return region ? region : 'Unknown';
}

/** Case- and accent-insensitive "contains" match */
function matchesSearch(haystack: string[], needle: string): boolean {
  if (!needle) return true;
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const n = fold(needle);
  return haystack.some((h) => fold(h).includes(n));
}

// ──────────────────────────────────────────────
// Date helpers (platform timezone, UTC+3 with no DST)
// ──────────────────────────────────────────────

function todayLocal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ANALYTICS_TZ }).format(new Date());
}

function isValidYmd(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function localMidnight(ymd: string): Date {
  return new Date(`${ymd}T00:00:00+03:00`);
}

function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonthsYmd(ymd: string, months: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

function pickString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function parseFilters(req: Request, tenantIds: Set<string>): AnalyticsFilters {
  const q = req.query;
  const today = todayLocal();
  const presetRaw = pickString(q.preset) as DatePreset;
  const qs = pickString(q.startDate);
  const qe = pickString(q.endDate);
  // An explicit preset wins; bare dates (e.g. a bookmarked link) imply a custom range
  const preset: DatePreset = ['7d', '30d', '90d', '12m', 'ytd', 'custom'].includes(presetRaw)
    ? presetRaw
    : isValidYmd(qs) || isValidYmd(qe)
      ? 'custom'
      : '30d';

  let startDate: string;
  let endDate = today;

  switch (preset) {
    case '7d':
      startDate = addDaysYmd(today, -6);
      break;
    case '90d':
      startDate = addDaysYmd(today, -89);
      break;
    case '12m':
      startDate = addDaysYmd(addMonthsYmd(today, -12), 1);
      break;
    case 'ytd':
      startDate = `${today.slice(0, 4)}-01-01`;
      break;
    case 'custom':
      endDate = isValidYmd(qe) ? qe : today;
      startDate = isValidYmd(qs) ? qs : addDaysYmd(endDate, -29);
      if (startDate > endDate) [startDate, endDate] = [endDate, startDate];
      break;
    default:
      startDate = addDaysYmd(today, -29);
  }

  // Clamp absurd ranges to keep queries bounded
  const spanDays = Math.round((localMidnight(endDate).getTime() - localMidnight(startDate).getTime()) / DAY_MS) + 1;
  if (spanDays > MAX_RANGE_DAYS) startDate = addDaysYmd(endDate, -(MAX_RANGE_DAYS - 1));

  const from = localMidnight(startDate);
  const to = localMidnight(addDaysYmd(endDate, 1));
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  const prevTo = from;
  const prevFrom = new Date(from.getTime() - days * DAY_MS);

  const gParam = pickString(q.granularity);
  const granularityParam = (['day', 'week', 'month'].includes(gParam) ? gParam : 'auto') as AnalyticsFilters['granularityParam'];
  let granularity: Granularity = days <= 62 ? 'day' : days <= 366 ? 'week' : 'month';
  if (granularityParam !== 'auto') granularity = granularityParam;
  // Never draw more than ~400 buckets
  if (granularity === 'day' && days > 400) granularity = 'week';

  const tenantRaw = pickString(q.tenant);
  const sortRaw = pickString(q.sort) as TenantSort;
  const ledgerRaw = pickString(q.ledger);
  const statusRaw = pickString(q.status) as LedgerStatus;
  const streamRaw = pickString(q.stream);
  const page = Math.max(1, parseInt(pickString(q.page) || '1', 10) || 1);
  const countryRaw = pickString(q.country).toUpperCase();
  const country = /^[A-Z]{2}$/.test(countryRaw) ? countryRaw : null;
  // A region only makes sense inside a country
  const regionRaw = pickString(q.region).replace(/[\u0000-\u001f\u007f<>"]/g, '').slice(0, 100);
  const region = country && regionRaw ? regionRaw : null;

  return {
    preset,
    startDate,
    endDate,
    from,
    to,
    prevFrom,
    prevTo,
    days,
    granularity,
    granularityParam,
    tenantId: tenantRaw && tenantIds.has(tenantRaw) ? tenantRaw : null,
    search: pickString(q.q).slice(0, 100),
    sort: ['activity', 'users', 'documents', 'revenue', 'payments'].includes(sortRaw) ? sortRaw : 'activity',
    ledger: ledgerRaw === 'client-payments' ? 'client-payments' : 'revenue',
    status: ['all', 'paid', 'outstanding', 'failed'].includes(statusRaw) ? statusRaw : 'all',
    stream: /^[A-Z_]{2,40}$/.test(streamRaw) ? streamRaw : null,
    page,
    country,
    region,
    geoSearch: pickString(q.geoq).slice(0, 60),
  };
}

/** Percentage change; null when there is no previous baseline */
function delta(current: number, previous: number): number | null {
  if (!previous) return current ? null : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

// ──────────────────────────────────────────────
// Dashboard view model
// ──────────────────────────────────────────────

export interface GeoViewRow extends AnalyticsModel.GeoRow {
  name: string;
  share: number; // % of all tracked page views in the period
}

/** Countries (or regions of one country) with display names, search and share of traffic */
async function buildGeography(f: AnalyticsFilters) {
  const [countryRows, regionRows] = await Promise.all([
    AnalyticsModel.getGeoBreakdown({ level: 'country', from: f.from, to: f.to, tenantId: f.tenantId }),
    f.country
      ? AnalyticsModel.getGeoBreakdown({ level: 'region', from: f.from, to: f.to, tenantId: f.tenantId, country: f.country })
      : Promise.resolve([] as AnalyticsModel.GeoRow[]),
  ]);

  const totalAll = countryRows.reduce((a, r) => a + r.totalViews, 0);
  const countries: GeoViewRow[] = countryRows.map((r) => ({
    ...r,
    name: countryName(r.key),
    share: totalAll ? Math.round((r.totalViews / totalAll) * 1000) / 10 : 0,
  }));
  const countryTotal = regionRows.reduce((a, r) => a + r.totalViews, 0);
  const regions: GeoViewRow[] = regionRows.map((r) => ({
    ...r,
    name: regionLabel(r.key),
    share: countryTotal ? Math.round((r.totalViews / countryTotal) * 1000) / 10 : 0,
  }));

  const knownRegionViews = regionRows.filter((r) => r.key).reduce((a, r) => a + r.totalViews, 0);

  return {
    // Every country seen in the period: feeds the filter dropdown
    countryOptions: countries.map((c) => ({ code: c.key, name: c.name, views: c.totalViews })),
    countries: countries.filter((c) => matchesSearch([c.name, c.key], f.geoSearch)),
    regions: regions.filter((r) => matchesSearch([r.name, r.regionCode || ''], f.geoSearch)),
    // Region options always list every region of the country, regardless of the search box
    regionOptions: regions.filter((r) => r.key).map((r) => r.key),
    totalCountries: countries.filter((c) => c.key !== 'ZZ').length,
    selectedCountryName: f.country ? countryName(f.country) : null,
    regionCoverage: countryTotal ? Math.round((knownRegionViews / countryTotal) * 1000) / 10 : null,
  };
}

export async function buildDashboard(f: AnalyticsFilters) {
  const geo = { country: f.country, region: f.region };
  const range = { from: f.from, to: f.to, granularity: f.granularity, tenantId: f.tenantId, ...geo };
  const ledgerFilters = { from: f.from, to: f.to, tenantId: f.tenantId, search: f.search || null, status: f.status, stream: f.stream };
  const ledgerOffset = (f.page - 1) * LEDGER_PAGE_SIZE;

  const [
    webSeries,
    appSeries,
    traffic,
    prevTraffic,
    topPages,
    referrers,
    utmSources,
    devices,
    browsers,
    countries,
    portalPages,
    appModules,
    consent,
    tenants,
    revenueSeries,
    billing,
    prevBilling,
    snapshot,
    byMethod,
    ledger,
    geography,
  ] = await Promise.all([
    AnalyticsModel.getWebTrafficSeries(range),
    AnalyticsModel.getAppUsageSeries(range),
    AnalyticsModel.getTrafficTotals(f.from, f.to, f.tenantId, geo),
    AnalyticsModel.getTrafficTotals(f.prevFrom, f.prevTo, f.tenantId, geo),
    AnalyticsModel.getWebBreakdown('path', f.from, f.to, 12, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('referrer_host', f.from, f.to, 8, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('utm_source', f.from, f.to, 8, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('device', f.from, f.to, 5, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('browser', f.from, f.to, 6, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('country', f.from, f.to, 8, ['WEB'], geo),
    AnalyticsModel.getWebBreakdown('path', f.from, f.to, 5, ['PORTAL'], geo),
    AnalyticsModel.getTopAppModules(f.from, f.to, f.tenantId, 10, geo),
    AnalyticsModel.getConsentStats(f.from, f.to),
    AnalyticsModel.getTenantUsage({ from: f.from, to: f.to, tenantId: f.tenantId, search: f.search || null, sort: f.sort, limit: 50, ...geo }),
    AnalyticsModel.getRevenueSeries(range),
    AnalyticsModel.getBillingTotals(f.from, f.to, f.tenantId),
    AnalyticsModel.getBillingTotals(f.prevFrom, f.prevTo, f.tenantId),
    AnalyticsModel.getSubscriptionSnapshot(f.tenantId),
    AnalyticsModel.getRevenueByMethod(f.from, f.to, f.tenantId),
    f.ledger === 'client-payments'
      ? AnalyticsModel.getClientPaymentsLedger(ledgerFilters, LEDGER_PAGE_SIZE, ledgerOffset)
      : AnalyticsModel.getRevenueLedger(ledgerFilters, LEDGER_PAGE_SIZE, ledgerOffset),
    buildGeography(f),
  ]);

  const revenueTotal = billing.subscriptionRevenue + billing.ppdInvoiceRevenue + billing.ppdQuotationRevenue;
  const prevRevenueTotal = prevBilling.subscriptionRevenue + prevBilling.ppdInvoiceRevenue + prevBilling.ppdQuotationRevenue;
  const ppdCount = billing.ppdInvoiceCount + billing.ppdQuotationCount;
  const prevPpdCount = prevBilling.ppdInvoiceCount + prevBilling.ppdQuotationCount;

  // The leaderboard is sorted by the chosen metric; "top tenant" is always by activity
  const topTenant = [...tenants].sort((a, b) => b.pageViews - a.pageViews || b.activeUsers - a.activeUsers)[0];

  const kpis = {
    webVisitors: { value: traffic.webVisitors, delta: delta(traffic.webVisitors, prevTraffic.webVisitors) },
    webViews: { value: traffic.webViews, delta: delta(traffic.webViews, prevTraffic.webViews) },
    appViews: { value: traffic.appViews, delta: delta(traffic.appViews, prevTraffic.appViews) },
    activeUsers: { value: traffic.activeUsers, delta: delta(traffic.activeUsers, prevTraffic.activeUsers) },
    activeTenants: { value: traffic.activeTenants, delta: delta(traffic.activeTenants, prevTraffic.activeTenants) },
    revenue: { value: revenueTotal, delta: delta(revenueTotal, prevRevenueTotal) },
    ppdCount: { value: ppdCount, delta: delta(ppdCount, prevPpdCount) },
    portalViews: { value: traffic.portalViews, delta: delta(traffic.portalViews, prevTraffic.portalViews) },
  };

  const consentTotal = consent.accepted + consent.declined;
  const ledgerTotal = ledger.summary.count;
  const totalPages = Math.max(1, Math.ceil(ledgerTotal / LEDGER_PAGE_SIZE));

  return {
    kpis,
    traffic,
    webSeries,
    appSeries,
    topPages,
    referrers,
    utmSources,
    devices,
    browsers,
    countries,
    portalPages,
    appModules,
    consent: {
      ...consent,
      acceptRate: consentTotal ? Math.round((consent.accepted / consentTotal) * 1000) / 10 : null,
    },
    tenants,
    topTenant: topTenant && topTenant.pageViews > 0 ? topTenant : null,
    revenueSeries,
    billing,
    snapshot,
    byMethod,
    geography,
    ledger: {
      kind: f.ledger,
      rows: ledger.rows as Array<RevenueLedgerRow | ClientPaymentRow>,
      summary: ledger.summary,
      page: Math.min(f.page, totalPages),
      totalPages,
      pageSize: LEDGER_PAGE_SIZE,
    },
  };
}

export async function getTenantOptions() {
  return AnalyticsModel.listTenantOptions();
}

// ──────────────────────────────────────────────
// Exports
// ──────────────────────────────────────────────

const STREAM_LABELS: Record<string, string> = {
  SUBSCRIPTION: 'Subscription',
  PAY_PER_DOC_INVOICE: 'Pay-per-doc invoice',
  PAY_PER_DOC_QUOTATION: 'Pay-per-doc quotation',
};

export function streamLabel(s: string): string {
  return STREAM_LABELS[s] || s;
}

function humanize(v: string): string {
  const t = String(v || '').replace(/_/g, ' ').trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

const METHOD_LABELS: Record<string, string> = {
  MPESA_STK: 'M-Pesa STK',
  MPESA_C2B: 'M-Pesa C2B',
  MPESA_B2C: 'M-Pesa B2C',
  MPESA_PAYBILL: 'M-Pesa Paybill',
  MPESA_TILL: 'M-Pesa Till',
  MPESA: 'M-Pesa',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  PAYSTACK: 'Paystack (card)',
  PAYPAL: 'PayPal',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  MANUAL: 'Manual',
  UNSPECIFIED: 'Unspecified',
};

export function methodLabel(method: string): string {
  const key = String(method || '').toUpperCase();
  return METHOD_LABELS[key] || humanize(method);
}

export function formatVolume(volume: Record<string, number>): string {
  const entries = Object.entries(volume).filter(([, v]) => v);
  if (!entries.length) return '';
  return entries.map(([cur, amt]) => `${cur} ${formatMoney(amt)}`).join('; ');
}

function summaryTotals(summary: LedgerSummary): Array<[string, string]> {
  const out: Array<[string, string]> = [['Records', String(summary.count)]];
  const currencies = Array.from(new Set(summary.totals.map((t) => t.currency)));
  for (const cur of currencies) {
    const forCur = summary.totals.filter((t) => t.currency === cur);
    const paid = forCur.filter((t) => t.status === 'PAID');
    const outstanding = forCur.filter((t) => t.status === 'OUTSTANDING' || t.status === 'PENDING');
    const other = forCur.filter((t) => t.status !== 'PAID' && t.status !== 'OUTSTANDING' && t.status !== 'PENDING');
    const sum = (arr: typeof forCur) => arr.reduce((a, t) => a + t.amount, 0);
    const cnt = (arr: typeof forCur) => arr.reduce((a, t) => a + t.count, 0);
    out.push([`Paid (${cur})`, `${cur} ${formatMoney(sum(paid))} · ${cnt(paid)}`]);
    if (outstanding.length) out.push([`Outstanding / pending (${cur})`, `${cur} ${formatMoney(sum(outstanding))} · ${cnt(outstanding)}`]);
    if (other.length) out.push([`Failed / other (${cur})`, `${cur} ${formatMoney(sum(other))} · ${cnt(other)}`]);
  }
  return out;
}

function filterMeta(f: AnalyticsFilters, tenantName: string | null): Array<[string, string]> {
  const out: Array<[string, string]> = [['Period', `${f.startDate} to ${f.endDate} (EAT)`]];
  out.push(['Organization', tenantName || 'All organizations']);
  if (f.search) out.push(['Search', f.search]);
  out.push(['Status', humanize(f.status)]);
  if (f.stream) out.push(['Type', f.ledger === 'revenue' ? streamLabel(f.stream) : humanize(f.stream)]);
  return out;
}

const REVENUE_COLUMNS: ReportColumn<RevenueLedgerRow>[] = [
  { header: 'Date (EAT)', type: 'datetime', value: (r) => r.date, pdfWidth: 1.2, xlsxWidth: 17 },
  { header: 'Revenue stream', type: 'text', value: (r) => streamLabel(r.stream), pdfWidth: 1.3, xlsxWidth: 22 },
  { header: 'Organization', type: 'text', value: (r) => r.tenantName, pdfWidth: 1.6, xlsxWidth: 30 },
  { header: 'Organization email', type: 'text', value: (r) => r.tenantEmail, pdfHidden: true, xlsxWidth: 30 },
  { header: 'Document', type: 'text', value: (r) => r.document, pdfWidth: 1.2, xlsxWidth: 20 },
  { header: 'Description', type: 'text', value: (r) => r.description, pdfWidth: 2, xlsxWidth: 42 },
  { header: 'Status', type: 'text', value: (r) => humanize(r.status), pdfWidth: 0.9, xlsxWidth: 13 },
  { header: 'Method', type: 'text', value: (r) => methodLabel(r.method), pdfWidth: 1, xlsxWidth: 14 },
  { header: 'Reference', type: 'text', value: (r) => r.reference, pdfWidth: 1.2, xlsxWidth: 20 },
  { header: 'Payer phone', type: 'text', value: (r) => r.payerPhone, pdfHidden: true, xlsxWidth: 16 },
  { header: 'Currency', type: 'text', value: (r) => r.currency, pdfWidth: 0.6, xlsxWidth: 9 },
  { header: 'Amount', type: 'money', value: (r) => r.amount, pdfWidth: 1, xlsxWidth: 14 },
];

const CLIENT_PAYMENT_COLUMNS: ReportColumn<ClientPaymentRow>[] = [
  { header: 'Payment date (EAT)', type: 'datetime', value: (r) => r.date, pdfWidth: 1.2, xlsxWidth: 18 },
  { header: 'Organization', type: 'text', value: (r) => r.tenantName, pdfWidth: 1.6, xlsxWidth: 30 },
  { header: 'Invoice', type: 'text', value: (r) => r.invoiceNumber, pdfWidth: 1.1, xlsxWidth: 18 },
  { header: 'Client', type: 'text', value: (r) => r.clientName, pdfWidth: 1.6, xlsxWidth: 30 },
  { header: 'Status', type: 'text', value: (r) => humanize(r.status), pdfWidth: 0.9, xlsxWidth: 13 },
  { header: 'Method', type: 'text', value: (r) => methodLabel(r.method), pdfWidth: 1, xlsxWidth: 15 },
  { header: 'Gateway', type: 'text', value: (r) => r.gateway, pdfWidth: 0.9, xlsxWidth: 12 },
  { header: 'Reference', type: 'text', value: (r) => r.reference, pdfWidth: 1.2, xlsxWidth: 20 },
  { header: 'Receipt no.', type: 'text', value: (r) => r.receiptNumber, pdfWidth: 1.1, xlsxWidth: 18 },
  { header: 'Currency', type: 'text', value: (r) => r.currency, pdfWidth: 0.6, xlsxWidth: 9 },
  { header: 'Amount', type: 'money', value: (r) => r.amount, pdfWidth: 1, xlsxWidth: 14 },
];

const TENANT_USAGE_COLUMNS: ReportColumn<TenantUsageRow>[] = [
  { header: 'Organization', type: 'text', value: (r) => r.name, pdfWidth: 1.8, xlsxWidth: 30 },
  { header: 'Email', type: 'text', value: (r) => r.email, pdfHidden: true, xlsxWidth: 30 },
  { header: 'Plan', type: 'text', value: (r) => r.planName || '', pdfWidth: 1.1, xlsxWidth: 18 },
  { header: 'Subscription', type: 'text', value: (r) => humanize(r.subscriptionStatus), pdfWidth: 0.9, xlsxWidth: 14 },
  { header: 'Billing mode', type: 'text', value: (r) => (r.subscriptionExempt ? 'Exempt' : humanize(r.billingMode)), pdfWidth: 1, xlsxWidth: 15 },
  { header: 'Period end', type: 'date', value: (r) => r.periodEnd, pdfHidden: true, xlsxWidth: 12 },
  { header: 'Page views', type: 'int', value: (r) => r.pageViews, pdfWidth: 0.8, xlsxWidth: 12 },
  { header: 'Active users', type: 'int', value: (r) => r.activeUsers, pdfWidth: 0.8, xlsxWidth: 12 },
  { header: 'Total users', type: 'int', value: (r) => r.totalUsers, pdfHidden: true, xlsxWidth: 11 },
  { header: 'Last active (EAT)', type: 'datetime', value: (r) => r.lastActiveAt, pdfWidth: 1.1, xlsxWidth: 18 },
  { header: 'Invoices created', type: 'int', value: (r) => r.invoicesCreated, pdfWidth: 0.8, xlsxWidth: 15 },
  { header: 'Quotations created', type: 'int', value: (r) => r.quotationsCreated, pdfWidth: 0.8, xlsxWidth: 17 },
  { header: 'Pay-per-doc docs', type: 'int', value: (r) => r.payPerDocCount, pdfWidth: 0.8, xlsxWidth: 15 },
  { header: 'Pay-per-doc revenue (KES)', type: 'money', value: (r) => r.payPerDocRevenue, pdfHidden: true, xlsxWidth: 22 },
  { header: 'Subscription revenue (KES)', type: 'money', value: (r) => r.subscriptionRevenue, pdfHidden: true, xlsxWidth: 23 },
  { header: 'Platform revenue (KES)', type: 'money', value: (r) => r.platformRevenue, pdfWidth: 1.1, xlsxWidth: 20 },
  { header: 'Client payments', type: 'int', value: (r) => r.clientPaymentsCount, pdfWidth: 0.8, xlsxWidth: 15 },
  { header: 'Client payment volume', type: 'text', value: (r) => formatVolume(r.clientPaymentsVolume), pdfWidth: 1.4, xlsxWidth: 30 },
];

const geoColumns = (level: 'country' | 'region'): ReportColumn<GeoViewRow>[] => [
  level === 'country'
    ? { header: 'Country', type: 'text', value: (r) => r.name, pdfWidth: 1.8, xlsxWidth: 26 }
    : { header: 'State / region', type: 'text', value: (r) => r.name, pdfWidth: 1.8, xlsxWidth: 26 },
  level === 'country'
    ? { header: 'Code', type: 'text', value: (r) => (r.key === 'ZZ' ? '' : r.key), pdfWidth: 0.5, xlsxWidth: 7 }
    : { header: 'Region code', type: 'text', value: (r) => r.regionCode || '', pdfWidth: 0.7, xlsxWidth: 12 },
  { header: 'Website page views', type: 'int', value: (r) => r.webViews, pdfWidth: 1, xlsxWidth: 18 },
  { header: 'Website visitors', type: 'int', value: (r) => r.webVisitors, pdfWidth: 1, xlsxWidth: 16 },
  { header: 'App page views', type: 'int', value: (r) => r.appViews, pdfWidth: 1, xlsxWidth: 15 },
  { header: 'Active users', type: 'int', value: (r) => r.activeUsers, pdfWidth: 0.9, xlsxWidth: 12 },
  { header: 'Active organizations', type: 'int', value: (r) => r.activeTenants, pdfWidth: 1, xlsxWidth: 19 },
  { header: 'Payment portal views', type: 'int', value: (r) => r.portalViews, pdfWidth: 1, xlsxWidth: 20 },
  { header: 'Total page views', type: 'int', value: (r) => r.totalViews, pdfWidth: 1, xlsxWidth: 16 },
  { header: 'Share of views (%)', type: 'text', value: (r) => r.share.toFixed(1), pdfWidth: 0.8, xlsxWidth: 16 },
];

function geoFilterMeta(f: AnalyticsFilters): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (f.country) out.push(['Country', countryName(f.country)]);
  if (f.region) out.push(['State / region', f.region]);
  return out;
}

export async function buildExport(
  f: AnalyticsFilters,
  dataset: ExportDataset,
  format: ExportFormat,
  tenantName: string | null
): Promise<{ buffer: Buffer; filename: string; contentType: string; rowCount: number }> {
  const ledgerFilters = { from: f.from, to: f.to, tenantId: f.tenantId, search: f.search || null, status: f.status, stream: f.stream };
  const generatedAt = new Date();
  const stamp = `${f.startDate}_to_${f.endDate}`;

  let columns: ReportColumn<any>[];
  let rows: any[];
  let meta: ReportMeta;
  let baseName: string;
  let sheetName: string;

  if (dataset === 'geography') {
    const geo = await buildGeography(f);
    const level = f.country ? 'region' : 'country';
    rows = level === 'region' ? geo.regions : geo.countries;
    columns = geoColumns(level);
    const sum = (key: keyof AnalyticsModel.GeoRow) => rows.reduce((a: number, r: GeoViewRow) => a + Number(r[key] || 0), 0);
    meta = {
      title: level === 'region' ? `Usage by state / region: ${countryName(f.country)}` : 'Usage by country',
      subtitle: 'Website visits, app usage and payment portal views by approximate visitor location',
      filters: [
        ['Period', `${f.startDate} to ${f.endDate} (EAT)`],
        ['Organization', tenantName || 'All organizations'],
        ...geoFilterMeta({ ...f, region: null }),
        ...(f.geoSearch ? [['Location search', f.geoSearch] as [string, string]] : []),
      ],
      totals: [
        [level === 'region' ? 'States / regions' : 'Countries', String(rows.length)],
        ['Website page views', sum('webViews').toLocaleString('en-KE')],
        ['App page views', sum('appViews').toLocaleString('en-KE')],
        ['Total page views', sum('totalViews').toLocaleString('en-KE')],
      ],
      generatedAt,
    };
    baseName = level === 'region' ? `usage-by-region-${String(f.country).toLowerCase()}` : 'usage-by-country';
    sheetName = level === 'region' ? 'By region' : 'By country';
  } else if (dataset === 'tenant-usage') {
    rows = await AnalyticsModel.getTenantUsage({
      from: f.from, to: f.to, tenantId: f.tenantId, search: f.search || null, sort: f.sort, limit: null,
      country: f.country, region: f.region,
    });
    columns = TENANT_USAGE_COLUMNS;
    const revenue = rows.reduce((a: number, r: TenantUsageRow) => a + r.platformRevenue, 0);
    const views = rows.reduce((a: number, r: TenantUsageRow) => a + r.pageViews, 0);
    meta = {
      title: 'Tenant usage & billing report',
      subtitle: 'Application activity, documents and platform revenue per organization',
      filters: [
        ['Period', `${f.startDate} to ${f.endDate} (EAT)`],
        ['Organization', tenantName || 'All organizations'],
        ...geoFilterMeta(f),
        ...(f.search ? [['Search', f.search] as [string, string]] : []),
        ['Sorted by', humanize(f.sort)],
      ],
      totals: [
        ['Organizations', String(rows.length)],
        ['App page views', views.toLocaleString('en-KE')],
        ['Platform revenue', `KES ${formatMoney(revenue)}`],
      ],
      generatedAt,
    };
    baseName = 'tenant-usage';
    sheetName = 'Tenant usage';
  } else if (dataset === 'client-payments') {
    const result = await AnalyticsModel.getClientPaymentsLedger({ ...ledgerFilters }, EXPORT_ROW_CAP, 0);
    rows = result.rows;
    columns = CLIENT_PAYMENT_COLUMNS;
    meta = {
      title: 'Tenant client payments',
      subtitle: 'Payments received by organizations against their invoices',
      filters: filterMeta({ ...f, ledger: 'client-payments' }, tenantName),
      totals: summaryTotals(result.summary),
      generatedAt,
    };
    baseName = 'client-payments';
    sheetName = 'Client payments';
  } else {
    const result = await AnalyticsModel.getRevenueLedger({ ...ledgerFilters }, EXPORT_ROW_CAP, 0);
    rows = result.rows;
    columns = REVENUE_COLUMNS;
    meta = {
      title: 'Platform revenue ledger',
      subtitle: 'Subscription invoices and pay-per-document payments',
      filters: filterMeta({ ...f, ledger: 'revenue' }, tenantName),
      totals: summaryTotals(result.summary),
      generatedAt,
    };
    baseName = 'platform-revenue';
    sheetName = 'Revenue ledger';
  }

  const filename = `${baseName}_${stamp}.${format}`;
  if (format === 'csv') {
    return { buffer: buildCsv(columns, rows), filename, contentType: 'text/csv; charset=utf-8', rowCount: rows.length };
  }
  if (format === 'xlsx') {
    return {
      buffer: buildXlsx(columns, rows, meta, sheetName),
      filename,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      rowCount: rows.length,
    };
  }
  return { buffer: await buildPdf(columns, rows, meta), filename, contentType: 'application/pdf', rowCount: rows.length };
}
