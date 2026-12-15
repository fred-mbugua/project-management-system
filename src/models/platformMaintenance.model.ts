// ══════════════════════════════════════════════════════════════════════
// Platform Maintenance Window Model - Raw PostgreSQL Queries
// Platform-wide (not tenant-scoped): managed only by SUPER_ADMIN.
// A window's state is derived from its times, so no cron is needed to
// start or finish it:
//   cancelled_at set           → CANCELLED
//   now < starts_at            → UPCOMING
//   starts_at <= now < ends_at → ACTIVE
//   now >= ends_at             → COMPLETED
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';
import type { AudienceFilters, BroadcastAudience } from './broadcast.model';

export type MaintenanceState = 'UPCOMING' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export interface MaintenanceWindow {
  id: string;
  title: string;
  descriptionHtml: string;
  startsAt: Date;
  endsAt: Date;
  lockWrites: boolean;
  noticeHours: number;
  emailEnabled: boolean;
  emailSubject: string | null;
  emailAudience: BroadcastAudience;
  emailAudienceFilters: AudienceFilters;
  emailRespectUnsubscribes: boolean;
  emailBroadcastId: string | null;
  emailSentAt: Date | null;
  cancelledAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MaintenanceWindowInput {
  title: string;
  descriptionHtml: string;
  startsAt: Date;
  endsAt: Date;
  lockWrites: boolean;
  noticeHours: number;
  emailEnabled: boolean;
  emailSubject: string | null;
  emailAudience: BroadcastAudience;
  emailAudienceFilters: AudienceFilters;
  emailRespectUnsubscribes: boolean;
}

function mapRow(r: any): MaintenanceWindow {
  return {
    id: r.id,
    title: r.title,
    descriptionHtml: r.description_html || '',
    startsAt: new Date(r.starts_at),
    endsAt: new Date(r.ends_at),
    lockWrites: Boolean(r.lock_writes),
    noticeHours: Number(r.notice_hours) || 0,
    emailEnabled: Boolean(r.email_enabled),
    emailSubject: r.email_subject || null,
    emailAudience: r.email_audience,
    emailAudienceFilters: r.email_audience_filters || {},
    emailRespectUnsubscribes: r.email_respect_unsubscribes !== false,
    emailBroadcastId: r.email_broadcast_id || null,
    emailSentAt: r.email_sent_at ? new Date(r.email_sent_at) : null,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at) : null,
    createdBy: r.created_by || null,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  };
}

export function maintenanceState(w: Pick<MaintenanceWindow, 'startsAt' | 'endsAt' | 'cancelledAt'>, now: Date = new Date()): MaintenanceState {
  if (w.cancelledAt) return 'CANCELLED';
  if (now < w.startsAt) return 'UPCOMING';
  if (now < w.endsAt) return 'ACTIVE';
  return 'COMPLETED';
}

export class PlatformMaintenanceModel {
  static async create(input: MaintenanceWindowInput, userId: string | null): Promise<string> {
    const res = await query(
      `INSERT INTO platform_maintenance_windows
         (title, description_html, starts_at, ends_at, lock_writes, notice_hours, email_enabled, email_subject,
          email_audience, email_audience_filters, email_respect_unsubscribes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) RETURNING id`,
      [
        input.title,
        input.descriptionHtml,
        input.startsAt,
        input.endsAt,
        input.lockWrites,
        input.noticeHours,
        input.emailEnabled,
        input.emailSubject,
        input.emailAudience,
        JSON.stringify(input.emailAudienceFilters || {}),
        input.emailRespectUnsubscribes,
        userId,
      ]
    );
    return res.rows[0].id;
  }

  /** Edits are allowed until the window has finished or been cancelled. */
  static async update(id: string, input: MaintenanceWindowInput): Promise<boolean> {
    const res = await query(
      `UPDATE platform_maintenance_windows
          SET title = $2, description_html = $3, starts_at = $4, ends_at = $5, lock_writes = $6, notice_hours = $7,
              email_enabled = $8, email_subject = $9, email_audience = $10, email_audience_filters = $11::jsonb,
              email_respect_unsubscribes = $12, updated_at = NOW()
        WHERE id = $1 AND cancelled_at IS NULL AND ends_at > NOW()`,
      [
        id,
        input.title,
        input.descriptionHtml,
        input.startsAt,
        input.endsAt,
        input.lockWrites,
        input.noticeHours,
        input.emailEnabled,
        input.emailSubject,
        input.emailAudience,
        JSON.stringify(input.emailAudienceFilters || {}),
        input.emailRespectUnsubscribes,
      ]
    );
    return (res.rowCount ?? 0) > 0;
  }

