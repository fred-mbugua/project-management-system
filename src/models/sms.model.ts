// ══════════════════════════════════════════════════════════════════════
// SMS Model - Raw PostgreSQL Queries
// Platform SMS settings & providers, tenant SMS settings, the SMS ledger
// (durable outbox + delivery + billing) and billing attachment helpers.
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { SmsProviderKey } from '../services/sms/providers';

type Runner = (sql: string, params?: any[]) => Promise<any>;
const run = (client?: PoolClient): Runner => (client ? client.query.bind(client) : query);

export type SmsProviderMode = 'PLATFORM' | 'TENANT_CUSTOM';
export type SmsStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'SIMULATED' | 'CANCELLED';
export type SmsBillingStatus = 'NOT_BILLABLE' | 'PENDING' | 'UNBILLED' | 'RESERVED' | 'BILLED' | 'WAIVED';

export interface PlatformSmsSettings {
  platformSmsEnabled: boolean;
  defaultProvider: SmsProviderKey | null;
  pricePerSms: number;
  pricingVersion: number;
  maxUnbilledAmount: number;
  maxSegmentsPerMessage: number;
  updatedAt: Date | null;
}

export interface PlatformSmsProviderRow {
  provider: SmsProviderKey;
  isEnabled: boolean;
  config: Record<string, string>;
  secretsEnc: string | null;
  lastTestAt: Date | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
}

export interface TenantSmsSettings {
  tenantId: string;
  smsEnabled: boolean;
  providerMode: SmsProviderMode;
  provider: SmsProviderKey | null;
  config: Record<string, string>;
  secretsEnc: string | null;
  autoInvoiceReminders: boolean;
  paymentReceipts: boolean;
  platformConsentAt: Date | null;
  platformConsentBy: string | null;
  platformConsentPrice: number | null;
  platformConsentVersion: number | null;
}

export interface SmsMessageRow {
  id: string;
  tenantId: string | null;
  providerMode: SmsProviderMode;
  provider: SmsProviderKey | null;
  recipient: string;
  message: string;
  segments: number;
  encoding: string;
  eventType: string;
  entityType: string | null;
  entityId: string | null;
  status: SmsStatus;
  attempts: number;
  providerMessageId: string | null;
  errorMessage: string | null;
  billable: boolean;
  unitPrice: number;
  cost: number;
  billingStatus: SmsBillingStatus;
  billedInvoiceId: string | null;
  usageMonth: string;
  sentAt: Date | null;
  createdAt: Date;
}

const DEFAULT_PLATFORM_SETTINGS: PlatformSmsSettings = {
  platformSmsEnabled: false,
  defaultProvider: null,
  pricePerSms: 1,
  pricingVersion: 1,
  maxUnbilledAmount: 5000,
  maxSegmentsPerMessage: 4,
  updatedAt: null,
};

const num = (v: any, fallback = 0): number => {
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : fallback;
};

function mapTenantSettings(row: any): TenantSmsSettings {
  return {
    tenantId: row.tenant_id,
    smsEnabled: Boolean(row.sms_enabled),
    providerMode: row.provider_mode === 'PLATFORM' ? 'PLATFORM' : 'TENANT_CUSTOM',
    provider: row.provider || null,
    config: row.config || {},
    secretsEnc: row.secrets_enc || null,
    autoInvoiceReminders: row.auto_invoice_reminders !== false,
    paymentReceipts: Boolean(row.payment_receipts),
    platformConsentAt: row.platform_consent_at ? new Date(row.platform_consent_at) : null,
    platformConsentBy: row.platform_consent_by || null,
    platformConsentPrice: row.platform_consent_price != null ? num(row.platform_consent_price) : null,
    platformConsentVersion: row.platform_consent_version != null ? Number(row.platform_consent_version) : null,
  };
}

