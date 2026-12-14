// ══════════════════════════════════════════════════════════════════════
// Migration: Paystack Saved Payment Cards & Automated Recurring Billing
// Creates PCI-safe tokenized cards table, charge attempts ledger, and
// billing error tracking columns on tenant_subscriptions & platform_payment_settings
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';

export async function runPaystackCardsMigration() {
  console.log('Running Paystack saved cards & automated billing migration...');

  // 1. Add Paystack currency option on platform_payment_settings
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS paystack_currency VARCHAR(10) NOT NULL DEFAULT 'KES'
  `);

  // 2. Add billing failure tracking columns on tenant_subscriptions
  await query(`
    ALTER TABLE tenant_subscriptions
      ADD COLUMN IF NOT EXISTS last_billing_error TEXT,
      ADD COLUMN IF NOT EXISTS last_billing_error_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_auto_charge_attempt_at TIMESTAMPTZ
  `);

  // 3. Create tenant_payment_cards (PCI-DSS compliant: stores ONLY tokenized Paystack authorization_code + masked metadata)
  await query(`
    CREATE TABLE IF NOT EXISTS tenant_payment_cards (
      id VARCHAR(64) PRIMARY KEY,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      provider VARCHAR(30) NOT NULL DEFAULT 'PAYSTACK',
      authorization_code VARCHAR(160) NOT NULL,
      card_signature VARCHAR(160),
      customer_email VARCHAR(255) NOT NULL,
      customer_code VARCHAR(120),
      card_brand VARCHAR(40) NOT NULL DEFAULT 'card',
      card_type VARCHAR(60),
      last4 VARCHAR(8) NOT NULL,
      bin VARCHAR(16),
      exp_month VARCHAR(4) NOT NULL,
      exp_year VARCHAR(8) NOT NULL,
      bank VARCHAR(120),
      country_code VARCHAR(10),
      account_name VARCHAR(160),
      reusable BOOLEAN NOT NULL DEFAULT TRUE,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      last_charged_at TIMESTAMPTZ,
      last_error TEXT,
      last_error_at TIMESTAMPTZ,
      consecutive_failures INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_tenant_payment_cards_tenant_active
      ON tenant_payment_cards (tenant_id, is_active, is_default DESC, created_at DESC)
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_payment_cards_active_auth
      ON tenant_payment_cards (tenant_id, authorization_code)
      WHERE is_active = TRUE
  `);

  // 4. Create subscription_card_charge_attempts ledger (visible to tenants when charges fail or succeed)
  await query(`
    CREATE TABLE IF NOT EXISTS subscription_card_charge_attempts (
      id VARCHAR(64) PRIMARY KEY,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      subscription_invoice_id VARCHAR(64) REFERENCES subscription_invoices(id) ON DELETE SET NULL,
      card_id VARCHAR(64) REFERENCES tenant_payment_cards(id) ON DELETE SET NULL,
      provider VARCHAR(30) NOT NULL DEFAULT 'PAYSTACK',
      reference VARCHAR(120) UNIQUE NOT NULL,
      charge_type VARCHAR(30) NOT NULL DEFAULT 'CHECKOUT',
      amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      currency VARCHAR(10) NOT NULL DEFAULT 'KES',
      status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      gateway_response TEXT,
      error_message TEXT,
      card_brand VARCHAR(40),
      card_last4 VARCHAR(8),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_sub_card_attempts_tenant_created
      ON subscription_card_charge_attempts (tenant_id, created_at DESC)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_sub_card_attempts_invoice
      ON subscription_card_charge_attempts (subscription_invoice_id)
  `);

  console.log('✅ Paystack saved cards & automated billing migration complete.');
}

if (require.main === module) {
  runPaystackCardsMigration()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}
