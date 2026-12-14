// ══════════════════════════════════════════════════════════════════════
// Durable PostgreSQL Job Queue
//  - enqueue() is a single INSERT (optionally inside the caller's
//    transaction) plus a NOTIFY that wakes idle workers instantly
//  - workers claim batches with FOR UPDATE SKIP LOCKED, so any number of
//    worker processes can drain the same queue without contention
//  - running jobs heartbeat; jobs of a crashed worker are reclaimed
//  - failures retry with exponential backoff + jitter, then park as FAILED
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import logger from '../utils/logger';
import { JOB_POLICIES, JobName, JobPayloads, QueueName } from './jobTypes';
import { ensureBackgroundJobsSchema } from '../scripts/migrate_background_jobs';

const queueLogger = logger.child('JobQueue');

export const JOB_NOTIFY_CHANNEL = 'background_jobs';

/** A RUNNING job whose heartbeat is older than this is treated as abandoned. */
export const STALE_LOCK_SECONDS = 120;

const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_ERROR_LENGTH = 2000;

export interface EnqueueOptions {
  /** Delay before the job becomes runnable, in milliseconds. */
  delayMs?: number;
  runAt?: Date;
  /** While a job with this key is pending/running, identical enqueues are ignored. */
  dedupeKey?: string;
  priority?: number;
  maxAttempts?: number;
  /** Enqueue inside an open transaction: the job only exists if the transaction commits. */
  client?: PoolClient;
}

export interface JobRow<N extends JobName = JobName> {
  id: string;
  queue: QueueName;
  name: N;
  payload: JobPayloads[N];
  attempts: number;
  maxAttempts: number;
  createdAt: Date;
}

function mapJob(row: any): JobRow {
  return {
    id: String(row.id),
    queue: row.queue,
    name: row.name,
    payload: row.payload || {},
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    createdAt: row.created_at,
  };
}

/** Exponential backoff: 15s, 30s, 1m, 2m … capped at 1h, with ±20% jitter. */
export function computeBackoffMs(attempt: number): number {
  const base = 15_000 * Math.pow(2, Math.max(0, attempt - 1));
  const capped = Math.min(base, 60 * 60 * 1000);
  const jitter = capped * 0.2 * (Math.random() * 2 - 1);
  return Math.round(capped + jitter);
}

