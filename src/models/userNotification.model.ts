// ══════════════════════════════════════════════════════════════════════
// User Notification Models - Raw PostgreSQL Queries
// In-app inbox, FCM device tokens, per-user notification preferences,
// and the recipient / reminder lookups used by the notification service.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';

// ──────────────────────────────────────────────
// Inbox
// ──────────────────────────────────────────────

export interface UserNotificationRow {
  id: string;
  tenantId: string | null;
  userId: string;
  type: string;
  title: string;
  body: string;
  url: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: Date | null;
  createdAt: Date;
}

export interface CreateUserNotificationInput {
  tenantId: string | null;
  userId: string;
  type: string;
  title: string;
  body: string;
  url?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  dedupeKey?: string | null;
  /** false = push-only record (kept for dedupe, hidden from the inbox). */
  inApp?: boolean;
}

function mapNotification(row: any): UserNotificationRow {
  return {
    id: row.id,
    tenantId: row.tenant_id || null,
    userId: row.user_id,
    type: row.type,
    title: row.title,
    body: row.body || '',
    url: row.url || null,
    entityType: row.entity_type || null,
    entityId: row.entity_id || null,
    readAt: row.read_at ? new Date(row.read_at) : null,
    createdAt: new Date(row.created_at),
  };
}

export class UserNotificationModel {
  /**
   * Insert a notification. Returns null when a row with the same (user, dedupe_key)
   * already exists, so callers know the reminder was already delivered.
   */
  static async create(data: CreateUserNotificationInput): Promise<UserNotificationRow | null> {
    const res = await query(
      `INSERT INTO user_notifications (
         tenant_id, user_id, type, title, body, url, entity_type, entity_id, dedupe_key, in_app, read_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10 THEN NULL ELSE NOW() END)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING *`,
      [
        data.tenantId,
        data.userId,
        data.type,
        String(data.title).slice(0, 255),
        String(data.body || '').slice(0, 2000),
        data.url || null,
        data.entityType || null,
        data.entityId || null,
        data.dedupeKey ? String(data.dedupeKey).slice(0, 255) : null,
        data.inApp !== false,
      ]
    );
    return res.rows[0] ? mapNotification(res.rows[0]) : null;
  }

  static async setPushStatus(id: string, status: 'SENT' | 'SKIPPED' | 'FAILED' | 'NO_DEVICE'): Promise<void> {
    await query(`UPDATE user_notifications SET push_status = $2 WHERE id = $1`, [id, status]);
  }

  static async listForUser(
    userId: string,
    opts: { limit?: number; offset?: number; unreadOnly?: boolean } = {}
  ): Promise<UserNotificationRow[]> {
    const limit = Math.min(Math.max(opts.limit || 20, 1), 100);
    const offset = Math.max(opts.offset || 0, 0);
    const res = await query(
      `SELECT * FROM user_notifications
       WHERE user_id = $1 AND in_app = TRUE ${opts.unreadOnly ? 'AND read_at IS NULL' : ''}
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return res.rows.map(mapNotification);
  }

  static async countForUser(userId: string, unreadOnly: boolean = false): Promise<number> {
    const res = await query(
      `SELECT COUNT(*)::int AS total FROM user_notifications
       WHERE user_id = $1 AND in_app = TRUE ${unreadOnly ? 'AND read_at IS NULL' : ''}`,
      [userId]
    );
    return res.rows[0]?.total || 0;
  }

  static async markRead(userId: string, id: string): Promise<boolean> {
    const res = await query(
      `UPDATE user_notifications SET read_at = COALESCE(read_at, NOW())
       WHERE id = $1 AND user_id = $2`,
      [id, userId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async markAllRead(userId: string): Promise<number> {
    const res = await query(
      `UPDATE user_notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    );
    return res.rowCount || 0;
  }

