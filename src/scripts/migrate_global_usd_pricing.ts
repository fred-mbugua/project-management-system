// ══════════════════════════════════════════════════════════════════════
// Database Migration: Global USD Plan & Pay-Per-Document Pricing
// Adds explicit USD pricing columns with sensible round defaults for
// international visitors while keeping KES pricing intact for Kenya.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigrateGlobalUsdPricing');

export async function runGlobalUsdPricingMigration(): Promise<void> {
  migLogger.info('Running migration: Global USD Pricing...');

  await query(`
    ALTER TABLE subscription_plans
    ADD COLUMN IF NOT EXISTS price_usd NUMERIC(12, 2);
  `);

  // Seed clean round USD defaults ONLY for existing plans that don't have one yet
  await query(`
    UPDATE subscription_plans
    SET price_usd = CASE
      WHEN tier = 'STARTER' THEN 5.00
      WHEN tier = 'PROFESSIONAL' THEN 10.00
      WHEN tier = 'ENTERPRISE' THEN 15.00
      ELSE GREATEST(1.00, CEIL(COALESCE(price, monthly_price, 0) / 130.0))
    END
    WHERE price_usd IS NULL;
  `);

  await query(`
    ALTER TABLE platform_payment_settings
    ADD COLUMN IF NOT EXISTS pay_per_invoice_price_usd NUMERIC(10, 2);
  `);

  await query(`
    ALTER TABLE platform_payment_settings
    ADD COLUMN IF NOT EXISTS pay_per_quotation_price_usd NUMERIC(10, 2);
  `);

  migLogger.info('Global USD Pricing migration completed.');
}

if (require.main === module) {
  runGlobalUsdPricingMigration()
    .then(() => process.exit(0))
    .catch((err) => {
      migLogger.error('Global USD Pricing migration failed', { error: err?.message });
      process.exit(1);
    });
}

export default runGlobalUsdPricingMigration;