function mapMessage(row: any): SmsMessageRow {
  return {
    id: row.id,
    tenantId: row.tenant_id || null,
    providerMode: row.provider_mode,
    provider: row.provider || null,
    recipient: row.recipient,
    message: row.message,
    segments: Number(row.segments) || 1,
    encoding: row.encoding,
    eventType: row.event_type,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    status: row.status,
    attempts: Number(row.attempts) || 0,
    providerMessageId: row.provider_message_id || null,
    errorMessage: row.error_message || null,
    billable: Boolean(row.billable),
    unitPrice: num(row.unit_price),
    cost: num(row.cost),
    billingStatus: row.billing_status,
    billedInvoiceId: row.billed_invoice_id || null,
    usageMonth: row.usage_month,
    sentAt: row.sent_at ? new Date(row.sent_at) : null,
    createdAt: new Date(row.created_at),
  };
}

export class SmsModel {
  // ── Platform settings ──────────────────────────────────────────────

  static async getPlatformSettings(client?: PoolClient): Promise<PlatformSmsSettings> {
    try {
      const res = await run(client)(`SELECT * FROM platform_sms_settings WHERE id = 1`);
      const row = res.rows[0];
      if (!row) return { ...DEFAULT_PLATFORM_SETTINGS };
      return {
        platformSmsEnabled: Boolean(row.platform_sms_enabled),
        defaultProvider: row.default_provider || null,
        pricePerSms: Math.max(1, num(row.price_per_sms, 1)),
        pricingVersion: Number(row.pricing_version) || 1,
        maxUnbilledAmount: Math.max(0, num(row.max_unbilled_amount, 5000)),
        maxSegmentsPerMessage: Math.max(1, Number(row.max_segments_per_message) || 4),
        updatedAt: row.updated_at ? new Date(row.updated_at) : null,
      };
    } catch (err: any) {
      // Before the migration runs, behave as "platform SMS off".
      if (err?.code === '42P01') return { ...DEFAULT_PLATFORM_SETTINGS };
      throw err;
    }
  }

