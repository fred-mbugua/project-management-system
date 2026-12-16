// ══════════════════════════════════════════════════════════════════════
// Shared platform payment channels
// Grants (which tenants may collect through the platform's gateway accounts),
// each tenant's own choice per channel, and the ledger of money the platform
// collected on a tenant's behalf.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { query } from '../config/database';

export type SharedChannel = 'CARD' | 'MPESA_STK';
export const SHARED_CHANNELS: SharedChannel[] = ['CARD', 'MPESA_STK'];
export type ChannelSource = 'OFF' | 'OWN' | 'PLATFORM';

export interface TenantGatewayConfig {
  tenantId: string;
  tenantName: string;
  tenantSlug: string | null;
  cardSource: ChannelSource;
  stkSource: ChannelSource;
  paystackWebhookToken: string | null;
  grants: Set<SharedChannel>;
}

export interface CollectedPayment {
  id: string;
  reference: string;
  short_code: string;
  tenant_id: string | null;
  tenant_name: string;
  tenant_slug: string | null;
  channel: SharedChannel;
  gateway: 'PAYSTACK' | 'DARAJA';
  invoice_id: string | null;
  invoice_number: string | null;
  amount: string;
  currency: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  gateway_reference: string | null;
  gateway_receipt: string | null;
  payer_email: string | null;
  payer_phone: string | null;
  failure_reason: string | null;
  paid_at: Date | null;
  payout_status: 'UNPAID' | 'PAID_OUT';
  payout_reference: string | null;
  payout_at: Date | null;
  created_at: Date;
}

export interface CollectionFilters {
  tenantId?: string;
  channel?: SharedChannel;
  status?: 'PENDING' | 'SUCCESS' | 'FAILED';
  payoutStatus?: 'UNPAID' | 'PAID_OUT';
  from?: Date;
  to?: Date;
  search?: string;
}

export function normalizeSource(v: unknown): ChannelSource {
  const s = String(v || '').toUpperCase();
  return s === 'PLATFORM' || s === 'OFF' ? s : 'OWN';
}

