// ══════════════════════════════════════════════════════════════════════
// Email Broadcast Model - Raw PostgreSQL Queries
// Campaigns, audience expansion, recipient batches, tracking & reports.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';

export type BroadcastStatus = 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'PAUSED' | 'SENT' | 'CANCELLED';
export type BroadcastCategory = 'ANNOUNCEMENT' | 'PROMOTION' | 'CHANGELOG' | 'NOTICE' | 'MAINTENANCE';
export type BroadcastAudience = 'TENANT_OWNERS' | 'ALL_USERS' | 'CUSTOM_ROLES';

export const BROADCAST_CATEGORIES: Array<{ value: BroadcastCategory; label: string }> = [
  { value: 'ANNOUNCEMENT', label: 'Announcement' },
  { value: 'PROMOTION', label: 'Promotion / offer' },
  { value: 'CHANGELOG', label: 'Product update / changelog' },
  { value: 'NOTICE', label: 'Service notice' },
  { value: 'MAINTENANCE', label: 'Scheduled maintenance' },
];

export const BROADCAST_AUDIENCES: Array<{ value: BroadcastAudience; label: string; description: string }> = [
  { value: 'TENANT_OWNERS', label: 'Organization owners', description: 'The owner/admin account of every organization (tenant).' },
  { value: 'ALL_USERS', label: 'All users', description: 'Every active user on the platform, across all organizations.' },
  { value: 'CUSTOM_ROLES', label: 'Selected roles', description: 'Only users with the roles you pick.' },
];

export const AUDIENCE_ROLES = ['TENANT_OWNER', 'PROJECT_MANAGER', 'ACCOUNTANT', 'TEAM_MEMBER', 'CLIENT_PORTAL', 'SUPER_ADMIN'];

/** Promotional categories always honour unsubscribes; service notices may be sent to everyone. */
export const ALWAYS_RESPECT_UNSUBSCRIBE: BroadcastCategory[] = ['PROMOTION', 'CHANGELOG', 'ANNOUNCEMENT'];

/** Maintenance notices are mandatory: sent to everyone in the audience, whatever their email settings. */
export const ALWAYS_SEND: BroadcastCategory[] = ['MAINTENANCE'];
export const isAlwaysSend = (category?: BroadcastCategory | string | null): boolean => (ALWAYS_SEND as string[]).includes(String(category || ''));

export interface AudienceFilters {
  roles?: string[];
  billingMode?: 'ANY' | 'SUBSCRIPTION' | 'PAY_PER_DOC';
  planIds?: string[];
  includeInactiveTenants?: boolean;
  includeClientPortal?: boolean;
}

