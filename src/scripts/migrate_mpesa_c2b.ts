import { pool, query } from '../config/database';

export async function runMpesaC2bMigration() {
  console.log('Running M-Pesa C2B configuration & reconciliation ledger migration...');

  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS daraja_c2b_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS daraja_c2b_shortcode VARCHAR(50),
      ADD COLUMN IF NOT EXISTS daraja_c2b_consumer_key VARCHAR(255),
      ADD COLUMN IF NOT EXISTS daraja_c2b_consumer_secret VARCHAR(255),
      ADD COLUMN IF NOT EXISTS daraja_c2b_response_type VARCHAR(20) NOT NULL DEFAULT 'Completed',
      ADD COLUMN IF NOT EXISTS daraja_c2b_webhook_token VARCHAR(128),
      ADD COLUMN IF NOT EXISTS daraja_c2b_registered_at TIMESTAMPTZ;
  `);

  // Backfill unique webhook tokens for existing tenants
  await query(`
    UPDATE tenants
    SET daraja_c2b_webhook_token = encode(gen_random_bytes(24), 'hex')
    WHERE daraja_c2b_webhook_token IS NULL OR trim(daraja_c2b_webhook_token) = '';
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_daraja_c2b_webhook_token
    ON tenants (daraja_c2b_webhook_token)
    WHERE daraja_c2b_webhook_token IS NOT NULL;
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS mpesa_c2b_transactions (
      id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
      trans_id VARCHAR(64) NOT NULL,
      trans_type VARCHAR(64),
      trans_time VARCHAR(32),
      trans_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      business_short_code VARCHAR(50),
      bill_ref_number VARCHAR(120),
      invoice_number_raw VARCHAR(120),
      msisdn VARCHAR(64),
      payer_name VARCHAR(255),
      status VARCHAR(30) NOT NULL DEFAULT 'UNMATCHED',
      raw_payload JSONB,
      reconciled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (tenant_id, trans_id)
    );
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_mpesa_c2b_tx_tenant_billref
    ON mpesa_c2b_transactions (tenant_id, bill_ref_number);
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_mpesa_c2b_tx_invoice
    ON mpesa_c2b_transactions (invoice_id)
    WHERE invoice_id IS NOT NULL;
  `);

  console.log('✅ M-Pesa C2B migration completed successfully.');
}

if (require.main === module) {
  runMpesaC2bMigration()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}
