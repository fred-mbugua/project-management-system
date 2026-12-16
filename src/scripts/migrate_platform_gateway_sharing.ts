// ══════════════════════════════════════════════════════════════════════
// Database Migration: shared platform payment channels
//
// - tenant_platform_gateway_grants: which tenants a platform admin has allowed to
//   collect through the platform's own gateway accounts, per channel.
// - tenants.card_source / tenants.mpesa_stk_source: the tenant's own choice per
//   channel (their own account, the platform's account when allowed, or off).
// - tenants.paystack_webhook_token: secret path segment of the tenant's own
//   Paystack webhook URL.
// - platform_collected_payments: ledger of every payment the platform collected on
//   a tenant's behalf, so it can be reported, exported and paid out.
// Idempotent.
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigratePlatformGatewaySharing');

export async function runPlatformGatewaySharingMigration(): Promise<void> {
  migLogger.info('Running migration: shared platform payment channels...');

  await query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS card_source VARCHAR(16) NOT NULL DEFAULT 'OWN'`);
  await query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS mpesa_stk_source VARCHAR(16) NOT NULL DEFAULT 'OWN'`);
  await query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS paystack_webhook_token VARCHAR(64)`);
  await query(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_paystack_webhook_token
       ON tenants(paystack_webhook_token) WHERE paystack_webhook_token IS NOT NULL`
  );

  await query(`
    CREATE TABLE IF NOT EXISTS tenant_platform_gateway_grants (
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      channel VARCHAR(16) NOT NULL CHECK (channel IN ('CARD', 'MPESA_STK')),
      granted_by VARCHAR(64),
      granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (tenant_id, channel)
    )
  `);

  // tenant_id is SET NULL (not CASCADE) and the tenant's name/slug are copied in, so
  // money collected for a tenant stays on record even if the workspace is deleted.
  await query(`
    CREATE TABLE IF NOT EXISTS platform_collected_payments (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      reference VARCHAR(64) NOT NULL UNIQUE,
      short_code VARCHAR(12) NOT NULL UNIQUE,
      tenant_id VARCHAR(64) REFERENCES tenants(id) ON DELETE SET NULL,
      tenant_name VARCHAR(255) NOT NULL,
      tenant_slug VARCHAR(255),
      channel VARCHAR(16) NOT NULL CHECK (channel IN ('CARD', 'MPESA_STK')),
      gateway VARCHAR(16) NOT NULL CHECK (gateway IN ('PAYSTACK', 'DARAJA')),
      invoice_id VARCHAR(64),
      invoice_number VARCHAR(64),
      amount NUMERIC(14, 2) NOT NULL,
      currency VARCHAR(3) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED')),
      gateway_reference VARCHAR(128),
      gateway_receipt VARCHAR(128),
      payer_email VARCHAR(255),
      payer_phone VARCHAR(32),
      failure_reason TEXT,
      paid_at TIMESTAMPTZ,
      payout_status VARCHAR(16) NOT NULL DEFAULT 'UNPAID' CHECK (payout_status IN ('UNPAID', 'PAID_OUT')),
      payout_reference VARCHAR(128),
      payout_at TIMESTAMPTZ,
      payout_by VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_pcp_gateway_reference
       ON platform_collected_payments(gateway_reference) WHERE gateway_reference IS NOT NULL`
  );
  await query(`CREATE INDEX IF NOT EXISTS idx_pcp_tenant_created ON platform_collected_payments(tenant_id, created_at DESC)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_pcp_status_paid ON platform_collected_payments(status, paid_at DESC)`);

  migLogger.info('✅ Shared platform payment channels ready');
}

if (require.main === module) {
  runPlatformGatewaySharingMigration()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((e) => {
      console.error('Migration failed:', e.message);
      process.exit(1);
    });
}