export interface BroadcastRow {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  category: BroadcastCategory;
  htmlBody: string;
  audience: BroadcastAudience;
  audienceFilters: AudienceFilters;
  respectUnsubscribes: boolean;
  fromName: string | null;
  replyTo: string | null;
  status: BroadcastStatus;
  scheduledAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function mapBroadcast(r: any): BroadcastRow {
  return {
    id: r.id,
    name: r.name,
    subject: r.subject,
    preheader: r.preheader || null,
    category: r.category,
    htmlBody: r.html_body || '',
    audience: r.audience,
    audienceFilters: r.audience_filters || {},
    respectUnsubscribes: r.respect_unsubscribes !== false,
    fromName: r.from_name || null,
    replyTo: r.reply_to || null,
    status: r.status,
    scheduledAt: r.scheduled_at ? new Date(r.scheduled_at) : null,
    startedAt: r.started_at ? new Date(r.started_at) : null,
    completedAt: r.completed_at ? new Date(r.completed_at) : null,
    totalRecipients: Number(r.total_recipients) || 0,
    sentCount: Number(r.sent_count) || 0,
    failedCount: Number(r.failed_count) || 0,
    skippedCount: Number(r.skipped_count) || 0,
    createdBy: r.created_by || null,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  };
}

/** Build the WHERE clause selecting audience users. Parameters are appended to `params`. */
function audienceWhere(audience: BroadcastAudience, filters: AudienceFilters, params: any[]): string {
  const clauses = [`u.is_active = TRUE`, `COALESCE(u.email, '') <> ''`];
  if (audience === 'TENANT_OWNERS') {
    clauses.push(`u.role = 'TENANT_OWNER'`);
  } else if (audience === 'CUSTOM_ROLES') {
    const roles = (filters.roles || []).filter((r) => AUDIENCE_ROLES.includes(r));
    params.push(roles.length ? roles : ['__none__']);
    clauses.push(`u.role::text = ANY($${params.length}::text[])`);
  } else if (!filters.includeClientPortal) {
    clauses.push(`u.role <> 'CLIENT_PORTAL'`);
  }
  if (!filters.includeInactiveTenants) clauses.push(`(u.tenant_id IS NULL OR t.is_active = TRUE)`);
  if (filters.billingMode === 'SUBSCRIPTION' || filters.billingMode === 'PAY_PER_DOC') {
    params.push(filters.billingMode);
    clauses.push(`COALESCE(t.billing_mode, 'SUBSCRIPTION') = $${params.length}`);
  }
  const planIds = (filters.planIds || []).filter((p) => typeof p === 'string' && p);
  if (planIds.length) {
    params.push(planIds);
    clauses.push(`ts.plan_id = ANY($${params.length}::text[])`);
  }
  return clauses.join(' AND ');
}

const AUDIENCE_FROM = `
  FROM users u
  LEFT JOIN tenants t ON t.id = u.tenant_id
  LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = u.tenant_id`;

export class BroadcastModel {
  static async create(data: Partial<BroadcastRow> & { name: string; subject: string; createdBy: string | null }): Promise<string> {
    const res = await query(
      `INSERT INTO email_broadcasts (name, subject, preheader, category, html_body, audience, audience_filters,
         respect_unsubscribes, from_name, reply_to, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11) RETURNING id`,
      [
        data.name,
        data.subject,
        data.preheader || null,
        data.category || 'ANNOUNCEMENT',
        data.htmlBody || '',
        data.audience || 'TENANT_OWNERS',
        JSON.stringify(data.audienceFilters || {}),
        data.respectUnsubscribes !== false,
        data.fromName || null,
        data.replyTo || null,
        data.createdBy,
      ]
    );
    return res.rows[0].id;
  }

  static async update(id: string, data: Partial<BroadcastRow>): Promise<void> {
    await query(
      `UPDATE email_broadcasts SET name = $2, subject = $3, preheader = $4, category = $5, html_body = $6,
         audience = $7, audience_filters = $8::jsonb, respect_unsubscribes = $9, from_name = $10, reply_to = $11,
         updated_at = NOW()
       WHERE id = $1 AND status IN ('DRAFT', 'SCHEDULED')`,
      [
        id,
        data.name,
        data.subject,
        data.preheader || null,
        data.category,
        data.htmlBody || '',
        data.audience,
        JSON.stringify(data.audienceFilters || {}),
        data.respectUnsubscribes !== false,
        data.fromName || null,
        data.replyTo || null,
      ]
    );
  }

  static async findById(id: string): Promise<BroadcastRow | null> {
    const res = await query(`SELECT * FROM email_broadcasts WHERE id = $1`, [id]);
    return res.rows[0] ? mapBroadcast(res.rows[0]) : null;
  }

