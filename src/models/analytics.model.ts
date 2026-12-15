// ══════════════════════════════════════════════════════════════════════
// Analytics Model - raw SQL aggregates for the platform analytics page
// Traffic (analytics_page_views), tenant usage, platform billing and
// payment ledgers. All time bucketing is done in the platform timezone.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';

export const ANALYTICS_TZ = 'Africa/Nairobi';

export type Granularity = 'day' | 'week' | 'month';

/** Optional location filter: ISO country code ('ZZ' = unknown) and region name */
export interface GeoFilter {
  country?: string | null;
  region?: string | null;
}

export interface RangeParams extends GeoFilter {
  from: Date; // inclusive
  to: Date; // exclusive
  granularity: Granularity;
  tenantId?: string | null;
}

/** SQL condition for a GeoFilter bound at positional params $a (country) and $b (region) */
const geoSql = (a: number, b: number) =>
  `AND ($${a}::text IS NULL OR COALESCE(country, 'ZZ') = $${a}) AND ($${b}::text IS NULL OR region = $${b})`;

const geoParams = (g?: GeoFilter | null): [string | null, string | null] => [g?.country || null, g?.region || null];

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Local (Nairobi) bucket label → 'YYYY-MM-DD' */
function bucketKey(v: unknown): string {
  if (v instanceof Date) {
    // timestamp without time zone is returned as a local-clock Date; read its components
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

const BUCKETS_CTE = `
  buckets AS (
    SELECT generate_series(
      date_trunc($3::text, $1::timestamptz AT TIME ZONE '${ANALYTICS_TZ}'),
      date_trunc($3::text, ($2::timestamptz - interval '1 second') AT TIME ZONE '${ANALYTICS_TZ}'),
      ('1 ' || $3::text)::interval
    ) AS bucket
  )`;

const bucketExpr = (col: string) => `date_trunc($3::text, ${col} AT TIME ZONE '${ANALYTICS_TZ}')`;

// ──────────────────────────────────────────────
// Collection (writes)
// ──────────────────────────────────────────────

export interface PageViewInsert {
  occurredAt: Date;
  section: string;
  path: string;
  visitorKey: string | null;
  consent: string;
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

/** Multi-row insert of buffered page views (caller batches at <= 200 rows) */
export async function insertPageViews(rows: PageViewInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const values: unknown[] = [];
  const tuples = rows.map((row, idx) => {
    const base = idx * 17;
    values.push(
      row.occurredAt, row.section, row.path, row.visitorKey, row.consent,
      row.userId, row.tenantId, row.userRole, row.referrerHost, row.utmSource,
      row.device, row.browser, row.country, row.region, row.regionCode,
      row.statusCode, row.durationMs
    );
    return `(${Array.from({ length: 17 }, (_, k) => `$${base + k + 1}`).join(', ')})`;
  });
  await query(
    `INSERT INTO analytics_page_views
      (occurred_at, section, path, visitor_key, consent,
       user_id, tenant_id, user_role, referrer_host, utm_source,
       device, browser, country, region, region_code, status_code, duration_ms)
     VALUES ${tuples.join(', ')}`,
    values
  );
}

export async function insertConsentEvent(choice: string, visitorKey: string | null): Promise<void> {
  await query(`INSERT INTO analytics_consent_events (choice, visitor_key) VALUES ($1, $2)`, [choice, visitorKey]);
}

// ──────────────────────────────────────────────
// Traffic
// ──────────────────────────────────────────────

export interface TrafficPoint {
  bucket: string;
  views: number;
  visitors: number;
}

export async function getWebTrafficSeries(p: RangeParams): Promise<TrafficPoint[]> {
  const res = await query(
    `WITH ${BUCKETS_CTE}
     SELECT b.bucket, COALESCE(v.views, 0) AS views, COALESCE(v.visitors, 0) AS visitors
     FROM buckets b
     LEFT JOIN (
       SELECT ${bucketExpr('occurred_at')} AS bucket,
              COUNT(*) AS views,
              COUNT(DISTINCT visitor_key) AS visitors
       FROM analytics_page_views
       WHERE section = 'WEB' AND occurred_at >= $1 AND occurred_at < $2 ${geoSql(4, 5)}
       GROUP BY 1
     ) v ON v.bucket = b.bucket
     ORDER BY b.bucket`,
    [p.from, p.to, p.granularity, ...geoParams(p)]
  );
  return res.rows.map((r: any) => ({ bucket: bucketKey(r.bucket), views: num(r.views), visitors: num(r.visitors) }));
}

export async function getAppUsageSeries(p: RangeParams): Promise<TrafficPoint[]> {
  const res = await query(
    `WITH ${BUCKETS_CTE}
     SELECT b.bucket, COALESCE(v.views, 0) AS views, COALESCE(v.visitors, 0) AS visitors
     FROM buckets b
     LEFT JOIN (
       SELECT ${bucketExpr('occurred_at')} AS bucket,
              COUNT(*) AS views,
              COUNT(DISTINCT user_id) AS visitors
       FROM analytics_page_views
       WHERE section = 'APP' AND tenant_id IS NOT NULL
         AND occurred_at >= $1 AND occurred_at < $2
         AND ($4::text IS NULL OR tenant_id = $4)
         ${geoSql(5, 6)}
       GROUP BY 1
     ) v ON v.bucket = b.bucket
     ORDER BY b.bucket`,
    [p.from, p.to, p.granularity, p.tenantId || null, ...geoParams(p)]
  );
  return res.rows.map((r: any) => ({ bucket: bucketKey(r.bucket), views: num(r.views), visitors: num(r.visitors) }));
}

export interface TrafficTotals {
  webViews: number;
  webVisitors: number;
  portalViews: number;
  appViews: number;
  activeUsers: number;
  activeTenants: number;
  avgResponseMs: number;
}

export async function getTrafficTotals(from: Date, to: Date, tenantId?: string | null, geo?: GeoFilter): Promise<TrafficTotals> {
  const res = await query(
    `SELECT
       COUNT(*) FILTER (WHERE section = 'WEB') AS web_views,
       COUNT(DISTINCT visitor_key) FILTER (WHERE section = 'WEB') AS web_visitors,
       COUNT(*) FILTER (WHERE section = 'PORTAL') AS portal_views,
       COUNT(*) FILTER (WHERE section = 'APP' AND tenant_id IS NOT NULL AND ($3::text IS NULL OR tenant_id = $3)) AS app_views,
       COUNT(DISTINCT user_id) FILTER (WHERE section = 'APP' AND tenant_id IS NOT NULL AND ($3::text IS NULL OR tenant_id = $3)) AS active_users,
       COUNT(DISTINCT tenant_id) FILTER (WHERE section = 'APP' AND ($3::text IS NULL OR tenant_id = $3)) AS active_tenants,
       COALESCE(ROUND(AVG(duration_ms)), 0) AS avg_ms
     FROM analytics_page_views
     WHERE occurred_at >= $1 AND occurred_at < $2 ${geoSql(4, 5)}`,
    [from, to, tenantId || null, ...geoParams(geo)]
  );
  const r = res.rows[0] || {};
  return {
    webViews: num(r.web_views),
    webVisitors: num(r.web_visitors),
    portalViews: num(r.portal_views),
    appViews: num(r.app_views),
    activeUsers: num(r.active_users),
    activeTenants: num(r.active_tenants),
    avgResponseMs: num(r.avg_ms),
  };
}

export interface LabelCount {
  label: string;
  views: number;
  visitors: number;
}

/**
 * Breakdown of website traffic by a single dimension.
 * `dimension` is chosen from a fixed allow-list, never from user input.
 */
export async function getWebBreakdown(
  dimension: 'path' | 'referrer_host' | 'utm_source' | 'device' | 'browser' | 'country',
  from: Date,
  to: Date,
  limit = 10,
  sections: string[] = ['WEB'],
  geo?: GeoFilter
): Promise<LabelCount[]> {
  const allowed = new Set(['path', 'referrer_host', 'utm_source', 'device', 'browser', 'country']);
  if (!allowed.has(dimension)) throw new Error('Invalid analytics dimension');
  const res = await query(
    `SELECT COALESCE(${dimension}, '(none)') AS label,
            COUNT(*) AS views,
            COUNT(DISTINCT visitor_key) AS visitors
     FROM analytics_page_views
     WHERE section = ANY($3::text[]) AND occurred_at >= $1 AND occurred_at < $2 ${geoSql(5, 6)}
     GROUP BY 1
     ORDER BY views DESC, label ASC
     LIMIT $4`,
    [from, to, sections, limit, ...geoParams(geo)]
  );
  return res.rows.map((r: any) => ({ label: String(r.label), views: num(r.views), visitors: num(r.visitors) }));
}

export async function getTopAppModules(from: Date, to: Date, tenantId?: string | null, limit = 10, geo?: GeoFilter): Promise<LabelCount[]> {
  // First path segment = module (/invoices/:id -> /invoices)
  const res = await query(
    `SELECT COALESCE(NULLIF(split_part(path, '/', 2), ''), 'dashboard') AS label,
            COUNT(*) AS views,
            COUNT(DISTINCT user_id) AS visitors
     FROM analytics_page_views
     WHERE section = 'APP' AND tenant_id IS NOT NULL
       AND occurred_at >= $1 AND occurred_at < $2
       AND ($3::text IS NULL OR tenant_id = $3)
       ${geoSql(5, 6)}
     GROUP BY 1
     ORDER BY views DESC
     LIMIT $4`,
    [from, to, tenantId || null, limit, ...geoParams(geo)]
  );
  return res.rows.map((r: any) => ({ label: String(r.label), views: num(r.views), visitors: num(r.visitors) }));
}

export async function getConsentStats(from: Date, to: Date): Promise<{ accepted: number; declined: number }> {
  const res = await query(
    `SELECT COUNT(*) FILTER (WHERE choice = 'ACCEPTED') AS accepted,
            COUNT(*) FILTER (WHERE choice = 'DECLINED') AS declined
     FROM analytics_consent_events
     WHERE occurred_at >= $1 AND occurred_at < $2`,
    [from, to]
  );
  return { accepted: num(res.rows[0]?.accepted), declined: num(res.rows[0]?.declined) };
}

// ──────────────────────────────────────────────
// Geography (country / state-region usage)
// ──────────────────────────────────────────────

export interface GeoRow {
  /** ISO country code ('ZZ' = unknown) at country level; region name ('' = unknown) at region level */
  key: string;
  regionCode: string | null;
  webViews: number;
  webVisitors: number;
  appViews: number;
  activeUsers: number;
  activeTenants: number;
  portalViews: number;
  totalViews: number;
}

/**
 * Usage grouped by country, or by state/region within one country.
 * The tenant filter narrows the app metrics only (website visitors are anonymous).
 */
export async function getGeoBreakdown(opts: {
  level: 'country' | 'region';
  from: Date;
  to: Date;
  tenantId?: string | null;
  country?: string | null;
}): Promise<GeoRow[]> {
  const keyExpr = opts.level === 'region' ? `COALESCE(region, '')` : `COALESCE(country, 'ZZ')`;
  const codeExpr = opts.level === 'region' ? `MAX(region_code)` : `NULL`;
  const appCond = `section = 'APP' AND tenant_id IS NOT NULL AND ($3::text IS NULL OR tenant_id = $3)`;
  const res = await query(
    `SELECT ${keyExpr} AS key,
            ${codeExpr} AS region_code,
            COUNT(*) FILTER (WHERE section = 'WEB') AS web_views,
            COUNT(DISTINCT visitor_key) FILTER (WHERE section = 'WEB') AS web_visitors,
            COUNT(*) FILTER (WHERE ${appCond}) AS app_views,
            COUNT(DISTINCT user_id) FILTER (WHERE ${appCond}) AS active_users,
            COUNT(DISTINCT tenant_id) FILTER (WHERE ${appCond}) AS active_tenants,
            COUNT(*) FILTER (WHERE section = 'PORTAL') AS portal_views
     FROM analytics_page_views
     WHERE occurred_at >= $1 AND occurred_at < $2
       AND ($4::text IS NULL OR COALESCE(country, 'ZZ') = $4)
     GROUP BY 1`,
    [opts.from, opts.to, opts.tenantId || null, opts.level === 'region' ? opts.country || 'ZZ' : null]
  );
  return res.rows
    .map((r: any) => {
      const row = {
        key: String(r.key),
        regionCode: r.region_code || null,
        webViews: num(r.web_views),
        webVisitors: num(r.web_visitors),
        appViews: num(r.app_views),
        activeUsers: num(r.active_users),
        activeTenants: num(r.active_tenants),
        portalViews: num(r.portal_views),
        totalViews: 0,
      };
      row.totalViews = row.webViews + row.appViews + row.portalViews;
      return row;
    })
    // With a tenant filter, drop places that only have other organizations' activity
    .filter((r: GeoRow) => r.totalViews > 0 && (!opts.tenantId || r.appViews > 0))
    .sort((a: GeoRow, b: GeoRow) => b.totalViews - a.totalViews || a.key.localeCompare(b.key));
}

// ──────────────────────────────────────────────
// Tenant usage leaderboard
// ──────────────────────────────────────────────

export type TenantSort = 'activity' | 'users' | 'documents' | 'revenue' | 'payments';

export interface TenantUsageRow {
  tenantId: string;
  name: string;
  email: string;
  isActive: boolean;
  billingMode: string;
  subscriptionExempt: boolean;
  planName: string | null;
  subscriptionStatus: string;
  periodEnd: Date | null;
  pageViews: number;
  activeUsers: number;
  totalUsers: number;
  lastActiveAt: Date | null;
  invoicesCreated: number;
  quotationsCreated: number;
  payPerDocCount: number;
  payPerDocRevenue: number;
  subscriptionRevenue: number;
  platformRevenue: number;
  clientPaymentsCount: number;
  clientPaymentsVolume: Record<string, number>;
}

const TENANT_SORT_SQL: Record<TenantSort, string> = {
  activity: 'page_views DESC, active_users DESC',
  users: 'active_users DESC, page_views DESC',
  documents: '(invoices_created + quotations_created) DESC, page_views DESC',
  revenue: '(ppd_revenue + sub_revenue) DESC, page_views DESC',
  payments: 'client_payments_count DESC, page_views DESC',
};

export async function getTenantUsage(opts: {
  from: Date;
  to: Date;
  tenantId?: string | null;
  search?: string | null;
  sort?: TenantSort;
  limit?: number | null;
  onlyActive?: boolean;
  country?: string | null;
  region?: string | null;
}): Promise<TenantUsageRow[]> {
  const sort = TENANT_SORT_SQL[opts.sort || 'activity'] || TENANT_SORT_SQL.activity;
  const search = opts.search ? `%${opts.search.replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
  const res = await query(
    `WITH usage AS (
       SELECT tenant_id, COUNT(*) AS page_views, COUNT(DISTINCT user_id) AS active_users, MAX(occurred_at) AS last_active_at
       FROM analytics_page_views
       WHERE section = 'APP' AND tenant_id IS NOT NULL AND occurred_at >= $1 AND occurred_at < $2
         ${geoSql(7, 8)}
       GROUP BY tenant_id
     ),
     inv AS (
       SELECT tenant_id, COUNT(*) AS n FROM invoices WHERE created_at >= $1 AND created_at < $2 GROUP BY tenant_id
     ),
     quo AS (
       SELECT tenant_id, COUNT(*) AS n FROM quotations WHERE created_at >= $1 AND created_at < $2 GROUP BY tenant_id
     ),
     ppd AS (
       SELECT tenant_id, COUNT(*) AS n, SUM(amount) AS amt
       FROM document_unlock_payments
       WHERE status = 'COMPLETED' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2
       GROUP BY tenant_id
     ),
     sub AS (
       SELECT tenant_id, SUM(total_amount) AS amt
       FROM subscription_invoices
       WHERE status = 'PAID' AND paid_at >= $1 AND paid_at < $2
       GROUP BY tenant_id
     ),
     cp AS (
       SELECT x.tenant_id, SUM(x.n) AS n, jsonb_object_agg(x.currency, x.amt) AS volume
       FROM (
         SELECT p.tenant_id, COALESCE(i.currency, 'KES') AS currency, COUNT(*) AS n, SUM(p.amount) AS amt
         FROM payments p JOIN invoices i ON i.id = p.invoice_id
         WHERE p.status = 'COMPLETED' AND p.payment_date >= $1 AND p.payment_date < $2
         GROUP BY p.tenant_id, COALESCE(i.currency, 'KES')
       ) x
       GROUP BY x.tenant_id
     ),
     usr AS (
       SELECT tenant_id, COUNT(*) AS n FROM users WHERE tenant_id IS NOT NULL AND is_active = TRUE GROUP BY tenant_id
     )
     SELECT t.id, t.name, t.email, t.is_active,
            COALESCE(t.billing_mode, 'SUBSCRIPTION') AS billing_mode,
            COALESCE(t.subscription_exempt, FALSE) AS subscription_exempt,
            sp.name AS plan_name, ts.status AS sub_status, ts.current_period_end,
            COALESCE(u.page_views, 0) AS page_views,
            COALESCE(u.active_users, 0) AS active_users,
            COALESCE(usr.n, 0) AS total_users,
            u.last_active_at,
            COALESCE(inv.n, 0) AS invoices_created,
            COALESCE(quo.n, 0) AS quotations_created,
            COALESCE(ppd.n, 0) AS ppd_count,
            COALESCE(ppd.amt, 0) AS ppd_revenue,
            COALESCE(sub.amt, 0) AS sub_revenue,
            COALESCE(cp.n, 0) AS client_payments_count,
            COALESCE(cp.volume, '{}'::jsonb) AS client_payments_volume
     FROM tenants t
     LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = t.id
     LEFT JOIN subscription_plans sp ON sp.id = ts.plan_id
     LEFT JOIN usage u ON u.tenant_id = t.id
     LEFT JOIN inv ON inv.tenant_id = t.id
     LEFT JOIN quo ON quo.tenant_id = t.id
     LEFT JOIN ppd ON ppd.tenant_id = t.id
     LEFT JOIN sub ON sub.tenant_id = t.id
     LEFT JOIN cp ON cp.tenant_id = t.id
     LEFT JOIN usr ON usr.tenant_id = t.id
     WHERE ($3::text IS NULL OR t.id = $3)
       AND ($4::text IS NULL OR t.name ILIKE $4 OR t.email ILIKE $4 OR t.slug ILIKE $4)
       AND ($6::boolean IS NOT TRUE OR u.page_views > 0 OR inv.n > 0 OR quo.n > 0 OR ppd.n > 0 OR sub.amt > 0 OR cp.n > 0)
       -- With a location filter, list only organizations that used the app from there
       AND (($7::text IS NULL AND $8::text IS NULL) OR u.page_views > 0)
     ORDER BY ${sort}, t.name ASC
     LIMIT $5`,
    [opts.from, opts.to, opts.tenantId || null, search, opts.limit ?? null, opts.onlyActive ?? false, opts.country || null, opts.region || null]
  );

  const now = Date.now();
  return res.rows.map((r: any) => {
    const periodEnd = r.current_period_end ? new Date(r.current_period_end) : null;
    let status = r.sub_status ? String(r.sub_status) : 'NONE';
    if ((status === 'ACTIVE' || status === 'TRIAL') && periodEnd && periodEnd.getTime() < now) status = 'EXPIRED';
    const volume: Record<string, number> = {};
    for (const [cur, amt] of Object.entries(r.client_payments_volume || {})) volume[cur] = num(amt);
    const ppdRevenue = num(r.ppd_revenue);
    const subRevenue = num(r.sub_revenue);
    return {
      tenantId: r.id,
      name: r.name,
      email: r.email,
      isActive: !!r.is_active,
      billingMode: r.billing_mode,
      subscriptionExempt: !!r.subscription_exempt,
      planName: r.plan_name || null,
      subscriptionStatus: status,
      periodEnd,
      pageViews: num(r.page_views),
      activeUsers: num(r.active_users),
      totalUsers: num(r.total_users),
      lastActiveAt: r.last_active_at ? new Date(r.last_active_at) : null,
      invoicesCreated: num(r.invoices_created),
      quotationsCreated: num(r.quotations_created),
      payPerDocCount: num(r.ppd_count),
      payPerDocRevenue: ppdRevenue,
      subscriptionRevenue: subRevenue,
      platformRevenue: Math.round((ppdRevenue + subRevenue) * 100) / 100,
      clientPaymentsCount: num(r.client_payments_count),
      clientPaymentsVolume: volume,
    };
  });
}

export async function listTenantOptions(): Promise<Array<{ id: string; name: string }>> {
  const res = await query(`SELECT id, name FROM tenants ORDER BY name ASC`);
  return res.rows.map((r: any) => ({ id: r.id, name: r.name }));
}

// ──────────────────────────────────────────────
// Platform billing
// ──────────────────────────────────────────────

export interface RevenuePoint {
  bucket: string;
  subscription: number;
  ppdInvoice: number;
  ppdQuotation: number;
}

export async function getRevenueSeries(p: RangeParams): Promise<RevenuePoint[]> {
  const res = await query(
    `WITH ${BUCKETS_CTE},
     rev AS (
       SELECT ${bucketExpr('paid_at')} AS bucket, 'SUB' AS stream, total_amount AS amount
       FROM subscription_invoices
       WHERE status = 'PAID' AND paid_at >= $1 AND paid_at < $2 AND ($4::text IS NULL OR tenant_id = $4)
       UNION ALL
       SELECT ${bucketExpr('COALESCE(paid_at, created_at)')}, CASE WHEN doc_type = 'QUOTATION' THEN 'QUO' ELSE 'INV' END, amount
       FROM document_unlock_payments
       WHERE status = 'COMPLETED' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2
         AND ($4::text IS NULL OR tenant_id = $4)
     )
     SELECT b.bucket,
            COALESCE(SUM(r.amount) FILTER (WHERE r.stream = 'SUB'), 0) AS sub,
            COALESCE(SUM(r.amount) FILTER (WHERE r.stream = 'INV'), 0) AS inv,
            COALESCE(SUM(r.amount) FILTER (WHERE r.stream = 'QUO'), 0) AS quo
     FROM buckets b
     LEFT JOIN rev r ON r.bucket = b.bucket
     GROUP BY b.bucket
     ORDER BY b.bucket`,
    [p.from, p.to, p.granularity, p.tenantId || null]
  );
  return res.rows.map((r: any) => ({
    bucket: bucketKey(r.bucket),
    subscription: num(r.sub),
    ppdInvoice: num(r.inv),
    ppdQuotation: num(r.quo),
  }));
}

export interface BillingTotals {
  subscriptionRevenue: number;
  subscriptionPayments: number;
  ppdInvoiceRevenue: number;
  ppdInvoiceCount: number;
  ppdQuotationRevenue: number;
  ppdQuotationCount: number;
  ppdFailedOrPending: number;
}

export async function getBillingTotals(from: Date, to: Date, tenantId?: string | null): Promise<BillingTotals> {
  const res = await query(
    `SELECT
       (SELECT COALESCE(SUM(total_amount), 0) FROM subscription_invoices
          WHERE status = 'PAID' AND paid_at >= $1 AND paid_at < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS sub_rev,
       (SELECT COUNT(*) FROM subscription_invoices
          WHERE status = 'PAID' AND paid_at >= $1 AND paid_at < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS sub_n,
       (SELECT COALESCE(SUM(amount), 0) FROM document_unlock_payments
          WHERE status = 'COMPLETED' AND doc_type <> 'QUOTATION' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS inv_rev,
       (SELECT COUNT(*) FROM document_unlock_payments
          WHERE status = 'COMPLETED' AND doc_type <> 'QUOTATION' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS inv_n,
       (SELECT COALESCE(SUM(amount), 0) FROM document_unlock_payments
          WHERE status = 'COMPLETED' AND doc_type = 'QUOTATION' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS quo_rev,
       (SELECT COUNT(*) FROM document_unlock_payments
          WHERE status = 'COMPLETED' AND doc_type = 'QUOTATION' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS quo_n,
       (SELECT COUNT(*) FROM document_unlock_payments
          WHERE status <> 'COMPLETED' AND created_at >= $1 AND created_at < $2 AND ($3::text IS NULL OR tenant_id = $3)) AS ppd_other`,
    [from, to, tenantId || null]
  );
  const r = res.rows[0] || {};
  return {
    subscriptionRevenue: num(r.sub_rev),
    subscriptionPayments: num(r.sub_n),
    ppdInvoiceRevenue: num(r.inv_rev),
    ppdInvoiceCount: num(r.inv_n),
    ppdQuotationRevenue: num(r.quo_rev),
    ppdQuotationCount: num(r.quo_n),
    ppdFailedOrPending: num(r.ppd_other),
  };
}

export interface SubscriptionSnapshot {
  active: number;
  trial: number;
  pastDue: number;
  cancelled: number;
  expired: number;
  noSubscription: number;
  payPerDoc: number;
  exempt: number;
  estimatedMrr: number;
  outstandingAmount: number;
  outstandingCount: number;
}

/** Point-in-time subscription health (not affected by the date range) */
export async function getSubscriptionSnapshot(tenantId?: string | null): Promise<SubscriptionSnapshot> {
  const res = await query(
    `WITH s AS (
       SELECT t.id, COALESCE(t.billing_mode, 'SUBSCRIPTION') AS billing_mode,
              COALESCE(t.subscription_exempt, FALSE) AS exempt,
              ts.status, ts.current_period_end,
              COALESCE(sp.price, sp.monthly_price, 0) AS price,
              GREATEST(COALESCE(sp.interval_months, 1), 1) AS months
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON sp.id = ts.plan_id
       WHERE t.is_active = TRUE AND ($1::text IS NULL OR t.id = $1)
     )
     SELECT
       COUNT(*) FILTER (WHERE status = 'ACTIVE' AND current_period_end >= NOW()) AS active,
       COUNT(*) FILTER (WHERE status = 'TRIAL' AND current_period_end >= NOW()) AS trial,
       COUNT(*) FILTER (WHERE status = 'PAST_DUE') AS past_due,
       COUNT(*) FILTER (WHERE status = 'CANCELLED') AS cancelled,
       COUNT(*) FILTER (WHERE status IN ('ACTIVE', 'TRIAL') AND current_period_end < NOW()) AS expired,
       COUNT(*) FILTER (WHERE status IS NULL) AS none,
       COUNT(*) FILTER (WHERE billing_mode = 'PAY_PER_DOC') AS ppd,
       COUNT(*) FILTER (WHERE exempt) AS exempt,
       COALESCE(SUM(price / months) FILTER (
         WHERE status = 'ACTIVE' AND current_period_end >= NOW() AND NOT exempt AND billing_mode <> 'PAY_PER_DOC'
       ), 0) AS mrr,
       (SELECT COALESCE(SUM(total_amount), 0) FROM subscription_invoices WHERE status = 'UNPAID' AND ($1::text IS NULL OR tenant_id = $1)) AS outstanding,
       (SELECT COUNT(*) FROM subscription_invoices WHERE status = 'UNPAID' AND ($1::text IS NULL OR tenant_id = $1)) AS outstanding_n
     FROM s`,
    [tenantId || null]
  );
  const r = res.rows[0] || {};
  return {
    active: num(r.active),
    trial: num(r.trial),
    pastDue: num(r.past_due),
    cancelled: num(r.cancelled),
    expired: num(r.expired),
    noSubscription: num(r.none),
    payPerDoc: num(r.ppd),
    exempt: num(r.exempt),
    estimatedMrr: Math.round(num(r.mrr) * 100) / 100,
    outstandingAmount: num(r.outstanding),
    outstandingCount: num(r.outstanding_n),
  };
}

export async function getRevenueByMethod(from: Date, to: Date, tenantId?: string | null): Promise<Array<{ label: string; amount: number; count: number }>> {
  const res = await query(
    `SELECT label, SUM(amount) AS amount, COUNT(*) AS n FROM (
       SELECT COALESCE(NULLIF(payment_method, ''), 'UNSPECIFIED') AS label, total_amount AS amount
       FROM subscription_invoices
       WHERE status = 'PAID' AND paid_at >= $1 AND paid_at < $2 AND ($3::text IS NULL OR tenant_id = $3)
       UNION ALL
       SELECT COALESCE(NULLIF(payment_method, ''), 'UNSPECIFIED'), amount
       FROM document_unlock_payments
       WHERE status = 'COMPLETED' AND COALESCE(paid_at, created_at) >= $1 AND COALESCE(paid_at, created_at) < $2
         AND ($3::text IS NULL OR tenant_id = $3)
     ) x
     GROUP BY label
     ORDER BY amount DESC`,
    [from, to, tenantId || null]
  );
  return res.rows.map((r: any) => ({ label: String(r.label), amount: num(r.amount), count: num(r.n) }));
}

// ──────────────────────────────────────────────
// Payment ledgers (view + export)
// ──────────────────────────────────────────────

export type LedgerDataset = 'revenue' | 'client-payments';
export type LedgerStatus = 'all' | 'paid' | 'outstanding' | 'failed';

export interface LedgerFilters {
  from: Date;
  to: Date;
  tenantId?: string | null;
  search?: string | null;
  status?: LedgerStatus;
  stream?: string | null;
}

export interface RevenueLedgerRow {
  date: Date;
  stream: 'SUBSCRIPTION' | 'PAY_PER_DOC_INVOICE' | 'PAY_PER_DOC_QUOTATION';
  tenantName: string;
  tenantEmail: string;
  document: string;
  description: string;
  amount: number;
  currency: string;
  status: string;
  method: string;
  reference: string;
  payerPhone: string;
}

export interface ClientPaymentRow {
  date: Date;
  tenantName: string;
  invoiceNumber: string;
  clientName: string;
  amount: number;
  currency: string;
  status: string;
  method: string;
  gateway: string;
  reference: string;
  receiptNumber: string;
}

function likePattern(search?: string | null): string | null {
  if (!search) return null;
  return `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
}

const REVENUE_LEDGER_SQL = `
  SELECT * FROM (
    SELECT COALESCE(si.paid_at, si.created_at) AS date,
           'SUBSCRIPTION' AS stream,
           si.tenant_id, t.name AS tenant_name, t.email AS tenant_email,
           si.invoice_number AS document,
           COALESCE(sp.name, 'Subscription') || ' · ' || to_char(si.billing_period_start AT TIME ZONE '${ANALYTICS_TZ}', 'DD Mon YYYY')
             || ' – ' || to_char(si.billing_period_end AT TIME ZONE '${ANALYTICS_TZ}', 'DD Mon YYYY') AS description,
           si.total_amount AS amount, 'KES' AS currency,
           CASE WHEN si.status = 'PAID' THEN 'PAID' WHEN si.status = 'UNPAID' THEN 'OUTSTANDING' ELSE si.status END AS status,
           COALESCE(si.payment_method, '') AS method,
           COALESCE(si.payment_reference, '') AS reference,
           COALESCE(si.mpesa_phone_number, '') AS payer_phone
    FROM subscription_invoices si
    JOIN tenants t ON t.id = si.tenant_id
    LEFT JOIN subscription_plans sp ON sp.id = si.plan_id
    UNION ALL
    SELECT COALESCE(d.paid_at, d.created_at),
           CASE WHEN d.doc_type = 'QUOTATION' THEN 'PAY_PER_DOC_QUOTATION' ELSE 'PAY_PER_DOC_INVOICE' END,
           d.tenant_id, t.name, t.email,
           d.doc_number,
           CASE WHEN d.doc_type = 'QUOTATION' THEN 'Pay-per-document quotation' ELSE 'Pay-per-document invoice' END,
           d.amount, 'KES',
           CASE WHEN d.status = 'COMPLETED' THEN 'PAID' ELSE d.status END,
           COALESCE(d.payment_method, ''),
           COALESCE(d.mpesa_receipt_number, ''),
           COALESCE(d.phone_number, '')
    FROM document_unlock_payments d
    JOIN tenants t ON t.id = d.tenant_id
  ) l
  WHERE l.date >= $1 AND l.date < $2
    AND ($3::text IS NULL OR l.tenant_id = $3)
    AND ($4::text IS NULL OR l.tenant_name ILIKE $4 OR l.tenant_email ILIKE $4 OR l.document ILIKE $4 OR l.reference ILIKE $4)
    AND ($5::text IS NULL OR l.status = $5 OR ($5 = 'OUTSTANDING' AND l.status = 'PENDING') OR ($5 = 'FAILED' AND l.status NOT IN ('PAID', 'OUTSTANDING', 'PENDING')))
    AND ($6::text IS NULL OR l.stream = $6)`;

const CLIENT_PAYMENTS_SQL = `
  SELECT * FROM (
    SELECT p.payment_date AS date, p.tenant_id, t.name AS tenant_name,
           i.invoice_number, COALESCE(c.name, i.recipient_name, '') AS client_name,
           p.amount, COALESCE(i.currency, 'KES') AS currency,
           CASE WHEN p.status::text = 'COMPLETED' THEN 'PAID' ELSE p.status::text END AS status,
           p.payment_method::text AS method,
           COALESCE(p.payment_gateway, '') AS gateway,
           COALESCE(p.mpesa_receipt_number, p.reference_number, '') AS reference,
           COALESCE(p.receipt_number, '') AS receipt_number
    FROM payments p
    JOIN invoices i ON i.id = p.invoice_id
    JOIN tenants t ON t.id = p.tenant_id
    LEFT JOIN clients c ON c.id = i.client_id
  ) l
  WHERE l.date >= $1 AND l.date < $2
    AND ($3::text IS NULL OR l.tenant_id = $3)
    AND ($4::text IS NULL OR l.tenant_name ILIKE $4 OR l.invoice_number ILIKE $4 OR l.client_name ILIKE $4 OR l.reference ILIKE $4)
    AND ($5::text IS NULL OR l.status = $5 OR ($5 = 'OUTSTANDING' AND l.status = 'PENDING') OR ($5 = 'FAILED' AND l.status NOT IN ('PAID', 'OUTSTANDING', 'PENDING')))
    AND ($6::text IS NULL OR l.method = $6)`;

function ledgerParams(f: LedgerFilters): unknown[] {
  const statusMap: Record<string, string | null> = { all: null, paid: 'PAID', outstanding: 'OUTSTANDING', failed: 'FAILED' };
  return [f.from, f.to, f.tenantId || null, likePattern(f.search), statusMap[f.status || 'all'] ?? null, f.stream || null];
}

export interface LedgerSummary {
  count: number;
  totals: Array<{ currency: string; status: string; amount: number; count: number }>;
}

export async function getRevenueLedger(f: LedgerFilters, limit: number | null, offset = 0): Promise<{ rows: RevenueLedgerRow[]; summary: LedgerSummary }> {
  const params = ledgerParams(f);
  const [rowsRes, sumRes] = await Promise.all([
    query(`${REVENUE_LEDGER_SQL} ORDER BY l.date DESC, l.document ASC LIMIT $7 OFFSET $8`, [...params, limit, offset]),
    query(
      `SELECT currency, status, SUM(amount) AS amount, COUNT(*) AS n FROM (${REVENUE_LEDGER_SQL}) s GROUP BY currency, status ORDER BY currency, status`,
      params
    ),
  ]);
  return {
    rows: rowsRes.rows.map((r: any) => ({
      date: new Date(r.date),
      stream: r.stream,
      tenantName: r.tenant_name,
      tenantEmail: r.tenant_email,
      document: r.document,
      description: r.description,
      amount: num(r.amount),
      currency: r.currency,
      status: r.status,
      method: r.method,
      reference: r.reference,
      payerPhone: r.payer_phone,
    })),
    summary: summarize(sumRes.rows),
  };
}

export async function getClientPaymentsLedger(f: LedgerFilters, limit: number | null, offset = 0): Promise<{ rows: ClientPaymentRow[]; summary: LedgerSummary }> {
  const params = ledgerParams(f);
  const [rowsRes, sumRes] = await Promise.all([
    query(`${CLIENT_PAYMENTS_SQL} ORDER BY l.date DESC, l.invoice_number ASC LIMIT $7 OFFSET $8`, [...params, limit, offset]),
    query(
      `SELECT currency, status, SUM(amount) AS amount, COUNT(*) AS n FROM (${CLIENT_PAYMENTS_SQL}) s GROUP BY currency, status ORDER BY currency, status`,
      params
    ),
  ]);
  return {
    rows: rowsRes.rows.map((r: any) => ({
      date: new Date(r.date),
      tenantName: r.tenant_name,
      invoiceNumber: r.invoice_number,
      clientName: r.client_name,
      amount: num(r.amount),
      currency: r.currency,
      status: r.status,
      method: r.method,
      gateway: r.gateway,
      reference: r.reference,
      receiptNumber: r.receipt_number,
    })),
    summary: summarize(sumRes.rows),
  };
}

function summarize(rows: any[]): LedgerSummary {
  const totals = rows.map((r) => ({ currency: r.currency, status: r.status, amount: num(r.amount), count: num(r.n) }));
  return { count: totals.reduce((a, t) => a + t.count, 0), totals };
}
