// ══════════════════════════════════════════════════════════════════════
// Database Migration: background job queue, scheduler slots, rate limits
//  - background_jobs: durable job queue consumed by the worker process
//    (claimed with FOR UPDATE SKIP LOCKED, woken with LISTEN/NOTIFY)
//  - scheduled_job_runs: one row per cron slot, so a scheduled task runs
//    once even when several worker instances are alive
//  - rate_limit_buckets: fixed-window counters shared by every app
//    instance (login, registration, outbound messaging, payments)
// Idempotent and safe to run concurrently from several processes.
// ══════════════════════════════════════════════════════════════════════

import { withTransaction, pool } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigrateBackgroundJobs');

// Arbitrary constant so concurrent boots (cluster mode) serialize the DDL below.
const SCHEMA_LOCK_KEY = 7_204_311_905;

let ensured: Promise<void> | null = null;

export async function runBackgroundJobsMigration(): Promise<void> {
  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS background_jobs (
        id BIGSERIAL PRIMARY KEY,
        queue VARCHAR(32) NOT NULL,
        name VARCHAR(100) NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
        priority SMALLINT NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        locked_at TIMESTAMPTZ,
        locked_by VARCHAR(128),
        dedupe_key VARCHAR(255),
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ
      )
    `);
    // Hot path: the claim query only ever scans pending rows of one queue in run order.
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_background_jobs_claim
         ON background_jobs (queue, priority DESC, run_at) WHERE status = 'PENDING'`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_background_jobs_running
         ON background_jobs (locked_at) WHERE status = 'RUNNING'`
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_background_jobs_failed
         ON background_jobs (finished_at) WHERE status = 'FAILED'`
    );
    // Idempotency: at most one live job per dedupe key.
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_background_jobs_dedupe
         ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'RUNNING')`
    );
    // High-churn table: vacuum it far more eagerly than the default 20% threshold.
    await client.query(
      `ALTER TABLE background_jobs SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02)`
    );

    await client.query(`
      CREATE TABLE IF NOT EXISTS scheduled_job_runs (
        task VARCHAR(100) NOT NULL,
        slot TIMESTAMPTZ NOT NULL,
        claimed_by VARCHAR(128),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (task, slot)
      )
    `);

    // UNLOGGED: counters are disposable, so skip WAL for speed.
    await client.query(`
      CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit_buckets (
        key VARCHAR(128) PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        reset_at TIMESTAMPTZ NOT NULL
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset ON rate_limit_buckets (reset_at)`);
  });
  migLogger.info('Background job queue & rate limit tables ready');
}

/** Runs the migration once per process; later calls reuse the same promise. */
export function ensureBackgroundJobsSchema(): Promise<void> {
  if (!ensured) {
    ensured = runBackgroundJobsMigration().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

if (require.main === module) {
  runBackgroundJobsMigration()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((err) => {
      migLogger.error('Migration failed', { error: err?.message });
      process.exit(1);
    });
}