export const JobQueue = {
  /**
   * Add a job. Returns the job id, or null when an identical live job (same dedupeKey) exists.
   * Never call this with secrets in the payload: payloads are stored in plain JSON.
   */
  async enqueue<N extends JobName>(name: N, payload: JobPayloads[N], options: EnqueueOptions = {}): Promise<string | null> {
    const policy = JOB_POLICIES[name];
    if (!policy) throw new Error(`Unknown job type: ${String(name)}`);

    const json = JSON.stringify(payload ?? {});
    if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) {
      throw new Error(`Job payload for ${String(name)} exceeds ${MAX_PAYLOAD_BYTES} bytes`);
    }

    const runAt = options.runAt || (options.delayMs ? new Date(Date.now() + options.delayMs) : null);
    const params = [
      policy.queue,
      name,
      json,
      options.priority ?? policy.priority ?? 0,
      options.maxAttempts ?? policy.maxAttempts,
      runAt,
      options.dedupeKey || null,
    ];
    // The NOTIFY is transactional: when enqueued inside a transaction, workers
    // are only woken once the job row is committed and visible.
    const sql = `
      WITH ins AS (
        INSERT INTO background_jobs (queue, name, payload, priority, max_attempts, run_at, dedupe_key)
        VALUES ($1, $2, $3::jsonb, $4, $5, COALESCE($6::timestamptz, NOW()), $7)
        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'RUNNING')
        DO NOTHING
        RETURNING id
      )
      SELECT id, pg_notify('${JOB_NOTIFY_CHANNEL}', $1) FROM ins`;

    const runner = options.client ? options.client.query.bind(options.client) : query;
    try {
      const res = await runner(sql, params);
      return res.rows[0] ? String(res.rows[0].id) : null;
    } catch (err: any) {
      // First deploy before migrations ran: create the tables and retry once.
      if (!options.client && err?.code === '42P01') {
        await ensureBackgroundJobsSchema();
        const res = await query(sql, params);
        return res.rows[0] ? String(res.rows[0].id) : null;
      }
      throw err;
    }
  },

  /**
   * Fire-and-forget enqueue for business code that must never fail because of the queue.
   * Errors are logged, not thrown.
   */
  dispatch<N extends JobName>(name: N, payload: JobPayloads[N], options: EnqueueOptions = {}): void {
    this.enqueue(name, payload, options).catch((err) => {
      queueLogger.error('Failed to enqueue background job', { job: name, error: err?.message });
    });
  },

  /** Atomically claim up to `limit` runnable jobs from one queue. */
  async claim(queue: QueueName, limit: number, workerId: string): Promise<JobRow[]> {
    if (limit <= 0) return [];
    const res = await query(
      `WITH next AS (
         SELECT id FROM background_jobs
          WHERE status = 'PENDING' AND queue = $1 AND run_at <= NOW()
          ORDER BY priority DESC, run_at ASC
          LIMIT $2
          FOR UPDATE SKIP LOCKED
       )
       UPDATE background_jobs j
          SET status = 'RUNNING', locked_at = NOW(), locked_by = $3, attempts = j.attempts + 1
         FROM next
        WHERE j.id = next.id
       RETURNING j.id, j.queue, j.name, j.payload, j.attempts, j.max_attempts, j.created_at`,
      [queue, limit, workerId]
    );
    return res.rows.map(mapJob);
  },

  /** Successful jobs are deleted straight away to keep the hot table small. */
  async complete(jobId: string): Promise<void> {
    await query(`DELETE FROM background_jobs WHERE id = $1`, [jobId]);
  },

  /** Record a failure: reschedule with backoff, or park as FAILED when out of attempts. */
  async fail(job: JobRow, error: unknown, permanent = false): Promise<'RETRY' | 'FAILED'> {
    const message = String((error as any)?.stack || (error as any)?.message || error).slice(0, MAX_ERROR_LENGTH);
    if (!permanent && job.attempts < job.maxAttempts) {
      const delayMs = computeBackoffMs(job.attempts);
      await query(
        `UPDATE background_jobs
            SET status = 'PENDING', locked_at = NULL, locked_by = NULL, last_error = $2,
                run_at = NOW() + ($3::int * INTERVAL '1 millisecond')
          WHERE id = $1`,
        [job.id, message, delayMs]
      );
      return 'RETRY';
    }
    await query(
      `UPDATE background_jobs
          SET status = 'FAILED', locked_at = NULL, last_error = $2, finished_at = NOW(), dedupe_key = NULL
        WHERE id = $1`,
      [job.id, message]
    );
    return 'FAILED';
  },

  /** Keep the lock fresh for jobs this worker is still running. */
  async heartbeat(jobIds: string[], workerId: string): Promise<void> {
    if (!jobIds.length) return;
    await query(
      `UPDATE background_jobs SET locked_at = NOW()
        WHERE id = ANY($1::bigint[]) AND status = 'RUNNING' AND locked_by = $2`,
      [jobIds, workerId]
    );
  },

  /** Return jobs whose worker died (stale heartbeat) to the queue, or fail them when out of attempts. */
  async reclaimStale(): Promise<number> {
    const res = await query(
      `UPDATE background_jobs
          SET status = CASE WHEN attempts < max_attempts THEN 'PENDING' ELSE 'FAILED' END,
              finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE NOW() END,
              dedupe_key = CASE WHEN attempts < max_attempts THEN dedupe_key ELSE NULL END,
              last_error = COALESCE(last_error, '') || ' [worker ' || COALESCE(locked_by, '?') || ' stopped responding]',
              locked_at = NULL, locked_by = NULL, run_at = NOW()
        WHERE status = 'RUNNING' AND locked_at < NOW() - ($1::int * INTERVAL '1 second')`,
      [STALE_LOCK_SECONDS]
    );
    return res.rowCount || 0;
  },

  /** Delete old FAILED jobs, scheduler slots and expired rate-limit buckets in bounded batches. */
  async housekeeping(failedRetentionDays = 30): Promise<{ failed: number; slots: number; buckets: number }> {
    const failed = await query(
      `DELETE FROM background_jobs WHERE id IN (
         SELECT id FROM background_jobs
          WHERE status = 'FAILED' AND finished_at < NOW() - ($1::int * INTERVAL '1 day')
          LIMIT 50000)`,
      [failedRetentionDays]
    );
    const slots = await query(`DELETE FROM scheduled_job_runs WHERE slot < NOW() - INTERVAL '14 days'`);
    const buckets = await query(`DELETE FROM rate_limit_buckets WHERE reset_at < NOW() - INTERVAL '1 hour'`);
    return { failed: failed.rowCount || 0, slots: slots.rowCount || 0, buckets: buckets.rowCount || 0 };
  },

  /** Per-queue counts for monitoring. */
  async stats(): Promise<Array<{ queue: string; status: string; count: number; oldest: Date | null }>> {
    const res = await query(
      `SELECT queue, status, COUNT(*)::int AS count, MIN(run_at) AS oldest
         FROM background_jobs GROUP BY queue, status ORDER BY queue, status`
    );
    return res.rows;
  },

  async listFailed(limit = 50): Promise<any[]> {
    const res = await query(
      `SELECT id, queue, name, attempts, max_attempts, last_error, created_at, finished_at
         FROM background_jobs WHERE status = 'FAILED'
        ORDER BY finished_at DESC NULLS LAST LIMIT $1`,
      [Math.min(Math.max(1, limit), 500)]
    );
    return res.rows.map((r) => ({ ...r, id: String(r.id), last_error: String(r.last_error || '').split('\n')[0] }));
  },

  /** Put FAILED jobs back on the queue (all, or one id). */
  async retryFailed(jobId?: string): Promise<number> {
    const res = jobId
      ? await query(
          `UPDATE background_jobs SET status = 'PENDING', attempts = 0, run_at = NOW(), finished_at = NULL
            WHERE status = 'FAILED' AND id = $1`,
          [jobId]
        )
      : await query(
          `UPDATE background_jobs SET status = 'PENDING', attempts = 0, run_at = NOW(), finished_at = NULL
            WHERE status = 'FAILED'`
        );
    if (res.rowCount) await query(`SELECT pg_notify('${JOB_NOTIFY_CHANNEL}', 'all')`);
    return res.rowCount || 0;
  },
};

export default JobQueue;
