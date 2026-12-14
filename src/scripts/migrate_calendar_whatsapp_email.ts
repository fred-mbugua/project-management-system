// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration:
//  1. Platform-level Email (SMTP) & WhatsApp Cloud API config + PAYG quotas
//  2. Subscription Plan monthly free Platform Email & WhatsApp quotas
//  3. Tenant Email (Platform vs Custom SMTP) & WhatsApp API config
//  4. Maintenance schedule auto_send_whatsapp & invoice reminder tracking
//  5. Notification usage ledger (quota enforcement & delivery logs)
//  6. Calendar custom events, iCal feeds, Google Calendar OAuth & sync map
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runCalendarWhatsappEmailMigration(): Promise<void> {
  // 1. Platform Payment & Integration Settings: Platform Email (SMTP) & WhatsApp Cloud API
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS platform_email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS platform_smtp_host VARCHAR(255),
      ADD COLUMN IF NOT EXISTS platform_smtp_port INTEGER DEFAULT 587,
      ADD COLUMN IF NOT EXISTS platform_smtp_secure BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS platform_smtp_user VARCHAR(255),
      ADD COLUMN IF NOT EXISTS platform_smtp_pass_enc TEXT,
      ADD COLUMN IF NOT EXISTS platform_smtp_from_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS platform_smtp_from_email VARCHAR(255),
      ADD COLUMN IF NOT EXISTS platform_whatsapp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS platform_whatsapp_phone_number_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS platform_whatsapp_business_account_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS platform_whatsapp_access_token_enc TEXT,
      ADD COLUMN IF NOT EXISTS platform_whatsapp_api_version VARCHAR(20) NOT NULL DEFAULT 'v21.0',
      ADD COLUMN IF NOT EXISTS platform_whatsapp_template_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS platform_whatsapp_template_lang VARCHAR(20) NOT NULL DEFAULT 'en',
      ADD COLUMN IF NOT EXISTS pay_per_doc_free_emails INTEGER NOT NULL DEFAULT 5,
      ADD COLUMN IF NOT EXISTS pay_per_doc_free_whatsapp INTEGER NOT NULL DEFAULT 0
  `);

  // 2. Subscription Plans: Per-package free platform notification quotas
  await query(`
    ALTER TABLE subscription_plans
      ADD COLUMN IF NOT EXISTS free_platform_emails_per_month INTEGER,
      ADD COLUMN IF NOT EXISTS free_platform_whatsapp_per_month INTEGER
  `);

  // Backfill sensible tier defaults only where NULL so admin edits are preserved
  await query(`
    UPDATE subscription_plans
    SET
      free_platform_emails_per_month = CASE tier
        WHEN 'ENTERPRISE' THEN 1000
        WHEN 'PROFESSIONAL' THEN 250
        ELSE 50
      END
    WHERE free_platform_emails_per_month IS NULL
  `);

  await query(`
    UPDATE subscription_plans
    SET
      free_platform_whatsapp_per_month = CASE tier
        WHEN 'ENTERPRISE' THEN 500
        WHEN 'PROFESSIONAL' THEN 100
        ELSE 20
      END
    WHERE free_platform_whatsapp_per_month IS NULL
  `);

  await query(`
    ALTER TABLE subscription_plans
      ALTER COLUMN free_platform_emails_per_month SET DEFAULT 50,
      ALTER COLUMN free_platform_emails_per_month SET NOT NULL,
      ALTER COLUMN free_platform_whatsapp_per_month SET DEFAULT 20,
      ALTER COLUMN free_platform_whatsapp_per_month SET NOT NULL
  `);

  // 3. Tenants: Email (Platform vs Custom SMTP) & WhatsApp Cloud API settings
  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS email_provider_mode VARCHAR(30) NOT NULL DEFAULT 'PLATFORM',
      ADD COLUMN IF NOT EXISTS custom_smtp_host VARCHAR(255),
      ADD COLUMN IF NOT EXISTS custom_smtp_port INTEGER DEFAULT 587,
      ADD COLUMN IF NOT EXISTS custom_smtp_secure BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS custom_smtp_user VARCHAR(255),
      ADD COLUMN IF NOT EXISTS custom_smtp_pass_enc TEXT,
      ADD COLUMN IF NOT EXISTS custom_smtp_from_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS custom_smtp_from_email VARCHAR(255),
      ADD COLUMN IF NOT EXISTS custom_smtp_reply_to VARCHAR(255),
      ADD COLUMN IF NOT EXISTS whatsapp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS whatsapp_provider_mode VARCHAR(30) NOT NULL DEFAULT 'PLATFORM',
      ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS whatsapp_business_account_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS whatsapp_access_token_enc TEXT,
      ADD COLUMN IF NOT EXISTS whatsapp_api_version VARCHAR(20) NOT NULL DEFAULT 'v21.0',
      ADD COLUMN IF NOT EXISTS whatsapp_template_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS whatsapp_template_lang VARCHAR(20) NOT NULL DEFAULT 'en',
      ADD COLUMN IF NOT EXISTS whatsapp_auto_invoice_reminders BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS whatsapp_payment_receipts BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS whatsapp_reminder_note TEXT
  `);

  // 4. Maintenance Schedules & Invoices: WhatsApp auto-send & reminder tracking
  await query(`
    ALTER TABLE maintenance_schedules
      ADD COLUMN IF NOT EXISTS auto_send_whatsapp BOOLEAN NOT NULL DEFAULT TRUE
  `);

  await query(`
    ALTER TABLE invoices
      ADD COLUMN IF NOT EXISTS last_reminder_sent_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0
  `);

  // 5. Notification Usage Logs (Quota accounting & delivery telemetry)
  await query(`
    CREATE TABLE IF NOT EXISTS notification_usage_logs (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      channel VARCHAR(20) NOT NULL,
      provider_mode VARCHAR(30) NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      recipient VARCHAR(255) NOT NULL,
      entity_type VARCHAR(40),
      entity_id VARCHAR(64),
      status VARCHAR(25) NOT NULL,
      provider_message_id VARCHAR(255),
      error_message TEXT,
      usage_month VARCHAR(7) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_notif_usage_quota
    ON notification_usage_logs (tenant_id, channel, provider_mode, status, usage_month)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_notif_usage_tenant_created
    ON notification_usage_logs (tenant_id, created_at DESC)
  `);

  // 6. Calendar Custom Events
  await query(`
    CREATE TABLE IF NOT EXISTS calendar_events (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      created_by_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      project_id VARCHAR(64) REFERENCES projects(id) ON DELETE SET NULL,
      client_id VARCHAR(64) REFERENCES clients(id) ON DELETE SET NULL,
      title VARCHAR(255) NOT NULL,
      description TEXT,
      event_type VARCHAR(30) NOT NULL DEFAULT 'MEETING',
      location VARCHAR(255),
      start_at TIMESTAMPTZ NOT NULL,
      end_at TIMESTAMPTZ,
      all_day BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_calendar_events_tenant_start
    ON calendar_events (tenant_id, start_at)
  `);

  // 7. Personal Revocable iCal Feeds (.ics subscriptions)
  await query(`
    CREATE TABLE IF NOT EXISTS calendar_feeds (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token VARCHAR(128) NOT NULL UNIQUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      include_projects BOOLEAN NOT NULL DEFAULT TRUE,
      include_tasks BOOLEAN NOT NULL DEFAULT TRUE,
      include_invoices BOOLEAN NOT NULL DEFAULT TRUE,
      include_maintenance BOOLEAN NOT NULL DEFAULT TRUE,
      include_custom BOOLEAN NOT NULL DEFAULT TRUE,
      last_accessed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, user_id)
    )
  `);

  // 8. External Calendar OAuth Integrations (Google Calendar)
  await query(`
    CREATE TABLE IF NOT EXISTS calendar_integrations (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider VARCHAR(30) NOT NULL DEFAULT 'GOOGLE',
      external_email VARCHAR(255),
      external_calendar_id VARCHAR(255) NOT NULL DEFAULT 'primary',
      access_token_enc TEXT NOT NULL,
      refresh_token_enc TEXT,
      token_expires_at TIMESTAMPTZ,
      sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      last_synced_at TIMESTAMPTZ,
      last_sync_status VARCHAR(30),
      last_sync_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, user_id, provider)
    )
  `);

  // 9. Sync Map (prevents duplicate Google Calendar events on re-sync)
  await query(`
    CREATE TABLE IF NOT EXISTS calendar_event_sync_map (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      integration_id VARCHAR(64) NOT NULL REFERENCES calendar_integrations(id) ON DELETE CASCADE,
      source_type VARCHAR(30) NOT NULL,
      source_id VARCHAR(64) NOT NULL,
      external_event_id VARCHAR(255) NOT NULL,
      last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (integration_id, source_type, source_id)
    )
  `);
}

if (require.main === module) {
  runCalendarWhatsappEmailMigration()
    .then(async () => {
      console.log('Calendar, WhatsApp, and Email migration completed successfully.');
      if (pool && pool.end) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Calendar, WhatsApp, and Email migration failed:', err);
      if (pool && pool.end) await pool.end();
      process.exit(1);
    });
}