  static async list(params: { status?: string; search?: string; limit: number; offset: number }): Promise<{ rows: any[]; total: number }> {
    const where: string[] = ['1=1'];
    const args: any[] = [];
    if (params.status) {
      args.push(params.status);
      where.push(`b.status = $${args.length}`);
    }
    if (params.search) {
      args.push(`%${params.search}%`);
      where.push(`(b.name ILIKE $${args.length} OR b.subject ILIKE $${args.length})`);
    }
    const countRes = await query(`SELECT COUNT(*)::int AS total FROM email_broadcasts b WHERE ${where.join(' AND ')}`, args);
    args.push(params.limit, params.offset);
    const res = await query(
      `SELECT b.*,
              COALESCE(s.opened, 0)::int AS unique_opens,
              COALESCE(s.clicked, 0)::int AS unique_clicks,
              COALESCE(s.unsubscribed, 0)::int AS unsubscribes
         FROM email_broadcasts b
         LEFT JOIN (
           SELECT broadcast_id,
                  COUNT(*) FILTER (WHERE opened_at IS NOT NULL) AS opened,
                  COUNT(*) FILTER (WHERE clicked_at IS NOT NULL) AS clicked,
                  COUNT(*) FILTER (WHERE unsubscribed_at IS NOT NULL) AS unsubscribed
             FROM email_broadcast_recipients GROUP BY broadcast_id
         ) s ON s.broadcast_id = b.id
        WHERE ${where.join(' AND ')}
        ORDER BY COALESCE(b.started_at, b.scheduled_at, b.created_at) DESC
        LIMIT $${args.length - 1} OFFSET $${args.length}`,
      args
    );
    return { rows: res.rows.map((r: any) => ({ ...mapBroadcast(r), uniqueOpens: r.unique_opens, uniqueClicks: r.unique_clicks, unsubscribes: r.unsubscribes })), total: countRes.rows[0]?.total || 0 };
  }

  static async delete(id: string): Promise<boolean> {
    const res = await query(`DELETE FROM email_broadcasts WHERE id = $1 AND status IN ('DRAFT', 'CANCELLED')`, [id]);
    return (res.rowCount || 0) > 0;
  }

  static async setStatus(id: string, to: BroadcastStatus, fromAny: BroadcastStatus[], extra: { scheduledAt?: Date | null } = {}): Promise<boolean> {
    const res = await query(
      `UPDATE email_broadcasts
          SET status = $2,
              scheduled_at = CASE WHEN $2 = 'SCHEDULED' THEN $4::timestamptz WHEN $2 = 'DRAFT' THEN NULL ELSE scheduled_at END,
              started_at = CASE WHEN $2 = 'SENDING' AND started_at IS NULL THEN NOW() ELSE started_at END,
              completed_at = CASE WHEN $2 IN ('SENT', 'CANCELLED') THEN NOW() ELSE completed_at END,
              updated_at = NOW()
        WHERE id = $1 AND status = ANY($3::text[])`,
      [id, to, fromAny, extra.scheduledAt ?? null]
    );
    return (res.rowCount || 0) > 0;
  }

  // ── Audience ───────────────────────────────────────────────────────

  static async countAudience(
    audience: BroadcastAudience,
    filters: AudienceFilters,
    respectUnsubscribes: boolean,
    category?: BroadcastCategory | null
  ): Promise<{ total: number; unsubscribed: number }> {
    const params: any[] = [];
    const where = audienceWhere(audience, filters, params);
    const mandatory = isAlwaysSend(category);
    // Addresses that unsubscribed from ALL email are always left out, even for essential notices.
    const res = await query(
      `SELECT COUNT(DISTINCT lower(u.email))::int AS total,
              COUNT(DISTINCT lower(u.email)) FILTER (WHERE es.email IS NOT NULL)::int AS opted_out_all,
              COUNT(DISTINCT lower(u.email)) FILTER (WHERE es.email IS NULL AND eu.email IS NOT NULL)::int AS opted_out_updates
         ${AUDIENCE_FROM}
         LEFT JOIN email_unsubscribes eu ON eu.email = lower(u.email)
         LEFT JOIN email_suppressions es ON es.email = lower(u.email) AND es.scope = 'ALL'
        WHERE ${where}`,
      params
    );
    const total = res.rows[0]?.total || 0;
    // Maintenance notices reach everyone; otherwise "all email" opt-outs always count.
    const excluded = mandatory ? 0 : (res.rows[0]?.opted_out_all || 0) + (respectUnsubscribes ? res.rows[0]?.opted_out_updates || 0 : 0);
    return { total: total - excluded, unsubscribed: excluded };
  }