  /** Saving a different price bumps pricing_version, which invalidates tenants' earlier consent. */
  static async updatePlatformSettings(
    data: Omit<PlatformSmsSettings, 'pricingVersion' | 'updatedAt'>,
    userId: string | null
  ): Promise<PlatformSmsSettings> {
    await query(
      `INSERT INTO platform_sms_settings (id, platform_sms_enabled, default_provider, price_per_sms,
         max_unbilled_amount, max_segments_per_message, updated_by, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (id) DO UPDATE SET
         platform_sms_enabled = EXCLUDED.platform_sms_enabled,
         default_provider = EXCLUDED.default_provider,
         pricing_version = CASE WHEN platform_sms_settings.price_per_sms <> EXCLUDED.price_per_sms
                                THEN platform_sms_settings.pricing_version + 1
                                ELSE platform_sms_settings.pricing_version END,
         price_per_sms = EXCLUDED.price_per_sms,
         max_unbilled_amount = EXCLUDED.max_unbilled_amount,
         max_segments_per_message = EXCLUDED.max_segments_per_message,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [
        data.platformSmsEnabled,
        data.defaultProvider,
        Math.max(1, Math.round(data.pricePerSms * 100) / 100),
        Math.max(0, data.maxUnbilledAmount),
        Math.min(10, Math.max(1, Math.round(data.maxSegmentsPerMessage))),
        userId,
      ]
    );
    return this.getPlatformSettings();
  }

  // ── Platform providers ─────────────────────────────────────────────

  static async listPlatformProviders(): Promise<PlatformSmsProviderRow[]> {
    try {
      const res = await query(`SELECT * FROM platform_sms_providers ORDER BY provider`);
      return res.rows.map((r: any) => ({
        provider: r.provider,
        isEnabled: Boolean(r.is_enabled),
        config: r.config || {},
        secretsEnc: r.secrets_enc || null,
        lastTestAt: r.last_test_at ? new Date(r.last_test_at) : null,
        lastTestOk: r.last_test_ok,
        lastTestMessage: r.last_test_message || null,
      }));
    } catch (err: any) {
      if (err?.code === '42P01') return [];
      throw err;
    }
  }

  static async getPlatformProvider(provider: SmsProviderKey): Promise<PlatformSmsProviderRow | null> {
    const all = await this.listPlatformProviders();
    return all.find((p) => p.provider === provider) || null;
  }

  static async upsertPlatformProvider(data: {
    provider: SmsProviderKey;
    isEnabled: boolean;
    config: Record<string, string>;
    secretsEnc: string | null;
  }): Promise<void> {
    await query(
      `INSERT INTO platform_sms_providers (provider, is_enabled, config, secrets_enc, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, NOW())
       ON CONFLICT (provider) DO UPDATE SET
         is_enabled = EXCLUDED.is_enabled,
         config = EXCLUDED.config,
         secrets_enc = EXCLUDED.secrets_enc,
         updated_at = NOW()`,
      [data.provider, data.isEnabled, JSON.stringify(data.config || {}), data.secretsEnc]
    );
  }

  static async recordPlatformProviderTest(provider: SmsProviderKey, ok: boolean, message: string): Promise<void> {
    await query(
      `UPDATE platform_sms_providers SET last_test_at = NOW(), last_test_ok = $2, last_test_message = $3 WHERE provider = $1`,
      [provider, ok, message.slice(0, 1000)]
    );
  }

  // ── Tenant settings ────────────────────────────────────────────────

  static async getTenantSettings(tenantId: string, client?: PoolClient): Promise<TenantSmsSettings> {
    try {
      const res = await run(client)(`SELECT * FROM tenant_sms_settings WHERE tenant_id = $1`, [tenantId]);
      if (res.rows[0]) return mapTenantSettings(res.rows[0]);
    } catch (err: any) {
      if (err?.code !== '42P01') throw err;
    }
    return mapTenantSettings({ tenant_id: tenantId, sms_enabled: false, provider_mode: 'TENANT_CUSTOM', auto_invoice_reminders: true });
  }

  static async upsertTenantSettings(data: Omit<TenantSmsSettings, 'platformConsentAt' | 'platformConsentBy' | 'platformConsentPrice' | 'platformConsentVersion'> & {
    consent?: { userId: string; price: number; version: number } | null;
    clearConsent?: boolean;
  }): Promise<void> {
    await query(
      `INSERT INTO tenant_sms_settings (tenant_id, sms_enabled, provider_mode, provider, config, secrets_enc,
         auto_invoice_reminders, payment_receipts,
         platform_consent_at, platform_consent_by, platform_consent_price, platform_consent_version, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8,
         CASE WHEN $9::text IS NOT NULL THEN NOW() END, $9, $10, $11, NOW())
       ON CONFLICT (tenant_id) DO UPDATE SET
         sms_enabled = EXCLUDED.sms_enabled,
         provider_mode = EXCLUDED.provider_mode,
         provider = EXCLUDED.provider,
         config = EXCLUDED.config,
         secrets_enc = EXCLUDED.secrets_enc,
         auto_invoice_reminders = EXCLUDED.auto_invoice_reminders,
         payment_receipts = EXCLUDED.payment_receipts,
         platform_consent_at = CASE WHEN $12 THEN NULL WHEN $9::text IS NOT NULL THEN NOW() ELSE tenant_sms_settings.platform_consent_at END,
         platform_consent_by = CASE WHEN $12 THEN NULL WHEN $9::text IS NOT NULL THEN $9 ELSE tenant_sms_settings.platform_consent_by END,
         platform_consent_price = CASE WHEN $12 THEN NULL WHEN $9::text IS NOT NULL THEN $10 ELSE tenant_sms_settings.platform_consent_price END,
         platform_consent_version = CASE WHEN $12 THEN NULL WHEN $9::text IS NOT NULL THEN $11 ELSE tenant_sms_settings.platform_consent_version END,
         updated_at = NOW()`,
      [
        data.tenantId,
        data.smsEnabled,
        data.providerMode,
        data.provider,
        JSON.stringify(data.config || {}),
        data.secretsEnc,
        data.autoInvoiceReminders,
        data.paymentReceipts,
        data.consent?.userId ?? null,
        data.consent?.price ?? null,
        data.consent?.version ?? null,
        Boolean(data.clearConsent),
      ]
    );
  }

  // ── Ledger ─────────────────────────────────────────────────────────

  static async insertMessage(
    data: {
      tenantId: string | null;
      providerMode: SmsProviderMode;
      provider: SmsProviderKey | null;
      recipient: string;
      message: string;
      segments: number;
      encoding: string;
      eventType: string;
      entityType?: string | null;
      entityId?: string | null;
      status?: SmsStatus;
      billable: boolean;
      unitPrice: number;
      cost: number;
      billingStatus: SmsBillingStatus;
      consentUserId?: string | null;
      requestedByUserId?: string | null;
      usageMonth: string;
    },
    client?: PoolClient
  ): Promise<string> {
    const res = await run(client)(
      `INSERT INTO sms_messages (tenant_id, provider_mode, provider, recipient, message, segments, encoding,
         event_type, entity_type, entity_id, status, billable, unit_price, cost, billing_status,
         consent_user_id, requested_by_user_id, usage_month)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING id`,
      [
        data.tenantId,
        data.providerMode,
        data.provider,
        data.recipient,
        data.message,
        data.segments,
        data.encoding,
        data.eventType,
        data.entityType || null,
        data.entityId || null,
        data.status || 'QUEUED',
        data.billable,
        data.unitPrice,
        data.cost,
        data.billingStatus,
        data.consentUserId || null,
        data.requestedByUserId || null,
        data.usageMonth,
      ]
    );
    return res.rows[0].id;
  }

  /**
   * Insert a ledger row and hand it to `onInserted` (which queues the job) in one transaction.
   * For billable platform SMS the tenant's outstanding charges are checked under a per-tenant lock,
   * so concurrent sends cannot both pass the credit limit. Throws CREDIT_LIMIT when exceeded.
   */
  static async insertQueued(
    data: Parameters<typeof SmsModel.insertMessage>[0],
    creditLimit: number | null,
    onInserted: (client: PoolClient, id: string) => Promise<void>
  ): Promise<string> {
    return withTransaction(async (client) => {
      if (creditLimit !== null && data.tenantId) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`sms-credit:${data.tenantId}`]);
        const exposure = await this.getOutstandingExposure(data.tenantId, client);
        if (creditLimit > 0 && exposure.amount + data.cost > creditLimit) {
          throw Object.assign(new Error('CREDIT_LIMIT'), { code: 'CREDIT_LIMIT' });
        }
      }
      const id = await this.insertMessage(data, client);
      await onInserted(client, id);
      return id;
    });
  }

  static async setProvider(id: string, provider: string): Promise<void> {
    await query(`UPDATE sms_messages SET provider = $2 WHERE id = $1`, [id, provider]);
  }

  /** Invoice, client and payment details for a payment-confirmation SMS (tenant-scoped). */
  static async findPaymentReceiptContext(invoiceId: string, tenantId: string, paymentId: string | null): Promise<any | null> {
    const res = await query(
      `SELECT i.invoice_number, i.balance_due, i.currency, t.name AS tenant_name, t.default_currency,
              COALESCE(c.name, i.recipient_name, 'Client') AS client_name,
              COALESCE(c.phone, i.recipient_phone) AS client_phone,
              p.amount AS paid_amount, COALESCE(p.mpesa_receipt_number, p.reference_number) AS reference
         FROM invoices i
         JOIN tenants t ON t.id = i.tenant_id
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN payments p ON p.id = $3 AND p.invoice_id = i.id
        WHERE i.id = $1 AND i.tenant_id = $2`,
      [invoiceId, tenantId, paymentId]
    );
    return res.rows[0] || null;
  }

  static async findById(id: string): Promise<SmsMessageRow | null> {
    const res = await query(`SELECT * FROM sms_messages WHERE id = $1`, [id]);
    return res.rows[0] ? mapMessage(res.rows[0]) : null;
  }

  /** Move a QUEUED message to SENDING. Returns null when another worker already took it or it is finished. */
  static async claimForSending(id: string): Promise<SmsMessageRow | null> {
    const res = await query(
      `UPDATE sms_messages SET status = 'SENDING', attempts = attempts + 1, updated_at = NOW()
        WHERE id = $1 AND status = 'QUEUED'
        RETURNING *`,
      [id]
    );
    return res.rows[0] ? mapMessage(res.rows[0]) : null;
  }

  static async markSent(id: string, params: { providerMessageId?: string | null; simulated?: boolean }): Promise<void> {
    await query(
      `UPDATE sms_messages
          SET status = $2, provider_message_id = $3, error_message = NULL, sent_at = NOW(), updated_at = NOW(),
              billing_status = CASE WHEN billing_status = 'PENDING' THEN 'UNBILLED' ELSE billing_status END
        WHERE id = $1`,
      [id, params.simulated ? 'SIMULATED' : 'SENT', params.providerMessageId ? String(params.providerMessageId).slice(0, 255) : null]
    );
  }

  static async markFailed(id: string, error: string): Promise<void> {
    await query(
      `UPDATE sms_messages
          SET status = 'FAILED', error_message = $2, updated_at = NOW(),
              billing_status = CASE WHEN billing_status IN ('PENDING', 'UNBILLED') THEN 'NOT_BILLABLE' ELSE billing_status END,
              cost = CASE WHEN billing_status IN ('PENDING', 'UNBILLED') THEN 0 ELSE cost END
        WHERE id = $1`,
      [id, error.slice(0, 1000)]
    );
  }

  static async requeue(id: string, error: string): Promise<void> {
    await query(
      `UPDATE sms_messages SET status = 'QUEUED', error_message = $2, updated_at = NOW() WHERE id = $1 AND status = 'SENDING'`,
      [id, error.slice(0, 1000)]
    );
  }

  /** Messages that should be (re)queued: stuck in QUEUED or abandoned in SENDING by a crashed worker. */
  static async findStale(limit = 500): Promise<string[]> {
    await query(
      `UPDATE sms_messages SET status = 'QUEUED', updated_at = NOW()
        WHERE status = 'SENDING' AND updated_at < NOW() - INTERVAL '10 minutes'`
    );
    const res = await query(
      `SELECT id FROM sms_messages
        WHERE status = 'QUEUED' AND updated_at < NOW() - INTERVAL '3 minutes' AND created_at > NOW() - INTERVAL '2 days'
        ORDER BY created_at ASC LIMIT $1`,
      [limit]
    );
    return res.rows.map((r: any) => r.id);
  }

  /** Give up on messages that have been waiting for too long (e.g. provider down for days). */
  static async expireAncient(): Promise<number> {
    const res = await query(
      `UPDATE sms_messages
          SET status = 'FAILED', error_message = COALESCE(error_message, '') || ' [expired after 2 days in queue]',
              billing_status = CASE WHEN billing_status IN ('PENDING', 'UNBILLED') THEN 'NOT_BILLABLE' ELSE billing_status END,
              cost = CASE WHEN billing_status IN ('PENDING', 'UNBILLED') THEN 0 ELSE cost END,
              updated_at = NOW()
        WHERE status IN ('QUEUED', 'SENDING') AND created_at < NOW() - INTERVAL '2 days'`
    );
    return res.rowCount || 0;
  }

  /** Charges the tenant owes or is about to owe (queued + sent but not yet invoiced). */
  static async getOutstandingExposure(tenantId: string, client?: PoolClient): Promise<{ amount: number; count: number }> {
    const res = await run(client)(
      `SELECT COALESCE(SUM(cost), 0) AS amount, COUNT(*)::int AS count
         FROM sms_messages
        WHERE tenant_id = $1 AND billable = TRUE AND billing_status IN ('PENDING', 'UNBILLED', 'RESERVED')`,
      [tenantId]
    );
    return { amount: num(res.rows[0]?.amount), count: res.rows[0]?.count || 0 };
  }

  static async getUnbilledSummary(tenantId: string, client?: PoolClient): Promise<{ amount: number; count: number; segments: number }> {
    const res = await run(client)(
      `SELECT COALESCE(SUM(cost), 0) AS amount, COUNT(*)::int AS count, COALESCE(SUM(segments), 0)::int AS segments
         FROM sms_messages
        WHERE tenant_id = $1 AND billable = TRUE AND billing_status = 'UNBILLED'`,
      [tenantId]
    );
    return { amount: num(res.rows[0]?.amount), count: res.rows[0]?.count || 0, segments: res.rows[0]?.segments || 0 };
  }

  static async listRecentForTenant(tenantId: string, limit = 25): Promise<SmsMessageRow[]> {
    const res = await query(
      `SELECT * FROM sms_messages WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [tenantId, Math.min(Math.max(1, limit), 200)]
    );
    return res.rows.map(mapMessage);
  }

