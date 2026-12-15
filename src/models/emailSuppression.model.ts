// ══════════════════════════════════════════════════════════════════════
// Email suppression model - who asked not to receive which emails.
// ALL / ACCOUNT / PROJECT_INVITES / ORG live in email_suppressions;
// "platform updates" (broadcasts) live in email_unsubscribes.
// email_consents records when someone actively subscribed to platform updates.
// ══════════════════════════════════════════════════════════════════════
import { query } from '../config/database';

export type SuppressionScope = 'ALL' | 'ACCOUNT' | 'PROJECT_INVITES' | 'ORG';

export interface SuppressionStatus {
  all: boolean;
  account: boolean;
  projectInvites: boolean;
  platformUpdates: boolean;
  /** Organizations this address stopped emails from, newest first. */
  orgs: { tenantId: string; name: string | null; since: Date }[];
}

const norm = (email: string): string => String(email || '').trim().toLowerCase();

export const EmailSuppressionModel = {
  /**
   * The scope that blocks this email, or null when it may be sent.
   * `scope` PLATFORM_UPDATES checks the broadcast unsubscribe list as well as ALL.
   */
  async blockingScope(email: string, scope: SuppressionScope | 'PLATFORM_UPDATES', tenantId?: string | null): Promise<string | null> {
    const e = norm(email);
    if (!e) return null;
    const res = await query(
      `SELECT scope FROM email_suppressions
        WHERE email = $1 AND (scope = 'ALL' OR (scope = $2 AND tenant_id = $3))
       UNION ALL
       SELECT 'PLATFORM_UPDATES' FROM email_unsubscribes WHERE $2 = 'PLATFORM_UPDATES' AND email = $1
       LIMIT 1`,
      [e, scope, scope === 'ORG' ? String(tenantId || '') : '']
    );
    return res.rows[0]?.scope || null;
  },

  async add(email: string, scope: SuppressionScope, tenantId: string | null, source = 'LINK'): Promise<void> {
    await query(
      `INSERT INTO email_suppressions (email, scope, tenant_id, source) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email, scope, tenant_id) DO NOTHING`,
      [norm(email), scope, scope === 'ORG' ? String(tenantId || '') : '', source]
    );
  },

  async remove(email: string, scope: SuppressionScope, tenantId: string | null): Promise<void> {
    await query(`DELETE FROM email_suppressions WHERE email = $1 AND scope = $2 AND tenant_id = $3`, [
      norm(email),
      scope,
      scope === 'ORG' ? String(tenantId || '') : '',
    ]);
  },

  async addPlatformUpdates(email: string, userId: string | null): Promise<void> {
    await query(
      `INSERT INTO email_unsubscribes (email, user_id) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING`,
      [norm(email), userId]
    );
  },

  async removePlatformUpdates(email: string): Promise<void> {
    await query(`DELETE FROM email_unsubscribes WHERE email = $1`, [norm(email)]);
  },

  /** Record that this address actively asked for platform updates (consent), and clear any opt-outs that would block them. */
  async recordUpdatesConsent(email: string, userId: string | null, source: string): Promise<void> {
    const e = norm(email);
    await query(`DELETE FROM email_unsubscribes WHERE email = $1`, [e]);
    await query(`DELETE FROM email_suppressions WHERE email = $1 AND scope = 'ALL'`, [e]);
    await query(
      `INSERT INTO email_consents (email, stream, user_id, source) VALUES ($1, 'PLATFORM_UPDATES', $2, $3)
       ON CONFLICT (email, stream) DO UPDATE SET consented_at = NOW(), source = EXCLUDED.source, user_id = COALESCE(EXCLUDED.user_id, email_consents.user_id)`,
      [e, userId, source]
    );
  },

  /**
   * Whether this address belongs to a platform user and currently receives platform updates.
   * Used to decide whether an email shows "Unsubscribe" or a subtle "Get product updates" link.
   */
  async updatesStatus(email: string): Promise<{ isUser: boolean; subscribed: boolean }> {
    const e = norm(email);
    if (!e) return { isUser: false, subscribed: false };
    const res = await query(
      `SELECT EXISTS (SELECT 1 FROM users WHERE lower(email) = $1) AS is_user,
              EXISTS (SELECT 1 FROM email_unsubscribes WHERE email = $1)
                OR EXISTS (SELECT 1 FROM email_suppressions WHERE email = $1 AND scope = 'ALL') AS opted_out`,
      [e]
    );
    const row = res.rows[0] || {};
    return { isUser: Boolean(row.is_user), subscribed: !row.opted_out };
  },

  async status(email: string): Promise<SuppressionStatus> {
    const e = norm(email);
    const [rows, pu] = await Promise.all([
      query(
        `SELECT s.scope, s.tenant_id, s.created_at, t.name
           FROM email_suppressions s LEFT JOIN tenants t ON t.id = NULLIF(s.tenant_id, '')
          WHERE s.email = $1 ORDER BY s.created_at DESC`,
        [e]
      ),
      query(`SELECT 1 FROM email_unsubscribes WHERE email = $1`, [e]),
    ]);
    const scopes = new Set(rows.rows.map((r: any) => r.scope));
    return {
      all: scopes.has('ALL'),
      account: scopes.has('ACCOUNT'),
      projectInvites: scopes.has('PROJECT_INVITES'),
      platformUpdates: (pu.rowCount || 0) > 0,
      orgs: rows.rows
        .filter((r: any) => r.scope === 'ORG')
        .map((r: any) => ({ tenantId: r.tenant_id, name: r.name || null, since: r.created_at })),
    };
  },

  async tenantName(tenantId: string): Promise<string | null> {
    const res = await query(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
    return res.rows[0]?.name || null;
  },
};

export default EmailSuppressionModel;