  /** Expand the audience into recipient rows (idempotent). Returns totals for the campaign. */
  static async materializeRecipients(b: BroadcastRow): Promise<{ total: number; skipped: number }> {
    const params: any[] = [b.id];
    const where = audienceWhere(b.audience, b.audienceFilters, params);
    // Maintenance notices: everyone. Otherwise: unsubscribed from ALL email is always excluded;
    // unsubscribed from platform updates is excluded unless the admin marked this an essential notice.
    const unsubFilter = isAlwaysSend(b.category)
      ? ''
      : `AND NOT EXISTS (SELECT 1 FROM email_suppressions es WHERE es.email = lower(u.email) AND es.scope = 'ALL')` +
      (b.respectUnsubscribes ? ` AND NOT EXISTS (SELECT 1 FROM email_unsubscribes eu WHERE eu.email = lower(u.email))` : '');
    await query(
      `INSERT INTO email_broadcast_recipients (broadcast_id, user_id, tenant_id, email, first_name, token)
       SELECT $1, x.id, x.tenant_id, x.email, x.first_name, replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)
         FROM (
           SELECT DISTINCT ON (lower(u.email)) u.id, u.tenant_id, lower(u.email) AS email, u.first_name
             ${AUDIENCE_FROM}
            WHERE ${where} ${unsubFilter}
            ORDER BY lower(u.email), u.created_at
         ) x
       ON CONFLICT (broadcast_id, email) DO NOTHING`,
      params
    );
    const counts = await this.countAudience(b.audience, b.audienceFilters, b.respectUnsubscribes, b.category);
    const totalRes = await query(`SELECT COUNT(*)::int AS n FROM email_broadcast_recipients WHERE broadcast_id = $1`, [b.id]);
    const total = totalRes.rows[0]?.n || 0;
    await query(
      `UPDATE email_broadcasts SET total_recipients = $2, skipped_count = $3, updated_at = NOW() WHERE id = $1`,
      [b.id, total, counts.unsubscribed]
    );
    return { total, skipped: counts.unsubscribed };
  }

  static async claimBatch(broadcastId: string, size: number): Promise<any[]> {
    const res = await query(
      `UPDATE email_broadcast_recipients r
          SET status = 'SENDING', locked_at = NOW(), attempts = r.attempts + 1
         FROM (
           SELECT id FROM email_broadcast_recipients
            WHERE broadcast_id = $1 AND status = 'PENDING'
            ORDER BY id LIMIT $2
            FOR UPDATE SKIP LOCKED
         ) n
        WHERE r.id = n.id
        RETURNING r.*`,
      [broadcastId, size]
    );
    return res.rows;
  }

  static async markRecipient(id: string | number, status: 'SENT' | 'FAILED' | 'PENDING' | 'CANCELLED', error?: string | null): Promise<void> {
    await query(
      `UPDATE email_broadcast_recipients
          SET status = $2, error_message = $3, locked_at = NULL,
              sent_at = CASE WHEN $2 = 'SENT' THEN NOW() ELSE sent_at END
        WHERE id = $1`,
      [id, status, error ? error.slice(0, 1000) : null]
    );
  }

  /** Refresh counters; marks the campaign SENT when nothing is left to send. Returns remaining count. */
  static async refreshProgress(broadcastId: string): Promise<number> {
    const res = await query(
      `SELECT COUNT(*) FILTER (WHERE status = 'SENT')::int AS sent,
              COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
              COUNT(*) FILTER (WHERE status IN ('PENDING', 'SENDING'))::int AS remaining
         FROM email_broadcast_recipients WHERE broadcast_id = $1`,
      [broadcastId]
    );
    const r = res.rows[0] || {};
    await query(
      `UPDATE email_broadcasts
          SET sent_count = $2, failed_count = $3, updated_at = NOW(),
              status = CASE WHEN $4 = 0 AND status = 'SENDING' THEN 'SENT' ELSE status END,
              completed_at = CASE WHEN $4 = 0 AND status = 'SENDING' THEN NOW() ELSE completed_at END
        WHERE id = $1`,
      [broadcastId, r.sent || 0, r.failed || 0, r.remaining || 0]
    );
    return r.remaining || 0;
  }

