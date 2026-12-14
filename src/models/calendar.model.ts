// ══════════════════════════════════════════════════════════════════════
// Calendar Model - Raw PostgreSQL Queries
// Supports date-range operational timelines, custom workspace events,
// revocable iCal (.ics) feeds, and Google Calendar OAuth sync state.
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';

export interface CalendarQueryScope {
  tenantId: string | null;
  scopedUserId: string | null;
  startDate?: Date | null;
  endDate?: Date | null;
}

export interface CustomCalendarEventRecord {
  id: string;
  tenantId: string;
  createdByUserId: string | null;
  projectId: string | null;
  clientId: string | null;
  title: string;
  description: string | null;
  eventType: string;
  location: string | null;
  startAt: Date;
  endAt: Date | null;
  allDay: boolean;
  projectName?: string | null;
  projectCode?: string | null;
  clientName?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CalendarFeedRecord {
  id: string;
  tenantId: string;
  userId: string;
  token: string;
  isActive: boolean;
  includeProjects: boolean;
  includeTasks: boolean;
  includeInvoices: boolean;
  includeMaintenance: boolean;
  includeCustom: boolean;
  lastAccessedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CalendarIntegrationRecord {
  id: string;
  tenantId: string;
  userId: string;
  provider: string;
  externalEmail: string | null;
  externalCalendarId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  tokenExpiresAt: Date | null;
  syncEnabled: boolean;
  lastSyncedAt: Date | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class CalendarModel {
  private static mapCustomEvent(row: any): CustomCalendarEventRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      createdByUserId: row.created_by_user_id || null,
      projectId: row.project_id || null,
      clientId: row.client_id || null,
      title: row.title,
      description: row.description || null,
      eventType: row.event_type || 'MEETING',
      location: row.location || null,
      startAt: new Date(row.start_at),
      endAt: row.end_at ? new Date(row.end_at) : null,
      allDay: row.all_day !== false,
      projectName: row.project_name || null,
      projectCode: row.project_code || null,
      clientName: row.client_name || null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapFeed(row: any): CalendarFeedRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      token: row.token,
      isActive: row.is_active !== false,
      includeProjects: row.include_projects !== false,
      includeTasks: row.include_tasks !== false,
      includeInvoices: row.include_invoices !== false,
      includeMaintenance: row.include_maintenance !== false,
      includeCustom: row.include_custom !== false,
      lastAccessedAt: row.last_accessed_at ? new Date(row.last_accessed_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapIntegration(row: any): CalendarIntegrationRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      provider: row.provider,
      externalEmail: row.external_email || null,
      externalCalendarId: row.external_calendar_id || 'primary',
      accessTokenEnc: row.access_token_enc,
      refreshTokenEnc: row.refresh_token_enc || null,
      tokenExpiresAt: row.token_expires_at ? new Date(row.token_expires_at) : null,
      syncEnabled: row.sync_enabled !== false,
      lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at) : null,
      lastSyncStatus: row.last_sync_status || null,
      lastSyncError: row.last_sync_error || null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findUpcomingProjectMilestones(
    scope: CalendarQueryScope,
    client?: PoolClient
  ): Promise<any[]> {
    let sql = `
      SELECT p.id, p.name AS title, p.code AS project_code, p.end_date AS event_date,
             p.status, c.name AS client_name, 'PROJECT' AS event_type
      FROM projects p
      LEFT JOIN clients c ON p.client_id = c.id
      WHERE p.end_date IS NOT NULL AND p.status NOT IN ('COMPLETED', 'CANCELLED')
    `;
    const params: any[] = [];
    if (scope.tenantId) {
      params.push(scope.tenantId);
      sql += ` AND p.tenant_id = $${params.length}`;
    }
    if (scope.scopedUserId) {
      params.push(scope.scopedUserId);
      sql += ` AND (p.id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length}) OR p.id IN (SELECT project_id FROM tasks WHERE assigned_to_id = $${params.length}))`;
    }
    if (scope.startDate) {
      params.push(scope.startDate);
      sql += ` AND p.end_date >= $${params.length}`;
    }
    if (scope.endDate) {
      params.push(scope.endDate);
      sql += ` AND p.end_date <= $${params.length}`;
    }
    sql += ` ORDER BY p.end_date ASC LIMIT 600`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async findUpcomingTasks(
    scope: CalendarQueryScope,
    client?: PoolClient
  ): Promise<any[]> {
    let sql = `
      SELECT t.id, t.title, t.due_date AS event_date, t.priority, t.status,
             t.project_id, p.code AS project_code, p.name AS project_name, 'TASK' AS event_type
      FROM tasks t
      JOIN projects p ON t.project_id = p.id
      WHERE t.due_date IS NOT NULL AND t.status != 'COMPLETED'
    `;
    const params: any[] = [];
    if (scope.tenantId) {
      params.push(scope.tenantId);
      sql += ` AND t.tenant_id = $${params.length}`;
    }
    if (scope.scopedUserId) {
      params.push(scope.scopedUserId);
      sql += ` AND (t.project_id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length}) OR t.assigned_to_id = $${params.length})`;
    }
    if (scope.startDate) {
      params.push(scope.startDate);
      sql += ` AND t.due_date >= $${params.length}`;
    }
    if (scope.endDate) {
      params.push(scope.endDate);
      sql += ` AND t.due_date <= $${params.length}`;
    }
    sql += ` ORDER BY t.due_date ASC LIMIT 600`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async findUpcomingDueInvoices(
    scope: CalendarQueryScope,
    client?: PoolClient
  ): Promise<any[]> {
    let sql = `
      SELECT i.id, i.invoice_number AS title, i.due_date AS event_date,
             i.balance_due, i.total_amount, i.status,
             COALESCE(c.name, i.recipient_name, 'Client') AS client_name,
             'INVOICE' AS event_type
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.due_date IS NOT NULL AND i.status NOT IN ('PAID', 'CANCELLED', 'VOID')
    `;
    const params: any[] = [];
    if (scope.tenantId) {
      params.push(scope.tenantId);
      sql += ` AND i.tenant_id = $${params.length}`;
    }
    if (scope.scopedUserId) {
      params.push(scope.scopedUserId);
      sql += ` AND i.project_id IS NOT NULL AND (i.project_id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length}) OR i.project_id IN (SELECT project_id FROM tasks WHERE assigned_to_id = $${params.length}))`;
    }
    if (scope.startDate) {
      params.push(scope.startDate);
      sql += ` AND i.due_date >= $${params.length}`;
    }
    if (scope.endDate) {
      params.push(scope.endDate);
      sql += ` AND i.due_date <= $${params.length}`;
    }
    sql += ` ORDER BY i.due_date ASC LIMIT 600`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async findUpcomingMaintenance(
    scope: CalendarQueryScope,
    client?: PoolClient
  ): Promise<any[]> {
    let sql = `
      SELECT m.id, m.title, m.next_due_date AS event_date, m.frequency,
             m.charge_amount, c.name AS client_name, 'MAINTENANCE' AS event_type
      FROM maintenance_schedules m
      JOIN clients c ON m.client_id = c.id
      WHERE m.next_due_date IS NOT NULL AND m.status = 'ACTIVE'
    `;
    const params: any[] = [];
    if (scope.tenantId) {
      params.push(scope.tenantId);
      sql += ` AND m.tenant_id = $${params.length}`;
    }
    if (scope.scopedUserId) {
      params.push(scope.scopedUserId);
      sql += ` AND m.project_id IS NOT NULL AND (m.project_id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length}) OR m.project_id IN (SELECT project_id FROM tasks WHERE assigned_to_id = $${params.length}))`;
    }
    if (scope.startDate) {
      params.push(scope.startDate);
      sql += ` AND m.next_due_date >= $${params.length}`;
    }
    if (scope.endDate) {
      params.push(scope.endDate);
      sql += ` AND m.next_due_date <= $${params.length}`;
    }
    sql += ` ORDER BY m.next_due_date ASC LIMIT 600`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async findCustomEvents(
    scope: CalendarQueryScope,
    client?: PoolClient
  ): Promise<CustomCalendarEventRecord[]> {
    let sql = `
      SELECT ce.*, p.name AS project_name, p.code AS project_code, c.name AS client_name
      FROM calendar_events ce
      LEFT JOIN projects p ON ce.project_id = p.id
      LEFT JOIN clients c ON ce.client_id = c.id
      WHERE 1=1
    `;
    const params: any[] = [];
    if (scope.tenantId) {
      params.push(scope.tenantId);
      sql += ` AND ce.tenant_id = $${params.length}`;
    }
    if (scope.scopedUserId) {
      params.push(scope.scopedUserId);
      sql += ` AND (ce.created_by_user_id = $${params.length} OR ce.project_id IS NULL OR ce.project_id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length}))`;
    }
    if (scope.startDate) {
      params.push(scope.startDate);
      sql += ` AND ce.start_at >= $${params.length}`;
    }
    if (scope.endDate) {
      params.push(scope.endDate);
      sql += ` AND ce.start_at <= $${params.length}`;
    }
    sql += ` ORDER BY ce.start_at ASC LIMIT 600`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows.map((r: any) => this.mapCustomEvent(r));
  }

  static async createCustomEvent(
    data: {
      tenantId: string;
      createdByUserId: string | null;
      projectId?: string | null;
      clientId?: string | null;
      title: string;
      description?: string | null;
      eventType?: string;
      location?: string | null;
      startAt: Date;
      endAt?: Date | null;
      allDay?: boolean;
    },
    client?: PoolClient
  ): Promise<CustomCalendarEventRecord> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO calendar_events (
        id, tenant_id, created_by_user_id, project_id, client_id,
        title, description, event_type, location, start_at, end_at, all_day, created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4,
        $5, $6, $7, $8, $9, $10, $11, NOW(), NOW()
      )
      RETURNING *`,
      [
        data.tenantId,
        data.createdByUserId || null,
        data.projectId || null,
        data.clientId || null,
        data.title.trim(),
        data.description ? data.description.trim() : null,
        data.eventType || 'MEETING',
        data.location ? data.location.trim() : null,
        data.startAt,
        data.endAt || null,
        data.allDay !== false,
      ]
    );
    return this.mapCustomEvent(res.rows[0]);
  }

  static async deleteCustomEvent(
    id: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `DELETE FROM calendar_events WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [id, tenantId]
    );
    return res.rows.length > 0;
  }

  // ──────────────────────────────────────────────
  // Personal iCal Feeds (.ics subscriptions)
  // ──────────────────────────────────────────────

  static async findOrCreateFeed(
    tenantId: string,
    userId: string,
    initialToken: string,
    client?: PoolClient
  ): Promise<CalendarFeedRecord> {
    const runner = client ? client.query.bind(client) : query;
    const existing = await runner(
      `SELECT * FROM calendar_feeds WHERE tenant_id = $1 AND user_id = $2 LIMIT 1`,
      [tenantId, userId]
    );
    if (existing.rows[0]) {
      return this.mapFeed(existing.rows[0]);
    }
    const created = await runner(
      `INSERT INTO calendar_feeds (
        id, tenant_id, user_id, token, is_active,
        include_projects, include_tasks, include_invoices, include_maintenance, include_custom,
        created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, TRUE,
        TRUE, TRUE, TRUE, TRUE, TRUE,
        NOW(), NOW()
      )
      ON CONFLICT (tenant_id, user_id) DO UPDATE SET updated_at = NOW()
      RETURNING *`,
      [tenantId, userId, initialToken]
    );
    return this.mapFeed(created.rows[0]);
  }

  static async rotateFeedToken(
    tenantId: string,
    userId: string,
    newToken: string,
    client?: PoolClient
  ): Promise<CalendarFeedRecord> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO calendar_feeds (id, tenant_id, user_id, token, is_active, created_at, updated_at)
       VALUES (gen_random_uuid()::text, $1, $2, $3, TRUE, NOW(), NOW())
       ON CONFLICT (tenant_id, user_id) DO UPDATE
       SET token = EXCLUDED.token, is_active = TRUE, updated_at = NOW()
       RETURNING *`,
      [tenantId, userId, newToken]
    );
    return this.mapFeed(res.rows[0]);
  }

  static async updateFeedPreferences(
    tenantId: string,
    userId: string,
    prefs: {
      isActive?: boolean;
      includeProjects?: boolean;
      includeTasks?: boolean;
      includeInvoices?: boolean;
      includeMaintenance?: boolean;
      includeCustom?: boolean;
    },
    client?: PoolClient
  ): Promise<CalendarFeedRecord | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `UPDATE calendar_feeds
       SET is_active = COALESCE($3, is_active),
           include_projects = COALESCE($4, include_projects),
           include_tasks = COALESCE($5, include_tasks),
           include_invoices = COALESCE($6, include_invoices),
           include_maintenance = COALESCE($7, include_maintenance),
           include_custom = COALESCE($8, include_custom),
           updated_at = NOW()
       WHERE tenant_id = $1 AND user_id = $2
       RETURNING *`,
      [
        tenantId,
        userId,
        prefs.isActive !== undefined ? prefs.isActive : null,
        prefs.includeProjects !== undefined ? prefs.includeProjects : null,
        prefs.includeTasks !== undefined ? prefs.includeTasks : null,
        prefs.includeInvoices !== undefined ? prefs.includeInvoices : null,
        prefs.includeMaintenance !== undefined ? prefs.includeMaintenance : null,
        prefs.includeCustom !== undefined ? prefs.includeCustom : null,
      ]
    );
    return res.rows[0] ? this.mapFeed(res.rows[0]) : null;
  }

  static async findActiveFeedByTokenWithUser(
    token: string,
    client?: PoolClient
  ): Promise<{
    feed: CalendarFeedRecord;
    user: any;
    tenantName: string;
    tenantIsActive: boolean;
  } | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT
        cf.*,
        u.id AS u_id, u.email AS u_email, u.role AS u_role,
        u.project_scope AS u_project_scope, u.permissions AS u_permissions,
        u.is_active AS u_is_active, u.tenant_id AS u_tenant_id,
        t.name AS tenant_name, t.is_active AS tenant_is_active
       FROM calendar_feeds cf
       JOIN users u ON cf.user_id = u.id
       JOIN tenants t ON cf.tenant_id = t.id
       WHERE cf.token = $1 AND cf.is_active = TRUE
       LIMIT 1`,
      [token]
    );
    const row = res.rows[0];
    if (!row || !row.u_is_active) return null;

    let parsedPermissions = row.u_permissions;
    if (typeof parsedPermissions === 'string') {
      try {
        parsedPermissions = JSON.parse(parsedPermissions);
      } catch {
        parsedPermissions = null;
      }
    }

    return {
      feed: this.mapFeed(row),
      user: {
        id: row.u_id,
        email: row.u_email,
        role: row.u_role,
        projectScope: row.u_project_scope,
        permissions: parsedPermissions,
        tenantId: row.u_tenant_id,
        isActive: row.u_is_active,
      },
      tenantName: row.tenant_name || 'Workspace',
      tenantIsActive: Boolean(row.tenant_is_active),
    };
  }

  static async touchFeedAccess(feedId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`UPDATE calendar_feeds SET last_accessed_at = NOW() WHERE id = $1`, [feedId]);
  }

  // ──────────────────────────────────────────────
  // External OAuth Calendar Integrations (Google Calendar)
  // ──────────────────────────────────────────────

  static async findIntegration(
    tenantId: string,
    userId: string,
    provider: string = 'GOOGLE',
    client?: PoolClient
  ): Promise<CalendarIntegrationRecord | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM calendar_integrations
       WHERE tenant_id = $1 AND user_id = $2 AND provider = $3
       LIMIT 1`,
      [tenantId, userId, provider]
    );
    return res.rows[0] ? this.mapIntegration(res.rows[0]) : null;
  }

  static async upsertIntegration(
    data: {
      tenantId: string;
      userId: string;
      provider?: string;
      externalEmail?: string | null;
      externalCalendarId?: string;
      accessTokenEnc: string;
      refreshTokenEnc?: string | null;
      tokenExpiresAt?: Date | null;
      syncEnabled?: boolean;
    },
    client?: PoolClient
  ): Promise<CalendarIntegrationRecord> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO calendar_integrations (
        id, tenant_id, user_id, provider, external_email, external_calendar_id,
        access_token_enc, refresh_token_enc, token_expires_at, sync_enabled,
        created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5,
        $6, $7, $8, $9, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, user_id, provider) DO UPDATE SET
        external_email = COALESCE(EXCLUDED.external_email, calendar_integrations.external_email),
        external_calendar_id = COALESCE(EXCLUDED.external_calendar_id, calendar_integrations.external_calendar_id),
        access_token_enc = EXCLUDED.access_token_enc,
        refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, calendar_integrations.refresh_token_enc),
        token_expires_at = EXCLUDED.token_expires_at,
        sync_enabled = EXCLUDED.sync_enabled,
        updated_at = NOW()
      RETURNING *`,
      [
        data.tenantId,
        data.userId,
        data.provider || 'GOOGLE',
        data.externalEmail || null,
        data.externalCalendarId || 'primary',
        data.accessTokenEnc,
        data.refreshTokenEnc || null,
        data.tokenExpiresAt || null,
        data.syncEnabled !== false,
      ]
    );
    return this.mapIntegration(res.rows[0]);
  }

