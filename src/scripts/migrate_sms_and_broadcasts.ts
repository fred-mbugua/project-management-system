// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration: SMS Messaging & Platform Email Broadcasts
//  1. Platform SMS settings (paid platform SMS, price per SMS >= KES 1)
//  2. Platform SMS provider credentials (Africa's Talking, TextSMS,
//     Mobile Sasa, Twilio, Generic HTTP) with per-provider enable toggle
//  3. Tenant SMS settings (own credentials or paid platform SMS + consent)
//  4. SMS message ledger (durable outbox, delivery status & billing)
//  5. SMS charges on subscription invoices & document unlock payments
//  6. Email broadcasts (campaigns, recipients, clicks, unsubscribes)
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runSmsAndBroadcastsMigration(): Promise<void> {
  // 1. Platform SMS settings: single row
  await query(`
    CREATE TABLE IF NOT EXISTS platform_sms_settings (
      id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      platform_sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      default_provider VARCHAR(40),
      price_per_sms NUMERIC(10, 2) NOT NULL DEFAULT 1.00 CHECK (price_per_sms >= 1),
      pricing_version INTEGER NOT NULL DEFAULT 1,
      max_unbilled_amount NUMERIC(12, 2) NOT NULL DEFAULT 5000,
      max_segments_per_message INTEGER NOT NULL DEFAULT 4,
      updated_by VARCHAR(64),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`INSERT INTO platform_sms_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);

  // 2. Platform-level provider credentials (secrets stored encrypted as one JSON blob)
  await query(`
    CREATE TABLE IF NOT EXISTS platform_sms_providers (
      provider VARCHAR(40) PRIMARY KEY,
      is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      secrets_enc TEXT,
      last_test_at TIMESTAMPTZ,
      last_test_ok BOOLEAN,
      last_test_message TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // 3. Tenant SMS settings
  await query(`
    CREATE TABLE IF NOT EXISTS tenant_sms_settings (
      tenant_id VARCHAR(64) PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      provider_mode VARCHAR(20) NOT NULL DEFAULT 'TENANT_CUSTOM'
        CHECK (provider_mode IN ('PLATFORM', 'TENANT_CUSTOM')),
      provider VARCHAR(40),
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      secrets_enc TEXT,
      auto_invoice_reminders BOOLEAN NOT NULL DEFAULT TRUE,
      payment_receipts BOOLEAN NOT NULL DEFAULT FALSE,
      platform_consent_at TIMESTAMPTZ,
      platform_consent_by VARCHAR(64),
      platform_consent_price NUMERIC(10, 2),
      platform_consent_version INTEGER,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // 4. SMS ledger: every SMS is written here before it is queued, so nothing is lost
  await query(`
    CREATE TABLE IF NOT EXISTS sms_messages (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) REFERENCES tenants(id) ON DELETE CASCADE,
      provider_mode VARCHAR(20) NOT NULL,
      provider VARCHAR(40),
      recipient VARCHAR(20) NOT NULL,
      message TEXT NOT NULL,
      segments INTEGER NOT NULL DEFAULT 1,
      encoding VARCHAR(10) NOT NULL DEFAULT 'GSM7',
      event_type VARCHAR(60) NOT NULL,
      entity_type VARCHAR(40),
      entity_id VARCHAR(64),
      status VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
      attempts INTEGER NOT NULL DEFAULT 0,
      provider_message_id VARCHAR(255),
      error_message TEXT,
      billable BOOLEAN NOT NULL DEFAULT FALSE,
      unit_price NUMERIC(10, 2) NOT NULL DEFAULT 0,
      cost NUMERIC(12, 2) NOT NULL DEFAULT 0,
      currency VARCHAR(3) NOT NULL DEFAULT 'KES',
      billing_status VARCHAR(20) NOT NULL DEFAULT 'NOT_BILLABLE',
      billing_ref VARCHAR(150),
      billed_invoice_id VARCHAR(64),
      billed_at TIMESTAMPTZ,
      consent_user_id VARCHAR(64),
      requested_by_user_id VARCHAR(64),
      usage_month VARCHAR(7) NOT NULL,
      sent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_messages_tenant_created ON sms_messages(tenant_id, created_at DESC)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_messages_status ON sms_messages(status, updated_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_messages_billing ON sms_messages(tenant_id, billing_status) WHERE billable = TRUE`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_messages_billing_ref ON sms_messages(billing_ref) WHERE billing_ref IS NOT NULL`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sms_messages_month ON sms_messages(usage_month)`);

  // 5. SMS charges carried on platform invoices
  await query(`
    ALTER TABLE subscription_invoices
      ADD COLUMN IF NOT EXISTS sms_charges_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS sms_charges_count INTEGER NOT NULL DEFAULT 0
  `);
  await query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'document_unlock_payments') THEN
        ALTER TABLE document_unlock_payments
          ADD COLUMN IF NOT EXISTS sms_charges_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
      END IF;
    END $$;
  `);

  // 6. Email broadcasts
  await query(`
    CREATE TABLE IF NOT EXISTS email_broadcasts (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      name VARCHAR(200) NOT NULL,
      subject VARCHAR(250) NOT NULL,
      preheader VARCHAR(250),
      category VARCHAR(30) NOT NULL DEFAULT 'ANNOUNCEMENT',
      html_body TEXT NOT NULL DEFAULT '',
      audience VARCHAR(30) NOT NULL DEFAULT 'TENANT_ADMINS',
      audience_filters JSONB NOT NULL DEFAULT '{}'::jsonb,
      respect_unsubscribes BOOLEAN NOT NULL DEFAULT TRUE,
      from_name VARCHAR(150),
      reply_to VARCHAR(255),
      status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
      scheduled_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      total_recipients INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      created_by VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_email_broadcasts_status ON email_broadcasts(status, scheduled_at)`);

  await query(`
    CREATE TABLE IF NOT EXISTS email_broadcast_recipients (
      id BIGSERIAL PRIMARY KEY,
      broadcast_id VARCHAR(64) NOT NULL REFERENCES email_broadcasts(id) ON DELETE CASCADE,
      user_id VARCHAR(64),
      tenant_id VARCHAR(64),
      email VARCHAR(255) NOT NULL,
      first_name VARCHAR(100),
      token VARCHAR(64) NOT NULL UNIQUE,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      locked_at TIMESTAMPTZ,
      sent_at TIMESTAMPTZ,
      opened_at TIMESTAMPTZ,
      open_count INTEGER NOT NULL DEFAULT 0,
      clicked_at TIMESTAMPTZ,
      click_count INTEGER NOT NULL DEFAULT 0,
      unsubscribed_at TIMESTAMPTZ,
      UNIQUE (broadcast_id, email)
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_status ON email_broadcast_recipients(broadcast_id, status)`);

  await query(`
    CREATE TABLE IF NOT EXISTS email_broadcast_clicks (
      id BIGSERIAL PRIMARY KEY,
      broadcast_id VARCHAR(64) NOT NULL REFERENCES email_broadcasts(id) ON DELETE CASCADE,
      recipient_id BIGINT NOT NULL REFERENCES email_broadcast_recipients(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_broadcast_clicks_broadcast ON email_broadcast_clicks(broadcast_id)`);

  await query(`
    CREATE TABLE IF NOT EXISTS email_unsubscribes (
      email VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(64),
      source_broadcast_id VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

if (require.main === module) {
  runSmsAndBroadcastsMigration()
    .then(async () => {
      console.log('✅ SMS & email broadcast migration complete');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ SMS & email broadcast migration failed', err);
      await pool.end();
      process.exit(1);
    });
}

export default runSmsAndBroadcastsMigration;