  static async cancelPending(broadcastId: string): Promise<void> {
    await query(
      `UPDATE email_broadcast_recipients SET status = 'CANCELLED' WHERE broadcast_id = $1 AND status = 'PENDING'`,
      [broadcastId]
    );
  }

  /** Scheduled campaigns that are due, atomically switched to SENDING. */
  static async claimDueScheduled(): Promise<string[]> {
    const res = await query(
      `UPDATE email_broadcasts SET status = 'SENDING', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
        WHERE status = 'SCHEDULED' AND scheduled_at <= NOW()
        RETURNING id`
    );
    return res.rows.map((r: any) => r.id);
  }

  /** SENDING campaigns with no progress for 5 minutes: free abandoned recipients and return the ids to resume. */
  static async findStalled(): Promise<string[]> {
    await query(
      `UPDATE email_broadcast_recipients SET status = 'PENDING', locked_at = NULL
        WHERE status = 'SENDING' AND locked_at < NOW() - INTERVAL '10 minutes'`
    );
    const res = await query(
      `UPDATE email_broadcasts SET updated_at = NOW()
        WHERE status = 'SENDING' AND updated_at < NOW() - INTERVAL '5 minutes'
        RETURNING id`
    );
    return res.rows.map((r: any) => r.id);
  }

  // ── Tracking ───────────────────────────────────────────────────────

  static async findRecipientByToken(token: string): Promise<any | null> {
    if (!/^[a-f0-9]{48}$/.test(token)) return null;
    const res = await query(`SELECT * FROM email_broadcast_recipients WHERE token = $1`, [token]);
    return res.rows[0] || null;
  }

  static async recordOpen(token: string): Promise<void> {
    if (!/^[a-f0-9]{48}$/.test(token)) return;
    await query(
      `UPDATE email_broadcast_recipients SET open_count = open_count + 1, opened_at = COALESCE(opened_at, NOW()) WHERE token = $1`,
      [token]
    );
  }

  static async recordClick(recipient: any, url: string): Promise<void> {
    await query(
      `UPDATE email_broadcast_recipients
          SET click_count = click_count + 1, clicked_at = COALESCE(clicked_at, NOW()),
              opened_at = COALESCE(opened_at, NOW())
        WHERE id = $1`,
      [recipient.id]
    );
    await query(
      `INSERT INTO email_broadcast_clicks (broadcast_id, recipient_id, url) VALUES ($1, $2, $3)`,
      [recipient.broadcast_id, recipient.id, url.slice(0, 2000)]
    );
  }

  static async unsubscribe(recipient: any): Promise<void> {
    await query(
      `INSERT INTO email_unsubscribes (email, user_id, source_broadcast_id) VALUES (lower($1), $2, $3)
       ON CONFLICT (email) DO NOTHING`,
      [recipient.email, recipient.user_id, recipient.broadcast_id]
    );
    await query(
      `UPDATE email_broadcast_recipients SET unsubscribed_at = COALESCE(unsubscribed_at, NOW()) WHERE id = $1`,
      [recipient.id]
    );
  }

  static async clearRecipientUnsubscribe(recipientId: string | number): Promise<void> {
    await query(`UPDATE email_broadcast_recipients SET unsubscribed_at = NULL WHERE id = $1`, [recipientId]);
  }

  static async resubscribe(email: string): Promise<void> {
    await query(`DELETE FROM email_unsubscribes WHERE email = lower($1)`, [email]);
  }

  // ── Reports ────────────────────────────────────────────────────────