  static async deleteForUser(userId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM user_notifications WHERE id = $1 AND user_id = $2`, [id, userId]);
    return (res.rowCount || 0) > 0;
  }

  static async deleteReadForUser(userId: string): Promise<number> {
    const res = await query(`DELETE FROM user_notifications WHERE user_id = $1 AND read_at IS NOT NULL`, [userId]);
    return res.rowCount || 0;
  }

  /** Housekeeping: drop read notifications older than N days. */
  static async purgeOld(days: number = 90): Promise<number> {
    const res = await query(
      `DELETE FROM user_notifications
       WHERE read_at IS NOT NULL AND created_at < NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    );
    return res.rowCount || 0;
  }
}

// ──────────────────────────────────────────────
// FCM device tokens
// ──────────────────────────────────────────────

export type PushPlatform = 'web' | 'android' | 'ios' | 'desktop';

export interface PushDeviceTokenRow {
  id: string;
  userId: string;
  tenantId: string | null;
  token: string;
  platform: PushPlatform;
  deviceLabel: string | null;
  lastSeenAt: Date;
  createdAt: Date;
}

function mapDevice(row: any): PushDeviceTokenRow {
  return {
    id: row.id,
    userId: row.user_id,
    tenantId: row.tenant_id || null,
    token: row.token,
    platform: (row.platform || 'web') as PushPlatform,
    deviceLabel: row.device_label || null,
    lastSeenAt: new Date(row.last_seen_at),
    createdAt: new Date(row.created_at),
  };
}

export class PushDeviceTokenModel {
  /** Register or refresh a token. A token moving to another account is re-owned (shared devices). */
  static async upsert(data: {
    userId: string;
    tenantId: string | null;
    token: string;
    platform: PushPlatform;
    deviceLabel?: string | null;
    userAgent?: string | null;
  }): Promise<PushDeviceTokenRow> {
    const res = await query(
      `INSERT INTO push_device_tokens (user_id, tenant_id, token, platform, device_label, user_agent, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (token) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         tenant_id = EXCLUDED.tenant_id,
         platform = EXCLUDED.platform,
         device_label = EXCLUDED.device_label,
         user_agent = EXCLUDED.user_agent,
         last_seen_at = NOW()
       RETURNING *`,
      [
        data.userId,
        data.tenantId,
        data.token,
        data.platform,
        data.deviceLabel ? String(data.deviceLabel).slice(0, 255) : null,
        data.userAgent ? String(data.userAgent).slice(0, 1000) : null,
      ]
    );
    return mapDevice(res.rows[0]);
  }

  static async findByUser(userId: string): Promise<PushDeviceTokenRow[]> {
    const res = await query(
      `SELECT * FROM push_device_tokens WHERE user_id = $1 ORDER BY last_seen_at DESC`,
      [userId]
    );
    return res.rows.map(mapDevice);
  }

  static async deleteByToken(userId: string, token: string): Promise<boolean> {
    const res = await query(`DELETE FROM push_device_tokens WHERE user_id = $1 AND token = $2`, [userId, token]);
    return (res.rowCount || 0) > 0;
  }

  static async deleteById(userId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM push_device_tokens WHERE user_id = $1 AND id = $2`, [userId, id]);
    return (res.rowCount || 0) > 0;
  }

  static async deleteTokens(tokens: string[]): Promise<number> {
    if (!tokens.length) return 0;
    const res = await query(`DELETE FROM push_device_tokens WHERE token = ANY($1::text[])`, [tokens]);
    return res.rowCount || 0;
  }

  /** Tokens not refreshed for this long are almost certainly dead (FCM expires them at ~270 days). */
  static async purgeStale(days: number = 270): Promise<number> {
    const res = await query(
      `DELETE FROM push_device_tokens WHERE last_seen_at < NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    );
    return res.rowCount || 0;
  }
}

// ──────────────────────────────────────────────
// Preferences
// ──────────────────────────────────────────────

export interface TypeChannelSetting {
  inApp: boolean;
  push: boolean;
}

