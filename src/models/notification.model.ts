// ══════════════════════════════════════════════════════════════════════
// Notification Usage & Automated Reminder Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';

export type NotificationChannel = 'EMAIL' | 'WHATSAPP';
export type NotificationProviderMode = 'PLATFORM' | 'TENANT_CUSTOM';
export type NotificationStatus = 'SENT' | 'FAILED' | 'BLOCKED_QUOTA' | 'SIMULATED' | 'SUPPRESSED';
export type WhatsAppDeliveryStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface NotificationUsageLogInput {
  tenantId: string;
  channel: NotificationChannel;
  providerMode: NotificationProviderMode;
  eventType: string;
  recipient: string;
  entityType?: string | null;
  entityId?: string | null;
  status: NotificationStatus;
  providerMessageId?: string | null;
  errorMessage?: string | null;
  usageMonth: string; // YYYY-MM
}

export interface NotificationUsageLogRow {
  id: string;
  tenantId: string;
  channel: NotificationChannel;
  providerMode: NotificationProviderMode;
  eventType: string;
  recipient: string;
  entityType: string | null;
  entityId: string | null;
  status: NotificationStatus;
  providerMessageId: string | null;
  errorMessage: string | null;
  deliveryStatus: WhatsAppDeliveryStatus | null;
  deliveryUpdatedAt: Date | null;
  usageMonth: string;
  createdAt: Date;
}