  static async getReport(broadcastId: string): Promise<{
    stats: { recipients: number; sent: number; failed: number; pending: number; cancelled: number; opened: number; clicked: number; unsubscribed: number; totalOpens: number; totalClicks: number };
    topLinks: Array<{ url: string; clicks: number; uniqueClicks: number }>;
    timeline: Array<{ hour: string; opens: number; clicks: number }>;
    byRole: Array<{ role: string; recipients: number; opened: number; clicked: number }>;
    failures: Array<{ email: string; error: string; attempts: number }>;
  }> {
    const [stats, links, timeline, byRole, failures] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS recipients,
                COUNT(*) FILTER (WHERE status = 'SENT')::int AS sent,
                COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
                COUNT(*) FILTER (WHERE status IN ('PENDING', 'SENDING'))::int AS pending,
                COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
                COUNT(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
                COUNT(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked,
                COUNT(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed,
                COALESCE(SUM(open_count), 0)::int AS total_opens,
                COALESCE(SUM(click_count), 0)::int AS total_clicks
           FROM email_broadcast_recipients WHERE broadcast_id = $1`,
        [broadcastId]
      ),
      query(
        `SELECT url, COUNT(*)::int AS clicks, COUNT(DISTINCT recipient_id)::int AS unique_clicks
           FROM email_broadcast_clicks WHERE broadcast_id = $1
          GROUP BY url ORDER BY clicks DESC LIMIT 15`,
        [broadcastId]
      ),
      query(
        `SELECT to_char(h, 'YYYY-MM-DD HH24:00') AS hour, SUM(o)::int AS opens, SUM(c)::int AS clicks FROM (
           SELECT date_trunc('hour', opened_at) AS h, 1 AS o, 0 AS c FROM email_broadcast_recipients
            WHERE broadcast_id = $1 AND opened_at IS NOT NULL
           UNION ALL
           SELECT date_trunc('hour', clicked_at), 0, 1 FROM email_broadcast_clicks WHERE broadcast_id = $1
         ) x GROUP BY h ORDER BY h LIMIT 96`,
        [broadcastId]
      ),
      query(
        `SELECT COALESCE(u.role::text, 'UNKNOWN') AS role, COUNT(*)::int AS recipients,
                COUNT(*) FILTER (WHERE r.opened_at IS NOT NULL)::int AS opened,
                COUNT(*) FILTER (WHERE r.clicked_at IS NOT NULL)::int AS clicked
           FROM email_broadcast_recipients r LEFT JOIN users u ON u.id = r.user_id
          WHERE r.broadcast_id = $1 GROUP BY 1 ORDER BY recipients DESC`,
        [broadcastId]
      ),
      query(
        `SELECT email, COALESCE(error_message, '') AS error, attempts FROM email_broadcast_recipients
          WHERE broadcast_id = $1 AND status = 'FAILED' ORDER BY id LIMIT 50`,
        [broadcastId]
      ),
    ]);
    const s = stats.rows[0] || {};
    return {
      stats: {
        recipients: s.recipients || 0,
        sent: s.sent || 0,
        failed: s.failed || 0,
        pending: s.pending || 0,
        cancelled: s.cancelled || 0,
        opened: s.opened || 0,
        clicked: s.clicked || 0,
        unsubscribed: s.unsubscribed || 0,
        totalOpens: s.total_opens || 0,
        totalClicks: s.total_clicks || 0,
      },
      topLinks: links.rows.map((r: any) => ({ url: r.url, clicks: r.clicks, uniqueClicks: r.unique_clicks })),
      timeline: timeline.rows,
      byRole: byRole.rows,
      failures: failures.rows,
    };
  }

  static async getDashboardStats(): Promise<{
    campaigns: number;
    sent30d: number;
    opened30d: number;
    clicked30d: number;
    unsubscribedTotal: number;
    scheduled: number;
    sending: number;
    audienceOwners: number;
    audienceAll: number;
    monthly: Array<{ month: string; sent: number; opened: number; clicked: number }>;
  }> {
    const [a, b, c, monthly] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS campaigns,
                COUNT(*) FILTER (WHERE status = 'SCHEDULED')::int AS scheduled,
                COUNT(*) FILTER (WHERE status = 'SENDING')::int AS sending
           FROM email_broadcasts`
      ),
      query(
        `SELECT COUNT(*) FILTER (WHERE status = 'SENT')::int AS sent,
                COUNT(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
                COUNT(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked
           FROM email_broadcast_recipients WHERE sent_at > NOW() - INTERVAL '30 days'`
      ),
      query(
        `SELECT (SELECT COUNT(*)::int FROM email_unsubscribes) AS unsub,
                (SELECT COUNT(DISTINCT lower(u.email))::int FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id
                  WHERE u.is_active AND u.role = 'TENANT_OWNER' AND (t.id IS NULL OR t.is_active)) AS owners,
                (SELECT COUNT(DISTINCT lower(u.email))::int FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id
                  WHERE u.is_active AND u.role <> 'CLIENT_PORTAL' AND (t.id IS NULL OR t.is_active)) AS all_users`
      ),
      query(
        `SELECT to_char(date_trunc('month', sent_at), 'YYYY-MM') AS month,
                COUNT(*)::int AS sent,
                COUNT(*) FILTER (WHERE opened_at IS NOT NULL)::int AS opened,
                COUNT(*) FILTER (WHERE clicked_at IS NOT NULL)::int AS clicked
           FROM email_broadcast_recipients
          WHERE status = 'SENT' AND sent_at > date_trunc('month', NOW()) - INTERVAL '5 months'
          GROUP BY 1 ORDER BY 1`
      ),
    ]);
    return {
      campaigns: a.rows[0]?.campaigns || 0,
      scheduled: a.rows[0]?.scheduled || 0,
      sending: a.rows[0]?.sending || 0,
      sent30d: b.rows[0]?.sent || 0,
      opened30d: b.rows[0]?.opened || 0,
      clicked30d: b.rows[0]?.clicked || 0,
      unsubscribedTotal: c.rows[0]?.unsub || 0,
      audienceOwners: c.rows[0]?.owners || 0,
      audienceAll: c.rows[0]?.all_users || 0,
      monthly: monthly.rows,
    };
  }