  static async findById(id: string): Promise<MaintenanceWindow | null> {
    const res = await query(`SELECT * FROM platform_maintenance_windows WHERE id = $1`, [id]);
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  static async list(params: { limit: number; offset: number }): Promise<{ rows: MaintenanceWindow[]; total: number }> {
    const countRes = await query(`SELECT COUNT(*)::int AS total FROM platform_maintenance_windows`);
    // Live and upcoming windows first, then history newest first.
    const res = await query(
      `SELECT * FROM platform_maintenance_windows
        ORDER BY (cancelled_at IS NULL AND ends_at > NOW()) DESC,
                 CASE WHEN cancelled_at IS NULL AND ends_at > NOW() THEN starts_at END ASC,
                 starts_at DESC
        LIMIT $1 OFFSET $2`,
      [params.limit, params.offset]
    );
    return { rows: res.rows.map(mapRow), total: countRes.rows[0]?.total || 0 };
  }

  /**
   * Windows that matter to users right now: every active one, plus upcoming
   * ones whose advance-notice period has begun. Soonest first.
   */
  static async findLive(): Promise<MaintenanceWindow[]> {
    const res = await query(
      `SELECT * FROM platform_maintenance_windows
        WHERE cancelled_at IS NULL
          AND ends_at > NOW()
          AND starts_at - make_interval(hours => notice_hours) <= NOW()
        ORDER BY starts_at ASC
        LIMIT 5`
    );
    return res.rows.map(mapRow);
  }

  /** Other live windows that overlap the given period (to warn the admin about double-booking). */
  static async findOverlapping(startsAt: Date, endsAt: Date, excludeId: string | null): Promise<MaintenanceWindow[]> {
    const res = await query(
      `SELECT * FROM platform_maintenance_windows
        WHERE cancelled_at IS NULL AND starts_at < $2 AND ends_at > $1 AND ($3::text IS NULL OR id <> $3)
        ORDER BY starts_at`,
      [startsAt, endsAt, excludeId]
    );
    return res.rows.map(mapRow);
  }

  static async cancel(id: string): Promise<boolean> {
    const res = await query(
      `UPDATE platform_maintenance_windows SET cancelled_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND cancelled_at IS NULL AND ends_at > NOW()`,
      [id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Start an upcoming window immediately. */
  static async startNow(id: string): Promise<boolean> {
    const res = await query(
      `UPDATE platform_maintenance_windows SET starts_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND cancelled_at IS NULL AND starts_at > NOW() AND ends_at > NOW()`,
      [id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Finish an active window early (lifts the banner and any lockdown). */
  static async endNow(id: string): Promise<boolean> {
    const res = await query(
      `UPDATE platform_maintenance_windows SET ends_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND cancelled_at IS NULL AND starts_at <= NOW() AND ends_at > NOW()`,
      [id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Push the end time of a live window back by `minutes`. */
  static async extend(id: string, minutes: number): Promise<boolean> {
    const res = await query(
      `UPDATE platform_maintenance_windows
          SET ends_at = ends_at + make_interval(mins => $2::int), updated_at = NOW()
        WHERE id = $1 AND cancelled_at IS NULL AND ends_at > NOW()`,
      [id, minutes]
    );
    return (res.rowCount ?? 0) > 0;
  }

  static async markEmailQueued(id: string, broadcastId: string): Promise<void> {
    await query(
      `UPDATE platform_maintenance_windows SET email_broadcast_id = $2, email_sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [id, broadcastId]
    );
  }

  /** Only finished or cancelled windows can be removed from the history. */
  static async delete(id: string): Promise<boolean> {
    const res = await query(
      `DELETE FROM platform_maintenance_windows WHERE id = $1 AND (cancelled_at IS NOT NULL OR ends_at <= NOW())`,
      [id]
    );
    return (res.rowCount ?? 0) > 0;
  }
}

export default PlatformMaintenanceModel;
