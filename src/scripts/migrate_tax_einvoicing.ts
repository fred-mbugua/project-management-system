// ══════════════════════════════════════════════════════════════════════
// Database Migration: Tax-authority e-invoicing (KRA eTIMS OSCU)
// Invoices only carry a verification signature / QR once a tenant's
// e-invoicing connection is validated and set to ACTIVE, and only after
// the invoice itself has been accepted by the tax authority.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigrateTaxEinvoicing');

export async function runTaxEinvoicingMigration(): Promise<void> {
  migLogger.info('Running migration: Tax e-invoicing (eTIMS)...');

  // Tenant connection
  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS tax_einvoicing_status VARCHAR(20) NOT NULL DEFAULT 'NOT_CONFIGURED',
      ADD COLUMN IF NOT EXISTS tax_einvoicing_activated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS etims_environment VARCHAR(20) NOT NULL DEFAULT 'sandbox',
      ADD COLUMN IF NOT EXISTS etims_branch_id VARCHAR(10) NOT NULL DEFAULT '00',
      ADD COLUMN IF NOT EXISTS etims_device_serial VARCHAR(100),
      ADD COLUMN IF NOT EXISTS etims_cmc_key TEXT,
      ADD COLUMN IF NOT EXISTS etims_sdc_id VARCHAR(50),
      ADD COLUMN IF NOT EXISTS etims_mrc_no VARCHAR(50),
      ADD COLUMN IF NOT EXISTS etims_item_class_code VARCHAR(20),
      ADD COLUMN IF NOT EXISTS etims_registered_items JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS etims_next_invoice_no INT NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS etims_last_error TEXT;
  `);

  // Per-invoice transmission
  await query(`
    ALTER TABLE invoices
      ADD COLUMN IF NOT EXISTS etims_status VARCHAR(20),
      ADD COLUMN IF NOT EXISTS etims_invoice_no INT,
      ADD COLUMN IF NOT EXISTS etims_receipt_no INT,
      ADD COLUMN IF NOT EXISTS etims_internal_data TEXT,
      ADD COLUMN IF NOT EXISTS etims_sdc_datetime VARCHAR(20),
      ADD COLUMN IF NOT EXISTS etims_error TEXT,
      ADD COLUMN IF NOT EXISTS etims_attempts INT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS etims_submitted_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS etims_last_attempt_at TIMESTAMPTZ;
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_invoices_etims_queue
      ON invoices (tenant_id, etims_status)
      WHERE etims_status IS NULL OR etims_status IN ('PENDING', 'FAILED', 'SENDING');
  `);

  migLogger.info('✅ Tax e-invoicing columns ready');
}
