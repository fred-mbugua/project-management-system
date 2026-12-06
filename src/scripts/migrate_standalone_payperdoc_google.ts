// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration:
//  1. Standalone Invoices & Quotations (nullable client_id + inline recipient)
//  2. Pay-Per-Document pricing (SuperAdmin dynamic KES price) & unlock ledger
//  3. Workspace billing_mode ('SUBSCRIPTION' | 'PAY_PER_DOC')
//  4. Google OAuth 2.0 user identity & SuperAdmin config columns
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runStandalonePayPerDocGoogleMigration(): Promise<void> {
  // 1. Platform Payment Settings: dynamic Pay-Per-Document prices & Google OAuth
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS pay_per_doc_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS pay_per_invoice_price NUMERIC(10, 2) NOT NULL DEFAULT 10.00,
      ADD COLUMN IF NOT EXISTS pay_per_quotation_price NUMERIC(10, 2) NOT NULL DEFAULT 10.00,
      ADD COLUMN IF NOT EXISTS google_oauth_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS google_client_id TEXT,
      ADD COLUMN IF NOT EXISTS google_client_secret TEXT
  `);

  // 2. Tenants: billing_mode ('SUBSCRIPTION' | 'PAY_PER_DOC')
  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS billing_mode VARCHAR(30) NOT NULL DEFAULT 'SUBSCRIPTION'
  `);

  // 3. Users: Google OAuth identity
  await query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS google_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(30) NOT NULL DEFAULT 'LOCAL'
  `);
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id
    ON users (google_id)
    WHERE google_id IS NOT NULL
  `);

  // 4. Invoices: nullable client_id + inline recipient + doc unlock fields
  await query(`ALTER TABLE invoices ALTER COLUMN client_id DROP NOT NULL`);
  await query(`
    ALTER TABLE invoices
      ADD COLUMN IF NOT EXISTS recipient_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS recipient_email VARCHAR(255),
      ADD COLUMN IF NOT EXISTS recipient_phone VARCHAR(60),
      ADD COLUMN IF NOT EXISTS recipient_address TEXT,
      ADD COLUMN IF NOT EXISTS recipient_city VARCHAR(120),
      ADD COLUMN IF NOT EXISTS recipient_kra_pin VARCHAR(50),
      ADD COLUMN IF NOT EXISTS requires_doc_payment BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS doc_payment_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED',
      ADD COLUMN IF NOT EXISTS doc_payment_amount NUMERIC(10, 2),
      ADD COLUMN IF NOT EXISTS doc_payment_ref VARCHAR(120),
      ADD COLUMN IF NOT EXISTS doc_payment_checkout_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS doc_payment_phone VARCHAR(30),
      ADD COLUMN IF NOT EXISTS doc_paid_at TIMESTAMPTZ
  `);

  // 5. Quotations: nullable client_id + inline recipient + include_vat + doc unlock fields
  await query(`ALTER TABLE quotations ALTER COLUMN client_id DROP NOT NULL`);
  await query(`
    ALTER TABLE quotations
      ADD COLUMN IF NOT EXISTS recipient_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS recipient_email VARCHAR(255),
      ADD COLUMN IF NOT EXISTS recipient_phone VARCHAR(60),
      ADD COLUMN IF NOT EXISTS recipient_address TEXT,
      ADD COLUMN IF NOT EXISTS recipient_city VARCHAR(120),
      ADD COLUMN IF NOT EXISTS recipient_kra_pin VARCHAR(50),
      ADD COLUMN IF NOT EXISTS include_vat BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS requires_doc_payment BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS doc_payment_status VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED',
      ADD COLUMN IF NOT EXISTS doc_payment_amount NUMERIC(10, 2),
      ADD COLUMN IF NOT EXISTS doc_payment_ref VARCHAR(120),
      ADD COLUMN IF NOT EXISTS doc_payment_checkout_id VARCHAR(120),
      ADD COLUMN IF NOT EXISTS doc_payment_phone VARCHAR(30),
      ADD COLUMN IF NOT EXISTS doc_paid_at TIMESTAMPTZ
  `);

  // 6. Document Unlock Payments Ledger
  await query(`
    CREATE TABLE IF NOT EXISTS document_unlock_payments (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      doc_type VARCHAR(20) NOT NULL,
      doc_id VARCHAR(64) NOT NULL,
      doc_number VARCHAR(80) NOT NULL,
      amount NUMERIC(10, 2) NOT NULL,
      phone_number VARCHAR(30),
      checkout_request_id VARCHAR(120),
      mpesa_receipt_number VARCHAR(120),
      payment_method VARCHAR(30) NOT NULL DEFAULT 'MPESA_STK',
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_doc_unlock_checkout
    ON document_unlock_payments (checkout_request_id)
    WHERE checkout_request_id IS NOT NULL
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_doc_unlock_doc
    ON document_unlock_payments (doc_type, doc_id)
  `);
}

if (require.main === module) {
  runStandalonePayPerDocGoogleMigration()
    .then(async () => {
      console.log('Migration completed successfully.');
      if (pool && pool.end) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      if (pool && pool.end) await pool.end();
      process.exit(1);
    });
}
