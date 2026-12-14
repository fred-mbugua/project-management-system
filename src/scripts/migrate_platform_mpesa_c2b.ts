import { pool, query } from '../config/database';

export async function runPlatformMpesaC2bMigration() {
  console.log('Running Platform M-Pesa C2B configuration & reconciliation ledger migration...');

  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS mpesa_c2b_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS mpesa_c2b_shortcode VARCHAR(50),
      ADD COLUMN IF NOT EXISTS mpesa_c2b_consumer_key VARCHAR(255),
      ADD COLUMN IF NOT EXISTS mpesa_c2b_consumer_secret VARCHAR(255),
      ADD COLUMN IF NOT EXISTS mpesa_c2b_response_type VARCHAR(20) NOT NULL DEFAULT 'Completed',
      ADD COLUMN IF NOT EXISTS mpesa_c2b_webhook_token VARCHAR(128),
      ADD COLUMN IF NOT EXISTS mpesa_c2b_registered_at TIMESTAMPTZ;
  `);

  // Ensure default row exists and has a unique webhook token
  await query(`
    INSERT INTO platform_payment_settings (id, mpesa_c2b_webhook_token, updated_at)
    VALUES ('default', encode(gen_random_bytes(24), 'hex'), NOW())
    ON CONFLICT (id) DO NOTHING;
  `);

  await query(`
    UPDATE platform_payment_settings
    SET mpesa_c2b_webhook_token = encode(gen_random_bytes(24), 'hex')
    WHERE mpesa_c2b_webhook_token IS NULL OR trim(mpesa_c2b_webhook_token) = '';
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS platform_mpesa_c2b_transactions (
      id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      trans_id VARCHAR(64) NOT NULL UNIQUE,
      trans_type VARCHAR(64),
      trans_time VARCHAR(32),
      trans_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      business_short_code VARCHAR(50),
      bill_ref_number VARCHAR(120),
      msisdn VARCHAR(64),
      payer_name VARCHAR(255),
      target_type VARCHAR(40),
      target_id TEXT,
      tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'UNMATCHED',
      raw_payload JSONB,
      reconciled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_platform_c2b_tx_billref
    ON platform_mpesa_c2b_transactions (bill_ref_number);
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_platform_c2b_tx_target
    ON platform_mpesa_c2b_transactions (target_type, target_id)
    WHERE target_id IS NOT NULL;
  `);

  console.log('✅ Platform M-Pesa C2B migration completed successfully.');
}

if (require.main === module) {
  runPlatformMpesaC2bMigration()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}