export interface NotificationPreferencesRow {
  userId: string;
  notificationsEnabled: boolean;
  pushEnabled: boolean;
  typeSettings: Record<string, Partial<TypeChannelSetting>>;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  timezone: string;
  mutedUntil: Date | null;
}

function mapPreferences(row: any, userId: string): NotificationPreferencesRow {
  if (!row) {
    return {
      userId,
      notificationsEnabled: true,
      pushEnabled: true,
      typeSettings: {},
      quietHoursEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      timezone: 'Africa/Nairobi',
      mutedUntil: null,
    };
  }
  return {
    userId: row.user_id,
    notificationsEnabled: row.notifications_enabled !== false,
    pushEnabled: row.push_enabled !== false,
    typeSettings: row.type_settings && typeof row.type_settings === 'object' ? row.type_settings : {},
    quietHoursEnabled: row.quiet_hours_enabled === true,
    quietHoursStart: row.quiet_hours_start || '22:00',
    quietHoursEnd: row.quiet_hours_end || '07:00',
    timezone: row.timezone || 'Africa/Nairobi',
    mutedUntil: row.muted_until ? new Date(row.muted_until) : null,
  };
}

export class NotificationPreferenceModel {
  static async findByUser(userId: string): Promise<NotificationPreferencesRow> {
    const res = await query(`SELECT * FROM user_notification_preferences WHERE user_id = $1`, [userId]);
    return mapPreferences(res.rows[0], userId);
  }

  static async upsert(prefs: NotificationPreferencesRow): Promise<NotificationPreferencesRow> {
    const res = await query(
      `INSERT INTO user_notification_preferences (
         user_id, notifications_enabled, push_enabled, type_settings,
         quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone, muted_until, updated_at
       ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         notifications_enabled = EXCLUDED.notifications_enabled,
         push_enabled = EXCLUDED.push_enabled,
         type_settings = EXCLUDED.type_settings,
         quiet_hours_enabled = EXCLUDED.quiet_hours_enabled,
         quiet_hours_start = EXCLUDED.quiet_hours_start,
         quiet_hours_end = EXCLUDED.quiet_hours_end,
         timezone = EXCLUDED.timezone,
         muted_until = EXCLUDED.muted_until,
         updated_at = NOW()
       RETURNING *`,
      [
        prefs.userId,
        prefs.notificationsEnabled,
        prefs.pushEnabled,
        JSON.stringify(prefs.typeSettings || {}),
        prefs.quietHoursEnabled,
        prefs.quietHoursStart,
        prefs.quietHoursEnd,
        prefs.timezone,
        prefs.mutedUntil,
      ]
    );
    return mapPreferences(res.rows[0], prefs.userId);
  }
}

// ──────────────────────────────────────────────
// Recipient & reminder lookups
// ──────────────────────────────────────────────

export interface RecipientUserRow {
  id: string;
  tenantId: string | null;
  role: string;
  permissions: any;
}

export class NotificationLookupModel {
  static async findActiveTenantUsers(tenantId: string): Promise<RecipientUserRow[]> {
    const res = await query(
      `SELECT id, tenant_id, role, permissions FROM users
       WHERE tenant_id = $1 AND is_active = TRUE AND role <> 'CLIENT_PORTAL'`,
      [tenantId]
    );
    return res.rows.map((r: any) => ({ id: r.id, tenantId: r.tenant_id, role: r.role, permissions: r.permissions }));
  }

  static async findActiveProjectMemberIds(projectId: string): Promise<string[]> {
    const res = await query(
      `SELECT pm.user_id FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND u.is_active = TRUE AND u.role <> 'CLIENT_PORTAL'
         AND pm.access_role <> 'CLIENT'`,
      [projectId]
    );
    return res.rows.map((r: any) => r.user_id);
  }

