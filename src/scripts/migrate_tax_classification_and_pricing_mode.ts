// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration:
//  1. Add NON_VAT enum value to tax_type
//  2. Add tax_type and pricing_mode columns to invoices & quotations
//  3. Add pricing_mode column to maintenance_schedules
//  4. Backfill existing exempt records & align Starter plan feature flags
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runTaxClassificationMigration(): Promise<void> {
  // 1. Add NON_VAT to tax_type enum
  await query(`
    DO $$ BEGIN
      ALTER TYPE tax_type ADD VALUE IF NOT EXISTS 'NON_VAT';
    EXCEPTION WHEN duplicate_object THEN null; END $$;
  `);

  // 2. Add tax_type & pricing_mode columns to invoices
  await query(`
    ALTER TABLE invoices
      ADD COLUMN IF NOT EXISTS tax_type tax_type NOT NULL DEFAULT 'VAT_16',
      ADD COLUMN IF NOT EXISTS pricing_mode VARCHAR(20) NOT NULL DEFAULT 'EXCLUSIVE'
  `);

  // Backfill invoices that were explicitly marked non-VAT/exempt previously
  await query(`
    UPDATE invoices
    SET tax_type = 'EXEMPT'
    WHERE include_vat = FALSE AND tax_type = 'VAT_16'
  `);

  // 3. Add tax_type & pricing_mode columns to quotations
  await query(`
    ALTER TABLE quotations
      ADD COLUMN IF NOT EXISTS tax_type tax_type NOT NULL DEFAULT 'VAT_16',
      ADD COLUMN IF NOT EXISTS pricing_mode VARCHAR(20) NOT NULL DEFAULT 'EXCLUSIVE'
  `);

  await query(`
    UPDATE quotations
    SET tax_type = 'EXEMPT'
    WHERE include_vat = FALSE AND tax_type = 'VAT_16'
  `);

  // 4. Add pricing_mode column to maintenance_schedules
  await query(`
    ALTER TABLE maintenance_schedules
      ADD COLUMN IF NOT EXISTS pricing_mode VARCHAR(20) NOT NULL DEFAULT 'EXCLUSIVE'
  `);

  // 5. Align subscription plan features so all plans expose all payment options,
  //    client portal, recurring maintenance & SLAs, and audit logs.
  await query(`
    UPDATE subscription_plans
    SET features = COALESCE(features, '{}'::jsonb) || jsonb_build_object(
      'invoicing', true,
      'mpesa', true,
      'reports', true,
      'maintenance', true,
      'clientPortal', true,
      'auditLogs', true
    ),
    updated_at = NOW()
    WHERE is_active = TRUE
  `);
}

if (require.main === module) {
  runTaxClassificationMigration()
    .then(async () => {
      console.log('✅ Tax classification, pricing mode, and plan features migration completed.');
      if (pool && pool.end) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      if (pool && pool.end) await pool.end();
      process.exit(1);
    });
}

export default runTaxClassificationMigration;