/** 8 characters from an alphabet without look-alikes (0/O, 1/I) so codes read well on a phone. */
function randomCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/** Upper-case tenant tag for references: letters/digits of the slug, at most 12. */
export function tenantTag(slug: string | null | undefined, tenantId: string): string {
  const fromSlug = String(slug || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return fromSlug || tenantId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase();
}

const LEDGER_COLUMNS = `id, reference, short_code, tenant_id, tenant_name, tenant_slug, channel, gateway,
  invoice_id, invoice_number, amount, currency, status, gateway_reference, gateway_receipt,
  payer_email, payer_phone, failure_reason, paid_at, payout_status, payout_reference, payout_at, created_at`;

function buildFilterSql(f: CollectionFilters): { where: string; params: any[] } {
  const clauses: string[] = [];
  const params: any[] = [];
  const add = (sql: string, v: any) => {
    params.push(v);
    clauses.push(sql.replace('?', `$${params.length}`));
  };
  if (f.tenantId) add('tenant_id = ?', f.tenantId);
  if (f.channel) add('channel = ?', f.channel);
  if (f.status) add('status = ?', f.status);
  if (f.payoutStatus) add('payout_status = ?', f.payoutStatus);
  if (f.from) add('COALESCE(paid_at, created_at) >= ?', f.from);
  if (f.to) add('COALESCE(paid_at, created_at) < ?', f.to);
  if (f.search) {
    params.push(`%${f.search}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(reference ILIKE ${p} OR short_code ILIKE ${p} OR invoice_number ILIKE ${p} OR tenant_name ILIKE ${p}
        OR gateway_reference ILIKE ${p} OR gateway_receipt ILIKE ${p} OR payer_phone ILIKE ${p} OR payer_email ILIKE ${p})`
    );
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export class PlatformCollectionModel {
  // ── Tenant configuration ────────────────────────────────────────────

  static async getTenantGatewayConfig(tenantId: string): Promise<TenantGatewayConfig | null> {
    const res = await query(
      `SELECT t.id, t.name, t.slug, t.card_enabled, t.card_source, t.mpesa_stk_source, t.paystack_webhook_token,
              COALESCE(array_agg(g.channel) FILTER (WHERE g.channel IS NOT NULL), '{}') AS grants
         FROM tenants t
         LEFT JOIN tenant_platform_gateway_grants g ON g.tenant_id = t.id
        WHERE t.id = $1
        GROUP BY t.id`,
      [tenantId]
    );
    const row = res.rows[0];
    if (!row) return null;
    // card_enabled stays the on/off switch for cards so existing tenants keep working;
    // card_source only says whose account is used while it is on.
    const cardSource: ChannelSource = row.card_enabled ? normalizeSource(row.card_source) : 'OFF';
    return {
      tenantId: row.id,
      tenantName: row.name,
      tenantSlug: row.slug || null,
      cardSource,
      stkSource: normalizeSource(row.mpesa_stk_source),
      paystackWebhookToken: row.paystack_webhook_token || null,
      grants: new Set<SharedChannel>((row.grants || []) as SharedChannel[]),
    };
  }

  /** Saves the tenant's per-channel choice. PLATFORM is only accepted while the channel is granted. */
  static async setTenantSources(
    tenantId: string,
    input: { card?: ChannelSource; stk?: ChannelSource }
  ): Promise<void> {
    const cfg = await this.getTenantGatewayConfig(tenantId);
    if (!cfg) return;
    const allowed = (ch: SharedChannel, s: ChannelSource): ChannelSource =>
      s === 'PLATFORM' && !cfg.grants.has(ch) ? 'OFF' : s;

    if (input.card) {
      const card = allowed('CARD', input.card);
      await query(
        `UPDATE tenants SET card_enabled = $2, card_source = $3, updated_at = NOW() WHERE id = $1`,
        [tenantId, card !== 'OFF', card === 'OFF' ? 'OWN' : card]
      );
    }
    if (input.stk) {
      await query(`UPDATE tenants SET mpesa_stk_source = $2, updated_at = NOW() WHERE id = $1`, [
        tenantId,
        allowed('MPESA_STK', input.stk),
      ]);
    }
  }

  static async ensurePaystackWebhookToken(tenantId: string): Promise<string> {
    const res = await query(
      `UPDATE tenants SET paystack_webhook_token = COALESCE(paystack_webhook_token, $2)
        WHERE id = $1 RETURNING paystack_webhook_token`,
      [tenantId, crypto.randomBytes(24).toString('hex')]
    );
    return res.rows[0]?.paystack_webhook_token;
  }

  static async findTenantIdByPaystackWebhookToken(token: string): Promise<string | null> {
    if (!/^[a-f0-9]{48}$/.test(token)) return null;
    const res = await query(`SELECT id FROM tenants WHERE paystack_webhook_token = $1 LIMIT 1`, [token]);
    return res.rows[0]?.id || null;
  }

  // ── Grants (platform admin) ─────────────────────────────────────────

  static async setGrant(tenantId: string, channel: SharedChannel, allowed: boolean, adminId?: string | null): Promise<void> {
    if (allowed) {
      await query(
        `INSERT INTO tenant_platform_gateway_grants (tenant_id, channel, granted_by)
         VALUES ($1, $2, $3) ON CONFLICT (tenant_id, channel) DO NOTHING`,
        [tenantId, channel, adminId || null]
      );
      return;
    }
    await query(`DELETE FROM tenant_platform_gateway_grants WHERE tenant_id = $1 AND channel = $2`, [tenantId, channel]);
    // A tenant that was collecting through the platform falls back to off, never silently to
    // another account: they have to pick their own account deliberately.
    if (channel === 'CARD') {
      await query(
        `UPDATE tenants SET card_enabled = false, card_source = 'OWN', updated_at = NOW()
          WHERE id = $1 AND card_source = 'PLATFORM'`,
        [tenantId]
      );
    } else {
      await query(
        `UPDATE tenants SET mpesa_stk_source = 'OFF', updated_at = NOW()
          WHERE id = $1 AND mpesa_stk_source = 'PLATFORM'`,
        [tenantId]
      );
    }
  }

  /** Tenants with their grants, current choices and amounts not yet paid out, for the admin page. */
  static async listTenantsForSharing(search?: string): Promise<any[]> {
    const params: any[] = [];
    let where = '';
    if (search) {
      params.push(`%${search}%`);
      where = `WHERE t.name ILIKE $1 OR t.slug ILIKE $1 OR t.email ILIKE $1`;
    }
    const res = await query(
      `SELECT t.id, t.name, t.slug, t.email,
              t.card_enabled, t.card_source, t.mpesa_stk_source,
              EXISTS (SELECT 1 FROM tenant_platform_gateway_grants g WHERE g.tenant_id = t.id AND g.channel = 'CARD') AS card_granted,
              EXISTS (SELECT 1 FROM tenant_platform_gateway_grants g WHERE g.tenant_id = t.id AND g.channel = 'MPESA_STK') AS stk_granted
         FROM tenants t
         ${where}
        ORDER BY (EXISTS (SELECT 1 FROM tenant_platform_gateway_grants g WHERE g.tenant_id = t.id)) DESC, t.name ASC
        LIMIT 500`,
      params
    );
    const ids = res.rows.map((r: any) => r.id);
    const owed = ids.length
      ? await query(
          `SELECT tenant_id, currency, SUM(amount)::float AS amount
             FROM platform_collected_payments
            WHERE tenant_id = ANY($1::text[]) AND status = 'SUCCESS' AND payout_status = 'UNPAID'
            GROUP BY tenant_id, currency`,
          [ids]
        )
      : { rows: [] as any[] };
    const byTenant = new Map<string, Array<{ currency: string; amount: number }>>();
    for (const r of owed.rows) {
      const list = byTenant.get(r.tenant_id) || [];
      list.push({ currency: r.currency, amount: r.amount });
      byTenant.set(r.tenant_id, list);
    }
    return res.rows.map((r: any) => ({ ...r, unpaid_out: byTenant.get(r.id) || [] }));
  }

  // ── Ledger ──────────────────────────────────────────────────────────

  static async createPending(input: {
    tenantId: string;
    tenantName: string;
    tenantSlug: string | null;
    channel: SharedChannel;
    gateway: 'PAYSTACK' | 'DARAJA';
    invoiceId: string;
    invoiceNumber: string;
    amount: number;
    currency: string;
    payerEmail?: string | null;
    payerPhone?: string | null;
  }): Promise<CollectedPayment> {
    // The reference names the tenant it was collected for; the short code fits Daraja's
    // 12-character account reference and Paystack's reference rules.
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = randomCode(8);
      const shortCode = `PC${code}`;
      const reference = `PC-${tenantTag(input.tenantSlug, input.tenantId)}-${code}`;
      const res = await query(
        `INSERT INTO platform_collected_payments (
           reference, short_code, tenant_id, tenant_name, tenant_slug, channel, gateway,
           invoice_id, invoice_number, amount, currency, payer_email, payer_phone
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT DO NOTHING
         RETURNING ${LEDGER_COLUMNS}`,
        [
          reference,
          shortCode,
          input.tenantId,
          input.tenantName,
          input.tenantSlug,
          input.channel,
          input.gateway,
          input.invoiceId,
          input.invoiceNumber,
          input.amount,
          input.currency.toUpperCase(),
          input.payerEmail || null,
          input.payerPhone || null,
        ]
      );
      if (res.rows[0]) return res.rows[0];
    }
    throw new Error('Could not allocate a unique platform collection reference');
  }

  static async attachGatewayReference(id: string, gatewayReference: string): Promise<void> {
    await query(
      `UPDATE platform_collected_payments SET gateway_reference = $2, updated_at = NOW() WHERE id = $1`,
      [id, gatewayReference]
    );
  }

  static async findByReference(reference: string): Promise<CollectedPayment | null> {
    const res = await query(`SELECT ${LEDGER_COLUMNS} FROM platform_collected_payments WHERE reference = $1`, [reference]);
    return res.rows[0] || null;
  }

  static async findByGatewayReference(gatewayReference: string): Promise<CollectedPayment | null> {
    const res = await query(
      `SELECT ${LEDGER_COLUMNS} FROM platform_collected_payments WHERE gateway_reference = $1`,
      [gatewayReference]
    );
    return res.rows[0] || null;
  }

  static async findByShortCode(shortCode: string): Promise<CollectedPayment | null> {
    const res = await query(`SELECT ${LEDGER_COLUMNS} FROM platform_collected_payments WHERE short_code = $1`, [
      String(shortCode || '').toUpperCase(),
    ]);
    return res.rows[0] || null;
  }

  /** Idempotent: only a PENDING row moves to SUCCESS. Returns true when this call settled it. */
  static async markSuccess(
    id: string,
    data: { amount: number; currency?: string; gatewayReceipt?: string | null; payerEmail?: string | null; payerPhone?: string | null }
  ): Promise<boolean> {
    const res = await query(
      `UPDATE platform_collected_payments
          SET status = 'SUCCESS', amount = $2, currency = COALESCE($3, currency),
              gateway_receipt = COALESCE($4, gateway_receipt),
              payer_email = COALESCE($5, payer_email), payer_phone = COALESCE($6, payer_phone),
              paid_at = NOW(), failure_reason = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'PENDING'
        RETURNING id`,
      [id, data.amount, data.currency ? data.currency.toUpperCase() : null, data.gatewayReceipt || null, data.payerEmail || null, data.payerPhone || null]
    );
    return res.rows.length > 0;
  }

  static async markFailed(id: string, reason: string): Promise<void> {
    await query(
      `UPDATE platform_collected_payments SET status = 'FAILED', failure_reason = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'PENDING'`,
      [id, String(reason || 'Payment failed').slice(0, 500)]
    );
  }

  static async list(f: CollectionFilters, limit = 200, offset = 0): Promise<CollectedPayment[]> {
    const { where, params } = buildFilterSql(f);
    params.push(limit, offset);
    const res = await query(
      `SELECT ${LEDGER_COLUMNS} FROM platform_collected_payments ${where}
        ORDER BY COALESCE(paid_at, created_at) DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return res.rows;
  }

  static async count(f: CollectionFilters): Promise<number> {
    const { where, params } = buildFilterSql(f);
    const res = await query(`SELECT COUNT(*)::int AS c FROM platform_collected_payments ${where}`, params);
    return res.rows[0]?.c || 0;
  }

  /** Totals per currency for successful payments matching the filters (status filter ignored). */
  static async totals(f: CollectionFilters): Promise<Array<{ currency: string; collected: number; unpaid_out: number; paid_out: number; count: number }>> {
    const { where, params } = buildFilterSql({ ...f, status: 'SUCCESS' });
    const res = await query(
      `SELECT currency,
              SUM(amount)::float AS collected,
              COALESCE(SUM(amount) FILTER (WHERE payout_status = 'UNPAID'), 0)::float AS unpaid_out,
              COALESCE(SUM(amount) FILTER (WHERE payout_status = 'PAID_OUT'), 0)::float AS paid_out,
              COUNT(*)::int AS count
         FROM platform_collected_payments ${where}
        GROUP BY currency ORDER BY currency`,
      params
    );
    return res.rows;
  }

  /** Marks successful, not-yet-paid-out collections as paid out to the tenant. */
  static async markPaidOut(ids: string[], payoutReference: string, adminId: string | null): Promise<number> {
    if (!ids.length) return 0;
    const res = await query(
      `UPDATE platform_collected_payments
          SET payout_status = 'PAID_OUT', payout_reference = $2, payout_at = NOW(), payout_by = $3, updated_at = NOW()
        WHERE id = ANY($1::text[]) AND status = 'SUCCESS' AND payout_status = 'UNPAID'
        RETURNING id`,
      [ids, payoutReference.slice(0, 128), adminId]
    );
    return res.rows.length;
  }

  static async listTenantOptions(): Promise<Array<{ id: string; name: string }>> {
    const res = await query(
      `SELECT DISTINCT t.id, t.name FROM tenants t
        WHERE EXISTS (SELECT 1 FROM platform_collected_payments p WHERE p.tenant_id = t.id)
           OR EXISTS (SELECT 1 FROM tenant_platform_gateway_grants g WHERE g.tenant_id = t.id)
        ORDER BY t.name`
    );
    return res.rows;
  }
}

export default PlatformCollectionModel;