  static async updateIntegrationTokens(
    id: string,
    accessTokenEnc: string,
    tokenExpiresAt: Date | null,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE calendar_integrations
       SET access_token_enc = $2, token_expires_at = $3, updated_at = NOW()
       WHERE id = $1`,
      [id, accessTokenEnc, tokenExpiresAt]
    );
  }

  static async updateIntegrationSyncStatus(
    id: string,
    status: string,
    errorMessage?: string | null,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE calendar_integrations
       SET last_synced_at = NOW(),
           last_sync_status = $2,
           last_sync_error = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [id, status, errorMessage ? String(errorMessage).slice(0, 500) : null]
    );
  }

  static async deleteIntegration(
    tenantId: string,
    userId: string,
    provider: string = 'GOOGLE',
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `DELETE FROM calendar_integrations WHERE tenant_id = $1 AND user_id = $2 AND provider = $3`,
      [tenantId, userId, provider]
    );
  }

  static async findSyncMap(
    integrationId: string,
    client?: PoolClient
  ): Promise<Map<string, string>> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT source_type, source_id, external_event_id
       FROM calendar_event_sync_map
       WHERE integration_id = $1`,
      [integrationId]
    );
    const map = new Map<string, string>();
    for (const row of res.rows) {
      map.set(`${row.source_type}:${row.source_id}`, row.external_event_id);
    }
    return map;
  }

  static async upsertSyncMapEntry(
    integrationId: string,
    sourceType: string,
    sourceId: string,
    externalEventId: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO calendar_event_sync_map (
        id, integration_id, source_type, source_id, external_event_id, last_synced_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, NOW()
      )
      ON CONFLICT (integration_id, source_type, source_id) DO UPDATE SET
        external_event_id = EXCLUDED.external_event_id,
        last_synced_at = NOW()`,
      [integrationId, sourceType, sourceId, externalEventId]
    );
  }
}

export default CalendarModel;
