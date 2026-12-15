// ══════════════════════════════════════════════════════════════════════
// Platform health model - read-only diagnostics queries used by
// PlatformHealthService (System health panel on /admin/maintenance).
// ══════════════════════════════════════════════════════════════════════
import { pool, query } from '../config/database';

export interface DbStats { version: string; sizeBytes: number; used: number; max: number }
export interface QueueStats {
  pending: number;
  running: number;
  failedTotal: number;
  failed24h: number;
  oldestPendingSec: number | null;
  schedulerLastTickSec: number | null;
}

const toNum = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const PlatformHealthModel = {
  /** pg Pool counters for this process. */
  poolStats(): { total: number; idle: number; waiting: number } {
    return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
  },

  async ping(): Promise<void> {
    await query('SELECT 1');
  },

  async dbStats(): Promise<DbStats> {
    const r = (
      await query(
        `SELECT current_setting('server_version') AS version,
                pg_database_size(current_database())::bigint AS size,
                (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS used,
                current_setting('max_connections')::int AS max`
      )
    ).rows[0];
    return { version: r.version, sizeBytes: Number(r.size), used: Number(r.used), max: Number(r.max) };
  },

  async queueStats(): Promise<QueueStats> {
    const r = (
      await query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running,
           COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed_total,
           COUNT(*) FILTER (WHERE status = 'FAILED' AND finished_at > NOW() - INTERVAL '24 hours')::int AS failed_24h,
           EXTRACT(EPOCH FROM NOW() - MIN(run_at) FILTER (WHERE status = 'PENDING' AND run_at <= NOW()))::int AS oldest_pending,
           (SELECT EXTRACT(EPOCH FROM NOW() - MAX(slot))::int FROM scheduled_job_runs) AS last_tick
         FROM background_jobs`
      )
    ).rows[0];
    return {
      pending: Number(r.pending),
      running: Number(r.running),
      failedTotal: Number(r.failed_total),
      failed24h: Number(r.failed_24h),
      oldestPendingSec: toNum(r.oldest_pending),
      schedulerLastTickSec: toNum(r.last_tick),
    };
  },

  async smsLast24h(): Promise<{ failed: number; total: number }> {
    const r = (
      await query(
        `SELECT COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed, COUNT(*)::int AS total
           FROM sms_messages WHERE created_at > NOW() - INTERVAL '24 hours'`
      )
    ).rows[0];
    return { failed: Number(r.failed), total: Number(r.total) };
  },

  async etimsLast7d(): Promise<{ failed: number; pending: number }> {
    const r = (
      await query(
        `SELECT COUNT(*) FILTER (WHERE etims_status = 'FAILED')::int AS failed,
                COUNT(*) FILTER (WHERE etims_status IN ('PENDING', 'SENDING'))::int AS pending
           FROM invoices WHERE etims_status IS NOT NULL AND updated_at > NOW() - INTERVAL '7 days'`
      )
    ).rows[0];
    return { failed: Number(r.failed), pending: Number(r.pending) };
  },
};

export default PlatformHealthModel;
