// ══════════════════════════════════════════════════════════════════════
// Migration: Platform Traffic & Usage Analytics
// - analytics_page_views: one row per rendered HTML page (web, app, portal)
// - analytics_consent_events: cookie notice accept / decline choices
// Raw IP addresses are never stored; anonymous visitors are keyed by a
// daily-rotating keyed hash, consenting visitors by a hashed cookie id.
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';
import logger from '../utils/logger';

const migrationLogger = logger.child('MigrateAnalytics');

export async function runAnalyticsMigration(): Promise<void> {
  migrationLogger.info('Applying analytics tables...');

  await query(`
    CREATE TABLE IF NOT EXISTS analytics_page_views (
      id BIGSERIAL PRIMARY KEY,
      occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      section VARCHAR(10) NOT NULL,
      path VARCHAR(255) NOT NULL,
      visitor_key VARCHAR(64),
      consent VARCHAR(10) NOT NULL DEFAULT 'UNSET',
      user_id VARCHAR(64),
      tenant_id VARCHAR(64),
      user_role VARCHAR(30),
      referrer_host VARCHAR(255),
      utm_source VARCHAR(100),
      device VARCHAR(10),
      browser VARCHAR(30),
      country VARCHAR(2),
      status_code SMALLINT,
      duration_ms INT
    )
  `);

  // Approximate visitor location (from CDN geo headers, never from a stored IP)
  await query(`
    ALTER TABLE analytics_page_views
      ADD COLUMN IF NOT EXISTS region VARCHAR(100),
      ADD COLUMN IF NOT EXISTS region_code VARCHAR(10)
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_apv_country_occurred ON analytics_page_views (country, occurred_at)`);

  await query(`CREATE INDEX IF NOT EXISTS idx_apv_occurred ON analytics_page_views (occurred_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_apv_section_occurred ON analytics_page_views (section, occurred_at)`);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_apv_tenant_occurred
    ON analytics_page_views (tenant_id, occurred_at)
    WHERE tenant_id IS NOT NULL
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS analytics_consent_events (
      id BIGSERIAL PRIMARY KEY,
      occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      choice VARCHAR(10) NOT NULL,
      visitor_key VARCHAR(64)
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_ace_occurred ON analytics_consent_events (occurred_at)`);

  // Supporting indexes for the billing side of the analytics page
  await query(`CREATE INDEX IF NOT EXISTS idx_doc_unlock_tenant_created ON document_unlock_payments (tenant_id, created_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_sub_invoices_paid_at ON subscription_invoices (paid_at) WHERE paid_at IS NOT NULL`);

  migrationLogger.info('✅ Analytics tables ready');
}

if (require.main === module) {
  runAnalyticsMigration()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      migrationLogger.error('Analytics migration failed', { error: String(err) });
      await pool.end();
      process.exit(1);
    });
}