  static async findTenantNames(tenantIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!tenantIds.length) return map;
    const res = await query(`SELECT id, name FROM tenants WHERE id = ANY($1::text[])`, [Array.from(new Set(tenantIds))]);
    for (const row of res.rows) map.set(row.id, row.name);
    return map;
  }

  /** Time zones users chose in their notification preferences (users without a saved choice are absent). */
  static async findUserTimeZones(userIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (!userIds.length) return map;
    try {
      const res = await query(
        `SELECT user_id, timezone FROM user_notification_preferences WHERE user_id = ANY($1::text[]) AND COALESCE(timezone, '') <> ''`,
        [Array.from(new Set(userIds))]
      );
      for (const row of res.rows) map.set(row.user_id, row.timezone);
    } catch {
      // Preferences table missing (older install): fall back to UTC in emails.
    }
    return map;
  }

  static async exportRecipients(broadcastId: string): Promise<any[]> {
    const res = await query(
      `SELECT r.email, r.first_name, COALESCE(t.name, '') AS organization, r.status, r.sent_at, r.opened_at, r.open_count,
              r.clicked_at, r.click_count, r.unsubscribed_at, COALESCE(r.error_message, '') AS error
         FROM email_broadcast_recipients r LEFT JOIN tenants t ON t.id = r.tenant_id
        WHERE r.broadcast_id = $1 ORDER BY r.id`,
      [broadcastId]
    );
    return res.rows;
  }

  static async listUnsubscribes(limit = 100): Promise<any[]> {
    const res = await query(
      `SELECT eu.email, eu.created_at, b.name AS broadcast_name
         FROM email_unsubscribes eu LEFT JOIN email_broadcasts b ON b.id = eu.source_broadcast_id
        ORDER BY eu.created_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows;
  }
}

export default BroadcastModel;