export function getCurrentUsageMonth(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export class NotificationModel {
  private static mapRow(row: any): NotificationUsageLogRow {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      channel: row.channel as NotificationChannel,
      providerMode: row.provider_mode as NotificationProviderMode,
      eventType: row.event_type,
      recipient: row.recipient,
      entityType: row.entity_type || null,
      entityId: row.entity_id || null,
      status: row.status as NotificationStatus,
      providerMessageId: row.provider_message_id || null,
      errorMessage: row.error_message || null,
      deliveryStatus: (row.delivery_status as WhatsAppDeliveryStatus) || null,
      deliveryUpdatedAt: row.delivery_updated_at ? new Date(row.delivery_updated_at) : null,
      usageMonth: row.usage_month,
      createdAt: new Date(row.created_at),
    };
  }

  static async recordLog(data: NotificationUsageLogInput, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO notification_usage_logs (
        id, tenant_id, channel, provider_mode, event_type, recipient,
        entity_type, entity_id, status, provider_message_id, error_message, usage_month, created_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10, $11, NOW()
      )`,
      [
        data.tenantId,
        data.channel,
        data.providerMode,
        data.eventType,
        String(data.recipient || '').slice(0, 255),
        data.entityType || null,
        data.entityId || null,
        data.status,
        data.providerMessageId ? String(data.providerMessageId).slice(0, 255) : null,
        data.errorMessage ? String(data.errorMessage).slice(0, 1000) : null,
        data.usageMonth,
      ]
    );
  }

  static async countPlatformUsageForMonth(
    tenantId: string,
    channel: NotificationChannel,
    usageMonth: string = getCurrentUsageMonth(),
    client?: PoolClient
  ): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COUNT(*)::int AS total
       FROM notification_usage_logs
       WHERE tenant_id = $1
         AND channel = $2
         AND provider_mode = 'PLATFORM'
         AND status IN ('SENT', 'SIMULATED')
         AND usage_month = $3`,
      [tenantId, channel, usageMonth]
    );
    return res.rows[0]?.total || 0;
  }

  static async getTenantMonthlyCounts(
    tenantId: string,
    usageMonth: string = getCurrentUsageMonth(),
    client?: PoolClient
  ): Promise<{
    platformEmailsSent: number;
    customEmailsSent: number;
    platformWhatsappSent: number;
    customWhatsappSent: number;
    blockedQuotaCount: number;
  }> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT
        COUNT(*) FILTER (WHERE channel = 'EMAIL' AND provider_mode = 'PLATFORM' AND status IN ('SENT', 'SIMULATED'))::int AS platform_emails_sent,
        COUNT(*) FILTER (WHERE channel = 'EMAIL' AND provider_mode = 'TENANT_CUSTOM' AND status IN ('SENT', 'SIMULATED'))::int AS custom_emails_sent,
        COUNT(*) FILTER (WHERE channel = 'WHATSAPP' AND provider_mode = 'PLATFORM' AND status IN ('SENT', 'SIMULATED'))::int AS platform_whatsapp_sent,
        COUNT(*) FILTER (WHERE channel = 'WHATSAPP' AND provider_mode = 'TENANT_CUSTOM' AND status IN ('SENT', 'SIMULATED'))::int AS custom_whatsapp_sent,
        COUNT(*) FILTER (WHERE status = 'BLOCKED_QUOTA')::int AS blocked_quota_count
       FROM notification_usage_logs
       WHERE tenant_id = $1 AND usage_month = $2`,
      [tenantId, usageMonth]
    );
    const row = res.rows[0] || {};
    return {
      platformEmailsSent: row.platform_emails_sent || 0,
      customEmailsSent: row.custom_emails_sent || 0,
      platformWhatsappSent: row.platform_whatsapp_sent || 0,
      customWhatsappSent: row.custom_whatsapp_sent || 0,
      blockedQuotaCount: row.blocked_quota_count || 0,
    };
  }

  static async findRecentByTenant(
    tenantId: string,
    limit: number = 15,
    client?: PoolClient
  ): Promise<NotificationUsageLogRow[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM notification_usage_logs
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [tenantId, Math.max(1, Math.min(limit, 100))]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  static async getAdminMonthlyPlatformUsage(
    usageMonth: string = getCurrentUsageMonth(),
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT
        t.id AS tenant_id,
        t.name AS tenant_name,
        t.billing_mode,
        t.subscription_exempt,
        t.email_provider_mode,
        t.whatsapp_enabled,
        t.whatsapp_provider_mode,
        sp.name AS plan_name,
        COALESCE(sp.free_platform_emails_per_month, 50)::int AS plan_email_quota,
        COALESCE(sp.free_platform_whatsapp_per_month, 20)::int AS plan_whatsapp_quota,
        COALESCE(u.platform_emails_sent, 0)::int AS platform_emails_sent,
        COALESCE(u.platform_whatsapp_sent, 0)::int AS platform_whatsapp_sent,
        COALESCE(u.custom_emails_sent, 0)::int AS custom_emails_sent,
        COALESCE(u.custom_whatsapp_sent, 0)::int AS custom_whatsapp_sent,
        COALESCE(u.blocked_count, 0)::int AS blocked_count
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
       LEFT JOIN (
         SELECT
           tenant_id,
           COUNT(*) FILTER (WHERE channel = 'EMAIL' AND provider_mode = 'PLATFORM' AND status IN ('SENT', 'SIMULATED')) AS platform_emails_sent,
           COUNT(*) FILTER (WHERE channel = 'WHATSAPP' AND provider_mode = 'PLATFORM' AND status IN ('SENT', 'SIMULATED')) AS platform_whatsapp_sent,
           COUNT(*) FILTER (WHERE channel = 'EMAIL' AND provider_mode = 'TENANT_CUSTOM' AND status IN ('SENT', 'SIMULATED')) AS custom_emails_sent,
           COUNT(*) FILTER (WHERE channel = 'WHATSAPP' AND provider_mode = 'TENANT_CUSTOM' AND status IN ('SENT', 'SIMULATED')) AS custom_whatsapp_sent,
           COUNT(*) FILTER (WHERE status = 'BLOCKED_QUOTA') AS blocked_count
         FROM notification_usage_logs
         WHERE usage_month = $1
         GROUP BY tenant_id
       ) u ON u.tenant_id = t.id
       ORDER BY (COALESCE(u.platform_whatsapp_sent, 0) + COALESCE(u.platform_emails_sent, 0)) DESC, t.name ASC
       LIMIT 100`,
      [usageMonth]
    );
    return res.rows;
  }

  /**
   * Find unpaid / partially-paid automated recurring invoices whose due date is today
   * (or overdue within the past 7 days) and haven't had a reminder dispatched in the last 24h.
   */
  static async findDueAutomatedInvoicesForReminder(
    specificTenantId?: string,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const params: any[] = [];
    let sql = `
      SELECT
        i.id,
        i.tenant_id,
        i.invoice_number,
        i.title,
        i.due_date,
        i.total_amount,
        i.balance_due,
        i.currency,
        i.public_token,
        i.status,
        i.reminder_count,
        m.id AS schedule_id,
        m.auto_send_email,
        m.auto_send_whatsapp,
        t.name AS tenant_name,
        t.email AS tenant_email,
        t.whatsapp_enabled,
        t.whatsapp_auto_invoice_reminders,
        COALESCE(c.name, i.recipient_name, 'Valued Client') AS client_name,
        COALESCE(c.email, i.recipient_email) AS client_email,
        COALESCE(c.phone, i.recipient_phone) AS client_phone
      FROM invoices i
      JOIN maintenance_schedules m ON i.recurring_schedule_id = m.id
      JOIN tenants t ON i.tenant_id = t.id
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.status IN ('SENT', 'UNPAID', 'PARTIALLY_PAID', 'OVERDUE')
        AND i.balance_due > 0
        AND i.public_token IS NOT NULL
        AND t.is_active = TRUE
        AND m.status = 'ACTIVE'
        AND i.due_date::date <= CURRENT_DATE
        AND i.due_date::date >= CURRENT_DATE - INTERVAL '7 days'
        AND (i.last_reminder_sent_at IS NULL OR i.last_reminder_sent_at < NOW() - INTERVAL '23 hours')
        AND COALESCE(i.reminder_count, 0) < 3
    `;
    if (specificTenantId) {
      params.push(specificTenantId);
      sql += ` AND i.tenant_id = $${params.length}`;
    }
    sql += ` ORDER BY i.due_date ASC LIMIT 200`;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async markInvoiceReminderSent(invoiceId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE invoices
       SET last_reminder_sent_at = NOW(),
           reminder_count = COALESCE(reminder_count, 0) + 1,
           updated_at = NOW()
       WHERE id = $1`,
      [invoiceId]
    );
  }

  /**
   * Update WhatsApp delivery receipt status from Meta webhook callbacks.
   * Strictly scoped by provider mode (and tenantId for TENANT_CUSTOM) to preserve multi-tenant isolation.
   * Preserves monotonic delivery ordering (SENT -> DELIVERED -> READ) so out-of-order webhooks never downgrade status.
   */
  static async updateDeliveryStatusByProviderMessageId(
    params: {
      providerMessageId: string;
      deliveryStatus: WhatsAppDeliveryStatus;
      errorMessage?: string | null;
      providerMode: NotificationProviderMode;
      tenantId?: string;
    },
    client?: PoolClient
  ): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const messageId = String(params.providerMessageId || '').trim().slice(0, 255);
    if (!messageId) return 0;

    const cleanError = params.errorMessage ? String(params.errorMessage).trim().slice(0, 1000) : null;

    const statusRankCase = `
      CASE
        WHEN $1 = 'FAILED' THEN 4
        WHEN $1 = 'READ' THEN 3
        WHEN $1 = 'DELIVERED' THEN 2
        ELSE 1
      END >= CASE
        WHEN delivery_status = 'FAILED' THEN 4
        WHEN delivery_status = 'READ' THEN 3
        WHEN delivery_status = 'DELIVERED' THEN 2
        WHEN delivery_status = 'SENT' THEN 1
        ELSE 0
      END
    `;

    if (params.providerMode === 'TENANT_CUSTOM') {
      if (!params.tenantId) return 0;
      const res = await runner(
        `UPDATE notification_usage_logs
         SET delivery_status = $1,
             delivery_updated_at = NOW(),
             error_message = COALESCE($2, error_message)
         WHERE provider_message_id = $3
           AND channel = 'WHATSAPP'
           AND provider_mode = 'TENANT_CUSTOM'
           AND tenant_id = $4
           AND (${statusRankCase})`,
        [params.deliveryStatus, cleanError, messageId, params.tenantId]
      );
      return res.rowCount || 0;
    }

    const res = await runner(
      `UPDATE notification_usage_logs
       SET delivery_status = $1,
           delivery_updated_at = NOW(),
           error_message = COALESCE($2, error_message)
       WHERE provider_message_id = $3
         AND channel = 'WHATSAPP'
         AND provider_mode = 'PLATFORM'
         AND (${statusRankCase})`,
      [params.deliveryStatus, cleanError, messageId]
    );
    return res.rowCount || 0;
  }
}

export default NotificationModel;
