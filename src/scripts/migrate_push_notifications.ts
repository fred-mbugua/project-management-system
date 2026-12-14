// ══════════════════════════════════════════════════════════════════════
// Database Migration: in-app & push notifications
//  - user_notifications: per-user notification inbox (bell menu)
//  - push_device_tokens: Firebase Cloud Messaging registration tokens,
//    one row per browser / installed PWA / native device
//  - user_notification_preferences: per-user switches, per-type channel
//    choices and quiet hours
// Idempotent: safe to run on every deploy.
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigratePushNotifications');

export async function runPushNotificationsMigration(): Promise<void> {
  migLogger.info('Running migration: in-app & push notifications...');

  await query(`
    CREATE TABLE IF NOT EXISTS user_notifications (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) REFERENCES tenants(id) ON DELETE CASCADE,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(64) NOT NULL,
      title VARCHAR(255) NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      url TEXT,
      entity_type VARCHAR(64),
      entity_id VARCHAR(64),
      dedupe_key VARCHAR(255),
      in_app BOOLEAN NOT NULL DEFAULT TRUE,
      push_status VARCHAR(20) NOT NULL DEFAULT 'NONE',
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created ON user_notifications (user_id, created_at DESC) WHERE in_app = TRUE`);
  await query(`CREATE INDEX IF NOT EXISTS idx_user_notifications_user_unread ON user_notifications (user_id) WHERE read_at IS NULL AND in_app = TRUE`);
  // Reminder sweeps use the dedupe key so the same reminder is never sent twice,
  // even when several app instances run the same cron.
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_user_notifications_dedupe ON user_notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL`);

  await query(`
    CREATE TABLE IF NOT EXISTS push_device_tokens (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id VARCHAR(64) REFERENCES tenants(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      platform VARCHAR(20) NOT NULL DEFAULT 'web',
      device_label VARCHAR(255),
      user_agent TEXT,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_push_device_tokens_user ON push_device_tokens (user_id)`);

  await query(`
    CREATE TABLE IF NOT EXISTS user_notification_preferences (
      user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      type_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      quiet_hours_start VARCHAR(5) NOT NULL DEFAULT '22:00',
      quiet_hours_end VARCHAR(5) NOT NULL DEFAULT '07:00',
      timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Nairobi',
      muted_until TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  migLogger.info('✅ Notification tables ready');
}

if (require.main === module) {
  runPushNotificationsMigration()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((e) => {
      console.error('Migration failed:', e.message);
      process.exit(1);
    });
}