  /**
   * Issued, unpaid project invoices due within `daysAhead` days or overdue by up to `overdueDays`,
   * one row per (invoice, client following the project).
   */
  static async findClientInvoiceDueReminders(daysAhead: number, overdueDays: number): Promise<any[]> {
    const res = await query(
      `SELECT pm.user_id, i.id AS invoice_id, i.invoice_number, i.due_date, i.balance_due, i.total_amount,
              i.currency, i.tenant_id, p.id AS project_id, p.name AS project_name, t.name AS tenant_name
       FROM invoices i
       JOIN projects p ON p.id = i.project_id
       JOIN tenants t ON t.id = i.tenant_id AND t.is_active = TRUE
       JOIN project_members pm ON pm.project_id = p.id
       JOIN users u ON u.id = pm.user_id AND u.is_active = TRUE
       WHERE i.status IN ('SENT', 'UNPAID', 'PARTIALLY_PAID', 'OVERDUE')
         AND COALESCE(i.balance_due, i.total_amount) > 0
         AND i.due_date <= NOW() + make_interval(days => $1)
         AND i.due_date >= NOW() - make_interval(days => $2)
         AND (pm.access_role = 'CLIENT' OR u.role = 'CLIENT_PORTAL')`,
      [daysAhead, overdueDays]
    );
    return res.rows;
  }

  static async findInvoiceSummary(invoiceId: string): Promise<any | null> {
    const res = await query(
      `SELECT i.id, i.tenant_id, i.invoice_number, i.total_amount, i.amount_paid, i.balance_due,
              i.status, i.currency, i.project_id, c.name AS client_name
       FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.id = $1`,
      [invoiceId]
    );
    return res.rows[0] || null;
  }

  static async findPaymentSummary(paymentId: string): Promise<any | null> {
    const res = await query(
      `SELECT id, amount, payment_method, receipt_number, mpesa_receipt_number, reference_number
       FROM payments WHERE id = $1`,
      [paymentId]
    );
    return res.rows[0] || null;
  }

  static async findTaskSummary(taskId: string): Promise<any | null> {
    const res = await query(
      `SELECT t.id, t.tenant_id, t.project_id, t.title, t.due_date, t.priority, t.assigned_to_id,
              p.name AS project_name
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.id = $1`,
      [taskId]
    );
    return res.rows[0] || null;
  }

  /** Open, assigned tasks due within `hoursAhead` hours or overdue by up to `overdueDays` days. */
  static async findTasksNeedingReminder(hoursAhead: number, overdueDays: number): Promise<any[]> {
    const res = await query(
      `SELECT t.id, t.tenant_id, t.project_id, t.title, t.due_date, t.priority, t.assigned_to_id,
              p.name AS project_name
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       JOIN users u ON u.id = t.assigned_to_id
       JOIN tenants tn ON tn.id = t.tenant_id
       WHERE t.assigned_to_id IS NOT NULL
         AND t.due_date IS NOT NULL
         AND t.status <> 'COMPLETED'
         AND p.status NOT IN ('COMPLETED', 'CANCELLED')
         AND u.is_active = TRUE
         AND tn.is_active = TRUE
         AND t.due_date <= NOW() + ($1::int * INTERVAL '1 hour')
         AND t.due_date >= NOW() - ($2::int * INTERVAL '1 day')`,
      [hoursAhead, overdueDays]
    );
    return res.rows;
  }

  /** Active projects ending within `daysAhead` days or overdue by up to `overdueDays` days. */
  static async findProjectsNeedingReminder(daysAhead: number, overdueDays: number): Promise<any[]> {
    const res = await query(
      `SELECT p.id, p.tenant_id, p.name, p.code, p.end_date, p.status
       FROM projects p
       JOIN tenants tn ON tn.id = p.tenant_id
       WHERE p.end_date IS NOT NULL
         AND p.status NOT IN ('COMPLETED', 'CANCELLED')
         AND tn.is_active = TRUE
         AND p.end_date <= NOW() + ($1::int * INTERVAL '1 day')
         AND p.end_date >= NOW() - ($2::int * INTERVAL '1 day')`,
      [daysAhead, overdueDays]
    );
    return res.rows;
  }
}
