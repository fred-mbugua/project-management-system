// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration: Platform Maintenance Windows
// Scheduled maintenance set by the platform admin: a WYSIWYG description,
// an in-app banner while it runs (plus optional advance notice), an
// optional lockdown that halts all create/edit/delete actions, and an
// optional email notice sent through the email broadcast pipeline.
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runPlatformMaintenanceMigration(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS platform_maintenance_windows (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      title VARCHAR(200) NOT NULL,
      description_html TEXT NOT NULL DEFAULT '',
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      -- Halt every create / edit / delete action for non-admin users while active
      lock_writes BOOLEAN NOT NULL DEFAULT FALSE,
      -- Hours before the start to show an advance-notice banner (0 = no advance banner)
      notice_hours INTEGER NOT NULL DEFAULT 24 CHECK (notice_hours BETWEEN 0 AND 336),
      -- Email notice: audience settings mirror email broadcasts
      email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      email_subject VARCHAR(250),
      email_audience VARCHAR(30) NOT NULL DEFAULT 'TENANT_OWNERS',
      email_audience_filters JSONB NOT NULL DEFAULT '{}'::jsonb,
      email_respect_unsubscribes BOOLEAN NOT NULL DEFAULT TRUE,
      email_broadcast_id VARCHAR(64) REFERENCES email_broadcasts(id) ON DELETE SET NULL,
      email_sent_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      created_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (ends_at > starts_at)
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_platform_maintenance_live
      ON platform_maintenance_windows (ends_at, starts_at)
      WHERE cancelled_at IS NULL
  `);
}

if (require.main === module) {
  runPlatformMaintenanceMigration()
    .then(async () => {
      console.log('✅ Platform maintenance migration complete');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Platform maintenance migration failed', err);
      await pool.end();
      process.exit(1);
    });
}

export default runPlatformMaintenanceMigration;