  static async getTenantMonthStats(tenantId: string, usageMonth: string): Promise<{ sent: number; failed: number; queued: number; cost: number; segments: number }> {
    const res = await query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED'))::int AS sent,
         COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
         COUNT(*) FILTER (WHERE status IN ('QUEUED', 'SENDING'))::int AS queued,
         COALESCE(SUM(cost) FILTER (WHERE billable AND status IN ('SENT', 'SIMULATED')), 0) AS cost,
         COALESCE(SUM(segments) FILTER (WHERE status IN ('SENT', 'SIMULATED')), 0)::int AS segments
       FROM sms_messages WHERE tenant_id = $1 AND usage_month = $2`,
      [tenantId, usageMonth]
    );
    const r = res.rows[0] || {};
    return { sent: r.sent || 0, failed: r.failed || 0, queued: r.queued || 0, cost: num(r.cost), segments: r.segments || 0 };
  }

  // ── Admin reporting ────────────────────────────────────────────────

  static async getAdminOverview(usageMonth: string): Promise<{
    totals: { sent: number; failed: number; queued: number; platformSent: number; customSent: number; billedAmount: number; unbilledAmount: number; revenueMonth: number };
    byProvider: Array<{ provider: string; mode: string; sent: number; failed: number }>;
    byTenant: any[];
    daily: Array<{ day: string; sent: number; failed: number }>;
  }> {
    const [totals, byProvider, byTenant, daily] = await Promise.all([
      query(
        `SELECT
           COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED') AND usage_month = $1)::int AS sent,
           COUNT(*) FILTER (WHERE status = 'FAILED' AND usage_month = $1)::int AS failed,
           COUNT(*) FILTER (WHERE status IN ('QUEUED', 'SENDING'))::int AS queued,
           COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED') AND provider_mode = 'PLATFORM' AND usage_month = $1)::int AS platform_sent,
           COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED') AND provider_mode = 'TENANT_CUSTOM' AND usage_month = $1)::int AS custom_sent,
           COALESCE(SUM(cost) FILTER (WHERE billing_status = 'BILLED'), 0) AS billed_amount,
           COALESCE(SUM(cost) FILTER (WHERE billing_status IN ('UNBILLED', 'RESERVED')), 0) AS unbilled_amount,
           COALESCE(SUM(cost) FILTER (WHERE billable AND status IN ('SENT', 'SIMULATED') AND usage_month = $1), 0) AS revenue_month
         FROM sms_messages`,
        [usageMonth]
      ),
      query(
        `SELECT COALESCE(provider, 'NONE') AS provider, provider_mode AS mode,
                COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED'))::int AS sent,
                COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed
           FROM sms_messages WHERE usage_month = $1
          GROUP BY 1, 2 ORDER BY sent DESC`,
        [usageMonth]
      ),
      query(
        `SELECT t.id AS tenant_id, t.name AS tenant_name, t.billing_mode,
                s.sms_enabled, s.provider_mode, s.provider, s.platform_consent_at,
                COALESCE(m.sent, 0)::int AS sent, COALESCE(m.failed, 0)::int AS failed,
                COALESCE(m.month_cost, 0) AS month_cost, COALESCE(u.unbilled, 0) AS unbilled
           FROM tenant_sms_settings s
           JOIN tenants t ON t.id = s.tenant_id
           LEFT JOIN (
             SELECT tenant_id,
                    COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED')) AS sent,
                    COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
                    SUM(cost) FILTER (WHERE billable AND status IN ('SENT', 'SIMULATED')) AS month_cost
               FROM sms_messages WHERE usage_month = $1 GROUP BY tenant_id
           ) m ON m.tenant_id = t.id
           LEFT JOIN (
             SELECT tenant_id, SUM(cost) AS unbilled FROM sms_messages
              WHERE billing_status IN ('UNBILLED', 'RESERVED') GROUP BY tenant_id
           ) u ON u.tenant_id = t.id
          WHERE s.sms_enabled = TRUE OR m.sent IS NOT NULL OR u.unbilled IS NOT NULL
          ORDER BY COALESCE(m.sent, 0) DESC, t.name ASC
          LIMIT 200`,
        [usageMonth]
      ),
      query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                COUNT(*) FILTER (WHERE status IN ('SENT', 'SIMULATED'))::int AS sent,
                COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed
           FROM sms_messages WHERE created_at > NOW() - INTERVAL '30 days'
          GROUP BY 1 ORDER BY 1`
      ),
    ]);
    const t = totals.rows[0] || {};
    return {
      totals: {
        sent: t.sent || 0,
        failed: t.failed || 0,
        queued: t.queued || 0,
        platformSent: t.platform_sent || 0,
        customSent: t.custom_sent || 0,
        billedAmount: num(t.billed_amount),
        unbilledAmount: num(t.unbilled_amount),
        revenueMonth: num(t.revenue_month),
      },
      byProvider: byProvider.rows,
      byTenant: byTenant.rows.map((r: any) => ({ ...r, month_cost: num(r.month_cost), unbilled: num(r.unbilled) })),
      daily: daily.rows,
    };
  }

  static async listRecentFailures(limit = 20): Promise<any[]> {
    const res = await query(
      `SELECT m.id, m.recipient, m.provider, m.provider_mode, m.event_type, m.error_message, m.updated_at, t.name AS tenant_name
         FROM sms_messages m LEFT JOIN tenants t ON t.id = m.tenant_id
        WHERE m.status = 'FAILED' ORDER BY m.updated_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows;
  }

  // ── Billing ────────────────────────────────────────────────────────

  /**
   * Attach every unbilled platform SMS charge to a subscription invoice (inside the caller's transaction),
   * raising the invoice amount accordingly. Returns what was attached.
   */
  static async attachUnbilledToSubscriptionInvoice(
    client: PoolClient,
    tenantId: string,
    invoiceId: string
  ): Promise<{ amount: number; count: number }> {
    // A savepoint keeps the caller's transaction usable if the SMS tables are not migrated yet.
    await client.query('SAVEPOINT sms_attach');
    let res: any;
    try {
      res = await client.query(
      `WITH billed AS (
         UPDATE sms_messages SET billing_status = 'BILLED', billed_invoice_id = $2, billed_at = NOW(),
                billing_ref = 'SUBSCRIPTION:' || $2, updated_at = NOW()
          WHERE tenant_id = $1 AND billable = TRUE AND billing_status = 'UNBILLED'
          RETURNING cost
       )
       SELECT COALESCE(SUM(cost), 0) AS amount, COUNT(*)::int AS count FROM billed`,
      [tenantId, invoiceId]
      );
      await client.query('RELEASE SAVEPOINT sms_attach');
    } catch (err: any) {
      await client.query('ROLLBACK TO SAVEPOINT sms_attach');
      if (err?.code === '42P01' || err?.code === '42703') return { amount: 0, count: 0 };
      throw err;
    }
    const amount = Math.round(num(res.rows[0]?.amount) * 100) / 100;
    const count = res.rows[0]?.count || 0;
    if (count > 0) {
      await client.query(
        `UPDATE subscription_invoices
            SET sms_charges_amount = sms_charges_amount + $2,
                sms_charges_count = sms_charges_count + $3,
                amount = amount + $2,
                total_amount = total_amount + $2,
                updated_at = NOW()
          WHERE id = $1`,
        [invoiceId, amount, count]
      );
    }
    return { amount, count };
  }

  /** Reserve unbilled charges for a pending document-unlock payment (pay-per-document tenants). */
  static async reserveForDocUnlock(tenantId: string, ref: string): Promise<{ amount: number; count: number }> {
    const res = await query(
      `WITH reserved AS (
         UPDATE sms_messages SET billing_status = 'RESERVED', billing_ref = $2, updated_at = NOW()
          WHERE tenant_id = $1 AND billable = TRUE AND billing_status = 'UNBILLED'
          RETURNING cost
       )
       SELECT COALESCE(SUM(cost), 0) AS amount, COUNT(*)::int AS count FROM reserved`,
      [tenantId, `DOC_UNLOCK:${ref}`]
    );
    return { amount: Math.round(num(res.rows[0]?.amount) * 100) / 100, count: res.rows[0]?.count || 0 };
  }

  /** Point a reservation made under a temporary reference at the real M-Pesa checkout id. */
  static async rekeyDocUnlockReservation(fromRef: string, toRef: string): Promise<void> {
    await query(
      `UPDATE sms_messages SET billing_ref = $2, updated_at = NOW() WHERE billing_ref = $1 AND billing_status = 'RESERVED'`,
      [`DOC_UNLOCK:${fromRef}`, `DOC_UNLOCK:${toRef}`]
    );
  }

  static async settleDocUnlockReservation(ref: string, client?: PoolClient): Promise<number> {
    const res = await run(client)(
      `UPDATE sms_messages SET billing_status = 'BILLED', billed_at = NOW(), updated_at = NOW()
        WHERE billing_ref = $1 AND billing_status = 'RESERVED'`,
      [`DOC_UNLOCK:${ref}`]
    );
    return res.rowCount || 0;
  }

  static async releaseDocUnlockReservation(ref: string, client?: PoolClient): Promise<number> {
    const res = await run(client)(
      `UPDATE sms_messages SET billing_status = 'UNBILLED', billing_ref = NULL, updated_at = NOW()
        WHERE billing_ref = $1 AND billing_status = 'RESERVED'`,
      [`DOC_UNLOCK:${ref}`]
    );
    return res.rowCount || 0;
  }

  /** Reservations whose STK prompt was never answered go back to UNBILLED after six hours. */
  static async releaseStaleReservations(): Promise<number> {
    const res = await query(
      `UPDATE sms_messages SET billing_status = 'UNBILLED', billing_ref = NULL, updated_at = NOW()
        WHERE billing_status = 'RESERVED' AND billing_ref LIKE 'DOC_UNLOCK:%' AND updated_at < NOW() - INTERVAL '6 hours'`
    );
    return res.rowCount || 0;
  }
}

export default SmsModel;
