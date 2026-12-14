// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration:
//  1. Tenant default_currency (nullable ISO 4217 code for invoices & quotes)
//  2. Tenant automatic receipt dispatch preferences
//     (auto_send_payment_receipt, auto_send_final_receipt, auto_receipt_channel)
//  3. Invoice & Quotation currency columns + Invoice full_receipt_number
//  4. Payment receipt_number column & lookup index
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runReceiptsAndCurrenciesMigration(): Promise<void> {
  // 1. Tenant default currency & automatic receipt dispatch settings
  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS default_currency VARCHAR(10),
      ADD COLUMN IF NOT EXISTS auto_send_payment_receipt BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS auto_send_final_receipt BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS auto_receipt_channel VARCHAR(20) NOT NULL DEFAULT 'EMAIL'
  `);

  // Preserve existing tenants who previously opted in to WhatsApp payment receipts
  await query(`
    UPDATE tenants
    SET auto_receipt_channel = 'BOTH'
    WHERE whatsapp_payment_receipts = TRUE
      AND auto_receipt_channel = 'EMAIL'
  `);

  // 2. Invoice currency & persistent full-settlement receipt number
  await query(`
    ALTER TABLE invoices
      ADD COLUMN IF NOT EXISTS currency VARCHAR(10) NOT NULL DEFAULT 'KES',
      ADD COLUMN IF NOT EXISTS full_receipt_number VARCHAR(100)
  `);

  // 3. Quotation currency
  await query(`
    ALTER TABLE quotations
      ADD COLUMN IF NOT EXISTS currency VARCHAR(10) NOT NULL DEFAULT 'KES'
  `);

  // 4. Ensure payments.receipt_number & fast invoice/status lookup index exist
  await query(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS receipt_number VARCHAR(100)
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_payments_invoice_status
    ON payments (invoice_id, status)
  `);
}

if (require.main === module) {
  runReceiptsAndCurrenciesMigration()
    .then(async () => {
      console.log('Receipts & Currencies migration completed successfully.');
      if (pool && pool.end) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Receipts & Currencies migration failed:', err);
      if (pool && pool.end) await pool.end();
      process.exit(1);
    });
}
