// ══════════════════════════════════════════════════════════════════════
// Migration: Platform M-Pesa C2B Environment & Shortcode Type Overrides
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';

async function runMigration() {
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS mpesa_c2b_environment VARCHAR(20) DEFAULT '',
      ADD COLUMN IF NOT EXISTS mpesa_c2b_shortcode_type VARCHAR(20) DEFAULT ''
  `);
  console.log('✅ Platform C2B environment & shortcode type columns ready.');
}

runMigration()
  .catch((err) => {
    console.error('❌ Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
